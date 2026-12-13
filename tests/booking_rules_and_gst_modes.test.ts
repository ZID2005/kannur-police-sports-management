import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import { formatDateOnly, getIstDayOfWeek } from '../src/utils/time';
import { buildBookingIcsContent } from '../frontend/src/utils/calendarExport';

let activeDb = createInMemoryPrisma();

vi.mock('../src/config/database', () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, prop) {
        return (activeDb as any)[prop];
      },
    }
  ),
}));

import app from '../src/app';

async function loginAs(username: string, password: string): Promise<string[]> {
  const res = await request(app).post('/api/auth/login').send({
    username,
    password,
  });
  expect(res.status).toBe(200);
  return res.headers['set-cookie'];
}

async function registerMember(
  username: string,
  fullName: string,
  role: 'PUBLIC' | 'GOVT_PERSONNEL' = 'PUBLIC'
): Promise<string[]> {
  const res = await request(app).post('/api/auth/register').send({
    username,
    password: 'MemberPass@2026!',
    full_name: fullName,
    role,
    ...(role === 'GOVT_PERSONNEL'
      ? { penNumber: '456789', govtDepartment: 'Kannur City Police' }
      : {}),
  });
  expect(res.status).toBe(201);
  if (role === 'GOVT_PERSONNEL') {
    await activeDb.user.update({
      where: { id: res.body.data.user.id },
      data: { govtVerificationStatus: 'APPROVED' },
    });
  }
  return res.headers['set-cookie'];
}

/**
 * Returns a future YYYY-MM-DD date whose IST day-of-week matches `targetDow`
 * (0 = Sun, 1 = Mon, 2 = Tue, 3 = Wed, 4 = Thu, 5 = Fri, 6 = Sat).
 */
function getFutureIstWeekday(targetDow: number, minDaysAhead = 4): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + minDaysAhead);
  for (let i = 0; i < 14; i++) {
    const iso = formatDateOnly(dt);
    if (getIstDayOfWeek(iso) === targetDow) {
      return iso;
    }
    dt.setDate(dt.getDate() + 1);
  }
  return formatDateOnly(dt);
}

function shiftIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

