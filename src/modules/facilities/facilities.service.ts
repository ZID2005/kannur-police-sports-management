import {
  CourtPartition,
  FacilityCode,
  GovtVerificationStatus,
  SlotBookingStatus,
  UserCategory,
  UserRole,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../utils/AppError';
import {
  resolveEffectiveUserCategory,
  type UserVerificationContext,
} from '../../utils/userAccess';
import {
  computeGstAmounts,
  extractFacilityBaseTariffRates,
  normalizeBookingLockMode,
  normalizeGstMode,
  resolveEffectiveSlotPricing,
} from '../../utils/pricingSnapshot';
import {
  doTimeRangesOverlap,
  endTimeToMinutes,
  formatDateOnly,
  formatDateToTime,
  formatEndDateToTime,
  getCurrentIstDateAndMinutes,
  getIstDayOfWeek,
  getTodayIstDateStr,
  isIstWeekend,
  isSlotWindowPastIst,
  minutesToTime,
  parseDateOnly,
  parseTimeToDate,
  timeToMinutes,
} from '../../utils/time';
import {
  isBookingHoldActive,
  releaseExpiredBookingHolds,
} from '../bookings/bookingHolds';

export type AvailabilityDayStatus = 'OPEN' | 'FILLING_FAST' | 'FULL' | 'UNAVAILABLE';

/**
 * Returns the set of partitions that conflict with a given target partition.
 * - FULL conflicts with FULL, HALF_A, and HALF_B.
 * - HALF_A conflicts with FULL and HALF_A (leaves HALF_B independent).
 * - HALF_B conflicts with FULL and HALF_B (leaves HALF_A independent).
 */
export function getConflictingPartitions(partition: CourtPartition): CourtPartition[] {
  switch (partition) {
    case CourtPartition.FULL:
      return [CourtPartition.FULL, CourtPartition.HALF_A, CourtPartition.HALF_B];
    case CourtPartition.HALF_A:
      return [CourtPartition.FULL, CourtPartition.HALF_A];
    case CourtPartition.HALF_B:
      return [CourtPartition.FULL, CourtPartition.HALF_B];
  }
}

const OFFICIAL_BADMINTON_90M_WINDOWS: ReadonlyArray<{
  start_time: string;
  end_time: string;
  max_capacity: number;
  restrictedToRole: UserRole | null;
  minBatchMembers: number;
  pricing_tier_label: string;
  rate: string;
}> = [
  {
    start_time: '05:00',
    end_time: '06:30',
    max_capacity: 10,
    restrictedToRole: null,
    minBatchMembers: 8,
    pricing_tier_label: 'Regular Monthly Batch',
    rate: '1000.00',
  },
  {
    start_time: '06:30',
    end_time: '08:00',
    max_capacity: 10,
    restrictedToRole: null,
    minBatchMembers: 8,
    pricing_tier_label: 'Regular Monthly Batch',
    rate: '1000.00',
  },
  {
    start_time: '08:00',
    end_time: '09:30',
    max_capacity: 10,
    restrictedToRole: null,
    minBatchMembers: 8,
    pricing_tier_label: 'Regular Monthly Batch',
    rate: '1000.00',
  },
  {
    start_time: '09:30',
    end_time: '11:00',
    max_capacity: 10,
    restrictedToRole: null,
    minBatchMembers: 8,
    pricing_tier_label: 'Regular Monthly Batch',
    rate: '1000.00',
  },
  {
    start_time: '17:30',
    end_time: '19:00',
    max_capacity: 10,
    restrictedToRole: UserRole.GOVT_PERSONNEL,
    minBatchMembers: 8,
    pricing_tier_label: 'Govt Employees Reserved',
    rate: '600.00',
  },
  {
    start_time: '19:00',
    end_time: '20:30',
    max_capacity: 10,
    restrictedToRole: null,
    minBatchMembers: 8,
    pricing_tier_label: 'Regular Monthly Batch',
    rate: '1000.00',
  },
  {
    start_time: '20:30',
    end_time: '22:00',
    max_capacity: 10,
    restrictedToRole: null,
    minBatchMembers: 8,
    pricing_tier_label: 'Regular Monthly Batch',
    rate: '1000.00',
  },
];

export class FacilitiesService {
  /**
   * Lists all 4 facilities with operating hours, daily user hour caps,
   * partition rules, and active tariffs for the user's category.
   */
  static async listFacilities(
    userOrRole?: UserRole | UserVerificationContext | null,
    govtVerificationStatus?: GovtVerificationStatus | null
  ) {
    const userCategory =
      userOrRole && typeof userOrRole === 'object'
        ? resolveEffectiveUserCategory(userOrRole)
        : typeof userOrRole === 'string'
          ? resolveEffectiveUserCategory({
              role: userOrRole,
              govtVerificationStatus: govtVerificationStatus ?? null,
            })
          : UserCategory.PUBLIC;

    const facilities = await prisma.facility.findMany({
      include: {
        tariffs: {
          where: { is_active: true },
        },
      },
      orderBy: { code: 'asc' },
    });

    const weeklyBlockDelegate = (prisma as any).facilityWeeklyBlock;
    const weeklyBlocksByFacility = new Map<string, any[]>();
    if (weeklyBlockDelegate && typeof weeklyBlockDelegate.findMany === 'function') {
      const allWeeklyBlocks: any[] = await weeklyBlockDelegate.findMany({
        where: { is_active: true },
      });
      for (const wb of allWeeklyBlocks) {
        const list = weeklyBlocksByFacility.get(wb.facility_id);
        if (list) list.push(wb);
        else weeklyBlocksByFacility.set(wb.facility_id, [wb]);
      }
    }

    return facilities.map((facility) => {
      const gstMode = normalizeGstMode((facility as any).gst_mode);
      const bookingLockMode = normalizeBookingLockMode(
        (facility as any).booking_lock_mode,
        facility.code
      );
      const slotCapacity =
        (facility as any).slot_capacity ?? (facility as any).max_capacity_per_slot ?? 1;

      const publicTariffByType = new Map<string, number>();
      for (const t of facility.tariffs) {
        if (t.user_category === UserCategory.PUBLIC) {
          publicTariffByType.set(t.booking_type, Number(t.base_price));
        }
      }

      const categoryTariffs = facility.tariffs
        .filter((t) => t.user_category === userCategory)
        .map((t) => {
          const basePrice = Math.round(Number(t.base_price) * 100) / 100;
          const standardBasePrice =
            userCategory === UserCategory.GOVT_PERSONNEL &&
              publicTariffByType.has(t.booking_type) &&
              (publicTariffByType.get(t.booking_type) ?? 0) > basePrice
              ? Math.round((publicTariffByType.get(t.booking_type) ?? basePrice) * 100) / 100
              : basePrice;
          const concessionDiscount = Math.max(
            0,
            Math.round((standardBasePrice - basePrice) * 100) / 100
          );
          const concessionPercent =
            standardBasePrice > 0 && concessionDiscount > 0
              ? Math.round((concessionDiscount / standardBasePrice) * 1000) / 10
              : 0;
          const gstPercent = Number(t.gst_percent);
          const { taxableSubtotal, gstAmount, totalPaid: totalPrice } = computeGstAmounts(
            basePrice,
            gstPercent,
            gstMode
          );

          return {
            id: t.id,
            user_category: t.user_category,
            booking_type: t.booking_type,
            base_price: basePrice.toFixed(2),
            standard_base_price: standardBasePrice.toFixed(2),
            concession_discount: concessionDiscount.toFixed(2),
            concession_percent: concessionPercent,
            taxable_subtotal: taxableSubtotal.toFixed(2),
            gst_percent: gstPercent.toFixed(2),
            gst_mode: gstMode,
            gst_amount: gstAmount.toFixed(2),
            total_price: totalPrice.toFixed(2),
            is_active: t.is_active,
          };
        });

      const supportedPartitions = facility.is_partitionable
        ? [CourtPartition.FULL, CourtPartition.HALF_A, CourtPartition.HALF_B]
        : [CourtPartition.FULL];

      const activeWeeklyBlocks = (weeklyBlocksByFacility.get(facility.id) ?? []).map((wb) => ({
        id: wb.id,
        day_of_week: wb.day_of_week,
        start_time: formatDateToTime(wb.start_time),
        end_time: formatEndDateToTime(wb.end_time, wb.start_time),
        public_label: wb.public_label,
        is_active: wb.is_active,
      }));

      return {
        id: facility.id,
        code: facility.code,
        name: facility.name,
        category: (facility as any).category ?? null,
        court_count: (facility as any).court_count ?? null,
        court_unit_label: (facility as any).court_unit_label ?? null,
        operational_status: (facility as any).operational_status ?? 'ACTIVE',
        max_capacity_per_slot: (facility as any).max_capacity_per_slot ?? slotCapacity,
        slot_capacity: slotCapacity,
        gst_mode: gstMode,
        booking_lock_mode: bookingLockMode,
        weekly_blocks: activeWeeklyBlocks,
        description: (facility as any).description ?? null,
        operating_start: formatDateToTime(facility.operating_start),
        operating_end: formatEndDateToTime(facility.operating_end, facility.operating_start),
        slot_duration_mins: facility.slot_duration_mins,
        daily_user_hour_cap: facility.daily_user_hour_cap,
        monthly_member_cap: facility.monthly_member_cap,
        is_partitionable: facility.is_partitionable,
        booking_mode:
          (facility as any).booking_mode ??
          (facility.code === FacilityCode.SYNTHETIC_TRACK
            ? 'MONTHLY_MEMBERSHIP_ONLY'
            : 'HOURLY_SLOTS'),
        partition_rules: {
          is_partitionable: facility.is_partitionable,
          supported_partitions: supportedPartitions,
          rule_summary: facility.is_partitionable
            ? 'FULL occupies FULL, HALF_A, and HALF_B. HALF_A occupies FULL and HALF_A while leaving HALF_B available (and vice versa for HALF_B).'
            : 'Only FULL court booking is supported for this facility.',
        },
        user_category: userCategory,
        tariffs: categoryTariffs,
      };
    });
  }

  /**
   * Member/public slot availability endpoint for a facility on `dateStr`.
   * - Syncs live facility operational status (`ACTIVE`, `MAINTENANCE`, `CLOSED`) and
   *   managed Admin slot controls (`BLOCKED_MAINTENANCE`, `RESERVED_DEPARTMENT`).
   * - Preserves strict confidential masking for uncategorized authority blocks created
   *   via legacy `/api/admin/slots/block` (returns ONLY `ALREADY_BOOKED` with zero internal_reason leak).
   */
  static async getPublicFacilitySlots(
    facilityCode: string,
    dateStr: string,
    _userRole?: UserRole,
    userId?: string
  ) {
    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);
    const targetDate = parseDateOnly(dateStr);

    const facility = await prisma.facility.findUnique({
      where: { code: facilityCode as FacilityCode },
      include: {
        tariffs: {
          where: { is_active: true },
        },
      },
    });

    if (!facility) {
      throw new AppError(
        `Facility '${facilityCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const baseRates = extractFacilityBaseTariffRates(
      facility as any,
      (facility as any).tariffs ?? []
    );
    const gstMode = baseRates.gst_mode;
    const bookingLockMode = normalizeBookingLockMode(
      (facility as any).booking_lock_mode,
      facility.code
    );
    const facilitySlotCapacity =
      (facility as any).slot_capacity ?? (facility as any).max_capacity_per_slot ?? 1;
    const dayOfWeek = getIstDayOfWeek(dateStr);
    const isWeekend = isIstWeekend(dateStr);

    const weeklyBlockDelegate = (prisma as any).facilityWeeklyBlock;

    const [rawActiveBookings, activeBlocks, weeklyBlocksForDay, userRecord] = await Promise.all([
      prisma.slotBooking.findMany({
        where: {
          facility_id: facility.id,
          booking_date: targetDate,
          status: {
            in: [SlotBookingStatus.PENDING_PAYMENT, SlotBookingStatus.CONFIRMED],
          },
        },
        select: {
          start_time: true,
          end_time: true,
          court_partition: true,
          activity_mode: true,
          status: true,
          holdExpiresAt: true,
        } as any,
      }),
      prisma.authorityBlock.findMany({
        where: {
          facility_id: facility.id,
          block_date: targetDate,
          is_active: true,
        },
      }),
      weeklyBlockDelegate && typeof weeklyBlockDelegate.findMany === 'function'
        ? (weeklyBlockDelegate.findMany({
          where: {
            facility_id: facility.id,
            day_of_week: dayOfWeek,
            is_active: true,
          },
        }) as Promise<any[]>)
        : Promise.resolve([] as any[]),
      userId && facility.code === FacilityCode.BADMINTON_COURT
        ? prisma.user
          .findUnique({
            where: { id: userId },
            select: { id: true, badminton_admission_paid: true } as any,
          })
          .catch(() => null)
        : Promise.resolve(null),
    ]);

    // Shared non-blocking Track Check-Ins NEVER block or occupy any Football Ground slot
    const activeBookings = (rawActiveBookings as any[]).filter(
      (b) => (b as any).activity_mode !== 'TRACK_CHECKIN' && isBookingHoldActive(b, now)
    );
    const athleticMeetScheduled = activeBookings.some(
      (b) => (b as any).activity_mode === 'ATHLETIC_MEET'
    );
    const athleticMeetAdvisory = athleticMeetScheduled
      ? 'Athletic Meet Scheduled (09:00–18:00) — Individual track access may have variations'
      : null;
    const tournamentBookings = activeBookings.filter(
      (b) => (b as any).activity_mode === 'TOURNAMENT_HIRE'
    );

    const startMins = timeToMinutes(formatDateToTime(facility.operating_start));
    const endMins = endTimeToMinutes(
      formatEndDateToTime(facility.operating_end, facility.operating_start),
      startMins
    );
    const stepMins = facility.slot_duration_mins || 60;
    const facilityOperationalStatus: 'ACTIVE' | 'MAINTENANCE' | 'CLOSED' =
      (facility as any).operational_status === 'MAINTENANCE' ||
        (facility as any).operational_status === 'CLOSED'
        ? (facility as any).operational_status
        : 'ACTIVE';
    const isFacilityClosedOrMaintenance = facilityOperationalStatus !== 'ACTIVE';

    const applicablePartitions = facility.is_partitionable
      ? [CourtPartition.FULL, CourtPartition.HALF_A, CourtPartition.HALF_B]
      : [CourtPartition.FULL];

    const slotDelegate = (prisma as any).facilitySlot;
    let slotWindows: Array<{
      id: string | null;
      start_time: string;
      end_time: string;
      max_capacity: number;
      restrictedToRole: UserRole | null;
      minBatchMembers: number | null;
      baseStatus: 'OPEN' | 'BLOCKED_MAINTENANCE' | 'RESERVED_DEPARTMENT';
      blockReason: string | null;
      pricing_tier_label: string | null;
      public_rate_override: string | number | null;
      govt_rate_override: string | number | null;
      half_court_public_override: string | number | null;
      half_court_govt_override: string | number | null;
      weekend_public_rate_override: string | number | null;
      weekend_govt_rate_override: string | number | null;
      weekend_half_court_public_override: string | number | null;
      weekend_half_court_govt_override: string | number | null;
    }> = [];

    let usedManagedSlots = false;
    if (slotDelegate && typeof slotDelegate.findMany === 'function') {
      usedManagedSlots = true;
      const managedSlots: any[] = await slotDelegate.findMany({
        where: { facility_id: facility.id },
        orderBy: { start_time: 'asc' },
      });
      slotWindows = managedSlots
        .filter((s) => s.slot_date === null || s.slot_date === dateStr)
        .map((s) => ({
          id: s.id ?? null,
          start_time: formatDateToTime(s.start_time),
          end_time: formatEndDateToTime(s.end_time, s.start_time),
          max_capacity: Number(s.max_capacity ?? facilitySlotCapacity) || 1,
          restrictedToRole: (s.restricted_to_role as UserRole | null) ?? null,
          minBatchMembers:
            s.min_batch_members !== undefined && s.min_batch_members !== null
              ? Number(s.min_batch_members)
              : null,
          baseStatus:
            s.status === 'BLOCKED_MAINTENANCE' || s.status === 'RESERVED_DEPARTMENT'
              ? s.status
              : 'OPEN',
          blockReason: s.block_reason ?? null,
          pricing_tier_label: s.pricing_tier_label ?? null,
          public_rate_override: s.public_rate_override ?? null,
          govt_rate_override: s.govt_rate_override ?? null,
          half_court_public_override: s.half_court_public_override ?? null,
          half_court_govt_override: s.half_court_govt_override ?? null,
          weekend_public_rate_override: s.weekend_public_rate_override ?? null,
          weekend_govt_rate_override: s.weekend_govt_rate_override ?? null,
          weekend_half_court_public_override: s.weekend_half_court_public_override ?? null,
          weekend_half_court_govt_override: s.weekend_half_court_govt_override ?? null,
        }));
    }

    if (slotWindows.length === 0 && facility.code === FacilityCode.BADMINTON_COURT && stepMins === 90) {
      slotWindows = OFFICIAL_BADMINTON_90M_WINDOWS.map((w) => ({
        id: null,
        start_time: w.start_time,
        end_time: w.end_time,
        max_capacity: w.max_capacity,
        restrictedToRole: w.restrictedToRole,
        minBatchMembers: w.minBatchMembers,
        baseStatus: 'OPEN' as const,
        blockReason: null,
        pricing_tier_label: w.pricing_tier_label,
        public_rate_override: w.rate,
        govt_rate_override: w.rate,
        half_court_public_override: null,
        half_court_govt_override: null,
        weekend_public_rate_override: null,
        weekend_govt_rate_override: null,
        weekend_half_court_public_override: null,
        weekend_half_court_govt_override: null,
      }));
    } else if (!usedManagedSlots) {
      for (let current = startMins; current + stepMins <= endMins; current += stepMins) {
        slotWindows.push({
          id: null,
          start_time: minutesToTime(current),
          end_time: minutesToTime(current + stepMins),
          max_capacity: facilitySlotCapacity,
          restrictedToRole: null,
          minBatchMembers: null,
          baseStatus: 'OPEN',
          blockReason: null,
          pricing_tier_label: null,
          public_rate_override: null,
          govt_rate_override: null,
          half_court_public_override: null,
          half_court_govt_override: null,
          weekend_public_rate_override: null,
          weekend_govt_rate_override: null,
          weekend_half_court_public_override: null,
          weekend_half_court_govt_override: null,
        });
      }
    }

    type PartitionOperationalStatus =
      | 'OPEN'
      | 'BOOKED'
      | 'HELD'
      | 'PAST'
      | 'BLOCKED_MAINTENANCE'
      | 'RESERVED_DEPARTMENT'
      | 'FACILITY_MAINTENANCE'
      | 'FACILITY_CLOSED';

    const labelForOperationalStatus = (st: PartitionOperationalStatus): string | null => {
      switch (st) {
        case 'PAST':
          return 'Passed';
        case 'BLOCKED_MAINTENANCE':
          return 'Blocked for Maintenance';
        case 'RESERVED_DEPARTMENT':
          return 'Reserved for Department';
        case 'FACILITY_MAINTENANCE':
          return 'Venue Under Maintenance';
        case 'FACILITY_CLOSED':
          return 'Venue Closed';
        default:
          return null;
      }
    };

    const { todayIst, nowIstMinutes } = getCurrentIstDateAndMinutes();
    const isPastDate = dateStr < todayIst;
    const cutoffMode =
      facility.code === FacilityCode.SYNTHETIC_TRACK ? ('END_TIME' as const) : ('START_TIME' as const);

    const slots = [];

    for (const win of slotWindows) {
      const slotStartStr = win.start_time;
      const slotEndStr = win.end_time;
      const slotStartDate = parseTimeToDate(slotStartStr);
      const slotEndDate = parseTimeToDate(slotEndStr);
      const effectiveSlotCapacity = Math.max(1, win.max_capacity || facilitySlotCapacity);
      const isPastSlot = isSlotWindowPastIst({
        dateStr,
        startTimeStr: slotStartStr,
        endTimeStr: slotEndStr,
        mode: cutoffMode,
      }).isPast;

      const matchingWeeklyBlock = weeklyBlocksForDay.find((wb) =>
        doTimeRangesOverlap(slotStartDate, slotEndDate, wb.start_time, wb.end_time)
      );

      const partitionsMap: Record<
        string,
        {
          partition: CourtPartition;
          status: 'AVAILABLE' | 'ALREADY_BOOKED' | 'PAST';
          is_past: boolean;
          operational_status: PartitionOperationalStatus;
          operational_label: string | null;
          operational_reason: string | null;
        }
      > = {};

      for (const partition of applicablePartitions) {
        if (isPastSlot) {
          partitionsMap[partition] = {
            partition,
            status: 'PAST',
            is_past: true,
            operational_status: 'PAST',
            operational_label: 'Passed',
            operational_reason: null,
          };
          continue;
        }

        const conflictingSet = getConflictingPartitions(partition);

        const overlappingBookings = activeBookings.filter(
          (b) =>
            conflictingSet.includes(b.court_partition) &&
            doTimeRangesOverlap(slotStartDate, slotEndDate, b.start_time, b.end_time)
        );

        const overlappingExclusiveBooking = overlappingBookings.some(
          (b) =>
            (b as any).activity_mode === 'TOURNAMENT_HIRE' ||
            (b as any).activity_mode === 'ATHLETIC_MEET'
        );

        const confirmedCount = overlappingBookings.filter(
          (b) => b.status === SlotBookingStatus.CONFIRMED
        ).length;

        const hasBookingConflict =
          overlappingExclusiveBooking ||
          (bookingLockMode === 'SHARED_CAPACITY' && !facility.is_partitionable
            ? overlappingBookings.length >= effectiveSlotCapacity
            : overlappingBookings.length > 0);

        const hasConfirmedConflict =
          overlappingBookings.some(
            (b) =>
              b.status === SlotBookingStatus.CONFIRMED &&
              ((b as any).activity_mode === 'TOURNAMENT_HIRE' ||
                (b as any).activity_mode === 'ATHLETIC_MEET')
          ) ||
          (bookingLockMode === 'SHARED_CAPACITY' && !facility.is_partitionable
            ? confirmedCount >= effectiveSlotCapacity
            : confirmedCount > 0);

        const matchingBlock = activeBlocks.find(
          (blk) =>
            conflictingSet.includes(blk.court_partition) &&
            doTimeRangesOverlap(slotStartDate, slotEndDate, blk.start_time, blk.end_time)
        );

        const managedBlockType =
          matchingBlock &&
            ((matchingBlock as any).block_type === 'BLOCKED_MAINTENANCE' ||
              (matchingBlock as any).block_type === 'RESERVED_DEPARTMENT')
            ? ((matchingBlock as any).block_type as 'BLOCKED_MAINTENANCE' | 'RESERVED_DEPARTMENT')
            : null;

        let operationalStatus: PartitionOperationalStatus = 'OPEN';
        let operationalLabel: string | null = null;
        let operationalReason: string | null = null;

        if (isFacilityClosedOrMaintenance) {
          operationalStatus =
            facilityOperationalStatus === 'MAINTENANCE'
              ? 'FACILITY_MAINTENANCE'
              : 'FACILITY_CLOSED';
          operationalLabel = labelForOperationalStatus(operationalStatus);
        } else if (matchingWeeklyBlock) {
          operationalStatus = 'RESERVED_DEPARTMENT';
          operationalLabel = 'Weekly Department Block';
          operationalReason = matchingWeeklyBlock.public_label;
        } else if (managedBlockType) {
          operationalStatus = managedBlockType;
          operationalLabel = labelForOperationalStatus(managedBlockType);
          operationalReason =
            typeof (matchingBlock as any).internal_reason === 'string' &&
              (matchingBlock as any).internal_reason.trim().length > 0
              ? (matchingBlock as any).internal_reason.trim()
              : labelForOperationalStatus(managedBlockType);
        } else if (
          win.baseStatus === 'BLOCKED_MAINTENANCE' ||
          win.baseStatus === 'RESERVED_DEPARTMENT'
        ) {
          operationalStatus = win.baseStatus;
          operationalLabel = labelForOperationalStatus(win.baseStatus);
          operationalReason = win.blockReason || labelForOperationalStatus(win.baseStatus);
        } else if (hasBookingConflict || Boolean(matchingBlock)) {
          if (Boolean(matchingBlock) || hasConfirmedConflict) {
            // Legacy uncategorized authority blocks remain strictly masked as BOOKED / ALREADY_BOOKED
            operationalStatus = 'BOOKED';
            operationalLabel = null;
          } else {
            operationalStatus = 'HELD';
            operationalLabel = 'Payment in Progress (Held)';
          }
        }

        const isUnavailable = operationalStatus !== 'OPEN';

        partitionsMap[partition] = {
          partition,
          status: isUnavailable ? 'ALREADY_BOOKED' : 'AVAILABLE',
          is_past: false,
          operational_status: operationalStatus,
          operational_label: operationalLabel,
          operational_reason: operationalReason,
        };
      }

      const allPartitionsUnavailable = applicablePartitions.every(
        (p) => partitionsMap[p].status !== 'AVAILABLE'
      );

      const fullPartitionEntry =
        partitionsMap[CourtPartition.FULL] ?? partitionsMap[applicablePartitions[0]];
      let slotOperationalStatus: PartitionOperationalStatus = 'OPEN';
      let slotOperationalLabel: string | null = null;
      let slotOperationalReason: string | null = null;

      if (isPastSlot) {
        slotOperationalStatus = 'PAST';
        slotOperationalLabel = 'Passed';
        slotOperationalReason = null;
      } else if (allPartitionsUnavailable) {
        slotOperationalStatus = fullPartitionEntry.operational_status;
        slotOperationalLabel = fullPartitionEntry.operational_label;
        slotOperationalReason = fullPartitionEntry.operational_reason;
      }

      const fullBookedCount = activeBookings.filter((b) =>
        doTimeRangesOverlap(slotStartDate, slotEndDate, b.start_time, b.end_time)
      ).length;
      const remainingCapacity =
        isPastSlot || allPartitionsUnavailable
          ? 0
          : bookingLockMode === 'SHARED_CAPACITY' && !facility.is_partitionable
            ? Math.max(0, effectiveSlotCapacity - fullBookedCount)
            : 1;

      const resolvedPricing = resolveEffectiveSlotPricing(win, baseRates, { dateStr });
      const slotStatus = isPastSlot
        ? ('PAST' as const)
        : allPartitionsUnavailable
          ? ('ALREADY_BOOKED' as const)
          : ('AVAILABLE' as const);

      slots.push({
        ...(win.id ? { id: win.id } : {}),
        start_time: slotStartStr,
        end_time: slotEndStr,
        status: slotStatus,
        is_past: isPastSlot,
        is_available: !isPastSlot && !allPartitionsUnavailable,
        operational_status: slotOperationalStatus,
        operational_label: slotOperationalLabel,
        operational_reason: slotOperationalReason,
        is_weekly_block: Boolean(matchingWeeklyBlock),
        weekly_block_label: matchingWeeklyBlock?.public_label ?? null,
        booking_lock_mode: bookingLockMode,
        max_capacity: effectiveSlotCapacity,
        booked_count: fullBookedCount,
        enrolled_count: fullBookedCount,
        remaining_capacity: remainingCapacity,
        restricted_to_role: win.restrictedToRole,
        min_batch_members: win.minBatchMembers,
        gst_mode: gstMode,
        day_type: resolvedPricing.day_type,
        has_weekend_override: resolvedPricing.has_weekend_override,
        is_weekend_rate_applied: resolvedPricing.is_weekend_rate_applied,
        pricing_tier_label: resolvedPricing.pricing_tier_label,
        is_custom_slot_price: resolvedPricing.is_custom_slot_price,
        effective_public_rate: resolvedPricing.effective_public_rate,
        effective_govt_rate: resolvedPricing.effective_govt_rate,
        is_govt_rate_auto_derived: resolvedPricing.is_govt_rate_auto_derived,
        effective_gst_percent: resolvedPricing.effective_gst_percent,
        effective_govt_gst_percent: resolvedPricing.effective_govt_gst_percent,
        effective_half_court_public_rate: resolvedPricing.effective_half_court_public_rate,
        effective_half_court_govt_rate: resolvedPricing.effective_half_court_govt_rate,
        is_half_court_govt_auto_derived: resolvedPricing.is_half_court_govt_auto_derived,
        effective_half_court_gst_percent: resolvedPricing.effective_half_court_gst_percent,
        effective_half_court_govt_gst_percent:
          resolvedPricing.effective_half_court_govt_gst_percent,
        partitions: partitionsMap,
      });
    }

    return {
      facility: {
        id: facility.id,
        code: facility.code,
        name: facility.name,
        category: (facility as any).category ?? null,
        court_count: (facility as any).court_count ?? null,
        operational_status: facilityOperationalStatus,
        gst_mode: gstMode,
        booking_lock_mode: bookingLockMode,
        slot_capacity: facilitySlotCapacity,
        booking_mode:
          (facility as any).booking_mode ??
          (facility.code === FacilityCode.SYNTHETIC_TRACK
            ? 'MONTHLY_MEMBERSHIP_ONLY'
            : 'HOURLY_SLOTS'),
        description: (facility as any).description ?? null,
        is_partitionable: facility.is_partitionable,
        operating_start: formatDateToTime(facility.operating_start),
        operating_end: formatEndDateToTime(facility.operating_end, facility.operating_start),
        slot_duration_mins: facility.slot_duration_mins,
        daily_user_hour_cap: facility.daily_user_hour_cap,
      },
      date: dateStr,
      day_of_week: dayOfWeek,
      is_weekend: isWeekend,
      is_past_date: isPastDate,
      server_ist_date: todayIst,
      server_ist_minutes: nowIstMinutes,
      athletic_meet_scheduled: athleticMeetScheduled,
      athletic_meet_advisory: athleticMeetAdvisory,
      ...(facility.code === FacilityCode.BADMINTON_COURT
        ? {
          user_badminton_admission_paid: Boolean((userRecord as any)?.badminton_admission_paid),
          tournament_bookings_count: tournamentBookings.length,
          tournament_booked_windows: tournamentBookings.map((b) => ({
            start_time: formatDateToTime(b.start_time),
            end_time: formatEndDateToTime(b.end_time, b.start_time),
          })),
        }
        : {}),
      slots,
    };
  }

  /**
   * GET /api/facilities/:code/availability-summary?start_date=YYYY-MM-DD&days=7
   * Lightweight multi-day summary returning per-day open_slots, total_slots, and
   * status (`OPEN` | `FILLING_FAST` | `FULL` | `UNAVAILABLE`) for up to 14 days.
   * Preserves confidentiality of legacy uncategorized authority blocks (never leaks internal_reason).
   */
  static async getFacilityAvailabilitySummary(
    facilityCode: string,
    startDateStr?: string,
    days = 7
  ) {
    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);
    const clampedDays = Math.min(14, Math.max(1, Math.trunc(days)));
    const resolvedStartStr = startDateStr ?? getTodayIstDateStr();
    const startDate = parseDateOnly(resolvedStartStr);

    const facility = await prisma.facility.findUnique({
      where: { code: facilityCode as FacilityCode },
    });

    if (!facility) {
      throw new AppError(
        `Facility '${facilityCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const dateList: string[] = [];
    for (let offset = 0; offset < clampedDays; offset += 1) {
      const dt = new Date(startDate);
      dt.setUTCDate(startDate.getUTCDate() + offset);
      dateList.push(formatDateOnly(dt));
    }
    const endDate = parseDateOnly(dateList[dateList.length - 1]);

    const facilityOperationalStatus: 'ACTIVE' | 'MAINTENANCE' | 'CLOSED' =
      (facility as any).operational_status === 'MAINTENANCE' ||
        (facility as any).operational_status === 'CLOSED'
        ? (facility as any).operational_status
        : 'ACTIVE';
    const isFacilityClosedOrMaintenance = facilityOperationalStatus !== 'ACTIVE';

    const applicablePartitions = facility.is_partitionable
      ? [CourtPartition.FULL, CourtPartition.HALF_A, CourtPartition.HALF_B]
      : [CourtPartition.FULL];

    const bookingLockMode = normalizeBookingLockMode(
      (facility as any).booking_lock_mode,
      facility.code
    );
    const facilitySlotCapacity =
      (facility as any).slot_capacity ?? (facility as any).max_capacity_per_slot ?? 1;

    const slotDelegate = (prisma as any).facilitySlot;
    const weeklyBlockDelegate = (prisma as any).facilityWeeklyBlock;

    const [activeBookings, activeBlocks, allManagedSlots, activeWeeklyBlocks] = await Promise.all([
      prisma.slotBooking.findMany({
        where: {
          facility_id: facility.id,
          booking_date: {
            gte: startDate,
            lte: endDate,
          },
          status: {
            in: [SlotBookingStatus.PENDING_PAYMENT, SlotBookingStatus.CONFIRMED],
          },
        },
        select: {
          booking_date: true,
          start_time: true,
          end_time: true,
          court_partition: true,
          activity_mode: true,
          status: true,
          holdExpiresAt: true,
        } as any,
      }),
      prisma.authorityBlock.findMany({
        where: {
          facility_id: facility.id,
          block_date: {
            gte: startDate,
            lte: endDate,
          },
          is_active: true,
        },
        select: {
          block_date: true,
          start_time: true,
          end_time: true,
          court_partition: true,
        },
      }),
      slotDelegate && typeof slotDelegate.findMany === 'function'
        ? (slotDelegate.findMany({
          where: { facility_id: facility.id },
          orderBy: { start_time: 'asc' },
        }) as Promise<any[]>)
        : Promise.resolve(null),
      weeklyBlockDelegate && typeof weeklyBlockDelegate.findMany === 'function'
        ? (weeklyBlockDelegate.findMany({
          where: { facility_id: facility.id, is_active: true },
        }) as Promise<any[]>)
        : Promise.resolve([] as any[]),
    ]);

    const bookingsByDate = new Map<string, any[]>();
    for (const b of activeBookings as any[]) {
      if ((b as any).activity_mode === 'TRACK_CHECKIN' || !isBookingHoldActive(b, now)) continue;
      const key = formatDateOnly(b.booking_date);
      const list = bookingsByDate.get(key);
      if (list) list.push(b);
      else bookingsByDate.set(key, [b]);
    }

    const blocksByDate = new Map<string, typeof activeBlocks>();
    for (const blk of activeBlocks) {
      const key = formatDateOnly(blk.block_date);
      const list = blocksByDate.get(key);
      if (list) list.push(blk);
      else blocksByDate.set(key, [blk]);
    }

    const startMins = timeToMinutes(formatDateToTime(facility.operating_start));
    const endMins = endTimeToMinutes(
      formatEndDateToTime(facility.operating_end, facility.operating_start),
      startMins
    );
    const stepMins = facility.slot_duration_mins || 60;

    const defaultFallbackWindows: Array<{
      startDate: Date;
      endDate: Date;
      maxCapacity: number;
      baseStatus: 'OPEN' | 'BLOCKED_MAINTENANCE' | 'RESERVED_DEPARTMENT';
    }> = [];
    if (facility.code === FacilityCode.BADMINTON_COURT && stepMins === 90) {
      for (const w of OFFICIAL_BADMINTON_90M_WINDOWS) {
        defaultFallbackWindows.push({
          startDate: parseTimeToDate(w.start_time),
          endDate: parseTimeToDate(w.end_time),
          maxCapacity: w.max_capacity,
          baseStatus: 'OPEN',
        });
      }
    } else if (allManagedSlots === null) {
      for (let current = startMins; current + stepMins <= endMins; current += stepMins) {
        defaultFallbackWindows.push({
          startDate: parseTimeToDate(minutesToTime(current)),
          endDate: parseTimeToDate(minutesToTime(current + stepMins)),
          maxCapacity: facilitySlotCapacity,
          baseStatus: 'OPEN',
        });
      }
    }

    const { todayIst } = getCurrentIstDateAndMinutes();
    const summaryCutoffMode =
      facility.code === FacilityCode.SYNTHETIC_TRACK ? ('END_TIME' as const) : ('START_TIME' as const);

    const summary: Array<{
      date: string;
      open_slots: number;
      total_slots: number;
      status: AvailabilityDayStatus;
    }> = [];

    for (const dateStr of dateList) {
      const managedForDate =
        allManagedSlots !== null
          ? allManagedSlots
            .filter((s) => s.slot_date === null || s.slot_date === dateStr)
            .map((s) => ({
              startDate: parseTimeToDate(formatDateToTime(s.start_time)),
              endDate: parseTimeToDate(formatEndDateToTime(s.end_time, s.start_time)),
              maxCapacity: Math.max(1, Number(s.max_capacity ?? facilitySlotCapacity) || 1),
              baseStatus:
                s.status === 'BLOCKED_MAINTENANCE' || s.status === 'RESERVED_DEPARTMENT'
                  ? (s.status as 'BLOCKED_MAINTENANCE' | 'RESERVED_DEPARTMENT')
                  : ('OPEN' as const),
            }))
          : [];
      const slotWindows =
        allManagedSlots !== null
          ? managedForDate.length > 0
            ? managedForDate
            : facility.code === FacilityCode.BADMINTON_COURT && stepMins === 90
              ? defaultFallbackWindows
              : []
          : defaultFallbackWindows;

      const totalSlots = slotWindows.length;

      if (isFacilityClosedOrMaintenance || totalSlots === 0 || dateStr < todayIst) {
        summary.push({
          date: dateStr,
          open_slots: 0,
          total_slots: totalSlots,
          status: 'UNAVAILABLE',
        });
        continue;
      }

      const dayBookings = bookingsByDate.get(dateStr) ?? [];
      const dayBlocks = blocksByDate.get(dateStr) ?? [];
      const dayOfWeek = getIstDayOfWeek(dateStr);
      const dayWeeklyBlocks = activeWeeklyBlocks.filter((wb) => wb.day_of_week === dayOfWeek);

      let openSlots = 0;
      let blockedOnlySlots = 0;

      for (const win of slotWindows) {
        const winStartStr = formatDateToTime(win.startDate);
        const winEndStr = formatEndDateToTime(win.endDate, win.startDate);
        if (
          isSlotWindowPastIst({
            dateStr,
            startTimeStr: winStartStr,
            endTimeStr: winEndStr,
            mode: summaryCutoffMode,
          }).isPast
        ) {
          blockedOnlySlots += 1;
          continue;
        }

        const hasWeeklyBlockConflict = dayWeeklyBlocks.some((wb) =>
          doTimeRangesOverlap(win.startDate, win.endDate, wb.start_time, wb.end_time)
        );
        let slotHasOpenPartition = false;
        let slotAllPartitionsBlocked = true;

        for (const partition of applicablePartitions) {
          const conflictingSet = getConflictingPartitions(partition);

          const overlappingBookings = dayBookings.filter(
            (b) =>
              conflictingSet.includes(b.court_partition) &&
              doTimeRangesOverlap(win.startDate, win.endDate, b.start_time, b.end_time)
          );

          const overlappingExclusive = overlappingBookings.some(
            (b) =>
              (b as any).activity_mode === 'TOURNAMENT_HIRE' ||
              (b as any).activity_mode === 'ATHLETIC_MEET'
          );

          const hasBookingConflict =
            overlappingExclusive ||
            (bookingLockMode === 'SHARED_CAPACITY' && !facility.is_partitionable
              ? overlappingBookings.length >= win.maxCapacity
              : overlappingBookings.length > 0);

          const hasBlockConflict =
            hasWeeklyBlockConflict ||
            win.baseStatus === 'BLOCKED_MAINTENANCE' ||
            win.baseStatus === 'RESERVED_DEPARTMENT' ||
            dayBlocks.some(
              (blk) =>
                conflictingSet.includes(blk.court_partition) &&
                doTimeRangesOverlap(win.startDate, win.endDate, blk.start_time, blk.end_time)
            );

          if (!hasBookingConflict && !hasBlockConflict) {
            slotHasOpenPartition = true;
            slotAllPartitionsBlocked = false;
            break;
          }

          if (!hasBlockConflict) {
            slotAllPartitionsBlocked = false;
          }
        }

        if (slotHasOpenPartition) {
          openSlots += 1;
        } else if (slotAllPartitionsBlocked) {
          blockedOnlySlots += 1;
        }
      }

      let dayStatus: AvailabilityDayStatus;
      if (openSlots === 0) {
        dayStatus = blockedOnlySlots === totalSlots ? 'UNAVAILABLE' : 'FULL';
      } else if (openSlots < totalSlots && openSlots / totalSlots <= 0.4) {
        dayStatus = 'FILLING_FAST';
      } else {
        dayStatus = 'OPEN';
      }

      summary.push({
        date: dateStr,
        open_slots: openSlots,
        total_slots: totalSlots,
        status: dayStatus,
      });
    }

    return {
      facility: {
        id: facility.id,
        code: facility.code,
        name: facility.name,
        operational_status: facilityOperationalStatus,
        booking_mode:
          (facility as any).booking_mode ??
          (facility.code === FacilityCode.SYNTHETIC_TRACK
            ? 'MONTHLY_MEMBERSHIP_ONLY'
            : 'HOURLY_SLOTS'),
      },
      start_date: resolvedStartStr,
      days: clampedDays,
      summary,
    };
  }

  /**
   * Admin endpoint (`STAFF_ADMIN` only): Returns the unmasked slot breakdown
   * (`AVAILABLE`, `BOOKED`, `AUTHORITY_BLOCKED`) including `internal_reason`,
   * `booking_code`, and citizen `full_name`.
   */
  static async getAdminFacilitySlots(facilityCode: string, dateStr: string) {
    const now = new Date();
    await releaseExpiredBookingHolds(prisma, now);
    const targetDate = parseDateOnly(dateStr);

    const facility = await prisma.facility.findUnique({
      where: { code: facilityCode as FacilityCode },
      include: {
        tariffs: {
          where: { is_active: true },
        },
      },
    });

    if (!facility) {
      throw new AppError(
        `Facility '${facilityCode}' not found.`,
        404,
        'FACILITY_NOT_FOUND'
      );
    }

    const baseRates = extractFacilityBaseTariffRates(
      facility as any,
      (facility as any).tariffs ?? []
    );
    const slotDelegate = (prisma as any).facilitySlot;
    const managedSlotsForDate: any[] =
      slotDelegate && typeof slotDelegate.findMany === 'function'
        ? (
          (await slotDelegate.findMany({
            where: { facility_id: facility.id },
            orderBy: { start_time: 'asc' },
          })) as any[]
        ).filter((s) => s.slot_date === null || s.slot_date === dateStr)
        : [];

    const dayOfWeek = getIstDayOfWeek(dateStr);
    const weeklyBlockDelegate = (prisma as any).facilityWeeklyBlock;
    const weeklyBlocksForDay: any[] =
      weeklyBlockDelegate && typeof weeklyBlockDelegate.findMany === 'function'
        ? await weeklyBlockDelegate.findMany({
          where: {
            facility_id: facility.id,
            day_of_week: dayOfWeek,
            is_active: true,
          },
        })
        : [];

    const [rawAdminBookings, activeBlocks] = await Promise.all([
      prisma.slotBooking.findMany({
        where: {
          facility_id: facility.id,
          booking_date: targetDate,
          status: {
            in: [SlotBookingStatus.PENDING_PAYMENT, SlotBookingStatus.CONFIRMED],
          },
        },
        include: {
          user: {
            select: {
              id: true,
              username: true,
              full_name: true,
              role: true,
            },
          },
        },
      }),
      prisma.authorityBlock.findMany({
        where: {
          facility_id: facility.id,
          block_date: targetDate,
          is_active: true,
        },
        include: {
          created_by_officer: {
            select: {
              id: true,
              username: true,
              full_name: true,
            },
          },
        },
      }),
    ]);

    const activeBookings = rawAdminBookings.filter(
      (b) => (b as any).activity_mode !== 'TRACK_CHECKIN' && isBookingHoldActive(b, now)
    );

    const startMins = timeToMinutes(formatDateToTime(facility.operating_start));
    const endMins = endTimeToMinutes(
      formatEndDateToTime(facility.operating_end, facility.operating_start),
      startMins
    );
    const stepMins = facility.slot_duration_mins || 60;

    const applicablePartitions = facility.is_partitionable
      ? [CourtPartition.FULL, CourtPartition.HALF_A, CourtPartition.HALF_B]
      : [CourtPartition.FULL];

    const matchingManagedSlotsSorted = [...managedSlotsForDate].sort((a, b) => {
      const cmp =
        timeToMinutes(formatDateToTime(a.start_time)) -
        timeToMinutes(formatDateToTime(b.start_time));
      if (cmp !== 0) return cmp;
      return (a.slot_date ? 1 : 0) - (b.slot_date ? 1 : 0);
    });

    const slotWindows: Array<{
      start_time: string;
      end_time: string;
      managedSlot: any | null;
    }> = [];

    if (matchingManagedSlotsSorted.length > 0) {
      const windowIndexByKey = new Map<string, number>();
      for (const s of matchingManagedSlotsSorted) {
        const sStart = formatDateToTime(s.start_time);
        const sEnd = formatEndDateToTime(s.end_time, s.start_time);
        const key = `${sStart}-${sEnd}`;
        const existingIdx = windowIndexByKey.get(key);
        if (existingIdx !== undefined) {
          if (s.slot_date === dateStr) {
            slotWindows[existingIdx] = { start_time: sStart, end_time: sEnd, managedSlot: s };
          }
        } else {
          windowIndexByKey.set(key, slotWindows.length);
          slotWindows.push({ start_time: sStart, end_time: sEnd, managedSlot: s });
        }
      }
    } else if (facility.code === FacilityCode.BADMINTON_COURT && stepMins === 90) {
      for (const w of OFFICIAL_BADMINTON_90M_WINDOWS) {
        slotWindows.push({
          start_time: w.start_time,
          end_time: w.end_time,
          managedSlot: {
            pricing_tier_label: w.pricing_tier_label,
            public_rate_override: w.rate,
            govt_rate_override: w.rate,
            status: 'OPEN',
            block_reason: null,
          },
        });
      }
    } else {
      for (let current = startMins; current + stepMins <= endMins; current += stepMins) {
        slotWindows.push({
          start_time: minutesToTime(current),
          end_time: minutesToTime(current + stepMins),
          managedSlot: null,
        });
      }
    }

    const slots = [];

    for (const win of slotWindows) {
      const slotStartStr = win.start_time;
      const slotEndStr = win.end_time;
      const slotStartDate = parseTimeToDate(slotStartStr);
      const slotEndDate = parseTimeToDate(slotEndStr);
      const matchingManagedSlot = win.managedSlot;

      const partitionsMap: Record<string, any> = {};

      for (const partition of applicablePartitions) {
        const conflictingSet = getConflictingPartitions(partition);

        const matchingBlock = activeBlocks.find(
          (blk) =>
            conflictingSet.includes(blk.court_partition) &&
            doTimeRangesOverlap(slotStartDate, slotEndDate, blk.start_time, blk.end_time)
        );

        const matchingBooking = activeBookings.find(
          (b) =>
            conflictingSet.includes(b.court_partition) &&
            doTimeRangesOverlap(slotStartDate, slotEndDate, b.start_time, b.end_time)
        );

        if (matchingBlock) {
          partitionsMap[partition] = {
            partition,
            status: 'AUTHORITY_BLOCKED',
            block_id: matchingBlock.id,
            blocked_partition: matchingBlock.court_partition,
            internal_reason: matchingBlock.internal_reason,
            created_by_officer: matchingBlock.created_by_officer,
          };
        } else if (matchingBooking) {
          partitionsMap[partition] = {
            partition,
            status: 'BOOKED',
            booking_id: matchingBooking.id,
            booking_code: matchingBooking.booking_code,
            booking_status: matchingBooking.status,
            booked_partition: matchingBooking.court_partition,
            user_full_name: matchingBooking.user?.full_name ?? null,
            user: matchingBooking.user ?? null,
          };
        } else {
          partitionsMap[partition] = {
            partition,
            status: 'AVAILABLE',
          };
        }
      }

      // Find any direct block or booking on this window for top-level convenience fields
      const slotBlocks = activeBlocks.filter((blk) =>
        doTimeRangesOverlap(slotStartDate, slotEndDate, blk.start_time, blk.end_time)
      );
      const slotBookings = activeBookings.filter((b) =>
        doTimeRangesOverlap(slotStartDate, slotEndDate, b.start_time, b.end_time)
      );

      const matchingWeeklyBlock = weeklyBlocksForDay.find((wb) =>
        doTimeRangesOverlap(slotStartDate, slotEndDate, wb.start_time, wb.end_time)
      );

      const isManagedSlotBlocked =
        matchingManagedSlot &&
        (matchingManagedSlot.slot_date === null || matchingManagedSlot.slot_date === dateStr) &&
        (matchingManagedSlot.status === 'BLOCKED_MAINTENANCE' ||
          matchingManagedSlot.status === 'RESERVED_DEPARTMENT');

      let overallStatus: 'AVAILABLE' | 'BOOKED' | 'AUTHORITY_BLOCKED' = 'AVAILABLE';
      if (slotBlocks.length > 0 || matchingWeeklyBlock || isManagedSlotBlocked) {
        overallStatus = 'AUTHORITY_BLOCKED';
      } else if (slotBookings.length > 0) {
        overallStatus = 'BOOKED';
      }

      const resolvedPricing = resolveEffectiveSlotPricing(matchingManagedSlot, baseRates, {
        dateStr,
      });

      slots.push({
        start_time: slotStartStr,
        end_time: slotEndStr,
        status: overallStatus,
        internal_reason:
          slotBlocks[0]?.internal_reason ??
          matchingWeeklyBlock?.public_label ??
          (isManagedSlotBlocked ? matchingManagedSlot?.block_reason ?? null : null) ??
          null,
        is_weekly_block: Boolean(matchingWeeklyBlock),
        weekly_block_label: matchingWeeklyBlock?.public_label ?? null,
        gst_mode: baseRates.gst_mode,
        day_type: resolvedPricing.day_type,
        is_weekend_rate_applied: resolvedPricing.is_weekend_rate_applied,
        pricing_tier_label: resolvedPricing.pricing_tier_label,
        is_custom_slot_price: resolvedPricing.is_custom_slot_price,
        effective_public_rate: resolvedPricing.effective_public_rate,
        effective_govt_rate: resolvedPricing.effective_govt_rate,
        effective_gst_percent: resolvedPricing.effective_gst_percent,
        effective_half_court_public_rate: resolvedPricing.effective_half_court_public_rate,
        effective_half_court_govt_rate: resolvedPricing.effective_half_court_govt_rate,
        partitions: partitionsMap,
      });
    }

    return {
      facility: {
        id: facility.id,
        code: facility.code,
        name: facility.name,
        is_partitionable: facility.is_partitionable,
        operating_start: formatDateToTime(facility.operating_start),
        operating_end: formatEndDateToTime(facility.operating_end, facility.operating_start),
        slot_duration_mins: facility.slot_duration_mins,
        daily_user_hour_cap: facility.daily_user_hour_cap,
      },
      date: dateStr,
      slots,
    };
  }
}
