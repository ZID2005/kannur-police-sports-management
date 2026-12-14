import {
  BookingType,
  CourtPartition,
  FacilityCode,
  MembershipStatus,
  PaymentReferenceType,
  SlotBookingStatus,
  UserCategory,
  UserRole,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { isBookingRefundsEnabled } from '../../config/env';
import { AuthenticatedUser } from '../../types/express';
import { AppError } from '../../utils/AppError';
import { recordAuditLog } from '../../utils/auditLogger';
import { generateUnifiedGstReceiptId } from '../../utils/sequenceIds';
import {
  buildPricingBreakdown,
  computeAthleticMeetBookingPricing,
  computeSlotWindowBookingPricing,
  computeTournamentHirePricing,
  extractFacilityBaseTariffRates,
  extractSavedGstMode,
  extractSavedPricingSnapshot,
  normalizeBookingLockMode,
  normalizeGstMode,
  round2,
  toPersistedPricingSnapshot,
  type PricingBreakdownSnapshot,
} from '../../utils/pricingSnapshot';
import {
  combineDateAndTime,
  doTimeRangesOverlap,
  endTimeToMinutes,
  formatDateOnly,
  formatDateToTime,
  formatEndDateToTime,
  getCurrentIstDateAndMinutes,
  getIstDayOfWeek,
  isSlotWindowPastIst,
  minutesToTime,
  normalizeEndTimeString,
  parseDateOnly,
  parseTimeToDate,
  timeToMinutes,
} from '../../utils/time';
import { getConflictingPartitions } from '../facilities/facilities.service';
import { normalizePaymentRefundStatus, RazorpayService } from '../payments/razorpay.service';
import { isVerifiedGovtUser, resolveEffectiveUserCategory } from '../../utils/userAccess';
import {
  BOOKING_HOLD_DURATION_MS,
  acquireFacilityDateTxLocks,
  isBookingHoldActive,
  releaseExpiredBookingHolds,
  runSerializableTx,
  withFacilityDateLock,
  type HoldLockTxClient,
} from './bookingHolds';
import { CancelBookingInput, ReserveSlotInput } from './bookings.schema';

export { BOOKING_HOLD_DURATION_MS, isBookingHoldActive, releaseExpiredBookingHolds, withFacilityDateLock };

const CANCELLATION_MIN_ADVANCE_MS = 4 * 60 * 60 * 1000; // 4 hours in milliseconds

export const SLOT_HELD_CONFLICT_MESSAGE =
  'This slot is currently held by another user completing payment. Please try another slot or check back in a few minutes.';

export type BookingPricingBreakdown = PricingBreakdownSnapshot;

type DbTxClient = HoldLockTxClient;

async function runSerializableReservationTx<T>(fn: (tx: DbTxClient) => Promise<T>): Promise<T> {
  return runSerializableTx((tx) => fn(tx as DbTxClient));
}

function buildSlotOverlapConflictError(
  overlappingBookings: any[],
  options: {
    sharedCapacity?: number;
    defaultMessage: string;
    defaultErrorCode: string;
  }
): AppError {
  const confirmedCount = overlappingBookings.filter(
    (b) => b.status === SlotBookingStatus.CONFIRMED
  ).length;
  const hasActiveHold = overlappingBookings.some(
    (b) => b.status === SlotBookingStatus.PENDING_PAYMENT
  );

  const blockedByHold =
    options.sharedCapacity !== undefined
      ? confirmedCount < options.sharedCapacity && hasActiveHold
      : confirmedCount === 0 && hasActiveHold;

  return new AppError(
    blockedByHold ? SLOT_HELD_CONFLICT_MESSAGE : options.defaultMessage,
    409,
    options.defaultErrorCode
  );
}

/**
 * Generates the next consecutive GST-compliant unified Booking & Receipt ID (`KCP-<FY>-000001+`, <= 16 chars).
 */
async function generateUniqueBookingCode(tx: DbTxClient): Promise<string> {
  return generateUnifiedGstReceiptId(tx);
}

export class BookingsService {
  /**
   * POST /api/bookings/reserve
   * Validates hourly bookability, partition rules, operating hours, daily user hour cap,
   * and overlapping partition conflicts inside a Serializable transaction with SELECT ... FOR UPDATE.
   */
  static async reserveSlot(user: AuthenticatedUser, input: ReserveSlotInput) {
    const bookingDateObj = parseDateOnly(input.booking_date);
    const activityMode = input.activity_mode ?? 'REGULAR';

    const facility = await prisma.facility.findUnique({
      where: { code: input.facility_code as FacilityCode },
    });

    if (!facility) {
      throw new AppError(
        `Facility '${input.facility_code}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    // 1. Validate facility is bookable (supports both core and custom Admin-created venues)
    const bookingMode = (facility as any).booking_mode;
    if (
      bookingMode === 'MONTHLY_MEMBERSHIP_ONLY' ||
      facility.code === FacilityCode.SYNTHETIC_TRACK
    ) {
      throw new AppError(
        `Facility '${input.facility_code}' does not support hourly slot bookings. Use the monthly membership enrollment flow (/api/memberships/apply).`,
        400,
        'FACILITY_NOT_HOURLY_BOOKABLE'
      );
    }

    const opStatus = (facility as any).operational_status ?? 'ACTIVE';
    if (opStatus !== 'ACTIVE') {
      throw new AppError(
        `Facility '${facility.name}' is currently ${opStatus === 'MAINTENANCE' ? 'under maintenance' : 'closed'} and unavailable for reservations.`,
        409,
        'FACILITY_UNAVAILABLE'
      );
    }

    // Validate activity_mode against facility
    if (
      (activityMode === 'ATHLETIC_MEET' || activityMode === 'TRACK_CHECKIN') &&
      facility.code !== FacilityCode.FOOTBALL_GROUND
    ) {
      throw new AppError(
        `Activity mode '${activityMode}' is only supported on Parade Ground (FOOTBALL_GROUND).`,
        400,
        'INVALID_ACTIVITY_MODE'
      );
    }
    if (activityMode === 'TOURNAMENT_HIRE' && facility.code !== FacilityCode.BADMINTON_COURT) {
      throw new AppError(
        `Activity mode 'TOURNAMENT_HIRE' is only supported on Indoor Badminton Court (BADMINTON_COURT).`,
        400,
        'INVALID_ACTIVITY_MODE'
      );
    }

    // Strict IST (Asia/Kolkata) past calendar date cutoff across all booking modes
    const { todayIst } = getCurrentIstDateAndMinutes();
    if (input.booking_date < todayIst) {
      throw new AppError(
        'Past calendar dates cannot be booked. Please select today (upcoming slots) or a future date.',
        400,
        'PAST_SLOT_NOT_ALLOWED'
      );
    }

    const bookingDayOfWeek = getIstDayOfWeek(input.booking_date);
    const weeklyBlockDelegate = (prisma as any).facilityWeeklyBlock;
    const activeWeeklyBlocks: any[] =
      weeklyBlockDelegate && typeof weeklyBlockDelegate.findMany === 'function'
        ? await weeklyBlockDelegate.findMany({
            where: {
              facility_id: facility.id,
              day_of_week: bookingDayOfWeek,
              is_active: true,
            },
          })
        : [];

    const userCategory = resolveEffectiveUserCategory(user);

    // -------------------------------------------------------------------------
    // SPECIAL MODE A: Walking & Running Track Shared Check-In (₹0 · Non-Blocking)
    // Strictly obeys DO No. 704/2025/KC: requires ACTIVE Synthetic Track Pass,
    // respects Friday Morning Parade block, NEVER locks any Football Ground slot,
    // and NEVER consumes Football Ground daily hour cap.
    // -------------------------------------------------------------------------
    if (activityMode === 'TRACK_CHECKIN') {
      const resolvedStartStr = input.start_time ?? '05:30';
      const rawEndStr =
        input.end_time ?? (resolvedStartStr >= '18:00' ? '21:00' : '09:00');
      const trackStartMins = timeToMinutes(resolvedStartStr);
      const trackEndMins = endTimeToMinutes(rawEndStr, trackStartMins);
      const resolvedEndStr = normalizeEndTimeString(rawEndStr, resolvedStartStr);
      const startTimeDate = parseTimeToDate(resolvedStartStr);
      const endTimeDate = parseTimeToDate(resolvedEndStr);

      if (trackEndMins <= trackStartMins) {
        throw new AppError(
          'Track check-in end_time must be strictly after start_time.',
          400,
          'INVALID_SLOT_TIME_RANGE'
        );
      }

      // Track Check-In allows upcoming & in-progress windows; blocks only after end_time passes in IST
      if (
        isSlotWindowPastIst({
          dateStr: input.booking_date,
          startTimeStr: resolvedStartStr,
          endTimeStr: resolvedEndStr,
          mode: 'END_TIME',
        }).isPast
      ) {
        throw new AppError(
          `This Walking & Running Track session (${resolvedStartStr}–${resolvedEndStr} IST) has already ended. Please choose an upcoming session or a future date.`,
          400,
          'PAST_SLOT_NOT_ALLOWED'
        );
      }

      const overlappingWeeklyBlock = activeWeeklyBlocks.find((wb) =>
        doTimeRangesOverlap(startTimeDate, endTimeDate, wb.start_time, wb.end_time)
      );
      if (overlappingWeeklyBlock) {
        throw new AppError(
          `Walking/Running Track access is closed during this window: ${overlappingWeeklyBlock.public_label}`,
          409,
          'WEEKLY_BLOCK_CONFLICT'
        );
      }

      // Require a genuinely unexpired ACTIVE Synthetic Track pass in IST
      const trackFacility = await prisma.facility.findUnique({
        where: { code: FacilityCode.SYNTHETIC_TRACK },
      });
      const activeTrackPasses = trackFacility
        ? typeof (prisma.membership as any).findMany === 'function'
          ? await prisma.membership.findMany({
              where: {
                user_id: user.id,
                facility_id: trackFacility.id,
                status: MembershipStatus.ACTIVE,
              },
            })
          : await prisma.membership
              .findFirst({
                where: {
                  user_id: user.id,
                  facility_id: trackFacility.id,
                  status: MembershipStatus.ACTIVE,
                },
              })
              .then((m) => (m ? [m] : []))
        : [];

      if (activeTrackPasses.length === 0) {
        throw new AppError(
          'An ACTIVE 6-Month Synthetic Track Pass is required to check in for shared Walking & Running sessions (daily walk-in rent is NA per DO No. 704/2025/KC).',
          403,
          'TRACK_MEMBERSHIP_REQUIRED'
        );
      }

      const activeTrackPass = activeTrackPasses.find(
        (m) => Boolean(m.end_date) && formatDateOnly(new Date(m.end_date!)) >= todayIst
      );
      if (!activeTrackPass) {
        throw new AppError(
          'Your Synthetic Track Pass has expired. Please renew your membership before checking in for shared Walking & Running sessions.',
          403,
          'TRACK_MEMBERSHIP_EXPIRED'
        );
      }

      const userConfirmedDayBookings = await prisma.slotBooking.findMany({
        where: {
          user_id: user.id,
          facility_id: facility.id,
          booking_date: bookingDateObj,
          status: SlotBookingStatus.CONFIRMED,
        },
      });
      const existingDuplicateCheckIn = (userConfirmedDayBookings as any[]).find(
        (b) =>
          (b as any).activity_mode === 'TRACK_CHECKIN' &&
          formatDateToTime(b.start_time) === resolvedStartStr &&
          formatEndDateToTime(b.end_time, b.start_time) === resolvedEndStr
      );
      if (existingDuplicateCheckIn) {
        throw new AppError(
          `You have already checked in for the ${resolvedStartStr}–${resolvedEndStr} Walking & Running Track session on ${input.booking_date} (${existingDuplicateCheckIn.booking_code}).`,
          409,
          'ALREADY_CHECKED_IN'
        );
      }

      const zeroBreakdown = buildPricingBreakdown({
        taxableSubtotal: 0,
        standardPublicBase: 0,
        gstRate: 18,
        gstMode: 'EXCLUSIVE',
        gstAmount: 0,
        finalTotal: 0,
        userCategory,
      });
      const bookingCode = await generateUniqueBookingCode(prisma);
      const createdCheckIn = await prisma.slotBooking.create({
        data: {
          booking_code: bookingCode,
          user_id: user.id,
          facility_id: facility.id,
          booking_date: bookingDateObj,
          start_time: startTimeDate,
          end_time: endTimeDate,
          court_partition: CourtPartition.FULL,
          activity_mode: 'TRACK_CHECKIN' as any,
          pricing_tier_label: 'Shared Track Check-In (Non-Blocking · Pass Holder)',
          base_fee: '0.00',
          concession_discount: '0.00',
          taxable_subtotal: '0.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          gst_amount: '0.00',
          security_deposit: '0.00',
          admission_fee: '0.00',
          total_amount: '0.00',
          total_paid: '0.00',
          status: SlotBookingStatus.CONFIRMED,
        } as any,
        include: { facility: true },
      });

      const hoursSpan = round2((trackEndMins - trackStartMins) / 60);
      return {
        booking: {
          ...createdCheckIn,
          activity_mode: 'TRACK_CHECKIN',
          booking_date_formatted: formatDateOnly(createdCheckIn.booking_date),
          start_time_formatted: formatDateToTime(createdCheckIn.start_time),
          end_time_formatted: formatEndDateToTime(
            createdCheckIn.end_time,
            createdCheckIn.start_time
          ),
          duration_hours: hoursSpan,
          user_category: userCategory,
          gst_mode: 'EXCLUSIVE',
          security_deposit: '0.00',
          admission_fee: '0.00',
          pricing_tier_label: 'Shared Track Check-In (Non-Blocking · Pass Holder)',
          is_custom_slot_price: false,
          is_weekend_rate_applied: false,
          hourly_breakdown: [],
          pricing_breakdown: zeroBreakdown,
          pass_code: activeTrackPass.pass_code,
        },
      };
    }

    // -------------------------------------------------------------------------
    // SPECIAL MODE B: Parade Ground Full-Day Athletic Meet (09:00-18:00 · Exclusive)
    // Public: ₹15,000 (+18% GST) + ₹5,000 tax-free refundable deposit = ₹22,700
    // Govt: ₹7,500 (+18% GST) + ₹2,500 tax-free refundable deposit = ₹11,350
    // -------------------------------------------------------------------------
    if (activityMode === 'ATHLETIC_MEET') {
      const resolvedStartStr = '09:00';
      const resolvedEndStr = '18:00';
      if (
        isSlotWindowPastIst({
          dateStr: input.booking_date,
          startTimeStr: resolvedStartStr,
          endTimeStr: resolvedEndStr,
          mode: 'START_TIME',
        }).isPast
      ) {
        throw new AppError(
          "Today's 9:00 AM – 6:00 PM Athletic Meet window has already started. Please select a future date.",
          400,
          'PAST_SLOT_NOT_ALLOWED'
        );
      }
      const startTimeDate = parseTimeToDate(resolvedStartStr);
      const endTimeDate = parseTimeToDate(resolvedEndStr);
      const lockKey = `${facility.id}:${input.booking_date}`;

      return withFacilityDateLock(lockKey, async () => {
        const runAthleticMeetTx = async (tx: DbTxClient) => {
          const txNow = new Date();
          await acquireFacilityDateTxLocks(tx, facility.id, bookingDateObj, lockKey);
          await releaseExpiredBookingHolds(tx, txNow);

          const overlappingWeeklyBlock = activeWeeklyBlocks.find((wb) =>
            doTimeRangesOverlap(startTimeDate, endTimeDate, wb.start_time, wb.end_time)
          );
          if (overlappingWeeklyBlock) {
            throw new AppError(
              `Athletic Meet (09:00–18:00) conflicts with recurring weekly schedule block: ${overlappingWeeklyBlock.public_label}`,
              409,
              'WEEKLY_BLOCK_CONFLICT'
            );
          }

          const [existingAuthorityBlocks, rawBookings] = await Promise.all([
            tx.authorityBlock.findMany({
              where: {
                facility_id: facility.id,
                block_date: bookingDateObj,
                is_active: true,
              },
            }),
            tx.slotBooking.findMany({
              where: {
                facility_id: facility.id,
                booking_date: bookingDateObj,
                status: {
                  in: [SlotBookingStatus.PENDING_PAYMENT, SlotBookingStatus.CONFIRMED],
                },
              },
            }),
          ]);

          const existingBlockingBookings = (rawBookings as any[]).filter(
            (b) => (b as any).activity_mode !== 'TRACK_CHECKIN' && isBookingHoldActive(b, txNow)
          );

          if (
            existingAuthorityBlocks.some((blk) =>
              doTimeRangesOverlap(startTimeDate, endTimeDate, blk.start_time, blk.end_time)
            )
          ) {
            throw new AppError(
              'Athletic Meet (09:00–18:00) cannot be reserved because an officer block exists during this window.',
              409,
              'SLOT_BLOCKED'
            );
          }

          const overlappingMeetBookings = existingBlockingBookings.filter((b) =>
            doTimeRangesOverlap(startTimeDate, endTimeDate, b.start_time, b.end_time)
          );
          if (overlappingMeetBookings.length > 0) {
            throw buildSlotOverlapConflictError(overlappingMeetBookings, {
              defaultMessage:
                'Athletic Meet (09:00–18:00) cannot be reserved because one or more slots between 09:00 and 18:00 are already booked.',
              defaultErrorCode: 'SLOT_ALREADY_BOOKED',
            });
          }

          const facilityTariffs = await tx.tariff.findMany({
            where: { facility_id: facility.id, is_active: true },
          });
          const computedMeet = computeAthleticMeetBookingPricing({
            tariffs: facilityTariffs,
            userCategory,
            gstMode: normalizeGstMode((facility as any).gst_mode),
          });
          const snapshotColumns = toPersistedPricingSnapshot(
            computedMeet.pricingBreakdown,
            computedMeet.gstMode
          );
          const bookingCode = await generateUniqueBookingCode(tx);
          const holdExpiresAt = new Date(txNow.getTime() + BOOKING_HOLD_DURATION_MS);

          const createdBooking = await tx.slotBooking.create({
            data: {
              booking_code: bookingCode,
              user_id: user.id,
              facility_id: facility.id,
              booking_date: bookingDateObj,
              start_time: startTimeDate,
              end_time: endTimeDate,
              court_partition: CourtPartition.FULL,
              activity_mode: 'ATHLETIC_MEET' as any,
              pricing_tier_label: computedMeet.pricingTierLabel,
              base_fee: snapshotColumns.base_fee,
              concession_discount: snapshotColumns.concession_discount,
              taxable_subtotal: snapshotColumns.taxable_subtotal,
              gst_rate: snapshotColumns.gst_rate,
              gst_mode: snapshotColumns.gst_mode,
              gst_amount: snapshotColumns.gst_amount,
              security_deposit: computedMeet.securityDeposit.toFixed(2),
              admission_fee: '0.00',
              total_amount: computedMeet.totalAmount.toFixed(2),
              total_paid: null,
              status: SlotBookingStatus.PENDING_PAYMENT,
              holdExpiresAt,
            } as any,
            include: { facility: true },
          });

          return {
            booking: {
              ...createdBooking,
              activity_mode: 'ATHLETIC_MEET',
              booking_date_formatted: formatDateOnly(createdBooking.booking_date),
              start_time_formatted: formatDateToTime(createdBooking.start_time),
              end_time_formatted: formatEndDateToTime(
                createdBooking.end_time,
                createdBooking.start_time
              ),
              duration_hours: 9,
              user_category: userCategory,
              gst_mode: computedMeet.gstMode,
              security_deposit: computedMeet.securityDeposit.toFixed(2),
              admission_fee: '0.00',
              pricing_tier_label: computedMeet.pricingTierLabel,
              is_custom_slot_price: true,
              is_weekend_rate_applied: false,
              hourly_breakdown: [],
              pricing_breakdown: computedMeet.pricingBreakdown,
              fee_breakdown: {
                user_category: userCategory,
                booking_type: 'ATHLETIC_MEET',
                hours: 9,
                gst_mode: computedMeet.gstMode,
                pricing_tier_label: computedMeet.pricingTierLabel,
                base_fee: computedMeet.pricingBreakdown.base_fee,
                concession_discount: computedMeet.pricingBreakdown.concession_discount,
                concession_percent: computedMeet.pricingBreakdown.concession_percent,
                taxable_subtotal: computedMeet.pricingBreakdown.taxable_subtotal,
                base_amount: computedMeet.taxableSubtotal.toFixed(2),
                gst_percent: computedMeet.gstRate.toFixed(2),
                gst_amount: computedMeet.gstAmount.toFixed(2),
                security_deposit: computedMeet.securityDeposit.toFixed(2),
                total_amount: computedMeet.totalAmount.toFixed(2),
              },
            },
          };
        };

        return runSerializableReservationTx(runAthleticMeetTx);
      });
    }

    // -------------------------------------------------------------------------
    // SPECIAL MODE C: Indoor Badminton Exclusive Tournament Hire (Up to 4 Hrs)
    // Dedicated 11:00-17:30 off-slot window; ₹3,000 Public / ₹2,000 Govt (incl. 18% GST)
    // -------------------------------------------------------------------------
    if (activityMode === 'TOURNAMENT_HIRE') {
      const resolvedStartStr = input.start_time ?? '11:00';
      const startMinsTourney = timeToMinutes(resolvedStartStr);
      const resolvedEndMins = input.end_time
        ? endTimeToMinutes(input.end_time, startMinsTourney)
        : startMinsTourney + (input.duration_hours ?? 4) * 60;
      const tourneyDurationMins = resolvedEndMins - startMinsTourney;

      if (tourneyDurationMins <= 0) {
        throw new AppError(
          'Tournament hire end_time must be strictly after start_time.',
          400,
          'INVALID_SLOT_TIME_RANGE'
        );
      }
      if (tourneyDurationMins > 240) {
        throw new AppError(
          'Indoor Badminton Tournament Hire is limited to a maximum of 4 hours per booking (DO No. 734/2026/KC).',
          400,
          'TOURNAMENT_DURATION_EXCEEDED'
        );
      }

      const resolvedEndStr = input.end_time
        ? normalizeEndTimeString(input.end_time, resolvedStartStr)
        : minutesToTime(resolvedEndMins);
      if (
        isSlotWindowPastIst({
          dateStr: input.booking_date,
          startTimeStr: resolvedStartStr,
          endTimeStr: resolvedEndStr,
          mode: 'START_TIME',
        }).isPast
      ) {
        throw new AppError(
          `The selected Tournament Hire window (${resolvedStartStr}–${resolvedEndStr} IST) has already started or passed. Please select an upcoming time or a future date.`,
          400,
          'PAST_SLOT_NOT_ALLOWED'
        );
      }
      const startTimeDate = parseTimeToDate(resolvedStartStr);
      const endTimeDate = parseTimeToDate(resolvedEndStr);

      // Prevent tournament hire from conflicting with regular allotted 90-min slots
      const slotDelegate = (prisma as any).facilitySlot;
      if (slotDelegate && typeof slotDelegate.findMany === 'function') {
        const allManagedSlots: any[] = await slotDelegate.findMany({
          where: { facility_id: facility.id },
        });
        const regularSlots = allManagedSlots.filter(
          (s) => s.slot_date === null || s.slot_date === input.booking_date
        );
        const overlappingRegularSlot = regularSlots.find((s) =>
          doTimeRangesOverlap(startTimeDate, endTimeDate, s.start_time, s.end_time)
        );
        if (overlappingRegularSlot) {
          throw new AppError(
            `Tournament Hire (${resolvedStartStr}–${resolvedEndStr}) conflicts with regular allotted Badminton batch (${formatDateToTime(overlappingRegularSlot.start_time)}–${formatEndDateToTime(overlappingRegularSlot.end_time, overlappingRegularSlot.start_time)}). Please schedule inside the dedicated 11:00–17:30 window.`,
            409,
            'TOURNAMENT_WINDOW_CONFLICT'
          );
        }
      }

      // Hard cap: Tournament Hire must stay strictly within 11:00–17:30 even if slot templates vary
      if (startMinsTourney < 11 * 60 || resolvedEndMins > 17 * 60 + 30) {
        throw new AppError(
          `Tournament Hire (${resolvedStartStr}–${resolvedEndStr}) must remain strictly within the dedicated 11:00–17:30 window so morning (05:00–11:00) and evening (17:30–22:00) batches are never disrupted.`,
          409,
          'TOURNAMENT_WINDOW_CONFLICT'
        );
      }

      const lockKey = `${facility.id}:${input.booking_date}`;
      return withFacilityDateLock(lockKey, async () => {
        const runTournamentTx = async (tx: DbTxClient) => {
          const txNow = new Date();
          await acquireFacilityDateTxLocks(tx, facility.id, bookingDateObj, lockKey);
          await releaseExpiredBookingHolds(tx, txNow);

          const overlappingWeeklyBlock = activeWeeklyBlocks.find((wb) =>
            doTimeRangesOverlap(startTimeDate, endTimeDate, wb.start_time, wb.end_time)
          );
          if (overlappingWeeklyBlock) {
            throw new AppError(
              `Tournament Hire (${resolvedStartStr}–${resolvedEndStr}) conflicts with recurring weekly schedule block: ${overlappingWeeklyBlock.public_label}`,
              409,
              'WEEKLY_BLOCK_CONFLICT'
            );
          }

          const [existingBlocks, rawExistingBookings] = await Promise.all([
            tx.authorityBlock.findMany({
              where: {
                facility_id: facility.id,
                block_date: bookingDateObj,
                is_active: true,
              },
            }),
            tx.slotBooking.findMany({
              where: {
                facility_id: facility.id,
                booking_date: bookingDateObj,
                status: {
                  in: [SlotBookingStatus.PENDING_PAYMENT, SlotBookingStatus.CONFIRMED],
                },
              },
            }),
          ]);
          const existingBookings = (rawExistingBookings as any[]).filter((b) =>
            isBookingHoldActive(b, txNow)
          );

          if (
            existingBlocks.some((blk) =>
              doTimeRangesOverlap(startTimeDate, endTimeDate, blk.start_time, blk.end_time)
            )
          ) {
            throw new AppError(
              'The requested Tournament Hire window is blocked by administration.',
              409,
              'SLOT_BLOCKED'
            );
          }

          const overlappingTourneyBookings = existingBookings.filter((b) =>
            doTimeRangesOverlap(startTimeDate, endTimeDate, b.start_time, b.end_time)
          );
          if (overlappingTourneyBookings.length > 0) {
            throw buildSlotOverlapConflictError(overlappingTourneyBookings, {
              defaultMessage:
                'The requested Tournament Hire window is already reserved exclusively.',
              defaultErrorCode: 'SLOT_ALREADY_BOOKED',
            });
          }

          const facilityTariffs = await tx.tariff.findMany({
            where: { facility_id: facility.id, is_active: true },
          });
          const computedTourney = computeTournamentHirePricing({
            tariffs: facilityTariffs,
            userCategory,
            gstMode: normalizeGstMode((facility as any).gst_mode),
          });
          const snapshotColumns = toPersistedPricingSnapshot(
            computedTourney.pricingBreakdown,
            computedTourney.gstMode
          );
          const bookingCode = await generateUniqueBookingCode(tx);
          const holdExpiresAt = new Date(txNow.getTime() + BOOKING_HOLD_DURATION_MS);

          const createdBooking = await tx.slotBooking.create({
            data: {
              booking_code: bookingCode,
              user_id: user.id,
              facility_id: facility.id,
              booking_date: bookingDateObj,
              start_time: startTimeDate,
              end_time: endTimeDate,
              court_partition: CourtPartition.FULL,
              activity_mode: 'TOURNAMENT_HIRE' as any,
              pricing_tier_label: computedTourney.pricingTierLabel,
              base_fee: snapshotColumns.base_fee,
              concession_discount: snapshotColumns.concession_discount,
              taxable_subtotal: snapshotColumns.taxable_subtotal,
              gst_rate: snapshotColumns.gst_rate,
              gst_mode: snapshotColumns.gst_mode,
              gst_amount: snapshotColumns.gst_amount,
              security_deposit: '0.00',
              admission_fee: '0.00',
              total_amount: computedTourney.totalAmount.toFixed(2),
              total_paid: null,
              status: SlotBookingStatus.PENDING_PAYMENT,
              holdExpiresAt,
            } as any,
            include: { facility: true },
          });

          const tourneyHours = round2(tourneyDurationMins / 60);
          return {
            booking: {
              ...createdBooking,
              activity_mode: 'TOURNAMENT_HIRE',
              booking_date_formatted: formatDateOnly(createdBooking.booking_date),
              start_time_formatted: formatDateToTime(createdBooking.start_time),
              end_time_formatted: formatEndDateToTime(
                createdBooking.end_time,
                createdBooking.start_time
              ),
              duration_hours: tourneyHours,
              user_category: userCategory,
              gst_mode: computedTourney.gstMode,
              security_deposit: '0.00',
              admission_fee: '0.00',
              pricing_tier_label: computedTourney.pricingTierLabel,
              is_custom_slot_price: true,
              is_weekend_rate_applied: false,
              hourly_breakdown: [],
              pricing_breakdown: computedTourney.pricingBreakdown,
              fee_breakdown: {
                user_category: userCategory,
                booking_type: 'TOURNAMENT_HIRE',
                hours: tourneyHours,
                gst_mode: computedTourney.gstMode,
                pricing_tier_label: computedTourney.pricingTierLabel,
                base_fee: computedTourney.pricingBreakdown.base_fee,
                concession_discount: computedTourney.pricingBreakdown.concession_discount,
                concession_percent: computedTourney.pricingBreakdown.concession_percent,
                taxable_subtotal: computedTourney.pricingBreakdown.taxable_subtotal,
                base_amount: computedTourney.taxableSubtotal.toFixed(2),
                gst_percent: computedTourney.gstRate.toFixed(2),
                gst_amount: computedTourney.gstAmount.toFixed(2),
                total_amount: computedTourney.totalAmount.toFixed(2),
              },
            },
          };
        };

        return runSerializableReservationTx(runTournamentTx);
      });
    }

    // -------------------------------------------------------------------------
    // REGULAR SLOT RESERVATION MODE
    // -------------------------------------------------------------------------
    const startTimeStr = input.start_time!;
    const startMins = timeToMinutes(startTimeStr);

    // 2. Validate court_partition is FULL unless facility.is_partitionable === true
    const requestedPartition = input.court_partition ?? CourtPartition.FULL;
    if (!facility.is_partitionable && requestedPartition !== CourtPartition.FULL) {
      throw new AppError(
        `Facility '${facility.code}' is not partitionable and only accepts 'FULL' court bookings.`,
        400,
        'PARTITION_NOT_SUPPORTED'
      );
    }

    // 3. Determine and validate start_time, end_time, and optional multi-hour duration_hours
    const slotDurationMins = facility.slot_duration_mins || 60;
    const opStartStr = formatDateToTime(facility.operating_start);
    const opEndStr = formatEndDateToTime(facility.operating_end, facility.operating_start);
    const opStartMins = timeToMinutes(opStartStr);
    const opEndMins = endTimeToMinutes(opEndStr, opStartMins);

    let endMins: number;
    let resolvedEndTimeStr: string;
    if (input.end_time) {
      endMins = endTimeToMinutes(input.end_time, startMins);
      resolvedEndTimeStr = normalizeEndTimeString(input.end_time, startTimeStr);
      if (input.duration_hours !== undefined) {
        const expectedEndMins = startMins + input.duration_hours * slotDurationMins;
        if (endMins !== expectedEndMins) {
          throw new AppError(
            `Provided end_time (${input.end_time}) does not match duration_hours (${input.duration_hours} slot(s) from ${startTimeStr}).`,
            400,
            'INVALID_SLOT_DURATION'
          );
        }
      }
    } else {
      const requestedSlotsCount = input.duration_hours ?? 1;
      endMins = startMins + requestedSlotsCount * slotDurationMins;
      if (endMins > 24 * 60) {
        throw new AppError(
          `Requested multi-hour booking starting at ${startTimeStr} for ${requestedSlotsCount} slot(s) extends past facility closing time (${opEndStr}).`,
          400,
          'OUTSIDE_OPERATING_HOURS'
        );
      }
      resolvedEndTimeStr = minutesToTime(endMins);
    }

    if (endMins <= startMins) {
      throw new AppError(
        'Slot end_time must be strictly after start_time.',
        400,
        'INVALID_SLOT_TIME_RANGE'
      );
    }

    if (
      isSlotWindowPastIst({
        dateStr: input.booking_date,
        startTimeStr: startTimeStr,
        endTimeStr: resolvedEndTimeStr,
        mode: 'START_TIME',
      }).isPast
    ) {
      throw new AppError(
        `This time slot (${startTimeStr}–${resolvedEndTimeStr} IST) has already started or passed. Please choose an upcoming slot or a future date.`,
        400,
        'PAST_SLOT_NOT_ALLOWED'
      );
    }
    const durationMins = endMins - startMins;
    const startTimeDate = parseTimeToDate(startTimeStr);
    const endTimeDate = parseTimeToDate(resolvedEndTimeStr);

    const slotDelegate = (prisma as any).facilitySlot;
    let managedSlotsForDate: any[] = [];
    let hasExactManagedSlot = false;

    if (slotDelegate && typeof slotDelegate.findMany === 'function') {
      const allManagedSlots: any[] = await slotDelegate.findMany({
        where: { facility_id: facility.id },
      });
      managedSlotsForDate = allManagedSlots.filter(
        (s) => s.slot_date === null || s.slot_date === input.booking_date
      );
      hasExactManagedSlot = managedSlotsForDate.some(
        (s) =>
          formatDateToTime(s.start_time) === startTimeStr &&
          formatEndDateToTime(s.end_time, s.start_time) === resolvedEndTimeStr
      );
    }

    if (!hasExactManagedSlot && durationMins % slotDurationMins !== 0) {
      throw new AppError(
        `Slot duration must be a multiple of ${slotDurationMins} minutes.`,
        400,
        'INVALID_SLOT_DURATION'
      );
    }

    if (!hasExactManagedSlot && (startMins < opStartMins || endMins > opEndMins)) {
      throw new AppError(
        `Requested slot (${startTimeStr} - ${resolvedEndTimeStr}) is outside facility operating hours (${opStartStr} - ${opEndStr}).`,
        400,
        'OUTSIDE_OPERATING_HOURS'
      );
    }

    // Build consecutive segments covering the full [startMins, endMins) booking window
    const requestedSegments: Array<{
      startStr: string;
      endStr: string;
      startDate: Date;
      endDate: Date;
      managedSlot: any | null;
    }> = [];

    if (hasExactManagedSlot) {
      const exactSlot =
        managedSlotsForDate.find(
          (s) =>
            s.slot_date === input.booking_date &&
            formatDateToTime(s.start_time) === startTimeStr &&
            formatEndDateToTime(s.end_time, s.start_time) === resolvedEndTimeStr
        ) ??
        managedSlotsForDate.find(
          (s) =>
            formatDateToTime(s.start_time) === startTimeStr &&
            formatEndDateToTime(s.end_time, s.start_time) === resolvedEndTimeStr
        ) ??
        null;
      requestedSegments.push({
        startStr: startTimeStr,
        endStr: resolvedEndTimeStr,
        startDate: startTimeDate,
        endDate: endTimeDate,
        managedSlot: exactSlot,
      });
    } else {
      for (let segStart = startMins; segStart < endMins; segStart += slotDurationMins) {
        const segEnd = segStart + slotDurationMins;
        const segStartStr = minutesToTime(segStart);
        const segEndStr = minutesToTime(segEnd);
        const matchedSlot =
          managedSlotsForDate.find(
            (s) =>
              s.slot_date === input.booking_date &&
              formatDateToTime(s.start_time) === segStartStr &&
              formatEndDateToTime(s.end_time, s.start_time) === segEndStr
          ) ??
          managedSlotsForDate.find(
            (s) =>
              formatDateToTime(s.start_time) === segStartStr &&
              formatEndDateToTime(s.end_time, s.start_time) === segEndStr
          ) ??
          null;

        if (managedSlotsForDate.length > 0 && !matchedSlot) {
          throw new AppError(
            `Consecutive booking window unavailable: no open scheduled slot exists for ${segStartStr}-${segEndStr}.`,
            409,
            'SLOT_WINDOW_UNAVAILABLE'
          );
        }

        requestedSegments.push({
          startStr: segStartStr,
          endStr: segEndStr,
          startDate: parseTimeToDate(segStartStr),
          endDate: parseTimeToDate(segEndStr),
          managedSlot: matchedSlot,
        });
      }
    }

    // Role restriction check (e.g., Badminton 17:30-19:00 Govt Employees Reserved under DO No. 734/2026/KC)
    for (const seg of requestedSegments) {
      const restrictedRole = seg.managedSlot?.restricted_to_role as UserRole | null | undefined;
      if (restrictedRole && user.role !== UserRole.STAFF_ADMIN) {
        const isAuthorizedForRestrictedSlot =
          restrictedRole === UserRole.GOVT_PERSONNEL
            ? isVerifiedGovtUser(user)
            : user.role === restrictedRole;
        if (!isAuthorizedForRestrictedSlot) {
          throw new AppError(
            `The ${seg.startStr}–${seg.endStr} slot is reserved exclusively for Government Personnel (${seg.managedSlot?.pricing_tier_label ?? 'Govt Employees Reserved'}).`,
            403,
            'SLOT_ROLE_RESTRICTED'
          );
        }
      }
    }

    const requestedHours = durationMins / 60;
    const conflictingPartitions = getConflictingPartitions(requestedPartition);
    const bookingLockMode = normalizeBookingLockMode(
      (facility as any).booking_lock_mode,
      facility.code
    );
    const facilitySlotCapacity = Math.max(
      1,
      Number((facility as any).slot_capacity ?? (facility as any).max_capacity_per_slot ?? 1) || 1
    );

    const lockKey = `${facility.id}:${input.booking_date}`;

    // 4. Execute inside lock + PostgreSQL Serializable transaction with advisory & row-level locks
    return withFacilityDateLock(lockKey, async () => {
      const runReservationTx = async (tx: DbTxClient) => {
        const txNow = new Date();
        // Acquire PostgreSQL advisory + row-level locks, then lazily release any expired 10-minute holds
        await acquireFacilityDateTxLocks(tx, facility.id, bookingDateObj, lockKey);
        await releaseExpiredBookingHolds(tx, txNow);

        // 4a. Check recurring weekly department blocks (e.g., Friday Morning Parade)
        const overlappingWeeklyBlock = activeWeeklyBlocks.find((wb) =>
          doTimeRangesOverlap(startTimeDate, endTimeDate, wb.start_time, wb.end_time)
        );
        if (overlappingWeeklyBlock) {
          throw new AppError(
            `This time slot is unavailable due to a recurring weekly schedule block: ${overlappingWeeklyBlock.public_label}`,
            409,
            'WEEKLY_BLOCK_CONFLICT'
          );
        }

        // 4b. Check overlapping managed blocked slots, active authority blocks, & active citizen bookings
        const [existingAuthorityBlocks, rawExistingFacilityBookings] = await Promise.all([
          tx.authorityBlock.findMany({
            where: {
              facility_id: facility.id,
              block_date: bookingDateObj,
              is_active: true,
              court_partition: { in: conflictingPartitions },
            },
          }),
          tx.slotBooking.findMany({
            where: {
              facility_id: facility.id,
              booking_date: bookingDateObj,
              status: {
                in: [SlotBookingStatus.PENDING_PAYMENT, SlotBookingStatus.CONFIRMED],
              },
              court_partition: { in: conflictingPartitions },
            },
          }),
        ]);

        // Shared non-blocking Track Check-Ins never conflict with regular Football bookings;
        // ignore any hold whose expiry has already elapsed as an extra safety guard.
        const existingFacilityBookings = (rawExistingFacilityBookings as any[]).filter(
          (b) => (b as any).activity_mode !== 'TRACK_CHECKIN' && isBookingHoldActive(b, txNow)
        );

        const overlappingBlock = existingAuthorityBlocks.find((blk) =>
          doTimeRangesOverlap(startTimeDate, endTimeDate, blk.start_time, blk.end_time)
        );

        if (overlappingBlock) {
          const managedBlockType = (overlappingBlock as any).block_type;
          if (
            managedBlockType === 'BLOCKED_MAINTENANCE' ||
            managedBlockType === 'RESERVED_DEPARTMENT'
          ) {
            const label =
              managedBlockType === 'BLOCKED_MAINTENANCE'
                ? 'blocked for maintenance'
                : 'reserved for department use';
            const reasonText =
              typeof overlappingBlock.internal_reason === 'string' &&
              overlappingBlock.internal_reason.trim().length > 0
                ? ` (${overlappingBlock.internal_reason.trim()})`
                : '';
            throw new AppError(
              `This time slot is currently ${label}${reasonText} and cannot be booked.`,
              409,
              'SLOT_BLOCKED'
            );
          }

          // Legacy uncategorized confidential authority block remains strictly masked
          throw new AppError(
            'The requested slot or partition is already booked and unavailable.',
            409,
            'SLOT_ALREADY_BOOKED'
          );
        }

        const blockedManagedSlot = managedSlotsForDate.find(
          (s) =>
            (s.status === 'BLOCKED_MAINTENANCE' || s.status === 'RESERVED_DEPARTMENT') &&
            conflictingPartitions.includes(s.court_partition ?? CourtPartition.FULL) &&
            doTimeRangesOverlap(startTimeDate, endTimeDate, s.start_time, s.end_time)
        );

        if (blockedManagedSlot) {
          const label =
            blockedManagedSlot.status === 'BLOCKED_MAINTENANCE'
              ? 'blocked for maintenance'
              : 'reserved for department use';
          const reasonText =
            typeof blockedManagedSlot.block_reason === 'string' &&
            blockedManagedSlot.block_reason.trim().length > 0
              ? ` (${blockedManagedSlot.block_reason.trim()})`
              : '';
          throw new AppError(
            `This time slot is currently ${label}${reasonText} and cannot be booked.`,
            409,
            'SLOT_BLOCKED'
          );
        }

        if (bookingLockMode === 'SHARED_CAPACITY' && !facility.is_partitionable) {
          // Exclusive Tournament Hire or Athletic Meet blocks shared slots completely
          const exclusiveOverlaps = existingFacilityBookings.filter(
            (b) =>
              ((b as any).activity_mode === 'TOURNAMENT_HIRE' ||
                (b as any).activity_mode === 'ATHLETIC_MEET') &&
              doTimeRangesOverlap(startTimeDate, endTimeDate, b.start_time, b.end_time)
          );
          if (exclusiveOverlaps.length > 0) {
            throw buildSlotOverlapConflictError(exclusiveOverlaps, {
              defaultMessage:
                'The requested slot is blocked by an exclusive Tournament Hire / Athletic Meet reservation.',
              defaultErrorCode: 'SLOT_ALREADY_BOOKED',
            });
          }

          // Shared capacity mode: allow concurrent bookings per segment up to slot capacity
          for (const seg of requestedSegments) {
            const segCap = Math.max(
              1,
              Number(seg.managedSlot?.max_capacity ?? facilitySlotCapacity) || 1
            );
            const segOverlaps = existingFacilityBookings.filter((b) =>
              doTimeRangesOverlap(seg.startDate, seg.endDate, b.start_time, b.end_time)
            );
            if (segOverlaps.length >= segCap) {
              throw buildSlotOverlapConflictError(segOverlaps, {
                sharedCapacity: segCap,
                defaultMessage: `Shared slot capacity (${segCap}) is full for ${seg.startStr}-${seg.endStr}.`,
                defaultErrorCode: 'SLOT_CAPACITY_FULL',
              });
            }
          }
        } else {
          const overlappingRegularBookings = existingFacilityBookings.filter((b) =>
            doTimeRangesOverlap(startTimeDate, endTimeDate, b.start_time, b.end_time)
          );

          if (overlappingRegularBookings.length > 0) {
            throw buildSlotOverlapConflictError(overlappingRegularBookings, {
              defaultMessage: 'The requested slot or partition is already booked and unavailable.',
              defaultErrorCode: 'SLOT_ALREADY_BOOKED',
            });
          }
        }

        // 4b. Enforce per-user daily_user_hour_cap for that booking_date (excluding non-blocking TRACK_CHECKIN)
        const rawUserDayBookings = await tx.slotBooking.findMany({
          where: {
            user_id: user.id,
            facility_id: facility.id,
            booking_date: bookingDateObj,
            status: {
              in: [SlotBookingStatus.PENDING_PAYMENT, SlotBookingStatus.CONFIRMED],
            },
          },
        });
        const userDayBookings = (rawUserDayBookings as any[]).filter(
          (b) => (b as any).activity_mode !== 'TRACK_CHECKIN'
        );

        const bookedHoursToday = userDayBookings.reduce((sum, b) => {
          const bStart = timeToMinutes(formatDateToTime(b.start_time));
          const bEnd = endTimeToMinutes(formatEndDateToTime(b.end_time, b.start_time), bStart);
          return sum + Math.max(0, bEnd - bStart) / 60;
        }, 0);

        if (bookedHoursToday + requestedHours > facility.daily_user_hour_cap) {
          throw new AppError(
            `Daily booking limit exceeded for ${facility.name}: maximum ${facility.daily_user_hour_cap} hour(s) per user per day. You currently have ${bookedHoursToday} hour(s) booked on ${input.booking_date}.`,
            409,
            'DAILY_HOUR_CAP_EXCEEDED'
          );
        }

        // 4c. Calculate total_amount & structured pricing_breakdown from resolved slot pricing + active tariff
        const bookingType =
          requestedPartition === CourtPartition.FULL
            ? BookingType.FULL_COURT
            : BookingType.HALF_COURT;

        const counterpartCategory =
          userCategory === UserCategory.GOVT_PERSONNEL
            ? UserCategory.PUBLIC
            : UserCategory.GOVT_PERSONNEL;

        const [tariff, counterpartTariff, admissionTariff] = await Promise.all([
          tx.tariff.findUnique({
            where: {
              uq_tariff_facility_category_type: {
                facility_id: facility.id,
                user_category: userCategory,
                booking_type: bookingType,
              },
            },
          }),
          tx.tariff.findUnique({
            where: {
              uq_tariff_facility_category_type: {
                facility_id: facility.id,
                user_category: counterpartCategory,
                booking_type: bookingType,
              },
            },
          }),
          facility.code === FacilityCode.BADMINTON_COURT
            ? tx.tariff
                .findUnique({
                  where: {
                    uq_tariff_facility_category_type: {
                      facility_id: facility.id,
                      user_category: userCategory,
                      booking_type: 'ADMISSION_FEE' as any,
                    },
                  },
                })
                .catch(() => null)
            : Promise.resolve(null),
        ]);

        if (!tariff || !tariff.is_active) {
          throw new AppError(
            `No active tariff configured for ${facility.code} (${userCategory} / ${bookingType}).`,
            404,
            'TARIFF_NOT_FOUND'
          );
        }

        // Indoor Badminton Court one-time admission fee (DO No. 734/2026/KC):
        // Added automatically ONLY on a member's first Badminton enrollment when ADMISSION_FEE tariff is active.
        let oneTimeAdmissionFee = 0;
        if (facility.code === FacilityCode.BADMINTON_COURT && admissionTariff?.is_active) {
          const userDelegate = (tx as any).user ?? (prisma as any).user;
          const userRecord =
            userDelegate && typeof userDelegate.findUnique === 'function'
              ? await userDelegate
                  .findUnique({
                    where: { id: user.id },
                    select: { id: true, badminton_admission_paid: true },
                  })
                  .catch(() => null)
              : null;
          if (!userRecord?.badminton_admission_paid) {
            oneTimeAdmissionFee = round2(Number(admissionTariff.base_price ?? 1000));
          }
        }

        const tariffsForResolution = [tariff, counterpartTariff].filter(Boolean);
        const baseRates = extractFacilityBaseTariffRates(facility as any, tariffsForResolution);

        const computed = computeSlotWindowBookingPricing({
          managedSlots: managedSlotsForDate,
          bookingDateStr: input.booking_date,
          startTime: startTimeDate,
          endTime: endTimeDate,
          baseRates,
          userCategory,
          bookingType,
          perSlotBilling: facility.slot_duration_mins !== 60,
          admissionFee: oneTimeAdmissionFee,
        });

        const {
          pricingBreakdown,
          taxableSubtotal,
          gstRate: gstPercent,
          gstMode,
          gstAmount,
          admissionFee,
          totalAmount,
          pricingTierLabel,
          isCustomSlotPrice,
          isWeekendRateApplied,
          hourlyBreakdown,
        } = computed;

        const snapshotColumns = toPersistedPricingSnapshot(pricingBreakdown, gstMode);
        const bookingCode = await generateUniqueBookingCode(tx);
        const holdExpiresAt = new Date(txNow.getTime() + BOOKING_HOLD_DURATION_MS);

        const createdBooking = await tx.slotBooking.create({
          data: {
            booking_code: bookingCode,
            user_id: user.id,
            facility_id: facility.id,
            booking_date: bookingDateObj,
            start_time: startTimeDate,
            end_time: endTimeDate,
            court_partition: requestedPartition,
            activity_mode: 'REGULAR' as any,
            pricing_tier_label: pricingTierLabel,
            base_fee: snapshotColumns.base_fee,
            concession_discount: snapshotColumns.concession_discount,
            taxable_subtotal: snapshotColumns.taxable_subtotal,
            gst_rate: snapshotColumns.gst_rate,
            gst_mode: snapshotColumns.gst_mode,
            gst_amount: snapshotColumns.gst_amount,
            security_deposit: '0.00',
            admission_fee: admissionFee.toFixed(2),
            total_amount: totalAmount.toFixed(2),
            total_paid: null,
            status: SlotBookingStatus.PENDING_PAYMENT,
            holdExpiresAt,
          } as any,
          include: {
            facility: true,
          },
        });

        return {
          booking: {
            ...createdBooking,
            activity_mode: 'REGULAR',
            booking_date_formatted: formatDateOnly(createdBooking.booking_date),
            start_time_formatted: formatDateToTime(createdBooking.start_time),
            end_time_formatted: formatEndDateToTime(
              createdBooking.end_time,
              createdBooking.start_time
            ),
            duration_hours: requestedHours,
            user_category: userCategory,
            gst_mode: gstMode,
            security_deposit: '0.00',
            admission_fee: admissionFee.toFixed(2),
            pricing_tier_label: pricingTierLabel,
            is_custom_slot_price: isCustomSlotPrice,
            is_weekend_rate_applied: isWeekendRateApplied,
            hourly_breakdown: hourlyBreakdown,
            pricing_breakdown: pricingBreakdown,
            fee_breakdown: {
              user_category: userCategory,
              booking_type: bookingType,
              hours: requestedHours,
              gst_mode: gstMode,
              pricing_tier_label: pricingTierLabel,
              is_custom_slot_price: isCustomSlotPrice,
              is_weekend_rate_applied: isWeekendRateApplied,
              hourly_breakdown: hourlyBreakdown,
              base_fee: pricingBreakdown.base_fee,
              concession_discount: pricingBreakdown.concession_discount,
              concession_percent: pricingBreakdown.concession_percent,
              taxable_subtotal: pricingBreakdown.taxable_subtotal,
              base_amount: taxableSubtotal.toFixed(2),
              gst_percent: gstPercent.toFixed(2),
              gst_amount: gstAmount.toFixed(2),
              admission_fee: admissionFee.toFixed(2),
              total_amount: totalAmount.toFixed(2),
            },
          },
        };
      };

      return runSerializableReservationTx(runReservationTx);
    });
  }

  /**
   * GET /api/bookings/my
   * Lists the logged-in user's slot bookings with structured receipt pricing breakdown.
   */
  static async getMyBookings(user: AuthenticatedUser) {
    const bookingRefundsEnabled = isBookingRefundsEnabled();
    await releaseExpiredBookingHolds();
    if (bookingRefundsEnabled) {
      await RazorpayService.reconcilePendingRefunds({ userId: user.id }).catch(() => {});
    }

    const bookings = await prisma.slotBooking.findMany({
      where: { user_id: user.id },
      include: {
        facility: true,
      },
      orderBy: [{ booking_date: 'desc' }, { start_time: 'desc' }],
    });

    const userCategory = resolveEffectiveUserCategory(user);

    // Fetch linked payments when payment delegate exists (safe for minimal unit test mocks)
    const paymentByBookingId = new Map<string, any>();
    const paymentDelegate = (prisma as any).payment;
    if (paymentDelegate && typeof paymentDelegate.findMany === 'function') {
      const userPayments: any[] = await paymentDelegate.findMany({
        where: {
          user_id: user.id,
          reference_type: PaymentReferenceType.SLOT_BOOKING,
        },
        orderBy: { created_at: 'desc' },
      });
      for (const p of userPayments) {
        const isUnsettledRzpDraft =
          typeof p.receipt_no === 'string' &&
          p.receipt_no.startsWith('RZP-') &&
          (p.status === 'PENDING_RECONCILIATION' ||
            (p.status === 'FAILED' &&
              !(p as any).gatewayRefundId &&
              !(p as any).gatewayPaymentId));
        if (isUnsettledRzpDraft) continue;

        const existing = paymentByBookingId.get(p.reference_id);
        const isCurrentOfficial =
          p.status === 'SETTLED' || p.status === 'REFUNDED';
        const isExistingOfficial =
          existing && (existing.status === 'SETTLED' || existing.status === 'REFUNDED');
        if (!existing || (isCurrentOfficial && !isExistingOfficial)) {
          paymentByBookingId.set(p.reference_id, p);
        }
      }
    }

    const tariffCache = new Map<string, any | null>();
    const lookupTariff = async (
      facilityId: string,
      cat: UserCategory,
      bookingType: BookingType
    ) => {
      const key = `${facilityId}|${cat}|${bookingType}`;
      if (tariffCache.has(key)) return tariffCache.get(key);
      const found = await prisma.tariff.findUnique({
        where: {
          uq_tariff_facility_category_type: {
            facility_id: facilityId,
            user_category: cat,
            booking_type: bookingType,
          },
        },
      });
      tariffCache.set(key, found ?? null);
      return found ?? null;
    };

    const nowMs = Date.now();

    const formatted = await Promise.all(
      bookings.map(async (b) => {
        const slotStartTimestamp = combineDateAndTime(b.booking_date, b.start_time);
        const isFutureEligible =
          slotStartTimestamp.getTime() - nowMs > CANCELLATION_MIN_ADVANCE_MS;
        const isStatusCancelable = bookingRefundsEnabled
          ? b.status === SlotBookingStatus.PENDING_PAYMENT ||
            b.status === SlotBookingStatus.CONFIRMED
          : b.status === SlotBookingStatus.PENDING_PAYMENT;
        const canCancel = bookingRefundsEnabled
          ? isFutureEligible && isStatusCancelable
          : b.status === SlotBookingStatus.PENDING_PAYMENT;

        const bookingType =
          b.court_partition === CourtPartition.FULL
            ? BookingType.FULL_COURT
            : BookingType.HALF_COURT;
        const sMins = timeToMinutes(formatDateToTime(b.start_time));
        const eMins = endTimeToMinutes(formatEndDateToTime(b.end_time, b.start_time), sMins);
        const hours = Math.max(1, (eMins - sMins) / 60);

        const linkedPayment = paymentByBookingId.get(b.id) ?? null;

        // Historical immutability: prefer saved transaction snapshot on Payment or SlotBooking
        // before ever falling back to live Tariff table lookup (legacy/mock rows only).
        let pricingBreakdown =
          extractSavedPricingSnapshot(linkedPayment) ?? extractSavedPricingSnapshot(b);

        if (!pricingBreakdown) {
          const [userTariff, publicTariff] = await Promise.all([
            lookupTariff(b.facility_id, userCategory, bookingType),
            userCategory === UserCategory.GOVT_PERSONNEL
              ? lookupTariff(b.facility_id, UserCategory.PUBLIC, bookingType)
              : Promise.resolve(null),
          ]);

          let gstRate =
            userTariff?.gst_percent !== undefined && userTariff?.gst_percent !== null
              ? Number(userTariff.gst_percent)
              : 18;
          let taxableSubtotal: number;
          let gstAmount: number;
          let finalTotal: number;

          if (linkedPayment) {
            taxableSubtotal = round2(Number(linkedPayment.base_amount));
            gstAmount = round2(Number(linkedPayment.gst_amount));
            finalTotal = round2(Number(linkedPayment.total_amount));
            gstRate =
              taxableSubtotal > 0 ? round2((gstAmount / taxableSubtotal) * 100) : gstRate;
          } else if (userTariff) {
            taxableSubtotal = round2(Number(userTariff.base_price) * hours);
            gstAmount = round2(taxableSubtotal * (gstRate / 100));
            finalTotal = round2(taxableSubtotal + gstAmount);
          } else {
            finalTotal = round2(Number(b.total_amount));
            taxableSubtotal = round2(finalTotal / (1 + gstRate / 100));
            gstAmount = round2(finalTotal - taxableSubtotal);
          }

          const standardPublicBase = publicTariff
            ? round2(Number(publicTariff.base_price) * hours)
            : null;

          pricingBreakdown = buildPricingBreakdown({
            taxableSubtotal,
            standardPublicBase,
            gstRate,
            gstAmount,
            finalTotal,
            userCategory,
          });
        }

        const savedGstMode = extractSavedGstMode(linkedPayment ?? b);
        const savedSecurityDeposit = round2(
          Number((linkedPayment as any)?.security_deposit ?? (b as any).security_deposit ?? 0)
        );
        const savedAdmissionFee = round2(
          Number((linkedPayment as any)?.admission_fee ?? (b as any).admission_fee ?? 0)
        );

        return {
          ...b,
          holdExpiresAt: (b as any).holdExpiresAt ?? null,
          activity_mode: (b as any).activity_mode ?? 'REGULAR',
          booking_date_formatted: formatDateOnly(b.booking_date),
          start_time_formatted: formatDateToTime(b.start_time),
          end_time_formatted: formatEndDateToTime(b.end_time, b.start_time),
          duration_hours: hours,
          can_cancel: canCancel,
          user_category: userCategory,
          gst_mode: savedGstMode,
          security_deposit: savedSecurityDeposit.toFixed(2),
          admission_fee: savedAdmissionFee.toFixed(2),
          pricing_tier_label: (b as any).pricing_tier_label ?? null,
          pricing_breakdown: pricingBreakdown,
          receipt: linkedPayment
            ? {
                receipt_no: linkedPayment.receipt_no,
                payment_mode: linkedPayment.payment_mode,
                gst_mode: extractSavedGstMode(linkedPayment),
                security_deposit: savedSecurityDeposit.toFixed(2),
                admission_fee: savedAdmissionFee.toFixed(2),
                status: linkedPayment.status,
                gatewayProvider: (linkedPayment as any).gatewayProvider ?? null,
                gatewayPaymentId: (linkedPayment as any).gatewayPaymentId ?? null,
                gatewayOrderId: (linkedPayment as any).gatewayOrderId ?? null,
                gatewayRefundId: bookingRefundsEnabled
                  ? (linkedPayment as any).gatewayRefundId ?? null
                  : null,
                refundedAmount:
                  bookingRefundsEnabled &&
                  (linkedPayment as any).refundedAmount !== undefined &&
                  (linkedPayment as any).refundedAmount !== null
                    ? Number((linkedPayment as any).refundedAmount).toFixed(2)
                    : null,
                refundStatus: bookingRefundsEnabled
                  ? normalizePaymentRefundStatus((linkedPayment as any).refundStatus)
                  : null,
                refundedAt: bookingRefundsEnabled
                  ? (linkedPayment as any).refundedAt ?? null
                  : null,
                paid_at: linkedPayment.created_at,
              }
            : null,
        };
      })
    );

    return { bookings: formatted };
  }

  /**
   * POST /api/bookings/:id/cancel
   * Cancels an eligible future booking (> 4 hours prior to slot start) and logs cancellation details.
   */
  static async cancelBooking(
    bookingId: string,
    user: AuthenticatedUser,
    input: CancelBookingInput,
    ipAddress: string
  ) {
    const booking = await prisma.slotBooking.findUnique({
      where: { id: bookingId },
      include: {
        facility: true,
      },
    });

    if (!booking) {
      throw new AppError(`Booking '${bookingId}' not found.`, 404, 'BOOKING_NOT_FOUND');
    }

    if (booking.user_id !== user.id && user.role !== UserRole.STAFF_ADMIN) {
      throw new AppError(
        'You are not authorized to cancel a booking belonging to another user.',
        403,
        'FORBIDDEN_BOOKING_ACCESS'
      );
    }

    const bookingRefundsEnabled = isBookingRefundsEnabled();

    if (
      booking.status === SlotBookingStatus.CANCELLED ||
      booking.status === SlotBookingStatus.REFUNDED
    ) {
      throw new AppError(
        `Booking '${booking.booking_code}' is already in '${booking.status}' status.`,
        400,
        'BOOKING_ALREADY_CANCELLED'
      );
    }

    if (!bookingRefundsEnabled && booking.status === SlotBookingStatus.CONFIRMED) {
      throw new AppError(
        'Confirmed bookings are final and non-refundable.',
        400,
        'CONFIRMED_BOOKING_NON_REFUNDABLE'
      );
    }

    const slotStartTimestamp = combineDateAndTime(booking.booking_date, booking.start_time);
    const msUntilStart = slotStartTimestamp.getTime() - Date.now();

    if (bookingRefundsEnabled && msUntilStart <= CANCELLATION_MIN_ADVANCE_MS) {
      throw new AppError(
        'Bookings can only be cancelled more than 4 hours prior to the scheduled slot start time.',
        400,
        'CANCELLATION_WINDOW_EXPIRED'
      );
    }

    const previousStatus = booking.status;

    const cancelledBooking = await prisma.slotBooking.update({
      where: { id: booking.id },
      data: {
        status: SlotBookingStatus.CANCELLED,
        holdExpiresAt: null,
      } as any,
      include: {
        facility: true,
      },
    });

    const cancellationReason =
      input.reason ??
      (bookingRefundsEnabled
        ? 'Cancelled by user more than 4 hours before slot start.'
        : 'Pending payment hold released by user.');

    let refundSummary: Awaited<
      ReturnType<typeof RazorpayService.processPolicyRefundForCancelledBooking>
    > = null;
    if (bookingRefundsEnabled) {
      refundSummary = await RazorpayService.processPolicyRefundForCancelledBooking({
        booking: cancelledBooking,
        msUntilStart,
        actor: user,
        ipAddress,
      });
    } else {
      await RazorpayService.failUnpaidOrderDraftsForCancelledBooking(cancelledBooking.id);
    }

    await recordAuditLog({
      officerId: user.id,
      actionCategory: 'BOOKING_CANCELLATION',
      actionDescription: `Booking '${booking.booking_code}' (${previousStatus} -> CANCELLED) cancelled by '${user.username}'. Reason: ${cancellationReason}`,
      targetRefId: booking.booking_code,
      details: {
        booking_id: booking.id,
        booking_code: booking.booking_code,
        facility_id: booking.facility_id,
        booking_date: formatDateOnly(booking.booking_date),
        start_time: formatDateToTime(booking.start_time),
        end_time: formatEndDateToTime(booking.end_time, booking.start_time),
        court_partition: booking.court_partition,
        previous_status: previousStatus,
        new_status: SlotBookingStatus.CANCELLED,
        reason: cancellationReason,
        ...(refundSummary ? { refund: refundSummary } : {}),
      },
      ipAddress,
    });

    return {
      booking: {
        ...cancelledBooking,
        booking_date_formatted: formatDateOnly(cancelledBooking.booking_date),
        start_time_formatted: formatDateToTime(cancelledBooking.start_time),
        end_time_formatted: formatEndDateToTime(
          cancelledBooking.end_time,
          cancelledBooking.start_time
        ),
        cancellation_reason: cancellationReason,
        cancelled_at: new Date().toISOString(),
      },
      ...(refundSummary ? { refund: refundSummary } : {}),
    };
  }
}