describe('Booking Engine Upgrades: GST Modes, Multi-Hour Slots, Shared vs. Exclusive Locks, Weekly Parade Auto-Blocks & Weekend Rates', () => {
  const futureWednesday = getFutureIstWeekday(3, 5);
  const futureThursday = shiftIso(futureWednesday, 1);
  const futureFriday = shiftIso(futureWednesday, 2);
  const futureSaturday = shiftIso(futureWednesday, 3);
  const futureSunday = shiftIso(futureWednesday, 4);

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  // ---------------------------------------------------------------------------
  // 1. Configurable GST Mode (EXCLUSIVE vs. INCLUSIVE) Per Facility
  // ---------------------------------------------------------------------------
  it('enforces seeded EXCLUSIVE vs. INCLUSIVE GST math, logs Admin GST mode toggles, and preserves historical settled snapshots', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const publicCookie = await registerMember('gst_public_user', 'Ananya Menon', 'PUBLIC');
    const govtCookie = await registerMember('gst_govt_user', 'ASI Pradeep K', 'GOVT_PERSONNEL');

    // 1. Verify seed GST mode defaults across all 4 core venues
    const facRes = await request(app).get('/api/facilities').set('Cookie', publicCookie);
    expect(facRes.status).toBe(200);
    const byCode = new Map<string, any>(
      facRes.body.data.facilities.map((f: any) => [f.code, f])
    );

    expect(byCode.get('FOOTBALL_GROUND').gst_mode).toBe('EXCLUSIVE');
    expect(byCode.get('SYNTHETIC_TRACK').gst_mode).toBe('EXCLUSIVE');
    expect(byCode.get('POLICE_TURF').gst_mode).toBe('EXCLUSIVE');
    expect(byCode.get('BADMINTON_COURT').gst_mode).toBe('INCLUSIVE');

    // 2. BADMINTON_COURT (INCLUSIVE): Public first enrollment ₹1,000 batch + ₹1,000 admission = ₹2,000 -> Taxable 1694.92 + GST 305.08 = 2000.00
    const badmPubReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', publicCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: futureWednesday,
        start_time: '06:30',
        end_time: '08:00',
      });
    expect(badmPubReserve.status).toBe(201);
    expect(badmPubReserve.body.data.booking.gst_mode).toBe('INCLUSIVE');
    expect(badmPubReserve.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1694.92',
      gst_rate: 18,
      gst_amount: '305.08',
      admission_fee: '1000.00',
      final_total_paid: '2000.00',
    });

    // BADMINTON_COURT (INCLUSIVE): Govt on 17:30-19:00 Govt Reserved slot -> ₹600 batch + ₹1,000 admission = ₹1,600 incl. 18% GST
    const badmGovtReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: futureWednesday,
        start_time: '17:30',
        end_time: '19:00',
      });
    expect(badmGovtReserve.status).toBe(201);
    expect(badmGovtReserve.body.data.booking.gst_mode).toBe('INCLUSIVE');
    expect(badmGovtReserve.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '1600.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1355.93',
      gst_rate: 18,
      gst_amount: '244.07',
      admission_fee: '1000.00',
      final_total_paid: '1600.00',
    });

    const badmGovtSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', govtCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: badmGovtReserve.body.data.booking.id,
      });
    expect(badmGovtSettle.status).toBe(201);
    expect(badmGovtSettle.body.data.payment.gst_mode).toBe('INCLUSIVE');
    expect(badmGovtSettle.body.data.receipt.gst_mode).toBe('INCLUSIVE');
    expect(badmGovtSettle.body.data.receipt.pricing_breakdown.final_total_paid).toBe('1600.00');

    // 3. Settle a POLICE_TURF booking while it is EXCLUSIVE (Weekday Morning ₹1,000 + 18% GST = ₹1,180.00)
    const turfBeforeReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', publicCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureWednesday,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'FULL',
      });
    expect(turfBeforeReserve.status).toBe(201);
    expect(turfBeforeReserve.body.data.booking.gst_mode).toBe('EXCLUSIVE');
    expect(turfBeforeReserve.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '1000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1000.00',
      gst_rate: 18,
      gst_amount: '180.00',
      final_total_paid: '1180.00',
    });

    const turfBeforeSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', publicCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: turfBeforeReserve.body.data.booking.id,
      });
    expect(turfBeforeSettle.status).toBe(201);
    const settledBeforeBookingId = turfBeforeReserve.body.data.booking.id;

    // 4. Admin toggles POLICE_TURF GST mode to INCLUSIVE via PATCH /tariffs
    const turfFacilityId = byCode.get('POLICE_TURF').id;
    const toggleRes = await request(app)
      .patch(`/api/admin/facilities/${turfFacilityId}/tariffs`)
      .set('Cookie', adminCookie)
      .send({
        gst_mode: 'INCLUSIVE',
        revision_reason: 'Adopt all-inclusive GST display for Turf',
      });
    expect(toggleRes.status).toBe(200);
    expect(toggleRes.body.data.facility.gst_mode).toBe('INCLUSIVE');

    // Verify GST mode toggle was logged to immutable Audit Log
    const auditRes = await request(app)
      .get('/api/admin/audit-logs?action_category=FACILITY_TARIFF_UPDATED')
      .set('Cookie', adminCookie);
    expect(auditRes.status).toBe(200);
    const gstAudit = auditRes.body.data.audit_logs.find(
      (log: any) =>
        log.details?.old_gst_mode === 'EXCLUSIVE' &&
        log.details?.new_gst_mode === 'INCLUSIVE'
    );
    expect(gstAudit).toBeDefined();

    // 5. New booking on POLICE_TURF now uses INCLUSIVE math (₹1,000 total -> 847.46 + 152.54)
    const turfAfterReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', publicCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureWednesday,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'FULL',
      });
    expect(turfAfterReserve.status).toBe(201);
    expect(turfAfterReserve.body.data.booking.gst_mode).toBe('INCLUSIVE');
    expect(turfAfterReserve.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '1000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '847.46',
      gst_rate: 18,
      gst_amount: '152.54',
      final_total_paid: '1000.00',
    });

    // 6. Previously settled EXCLUSIVE receipt & booking snapshot MUST remain untouched
    const myBookings = await request(app).get('/api/bookings/my').set('Cookie', publicCookie);
    expect(myBookings.status).toBe(200);
    const historicalBooking = myBookings.body.data.bookings.find(
      (b: any) => b.id === settledBeforeBookingId
    );
    expect(historicalBooking.gst_mode).toBe('EXCLUSIVE');
    expect(historicalBooking.pricing_breakdown).toEqual({
      base_fee: '1000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1000.00',
      gst_rate: 18,
      gst_amount: '180.00',
      final_total_paid: '1180.00',
    });

    // 7. Toggle SYNTHETIC_TRACK via PATCH /api/admin/facilities/:id and confirm INCLUSIVE 6-month membership math
    const trackId = byCode.get('SYNTHETIC_TRACK').id;
    const trackUpdate = await request(app)
      .patch(`/api/admin/facilities/${trackId}`)
      .set('Cookie', adminCookie)
      .send({
        gst_mode: 'INCLUSIVE',
        revision_reason: 'Inclusive GST for Track Pass',
      });
    expect(trackUpdate.status).toBe(200);
    expect(trackUpdate.body.data.facility.gst_mode).toBe('INCLUSIVE');

    const trackApply = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', publicCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
      });
    expect(trackApply.status).toBe(201);
    expect(trackApply.body.data.membership.gst_mode).toBe('INCLUSIVE');
    expect(trackApply.body.data.membership.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1694.92',
      gst_rate: 18,
      gst_amount: '305.08',
      final_total_paid: '2000.00',
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Multi-Hour Consecutive Slot Selection (1–4 hrs), Mixed Tiers & Cap
  // ---------------------------------------------------------------------------
  it('supports 1–4 hr consecutive bookings, sums mixed hourly pricing tiers cleanly, rejects partial overlaps, enforces daily hour cap, and exports full multi-hour .ics', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const memberA = await registerMember('multi_hour_a', 'Arjun Das', 'PUBLIC');
    const memberB = await registerMember('multi_hour_b', 'Sneha Thomas', 'PUBLIC');

    // 1. Reserve a 4-hour consecutive window on FOOTBALL_GROUND using duration_hours = 4 (cap = 4)
    const fourHrRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberA)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: futureWednesday,
        start_time: '10:00',
        duration_hours: 4,
      });
    expect(fourHrRes.status).toBe(201);
    const fourHrBooking = fourHrRes.body.data.booking;
    expect(fourHrBooking.start_time_formatted).toBe('10:00');
    expect(fourHrBooking.end_time_formatted).toBe('14:00');
    expect(fourHrBooking.duration_hours).toBe(4);
    expect(fourHrBooking.hourly_breakdown).toHaveLength(4);
    // Official DO No. 704/2025/KC 10:00–14:00 Daytime rate = ₹1,500/hr × 4 = ₹6,000 + ₹1,080 GST = ₹7,080
    expect(fourHrBooking.pricing_breakdown).toEqual({
      base_fee: '6000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '6000.00',
      gst_rate: 18,
      gst_amount: '1080.00',
      final_total_paid: '7080.00',
    });

    // Settle in a single GST receipt
    const fourHrSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', memberA)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: fourHrBooking.id,
      });
    expect(fourHrSettle.status).toBe(201);
    expect(fourHrSettle.body.data.receipt.pricing_breakdown.final_total_paid).toBe('7080.00');

    // Member A trying to book a 5th hour on FOOTBALL_GROUND same day hits DAILY_HOUR_CAP_EXCEEDED
    const fifthHourAttempt = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberA)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: futureWednesday,
        start_time: '14:00',
        end_time: '15:00',
      });
    expect(fifthHourAttempt.status).toBe(409);
    expect(fifthHourAttempt.body.errorCode).toBe('DAILY_HOUR_CAP_EXCEEDED');

    // Member B attempting a 2-hour range overlapping the booked 10:00–14:00 block (09:00–11:00) -> 409
    const overlapBooked = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberB)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: futureWednesday,
        start_time: '09:00',
        end_time: '11:00',
      });
    expect(overlapBooked.status).toBe(409);
    expect(overlapBooked.body.errorCode).toBe('SLOT_ALREADY_BOOKED');

    // 2. Mixed pricing tiers on POLICE_TURF: customize 15:00-16:00 = ₹1,500 and 16:00-17:00 = ₹2,500
    const turfSchedule = await request(app)
      .get(`/api/admin/facilities/POLICE_TURF/schedule?date=${futureWednesday}`)
      .set('Cookie', adminCookie);
    expect(turfSchedule.status).toBe(200);
    const turfId = turfSchedule.body.data.facility.id;
    const slot15 = turfSchedule.body.data.facility.slots.find((s: any) => s.start_time === '15:00');
    const slot16 = turfSchedule.body.data.facility.slots.find((s: any) => s.start_time === '16:00');
    const slot19 = turfSchedule.body.data.facility.slots.find((s: any) => s.start_time === '19:00');

    await request(app)
      .patch(`/api/admin/facilities/${turfId}/slots/${slot15.id}`)
      .set('Cookie', adminCookie)
      .send({
        date: futureWednesday,
        pricing_tier_label: 'Afternoon Standard',
        public_rate_override: 1500,
        govt_rate_override: 1000,
      })
      .expect(200);

    await request(app)
      .patch(`/api/admin/facilities/${turfId}/slots/${slot16.id}`)
      .set('Cookie', adminCookie)
      .send({
        date: futureWednesday,
        pricing_tier_label: 'Twilight Prime',
        public_rate_override: 2500,
        govt_rate_override: 1600,
      })
      .expect(200);

    // Book 15:00–17:00 (2 hrs): ₹1,500 + ₹2,500 = ₹4,000 base + ₹720 GST = ₹4,720.00
    const mixedReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberB)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureWednesday,
        start_time: '15:00',
        end_time: '17:00',
        court_partition: 'FULL',
      });
    expect(mixedReserve.status).toBe(201);
    const mixedBooking = mixedReserve.body.data.booking;
    expect(mixedBooking.duration_hours).toBe(2);
    expect(mixedBooking.pricing_tier_label).toBe('Afternoon Standard + Twilight Prime');
    expect(mixedBooking.hourly_breakdown).toEqual([
      {
        start_time: '15:00',
        end_time: '16:00',
        rate: '1500.00',
        standard_public_rate: '1500.00',
        pricing_tier_label: 'Afternoon Standard',
        is_weekend_rate: false,
      },
      {
        start_time: '16:00',
        end_time: '17:00',
        rate: '2500.00',
        standard_public_rate: '2500.00',
        pricing_tier_label: 'Twilight Prime',
        is_weekend_rate: false,
      },
    ]);
    expect(mixedBooking.pricing_breakdown).toEqual({
      base_fee: '4000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '4000.00',
      gst_rate: 18,
      gst_amount: '720.00',
      final_total_paid: '4720.00',
    });

    // 3. Admin blocks 19:00–20:00 -> a multi-hour 18:00–20:00 booking must be rejected with 409 SLOT_BLOCKED
    await request(app)
      .patch(`/api/admin/facilities/${turfId}/slots/${slot19.id}/block`)
      .set('Cookie', adminCookie)
      .send({
        blocked: true,
        date: futureWednesday,
        block_status: 'BLOCKED_MAINTENANCE',
        reason: 'LED tower bulb replacement',
      })
      .expect(200);

    const overlapAdminBlock = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberA)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureWednesday,
        start_time: '18:00',
        end_time: '20:00',
        court_partition: 'FULL',
      });
    expect(overlapAdminBlock.status).toBe(409);
    expect(overlapAdminBlock.body.errorCode).toBe('SLOT_BLOCKED');

    // 4. Attempting a 3-hour booking on POLICE_TURF (daily cap = 2 hrs) fails with 409 DAILY_HOUR_CAP_EXCEEDED
    const exceedCapSingle = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberA)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureWednesday,
        start_time: '06:00',
        duration_hours: 3,
        court_partition: 'FULL',
      });
    expect(exceedCapSingle.status).toBe(409);
    expect(exceedCapSingle.body.errorCode).toBe('DAILY_HOUR_CAP_EXCEEDED');

    // 5. Verify RFC 5545 .ics export encodes the full multi-hour window (15:00 -> 18:00)
    const ics = buildBookingIcsContent({
      bookingReference: 'KCP-SLT-MULTI01',
      venueName: 'Kannur Police Parade & Natural Turf Football Ground',
      courtModeLabel: 'Full Ground',
      bookingDateIso: futureWednesday,
      startTime: '15:00',
      endTime: '18:00',
    });
    const compactDate = futureWednesday.replace(/-/g, '');
    expect(ics).toContain(`DTSTART;TZID=Asia/Kolkata:${compactDate}T150000`);
    expect(ics).toContain(`DTEND;TZID=Asia/Kolkata:${compactDate}T180000`);
  });

  // ---------------------------------------------------------------------------
  // 3. Shared (Non-Blocking) vs. Exclusive (Locking) Booking Modes
  // ---------------------------------------------------------------------------
  it('keeps Synthetic Track shared passes independent of Football Ground slots, locks exclusive slots immediately, and enforces slot_capacity on shared-capacity hourly venues', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const runnerCookie = await registerMember('track_runner_01', 'Deepak Nair', 'PUBLIC');
    const playerACookie = await registerMember('ground_player_a', 'Rohan V', 'PUBLIC');
    const playerBCookie = await registerMember('ground_player_b', 'Vishnu M', 'PUBLIC');
    const playerCCookie = await registerMember('ground_player_c', 'Karthik S', 'PUBLIC');

    // 1. Snapshot open Football Ground slots on Wednesday before Synthetic Track enrollment
    const groundBefore = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/slots?date=${futureWednesday}`
    );
    expect(groundBefore.status).toBe(200);
    const openBefore = groundBefore.body.data.slots.filter(
      (s: any) => s.status === 'AVAILABLE'
    ).length;
    expect(openBefore).toBeGreaterThan(10);

    // 2. Enroll & activate a 6-month Synthetic Track pass (SHARED_CAPACITY)
    const applyTrack = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', runnerCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'BOTH',
        instant_checkout: true,
      });
    expect(applyTrack.status).toBe(201);

    await request(app)
      .post('/api/payments/settle')
      .set('Cookie', runnerCookie)
      .send({
        reference_type: 'MEMBERSHIP',
        reference_id: applyTrack.body.data.membership.id,
      })
      .expect(201);

    // Verify Football Ground availability is completely unaffected
    const groundAfter = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/slots?date=${futureWednesday}`
    );
    expect(groundAfter.status).toBe(200);
    const openAfter = groundAfter.body.data.slots.filter(
      (s: any) => s.status === 'AVAILABLE'
    ).length;
    expect(openAfter).toBe(openBefore);

    // 3. Exclusive lock on FOOTBALL_GROUND: Player A books 07:00-08:00 -> Player B gets 409 SLOT_ALREADY_BOOKED
    await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', playerACookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: futureWednesday,
        start_time: '07:00',
        end_time: '08:00',
      })
      .expect(201);

    const exclusiveConflict = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', playerBCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: futureWednesday,
        start_time: '07:00',
        end_time: '08:00',
      });
    expect(exclusiveConflict.status).toBe(409);
    expect(exclusiveConflict.body.errorCode).toBe('SLOT_ALREADY_BOOKED');

    // 4. Shared-capacity hourly venue (slot_capacity = 2): allows 2 concurrent users, 3rd gets 409 SLOT_CAPACITY_FULL
    const createShared = await request(app)
      .post('/api/admin/facilities')
      .set('Cookie', adminCookie)
      .send({
        name: 'Kannur Police Shared Fitness Track Lane',
        code: 'SHARED_FITNESS_LANE',
        category: 'Athletic Track',
        court_count: 1,
        court_unit_label: 'Track',
        max_capacity_per_slot: 2,
        slot_capacity: 2,
        booking_lock_mode: 'SHARED_CAPACITY',
        operating_start: '06:00',
        operating_end: '10:00',
        slot_duration_mins: 60,
        daily_user_hour_cap: 2,
        booking_mode: 'HOURLY_SLOTS',
        public_rate: 100,
        govt_rate: 50,
      });
    expect(createShared.status).toBe(201);
    expect(createShared.body.data.facility.booking_lock_mode).toBe('SHARED_CAPACITY');

    // User A books 06:00-07:00 -> remaining_capacity = 1, still AVAILABLE
    await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', playerACookie)
      .send({
        facility_code: 'SHARED_FITNESS_LANE',
        booking_date: futureWednesday,
        start_time: '06:00',
        end_time: '07:00',
      })
      .expect(201);

    const sharedMid = await request(app).get(
      `/api/facilities/SHARED_FITNESS_LANE/slots?date=${futureWednesday}`
    );
    const slot06Mid = sharedMid.body.data.slots.find((s: any) => s.start_time === '06:00');
    expect(slot06Mid.status).toBe('AVAILABLE');
    expect(slot06Mid.booked_count).toBe(1);
    expect(slot06Mid.remaining_capacity).toBe(1);

    // User B books the same 06:00-07:00 slot -> succeeds 201, remaining_capacity = 0
    await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', playerBCookie)
      .send({
        facility_code: 'SHARED_FITNESS_LANE',
        booking_date: futureWednesday,
        start_time: '06:00',
        end_time: '07:00',
      })
      .expect(201);

    const sharedFull = await request(app).get(
      `/api/facilities/SHARED_FITNESS_LANE/slots?date=${futureWednesday}`
    );
    const slot06Full = sharedFull.body.data.slots.find((s: any) => s.start_time === '06:00');
    expect(slot06Full.status).toBe('ALREADY_BOOKED');
    expect(slot06Full.booked_count).toBe(2);
    expect(slot06Full.remaining_capacity).toBe(0);

    // User C receives HTTP 409 SLOT_CAPACITY_FULL
    const thirdUser = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', playerCCookie)
      .send({
        facility_code: 'SHARED_FITNESS_LANE',
        booking_date: futureWednesday,
        start_time: '06:00',
        end_time: '07:00',
      });
    expect(thirdUser.status).toBe(409);
    expect(thirdUser.body.errorCode).toBe('SLOT_CAPACITY_FULL');
  });

  // ---------------------------------------------------------------------------
  // 4. Recurring Weekly Auto-Block (Friday Morning Parade Rule)
  // ---------------------------------------------------------------------------
  it('enforces the Friday 05:00–10:00 parade auto-block on FOOTBALL_GROUND across /slots, /availability-summary, and /reserve while keeping Friday 10:00+ and non-Fridays open, plus supports Admin CRUD', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const memberCookie = await registerMember('parade_test_member', 'Sooraj P', 'PUBLIC');

    // 1. GET /slots on Friday marks 06:00..10:00 (4 slots) as weekly blocked with official notice
    const fridaySlotsRes = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/slots?date=${futureFriday}`
    );
    expect(fridaySlotsRes.status).toBe(200);
    const fridaySlots: any[] = fridaySlotsRes.body.data.slots;

    const blockedMorningTimes = ['06:00', '07:00', '08:00', '09:00'];
    for (const start of blockedMorningTimes) {
      const slot = fridaySlots.find((s) => s.start_time === start);
      expect(slot.status).toBe('ALREADY_BOOKED');
      expect(slot.is_weekly_block).toBe(true);
      expect(slot.operational_status).toBe('RESERVED_DEPARTMENT');
      expect(slot.operational_reason).toBe(
        'Weekly Friday Parade — Entry prohibited until 10:00 AM (DO No. 704/2025/KC)'
      );
    }

    // Friday 10:00–11:00 and later remain AVAILABLE
    const fri10 = fridaySlots.find((s) => s.start_time === '10:00');
    expect(fri10.status).toBe('AVAILABLE');
    expect(fri10.is_weekly_block).toBe(false);

    // 2. Non-Friday mornings (Thursday & Saturday 06:00–10:00) remain AVAILABLE
    for (const nonFriDate of [futureThursday, futureSaturday]) {
      const res = await request(app).get(
        `/api/facilities/FOOTBALL_GROUND/slots?date=${nonFriDate}`
      );
      expect(res.status).toBe(200);
      for (const start of blockedMorningTimes) {
        const slot = res.body.data.slots.find((s: any) => s.start_time === start);
        expect(slot.status).toBe('AVAILABLE');
        expect(slot.is_weekly_block).toBe(false);
      }
    }

    // 3. 7-day /availability-summary reflects 4 fewer open_slots on Friday vs Thursday/Saturday
    const summaryRes = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/availability-summary?start_date=${futureThursday}&days=3`
    );
    expect(summaryRes.status).toBe(200);
    const summaryDays: any[] = summaryRes.body.data.summary;
    const thuSummary = summaryDays.find((d) => d.date === futureThursday);
    const friSummary = summaryDays.find((d) => d.date === futureFriday);
    const satSummary = summaryDays.find((d) => d.date === futureSaturday);

    expect(thuSummary.open_slots - friSummary.open_slots).toBe(4);
    expect(satSummary.open_slots - friSummary.open_slots).toBe(4);

    // 4. POST /api/bookings/reserve on Friday morning returns HTTP 409 WEEKLY_BLOCK_CONFLICT
    const friSingleBlocked = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: futureFriday,
        start_time: '06:00',
        end_time: '07:00',
      });
    expect(friSingleBlocked.status).toBe(409);
    expect(friSingleBlocked.body.errorCode).toBe('WEEKLY_BLOCK_CONFLICT');
    expect(friSingleBlocked.body.message).toContain('DO No. 704/2025/KC');

    // Multi-hour window straddling 10:00 AM cutoff (09:00–11:00) also returns 409 WEEKLY_BLOCK_CONFLICT
    const friStraddleBlocked = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: futureFriday,
        start_time: '09:00',
        end_time: '11:00',
      });
    expect(friStraddleBlocked.status).toBe(409);
    expect(friStraddleBlocked.body.errorCode).toBe('WEEKLY_BLOCK_CONFLICT');

    // Friday 10:00–12:00 (after parade) succeeds cleanly!
    const friAfterParade = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: futureFriday,
        start_time: '10:00',
        end_time: '12:00',
      });
    expect(friAfterParade.status).toBe(201);
    expect(friAfterParade.body.data.booking.duration_hours).toBe(2);

    // 5. Admin Weekly Blocks CRUD + Audit Log
    const adminList = await request(app)
      .get(`/api/admin/facilities?date=${futureFriday}`)
      .set('Cookie', adminCookie);
    const groundFac = adminList.body.data.facilities.find(
      (f: any) => f.code === 'FOOTBALL_GROUND'
    );
    expect(groundFac.weekly_blocks).toHaveLength(1);
    const paradeBlockId = groundFac.weekly_blocks[0].id;

    // Pause the Friday parade block -> Friday 06:00 reopens
    await request(app)
      .patch(`/api/admin/facilities/${groundFac.id}/weekly-blocks/${paradeBlockId}`)
      .set('Cookie', adminCookie)
      .send({ is_active: false })
      .expect(200);

    const friAfterPause = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/slots?date=${futureFriday}`
    );
    expect(
      friAfterPause.body.data.slots.find((s: any) => s.start_time === '06:00').status
    ).toBe('AVAILABLE');

    // Create & delete a custom weekly block and verify Audit Logs
    const createdRule = await request(app)
      .post(`/api/admin/facilities/${groundFac.id}/weekly-blocks`)
      .set('Cookie', adminCookie)
      .send({
        day_of_week: 1,
        start_time: '05:00',
        end_time: '06:00',
        public_label: 'Monday Pitch Inspection',
        is_active: true,
      });
    expect(createdRule.status).toBe(201);

    await request(app)
      .delete(
        `/api/admin/facilities/${groundFac.id}/weekly-blocks/${createdRule.body.data.weekly_block.id}`
      )
      .set('Cookie', adminCookie)
      .expect(200);

    const auditLogs = await request(app).get('/api/admin/audit-logs').set('Cookie', adminCookie);
    const categories = auditLogs.body.data.audit_logs.map((l: any) => l.action_category);
    expect(categories).toContain('FACILITY_WEEKLY_BLOCK_UPDATED');
    expect(categories).toContain('FACILITY_WEEKLY_BLOCK_CREATED');
    expect(categories).toContain('FACILITY_WEEKLY_BLOCK_DELETED');
  });

  // ---------------------------------------------------------------------------
  // 5. Weekday (Mon–Fri) vs. Weekend (Sat–Sun) Slot Pricing Support
  // ---------------------------------------------------------------------------
  it('resolves Mon–Fri vs. Sat–Sun slot rate overrides (including auto-derived Govt ratio & fallback), applies them at checkout, and logs SLOT_PRICING_UPDATED', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const publicCookie = await registerMember('wknd_public_user', 'Fathima S', 'PUBLIC');
    const govtCookie = await registerMember('wknd_govt_user', 'CI Rajesh M', 'GOVT_PERSONNEL');

    // 1. Fetch POLICE_TURF slots
    const turfSchedule = await request(app)
      .get(`/api/admin/facilities/POLICE_TURF/schedule?date=${futureWednesday}`)
      .set('Cookie', adminCookie);
    expect(turfSchedule.status).toBe(200);
    const turfId = turfSchedule.body.data.facility.id;
    const slot08 = turfSchedule.body.data.facility.slots.find((s: any) => s.start_time === '08:00');
    const slot09 = turfSchedule.body.data.facility.slots.find((s: any) => s.start_time === '09:00');

    // 2. Set explicit Sat–Sun override on 08:00–09:00 (Public ₹2,200 / Govt ₹1,400, Half ₹1,200 / ₹750)
    const edit08 = await request(app)
      .patch(`/api/admin/facilities/${turfId}/slots/${slot08.id}`)
      .set('Cookie', adminCookie)
      .send({
        date: futureSaturday,
        weekend_public_rate_override: 2200,
        weekend_govt_rate_override: 1400,
        weekend_half_court_public_override: 1200,
        weekend_half_court_govt_override: 750,
        revision_reason: 'Weekend morning prime tariff',
      });
    expect(edit08.status).toBe(200);
    expect(edit08.body.data.slot).toMatchObject({
      has_weekend_override: true,
      is_weekend_rate_applied: true,
      effective_public_rate: 2200,
      effective_govt_rate: 1400,
      weekday_effective_public_rate: 1000,
      weekday_effective_govt_rate: 1000,
      effective_weekend_public_rate: 2200,
      effective_weekend_govt_rate: 1400,
    });

    // 3. Set Public-only Sat–Sun override (₹2,000) on 09:00–10:00 -> Govt auto-derived (2000 * 1000/1000 = 2000)
    const edit09 = await request(app)
      .patch(`/api/admin/facilities/${turfId}/slots/${slot09.id}`)
      .set('Cookie', adminCookie)
      .send({
        date: futureSaturday,
        weekend_public_rate_override: 2000,
        weekend_govt_rate_override: null,
        revision_reason: 'Weekend public rate with auto Govt ratio',
      });
    expect(edit09.status).toBe(200);
    expect(edit09.body.data.slot.effective_weekend_public_rate).toBe(2000);
    expect(edit09.body.data.slot.effective_weekend_govt_rate).toBe(2000);
    expect(edit09.body.data.slot.is_weekend_govt_rate_auto_derived).toBe(true);

    // 4. Verify SLOT_PRICING_UPDATED audit log recorded weekend rate changes
    const auditRes = await request(app)
      .get('/api/admin/audit-logs?action_category=SLOTS')
      .set('Cookie', adminCookie);
    expect(auditRes.status).toBe(200);
    const slotPricingLogs = auditRes.body.data.audit_logs.filter(
      (l: any) => l.action_category === 'SLOT_PRICING_UPDATED'
    );
    expect(slotPricingLogs.length).toBeGreaterThanOrEqual(2);

    // 5. Verify GET /api/facilities/POLICE_TURF/slots on Weekday vs. Saturday vs. Sunday
    const wedSlots = await request(app).get(
      `/api/facilities/POLICE_TURF/slots?date=${futureWednesday}`
    );
    expect(wedSlots.status).toBe(200);
    const wed08 = wedSlots.body.data.slots.find((s: any) => s.start_time === '08:00');
    expect(wed08.day_type).toBe('WEEKDAY');
    expect(wed08.is_weekend_rate_applied).toBe(false);
    expect(wed08.effective_public_rate).toBe(1000);
    expect(wed08.effective_govt_rate).toBe(1000);

    for (const wkndDate of [futureSaturday, futureSunday]) {
      const wkndSlots = await request(app).get(
        `/api/facilities/POLICE_TURF/slots?date=${wkndDate}`
      );
      expect(wkndSlots.status).toBe(200);
      const s08 = wkndSlots.body.data.slots.find((s: any) => s.start_time === '08:00');
      const s09 = wkndSlots.body.data.slots.find((s: any) => s.start_time === '09:00');
      const s19 = wkndSlots.body.data.slots.find((s: any) => s.start_time === '19:00');
      const s16 = wkndSlots.body.data.slots.find((s: any) => s.start_time === '16:00');

      expect(s08.day_type).toBe('WEEKEND');
      expect(s08.is_weekend_rate_applied).toBe(true);
      expect(s08.effective_public_rate).toBe(2200);
      expect(s08.effective_govt_rate).toBe(1400);

      expect(s09.is_weekend_rate_applied).toBe(true);
      expect(s09.effective_public_rate).toBe(2000);
      expect(s09.effective_govt_rate).toBe(2000);

      // Floodlight Prime falls back cleanly to standard slot override (₹3,000)
      expect(s19.is_weekend_rate_applied).toBe(false);
      expect(s19.effective_public_rate).toBe(3000);

      // Daytime Off-Peak Sat-Sun uses official weekend rate (₹500)
      expect(s16.is_weekend_rate_applied).toBe(true);
      expect(s16.effective_public_rate).toBe(500);
    }

    // 6. Book & settle on Saturday (PUBLIC -> ₹2,200 + 18% GST = ₹2,596.00)
    const satReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', publicCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureSaturday,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'FULL',
      });
    expect(satReserve.status).toBe(201);
    expect(satReserve.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '2200.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '2200.00',
      gst_rate: 18,
      gst_amount: '396.00',
      final_total_paid: '2596.00',
    });

    const satSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', publicCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: satReserve.body.data.booking.id,
      });
    expect(satSettle.status).toBe(201);
    expect(satSettle.body.data.receipt.pricing_breakdown.final_total_paid).toBe('2596.00');

    // 7. Book on Sunday (GOVT -> ₹2,200 std, ₹800 concession, ₹1,400 taxable + ₹252 GST = ₹1,652.00)
    const sunReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureSunday,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'FULL',
      });
    expect(sunReserve.status).toBe(201);
    expect(sunReserve.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '2200.00',
      concession_discount: '800.00',
      concession_percent: 36.4,
      taxable_subtotal: '1400.00',
      gst_rate: 18,
      gst_amount: '252.00',
      final_total_paid: '1652.00',
    });

    // 8. Bulk weekend pricing update on AFTERNOON band updates all afternoon slots cleanly
    const bulkRes = await request(app)
      .patch(`/api/admin/facilities/${turfId}/slots/pricing`)
      .set('Cookie', adminCookie)
      .send({
        time_band: 'AFTERNOON',
        date: futureSaturday,
        weekend_public_rate_override: 1600,
        weekend_govt_rate_override: 1050,
        revision_reason: 'Weekend afternoon promotional tariff',
      });
    expect(bulkRes.status).toBe(200);
    expect(bulkRes.body.data.affected_count).toBeGreaterThanOrEqual(4);
    const updated13 = bulkRes.body.data.updated_slots.find((s: any) => s.start_time === '13:00');
    expect(updated13.effective_weekend_public_rate).toBe(1600);
    expect(updated13.effective_weekend_govt_rate).toBe(1050);
  });
});
