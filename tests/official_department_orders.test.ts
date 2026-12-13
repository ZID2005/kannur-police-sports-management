import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import { formatDateOnly, getTodayIstDateStr, parseDateOnly } from '../src/utils/time';
import { buildBookingIcsContent } from '../frontend/src/utils/calendarExport';

function computeFutureThursdayIst(minDaysAhead = 7): string {
  const base = parseDateOnly(getTodayIstDateStr());
  base.setUTCDate(base.getUTCDate() + minDaysAhead);
  const offsetToThursday = (4 - base.getUTCDay() + 7) % 7;
  base.setUTCDate(base.getUTCDate() + offsetToThursday);
  return formatDateOnly(base);
}

function addDaysUtc(dateStr: string, days: number): string {
  const dt = parseDateOnly(dateStr);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatDateOnly(dt);
}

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

async function registerUser(
  username: string,
  fullName: string,
  role: 'PUBLIC' | 'GOVT_PERSONNEL'
): Promise<string[]> {
  const res = await request(app).post('/api/auth/register').send({
    username,
    password: 'OfficialOrder@2026!',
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

describe('Official Kannur City Police District Orders (DO No. 704/2025/KC, DO No. 734/2026/KC) & Police Turf Rate Chart', () => {
  // Dynamically computed future week starting on a Thursday at least 7 days ahead of today (IST)
  // so it never overlaps seeded relative demo blocks on today/tomorrow regardless of run date.
  const thuDate = computeFutureThursdayIst(7);
  const friDate = addDaysUtc(thuDate, 1);
  const satDate = addDaysUtc(thuDate, 2);
  const sunDate = addDaysUtc(thuDate, 3);
  const monDate = addDaysUtc(thuDate, 4);
  const tueDate = addDaysUtc(thuDate, 5);
  const wedDate = addDaysUtc(thuDate, 6);

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  // ---------------------------------------------------------------------------
  // 1. Parade Ground Friday Morning Auto-Block (IST Timezone Verification)
  // ---------------------------------------------------------------------------
  it('reliably auto-blocks Friday morning 06:00–10:00 (2026-12-11) in /slots, /availability-summary, and /reserve while keeping Friday 10:00+ and non-Fridays open', async () => {
    const memberCookie = await registerUser('do_fri_member', 'Arunima K', 'PUBLIC');

    const friSlotsRes = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/slots?date=${friDate}`
    );
    expect(friSlotsRes.status).toBe(200);
    expect(friSlotsRes.body.data.day_of_week).toBe(5);
    const friSlots: any[] = friSlotsRes.body.data.slots;
    expect(friSlots).toHaveLength(16); // Exact 16 hourly slots 06:00–22:00

    for (const hourStr of ['06:00', '07:00', '08:00', '09:00']) {
      const slot = friSlots.find((s) => s.start_time === hourStr);
      expect(slot).toBeDefined();
      expect(slot.status).toBe('ALREADY_BOOKED');
      expect(slot.is_weekly_block).toBe(true);
      expect(slot.operational_status).toBe('RESERVED_DEPARTMENT');
      expect(slot.operational_reason).toBe(
        'Weekly Friday Parade — Entry prohibited until 10:00 AM (DO No. 704/2025/KC)'
      );
    }

    // 10:00+ on Friday remains AVAILABLE
    for (const openHour of ['10:00', '16:00', '18:00', '21:00']) {
      const slot = friSlots.find((s) => s.start_time === openHour);
      expect(slot.status).toBe('AVAILABLE');
      expect(slot.is_weekly_block).toBe(false);
    }

    // 7-day /availability-summary reflects 12 open slots on Friday vs 16 on Thursday & Saturday
    const summaryRes = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/availability-summary?start_date=${thuDate}&days=3`
    );
    expect(summaryRes.status).toBe(200);
    const summary = summaryRes.body.data.summary;
    const thuSummary = summary.find((d: any) => d.date === thuDate);
    const friSummary = summary.find((d: any) => d.date === friDate);
    const satSummary = summary.find((d: any) => d.date === satDate);

    expect(thuSummary.total_slots).toBe(16);
    expect(thuSummary.open_slots).toBe(16);
    expect(friSummary.total_slots).toBe(16);
    expect(friSummary.open_slots).toBe(12);
    expect(satSummary.open_slots).toBe(16);

    // Reserve on Friday morning returns HTTP 409 WEEKLY_BLOCK_CONFLICT
    const blockedRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: friDate,
        start_time: '07:00',
        end_time: '08:00',
      });
    expect(blockedRes.status).toBe(409);
    expect(blockedRes.body.errorCode).toBe('WEEKLY_BLOCK_CONFLICT');
    expect(blockedRes.body.message).toContain('DO No. 704/2025/KC');

    // Reserve on Friday 10:00–12:00 succeeds cleanly
    const friOpenRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: friDate,
        start_time: '10:00',
        end_time: '12:00',
      });
    expect(friOpenRes.status).toBe(201);

    // Non-Friday (Saturday 06:00–07:00) succeeds cleanly
    const satOpenRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: satDate,
        start_time: '06:00',
        end_time: '07:00',
      });
    expect(satOpenRes.status).toBe(201);
  });

  // ---------------------------------------------------------------------------
  // 2. Football Ground Official Tiers, Mixed-Band Multi-Hour Math,
  //    Synthetic Track 6-Month Pass (Public/Govt/Police Waiver ₹0) & Non-Blocking Check-In
  // ---------------------------------------------------------------------------
  it('enforces official Football Ground hourly tiers, mixed-band multi-hour math, Synthetic Track 6-month pass tiers (incl. ₹0 Police waiver), and non-blocking Track Check-In coexisting with Football bookings', async () => {
    const pubCookie = await registerUser('do_fb_pub', 'Vishnu Dev', 'PUBLIC');
    const govtCookie = await registerUser('do_fb_govt', 'Anitha Nair', 'GOVT_PERSONNEL');
    const policeCookie = await registerUser('do_fb_police', 'ASI Manoj Kumar', 'GOVT_PERSONNEL');

    // 1. Verify all 4 official hourly tiers on FOOTBALL_GROUND (DO No. 704/2025/KC)
    const slotsRes = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/slots?date=${thuDate}`
    );
    expect(slotsRes.status).toBe(200);
    const slots: any[] = slotsRes.body.data.slots;
    expect(slots).toHaveLength(16);

    expect(slots.find((s) => s.start_time === '06:00')).toMatchObject({
      pricing_tier_label: 'Morning',
      effective_public_rate: 2000,
    });
    expect(slots.find((s) => s.start_time === '12:00')).toMatchObject({
      pricing_tier_label: 'Daytime',
      effective_public_rate: 1500,
    });
    expect(slots.find((s) => s.start_time === '16:00')).toMatchObject({
      pricing_tier_label: 'Late Afternoon',
      effective_public_rate: 2500,
    });
    expect(slots.find((s) => s.start_time === '19:00')).toMatchObject({
      pricing_tier_label: 'Floodlight Prime',
      effective_public_rate: 5000,
    });

    // 2. Mixed-band multi-hour booking #1: 15:00–17:00 = Daytime (₹1,500) + Late Afternoon (₹2,500) = ₹4,000 + 18% GST (₹720) = ₹4,720
    const mix1 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: thuDate,
        start_time: '15:00',
        duration_hours: 2,
      });
    expect(mix1.status).toBe(201);
    expect(mix1.body.data.booking.pricing_tier_label).toBe('Daytime + Late Afternoon');
    expect(mix1.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '4000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '4000.00',
      gst_rate: 18,
      gst_amount: '720.00',
      final_total_paid: '4720.00',
    });

    // 3. Mixed-band multi-hour booking #2: 17:00–19:00 = Late Afternoon (₹2,500) + Floodlight Prime (₹5,000) = ₹7,500 + ₹1,350 GST = ₹8,850
    const mix2 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: thuDate,
        start_time: '17:00',
        duration_hours: 2,
      });
    expect(mix2.status).toBe(201);
    expect(mix2.body.data.booking.pricing_tier_label).toBe('Late Afternoon + Floodlight Prime');
    expect(mix2.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '7500.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '7500.00',
      gst_rate: 18,
      gst_amount: '1350.00',
      final_total_paid: '8850.00',
    });

    // 4. Synthetic Track Official 6-Month Registration Pass Tiers (DO No. 704/2025/KC)
    // 4a. Public: ₹2,000 + 18% GST (₹360) = ₹2,360
    const pubTrack = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(pubTrack.status).toBe(201);
    expect(pubTrack.body.data.membership.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '2000.00',
      gst_rate: 18,
      gst_amount: '360.00',
      final_total_paid: '2360.00',
    });
    const pubTrackSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', pubCookie)
      .send({ reference_type: 'MEMBERSHIP', reference_id: pubTrack.body.data.membership.id });
    expect(pubTrackSettle.status).toBe(201);
    expect(pubTrackSettle.body.data.membership.status).toBe('ACTIVE');

    // 4b. Other Govt Personnel: ₹1,500 + 18% GST (₹270) = ₹1,770 (25% concession)
    const govtTrack = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'BOTH',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(govtTrack.status).toBe(201);
    expect(govtTrack.body.data.membership.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '500.00',
      concession_percent: 25,
      taxable_subtotal: '1500.00',
      gst_rate: 18,
      gst_amount: '270.00',
      final_total_paid: '1770.00',
    });

    // 4c. Serving / Retired Police Personnel Fee Waiver (₹0, zero document uploads)
    const policeTrack = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', policeCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
        is_police_waiver: true,
      });
    expect(policeTrack.status).toBe(201);
    expect(policeTrack.body.data.membership.is_police_waiver).toBe(true);
    expect(policeTrack.body.data.membership.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '2000.00',
      concession_percent: 100,
      taxable_subtotal: '0.00',
      gst_rate: 18,
      gst_amount: '0.00',
      final_total_paid: '0.00',
    });

    const policeSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', policeCookie)
      .send({ reference_type: 'MEMBERSHIP', reference_id: policeTrack.body.data.membership.id });
    expect(policeSettle.status).toBe(201);
    expect(policeSettle.body.data.membership.status).toBe('ACTIVE');
    expect(policeSettle.body.data.payment.total_amount).toBe('0.00');

    // 5. Shared Non-Blocking TRACK_CHECKIN coexists with Football Ground bookings (same user & across users)
    const checkIn1 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: thuDate,
        start_time: '05:30',
        activity_mode: 'TRACK_CHECKIN',
      });
    expect(checkIn1.status).toBe(201);
    expect(checkIn1.body.data.booking.status).toBe('CONFIRMED');
    expect(checkIn1.body.data.booking.activity_mode).toBe('TRACK_CHECKIN');
    expect(checkIn1.body.data.booking.pricing_breakdown.final_total_paid).toBe('0.00');

    // Second active pass holder can ALSO check in on the exact same date & window (non-blocking)
    const checkIn2 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', policeCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: thuDate,
        start_time: '05:30',
        activity_mode: 'TRACK_CHECKIN',
      });
    expect(checkIn2.status).toBe(201);

    // Same user who checked in on the Track can STILL book Football Ground 06:00–07:00 on the same date!
    const sameDayFootball = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: thuDate,
        start_time: '06:00',
        end_time: '07:00',
      });
    expect(sameDayFootball.status).toBe(201);

    // Friday morning Track Check-In is blocked until 10:00 AM; Friday evening succeeds
    const friMorningCheckIn = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: friDate,
        start_time: '05:30',
        activity_mode: 'TRACK_CHECKIN',
      });
    expect(friMorningCheckIn.status).toBe(409);
    expect(friMorningCheckIn.body.errorCode).toBe('WEEKLY_BLOCK_CONFLICT');

    const friEveningCheckIn = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: friDate,
        start_time: '18:00',
        activity_mode: 'TRACK_CHECKIN',
      });
    expect(friEveningCheckIn.status).toBe(201);
  });

  // ---------------------------------------------------------------------------
  // 3. Athletic Meet Full-Day Hire (09:00–18:00), Tax-Free Deposit, Lock & Advisory
  // ---------------------------------------------------------------------------
  it('enforces Athletic Meet full-day 09:00–18:00 exclusive lock, tax-free refundable security deposit (Public ₹22,700 / Govt ₹11,350), and Track advisory banner', async () => {
    const pubCookie = await registerUser('do_meet_pub', 'St Joseph School', 'PUBLIC');
    const govtCookie = await registerUser('do_meet_govt', 'Govt HSS Kannur', 'GOVT_PERSONNEL');
    const otherCookie = await registerUser('do_meet_other', 'Nikhil V', 'PUBLIC');

    // 1. Public Athletic Meet on Monday 2026-12-14:
    //    Rent ₹15,000 + 18% GST (₹2,700) + Refundable Security Deposit ₹5,000 (0% GST) = ₹22,700.00
    const pubMeetRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: monDate,
        activity_mode: 'ATHLETIC_MEET',
      });
    expect(pubMeetRes.status).toBe(201);
    const pubMeet = pubMeetRes.body.data.booking;
    expect(pubMeet.start_time_formatted).toBe('09:00');
    expect(pubMeet.end_time_formatted).toBe('18:00');
    expect(pubMeet.activity_mode).toBe('ATHLETIC_MEET');
    expect(pubMeet.security_deposit).toBe('5000.00');
    expect(pubMeet.pricing_breakdown).toEqual({
      base_fee: '15000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '15000.00',
      gst_rate: 18,
      gst_amount: '2700.00', // Strictly 18% of 15,000 — NEVER on ₹5,000 deposit!
      security_deposit: '5000.00',
      final_total_paid: '22700.00',
    });

    const pubMeetSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', pubCookie)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: pubMeet.id });
    expect(pubMeetSettle.status).toBe(201);
    expect(pubMeetSettle.body.data.payment.base_amount).toBe('15000.00');
    expect(pubMeetSettle.body.data.payment.gst_amount).toBe('2700.00');
    expect(pubMeetSettle.body.data.payment.security_deposit).toBe('5000.00');
    expect(pubMeetSettle.body.data.payment.total_amount).toBe('22700.00');

    // 2. Exclusive lock: hourly booking inside 09:00–18:00 on Monday returns HTTP 409
    const conflictingHourly = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', otherCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: monDate,
        start_time: '14:00',
        end_time: '15:00',
      });
    expect(conflictingHourly.status).toBe(409);

    // 3. Public slots API surfaces Athletic Meet advisory banner for Walking/Running users on that date
    const monSlotsRes = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/slots?date=${monDate}`
    );
    expect(monSlotsRes.status).toBe(200);
    expect(monSlotsRes.body.data.athletic_meet_scheduled).toBe(true);
    expect(monSlotsRes.body.data.athletic_meet_advisory).toBe(
      'Athletic Meet Scheduled (09:00–18:00) — Individual track access may have variations'
    );

    // 4. Govt Athletic Meet on Tuesday 2026-12-15:
    //    Rent ₹7,500 (50% off ₹15,000) + 18% GST (₹1,350) + Refundable Security Deposit ₹2,500 (0% GST) = ₹11,350.00
    const govtMeetRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: tueDate,
        activity_mode: 'ATHLETIC_MEET',
      });
    expect(govtMeetRes.status).toBe(201);
    expect(govtMeetRes.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '15000.00',
      concession_discount: '7500.00',
      concession_percent: 50,
      taxable_subtotal: '7500.00',
      gst_rate: 18,
      gst_amount: '1350.00', // Strictly 18% of 7,500 — NEVER on ₹2,500 deposit!
      security_deposit: '2500.00',
      final_total_paid: '11350.00',
    });

    // 5. Attempting Athletic Meet on a date with an existing Football booking in 09:00–18:00 returns HTTP 409
    await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', otherCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: wedDate,
        start_time: '11:00',
        end_time: '12:00',
      })
      .expect(201);

    const blockedMeetRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: wedDate,
        activity_mode: 'ATHLETIC_MEET',
      });
    expect(blockedMeetRes.status).toBe(409);

    // 6. Athletic Meet on Friday (2026-12-11) detects the Friday Morning Parade overlap (09:00–10:00 AM) and rejects cleanly with 409 WEEKLY_BLOCK_CONFLICT
    const friSlotsCheck = await request(app).get(
      `/api/facilities/FOOTBALL_GROUND/slots?date=${friDate}`
    );
    expect(friSlotsCheck.status).toBe(200);
    const fri09Slot = friSlotsCheck.body.data.slots.find((s: any) => s.start_time === '09:00');
    expect(fri09Slot.is_weekly_block).toBe(true);
    expect(fri09Slot.status).toBe('ALREADY_BOOKED');

    const friMeetRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: friDate,
        activity_mode: 'ATHLETIC_MEET',
      });
    expect(friMeetRes.status).toBe(409);
    expect(friMeetRes.body.errorCode).toBe('WEEKLY_BLOCK_CONFLICT');
    expect(friMeetRes.body.message).toContain('Weekly Friday Parade');
  });

  // ---------------------------------------------------------------------------
  // 4. Indoor Badminton Court (DO No. 734/2026/KC, GST INCLUSIVE)
  // ---------------------------------------------------------------------------
  it('enforces Indoor Badminton 7×90-min slots, 10-cap / min-8 batch, Govt-only 17:30–19:00 slot (403 for PUBLIC), one-time ₹1,000 admission fee, and exclusive off-slot Tournament Hire', async () => {
    const pubCookie = await registerUser('do_badm_pub', 'Kavya Menon', 'PUBLIC');
    const govtCookie = await registerUser('do_badm_govt', 'Biju Thomas', 'GOVT_PERSONNEL');

    // 1. Inspect exact 7 official 90-minute slots & metadata
    const slotsRes = await request(app)
      .get(`/api/facilities/BADMINTON_COURT/slots?date=${thuDate}`)
      .set('Cookie', pubCookie);
    expect(slotsRes.status).toBe(200);
    expect(slotsRes.body.data.facility.gst_mode).toBe('INCLUSIVE');
    expect(slotsRes.body.data.facility.booking_lock_mode).toBe('SHARED_CAPACITY');
    expect(slotsRes.body.data.facility.slot_capacity).toBe(10);
    expect(slotsRes.body.data.user_badminton_admission_paid).toBe(false);

    const slots: any[] = slotsRes.body.data.slots;
    expect(slots.map((s) => `${s.start_time}-${s.end_time}`)).toEqual([
      '05:00-06:30',
      '06:30-08:00',
      '08:00-09:30',
      '09:30-11:00',
      '17:30-19:00',
      '19:00-20:30',
      '20:30-22:00',
    ]);
    for (const s of slots) {
      expect(s.max_capacity).toBe(10);
      expect(s.min_batch_members).toBe(8);
    }

    const govtReservedSlot = slots.find((s) => s.start_time === '17:30');
    expect(govtReservedSlot.restricted_to_role).toBe('GOVT_PERSONNEL');
    expect(govtReservedSlot.effective_govt_rate).toBe(600);

    // 2. PUBLIC user attempting 17:30–19:00 Govt Employees Reserved slot -> HTTP 403 SLOT_ROLE_RESTRICTED
    const pubForbidden = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: thuDate,
        start_time: '17:30',
        end_time: '19:00',
      });
    expect(pubForbidden.status).toBe(403);
    expect(pubForbidden.body.errorCode).toBe('SLOT_ROLE_RESTRICTED');

    // 3. GOVT_PERSONNEL user first enrollment on 17:30–19:00:
    //    ₹600/mo batch + ₹1,000 one-time admission = ₹1,600 incl. 18% GST (1355.93 + 244.07)
    const govtFirst = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: thuDate,
        start_time: '17:30',
        end_time: '19:00',
      });
    expect(govtFirst.status).toBe(201);
    expect(govtFirst.body.data.booking.admission_fee).toBe('1000.00');
    expect(govtFirst.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '1600.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1355.93',
      gst_rate: 18,
      gst_amount: '244.07',
      admission_fee: '1000.00',
      final_total_paid: '1600.00',
    });

    await request(app)
      .post('/api/payments/settle')
      .set('Cookie', govtCookie)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: govtFirst.body.data.booking.id })
      .expect(201);

    // Verify user_badminton_admission_paid is now true!
    const afterSettleSlots = await request(app)
      .get(`/api/facilities/BADMINTON_COURT/slots?date=${monDate}`)
      .set('Cookie', govtCookie);
    expect(afterSettleSlots.body.data.user_badminton_admission_paid).toBe(true);

    // 4. Subsequent enrollment by same GOVT user charges ₹0 admission fee (ONLY ₹600.00 incl. 18% GST!)
    const govtRenewal = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: monDate,
        start_time: '17:30',
        end_time: '19:00',
      });
    expect(govtRenewal.status).toBe(201);
    expect(govtRenewal.body.data.booking.admission_fee).toBe('0.00');
    expect(govtRenewal.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '600.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '508.47',
      gst_rate: 18,
      gst_amount: '91.53',
      final_total_paid: '600.00',
    });

    // 5. Exclusive Tournament Hire (Up to 4 Hours, dedicated 11:00–17:30 off-slot window)
    // 5a. Reject overlap with regular morning/evening batches (409 TOURNAMENT_WINDOW_CONFLICT)
    const invalidWindow = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: thuDate,
        start_time: '10:00',
        duration_hours: 2,
        activity_mode: 'TOURNAMENT_HIRE',
      });
    expect(invalidWindow.status).toBe(409);
    expect(invalidWindow.body.errorCode).toBe('TOURNAMENT_WINDOW_CONFLICT');

    // Reject tournament duration > 4 hours (400 TOURNAMENT_DURATION_EXCEEDED)
    const tooLongTourney = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: thuDate,
        start_time: '11:00',
        end_time: '16:00',
        activity_mode: 'TOURNAMENT_HIRE',
      });
    expect(tooLongTourney.status).toBe(400);
    expect(tooLongTourney.body.errorCode).toBe('TOURNAMENT_DURATION_EXCEEDED');

    // 5b. Public Tournament Hire 11:00–15:00 = ₹3,000 incl. 18% GST (no admission fee)
    const pubTourn = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', pubCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: thuDate,
        start_time: '11:00',
        duration_hours: 4,
        activity_mode: 'TOURNAMENT_HIRE',
      });
    expect(pubTourn.status).toBe(201);
    expect(pubTourn.body.data.booking.activity_mode).toBe('TOURNAMENT_HIRE');
    expect(pubTourn.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '3000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '2542.37',
      gst_rate: 18,
      gst_amount: '457.63',
      final_total_paid: '3000.00',
    });

    // Overlapping tournament hire returns HTTP 409 (EXCLUSIVE lock)
    const overlapTourn = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: thuDate,
        start_time: '13:00',
        duration_hours: 3,
        activity_mode: 'TOURNAMENT_HIRE',
      });
    expect(overlapTourn.status).toBe(409);

    // 5c. Govt Tournament Hire on Monday 11:00–15:00 = ₹2,000 incl. 18% GST (₹1,000 concession)
    const govtTourn = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: monDate,
        start_time: '11:00',
        duration_hours: 4,
        activity_mode: 'TOURNAMENT_HIRE',
      });
    expect(govtTourn.status).toBe(201);
    expect(govtTourn.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '3000.00',
      concession_discount: '1000.00',
      concession_percent: 33.3,
      taxable_subtotal: '1694.92',
      gst_rate: 18,
      gst_amount: '305.08',
      final_total_paid: '2000.00',
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Kannur City Police Turf Weekday vs. Weekend Rates + Midnight 23:00–24:00 + .ics Rollover
  // ---------------------------------------------------------------------------
  it('enforces Police Turf Weekday vs. Weekend Full/Half rates across all 4 bands, supports 23:00–24:00 midnight booking, and rolls .ics DTEND to 00:00 next day', async () => {
    const memberCookie = await registerUser('do_turf_member', 'Sreejith R', 'PUBLIC');

    // 1. Inspect Weekday (Thu 2026-12-10) vs. Weekend (Sat 2026-12-12) across all 18 hourly slots 06:00–24:00
    const wkdyRes = await request(app).get(
      `/api/facilities/POLICE_TURF/slots?date=${thuDate}`
    );
    const wkndRes = await request(app).get(
      `/api/facilities/POLICE_TURF/slots?date=${satDate}`
    );
    expect(wkdyRes.status).toBe(200);
    expect(wkndRes.status).toBe(200);

    const wkdySlots: any[] = wkdyRes.body.data.slots;
    const wkndSlots: any[] = wkndRes.body.data.slots;
    expect(wkdySlots).toHaveLength(18);
    expect(wkndSlots).toHaveLength(18);
    expect(wkdySlots[0].start_time).toBe('06:00');
    expect(wkdySlots[17].start_time).toBe('23:00');
    expect(wkdySlots[17].end_time).toBe('24:00');

    // Morning (06:00–10:00): Mon–Fri ₹1,000 / ₹750 | Sat–Sun ₹1,200 / ₹800
    expect(wkdySlots.find((s) => s.start_time === '07:00')).toMatchObject({
      effective_public_rate: 1000,
      effective_half_court_public_rate: 750,
    });
    expect(wkndSlots.find((s) => s.start_time === '07:00')).toMatchObject({
      effective_public_rate: 1200,
      effective_half_court_public_rate: 800,
    });

    // Daytime Off-Peak (10:00–17:00): Mon–Fri ₹450 / ₹350 | Sat–Sun ₹500 / ₹375
    expect(wkdySlots.find((s) => s.start_time === '12:00')).toMatchObject({
      effective_public_rate: 450,
      effective_half_court_public_rate: 350,
    });
    expect(wkndSlots.find((s) => s.start_time === '12:00')).toMatchObject({
      effective_public_rate: 500,
      effective_half_court_public_rate: 375,
    });

    // Twilight (17:00–18:00): Mon–Fri ₹900 / ₹700 | Sat–Sun ₹1,000 / ₹750
    expect(wkdySlots.find((s) => s.start_time === '17:00')).toMatchObject({
      effective_public_rate: 900,
      effective_half_court_public_rate: 700,
    });
    expect(wkndSlots.find((s) => s.start_time === '17:00')).toMatchObject({
      effective_public_rate: 1000,
      effective_half_court_public_rate: 750,
    });

    // Floodlight Prime (18:00–24:00): Mon–Fri & Sat–Sun ₹3,000 Full / ₹1,500 Half
    for (const list of [wkdySlots, wkndSlots]) {
      expect(list.find((s) => s.start_time === '23:00')).toMatchObject({
        end_time: '24:00',
        effective_public_rate: 3000,
        effective_half_court_public_rate: 1500,
      });
    }

    // 2. Book & settle the 23:00–24:00 midnight slot (HALF_A = ₹1,500 + 18% GST ₹270 = ₹1,770)
    const midnightReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: satDate,
        start_time: '23:00',
        end_time: '24:00',
        court_partition: 'HALF_A',
      });
    expect(midnightReserve.status).toBe(201);
    const midnightBooking = midnightReserve.body.data.booking;
    expect(midnightBooking.start_time_formatted).toBe('23:00');
    expect(midnightBooking.end_time_formatted).toBe('24:00');
    expect(midnightBooking.duration_hours).toBe(1);
    expect(midnightBooking.pricing_breakdown).toEqual({
      base_fee: '1500.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1500.00',
      gst_rate: 18,
      gst_amount: '270.00',
      final_total_paid: '1770.00',
    });

    const midnightSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', memberCookie)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: midnightBooking.id });
    expect(midnightSettle.status).toBe(201);

    // 3. RFC 5545 .ics export rolls 23:00–24:00 on Saturday cleanly to 00:00 on Sunday (IST)
    const ics = buildBookingIcsContent({
      bookingReference: midnightBooking.booking_code,
      venueName: 'Kannur City Police Turf',
      courtModeLabel: 'Half Court A (5s)',
      bookingDateIso: satDate,
      startTime: '23:00',
      endTime: '24:00',
      receiptNo: midnightSettle.body.data.payment.receipt_no,
      status: 'CONFIRMED',
      dtStamp: new Date(`${satDate}T10:00:00.000Z`),
    });

    expect(ics).toContain('TZID:Asia/Kolkata');
    expect(ics).toContain(`DTSTART;TZID=Asia/Kolkata:${satDate.replace(/-/g, '')}T230000`);
    expect(ics).toContain(`DTEND;TZID=Asia/Kolkata:${sunDate.replace(/-/g, '')}T000000`);
    expect(ics).not.toContain('T240000');
    expect(ics).not.toContain('24:00');
  });

  // ---------------------------------------------------------------------------
  // 6. Strict IST (Asia/Kolkata) Past-Slot & Past-Date Cutoff (Fake Clock)
  // ---------------------------------------------------------------------------
  describe('Strict IST (Asia/Kolkata) Past-Slot & Past-Date Cutoff', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('at 21:15 IST on a weekday, marks earlier Today slots as PAST, excludes them from open_slots, rejects past reserves (400 PAST_SLOT_NOT_ALLOWED), while keeping 22:00/23:00 Turf, tomorrow morning, and Admin slots open', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // Future Thursday at 21:15 IST (15:45 UTC)
      vi.setSystemTime(new Date(`${thuDate}T21:15:00+05:30`));
      activeDb = createInMemoryPrisma();

      const memberCookie = await registerUser('ist_late_member', 'Nikhil V', 'PUBLIC');
      const adminLogin = await request(app)
        .post('/api/auth/login')
        .send({ username: 'insp_rajeev', password: 'KcpAdmin@2026!' });
      expect(adminLogin.status).toBe(200);
      const adminCookie = adminLogin.headers['set-cookie'];

      // 1. Football Ground (06:00–22:00) on Today at 21:15 IST -> ALL 16 slots are PAST
      const fbSlotsRes = await request(app).get(
        `/api/facilities/FOOTBALL_GROUND/slots?date=${thuDate}`
      );
      expect(fbSlotsRes.status).toBe(200);
      expect(fbSlotsRes.body.data.server_ist_date).toBe(thuDate);
      expect(fbSlotsRes.body.data.server_ist_minutes).toBe(21 * 60 + 15);
      const fbSlot07 = fbSlotsRes.body.data.slots.find((s: any) => s.start_time === '07:00');
      const fbSlot21 = fbSlotsRes.body.data.slots.find((s: any) => s.start_time === '21:00');
      expect(fbSlot07).toMatchObject({
        status: 'PAST',
        is_past: true,
        is_available: false,
        operational_status: 'PAST',
        operational_label: 'Passed',
        remaining_capacity: 0,
      });
      expect(fbSlot21).toMatchObject({
        status: 'PAST',
        is_past: true,
        is_available: false,
      });

      // Football Ground /availability-summary: Today open_slots = 0 (UNAVAILABLE); Tomorrow (Fri) open_slots = 12
      const fbSummaryRes = await request(app).get(
        `/api/facilities/FOOTBALL_GROUND/availability-summary?start_date=${thuDate}&days=2`
      );
      expect(fbSummaryRes.status).toBe(200);
      expect(fbSummaryRes.body.data.summary[0]).toMatchObject({
        date: thuDate,
        open_slots: 0,
        total_slots: 16,
        status: 'UNAVAILABLE',
      });
      expect(fbSummaryRes.body.data.summary[1]).toMatchObject({
        date: friDate,
        open_slots: 12,
        total_slots: 16,
        status: 'OPEN',
      });

      // 2. Police Turf (06:00–24:00) on Today at 21:15 IST -> 06:00–21:00 PAST, 22:00 & 23:00 AVAILABLE
      const turfSlotsRes = await request(app).get(
        `/api/facilities/POLICE_TURF/slots?date=${thuDate}`
      );
      expect(turfSlotsRes.status).toBe(200);
      const turfSlot07 = turfSlotsRes.body.data.slots.find((s: any) => s.start_time === '07:00');
      const turfSlot22 = turfSlotsRes.body.data.slots.find((s: any) => s.start_time === '22:00');
      const turfSlot23 = turfSlotsRes.body.data.slots.find((s: any) => s.start_time === '23:00');
      expect(turfSlot07).toMatchObject({ status: 'PAST', is_past: true, is_available: false });
      expect(turfSlot22).toMatchObject({ status: 'AVAILABLE', is_past: false, is_available: true });
      expect(turfSlot23).toMatchObject({ status: 'AVAILABLE', is_past: false, is_available: true });

      // Police Turf /availability-summary: Today has exactly 2 open slots (22:00 & 23:00 -> FILLING_FAST)
      const turfSummaryRes = await request(app).get(
        `/api/facilities/POLICE_TURF/availability-summary?start_date=${thuDate}&days=2`
      );
      expect(turfSummaryRes.status).toBe(200);
      expect(turfSummaryRes.body.data.summary[0]).toMatchObject({
        date: thuDate,
        open_slots: 2,
        total_slots: 18,
        status: 'FILLING_FAST',
      });
      expect(turfSummaryRes.body.data.summary[1]).toMatchObject({
        date: friDate,
        open_slots: 18,
        total_slots: 18,
        status: 'OPEN',
      });

      // 3. Past reservations on Today rejected with HTTP 400 PAST_SLOT_NOT_ALLOWED
      const pastFootballRes = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'FOOTBALL_GROUND',
          booking_date: thuDate,
          start_time: '07:00',
          end_time: '08:00',
          court_partition: 'FULL',
        });
      expect(pastFootballRes.status).toBe(400);
      expect(pastFootballRes.body.errorCode).toBe('PAST_SLOT_NOT_ALLOWED');

      const pastAthleticMeetRes = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'FOOTBALL_GROUND',
          booking_date: thuDate,
          activity_mode: 'ATHLETIC_MEET',
        });
      expect(pastAthleticMeetRes.status).toBe(400);
      expect(pastAthleticMeetRes.body.errorCode).toBe('PAST_SLOT_NOT_ALLOWED');

      const pastTournamentRes = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'BADMINTON_COURT',
          booking_date: thuDate,
          start_time: '11:00',
          end_time: '15:00',
          duration_hours: 4,
          activity_mode: 'TOURNAMENT_HIRE',
        });
      expect(pastTournamentRes.status).toBe(400);
      expect(pastTournamentRes.body.errorCode).toBe('PAST_SLOT_NOT_ALLOWED');

      // 4. Upcoming Today slots (22:00–23:00 & 23:00–24:00 Police Turf) and tomorrow morning remain bookable
      const lateTurf22 = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'POLICE_TURF',
          booking_date: thuDate,
          start_time: '22:00',
          end_time: '23:00',
          court_partition: 'FULL',
        });
      expect(lateTurf22.status).toBe(201);

      const lateTurf23 = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'POLICE_TURF',
          booking_date: thuDate,
          start_time: '23:00',
          end_time: '24:00',
          court_partition: 'FULL',
        });
      expect(lateTurf23.status).toBe(201);

      const tomorrowMorningTurf = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'POLICE_TURF',
          booking_date: friDate,
          start_time: '07:00',
          end_time: '08:00',
          court_partition: 'FULL',
        });
      expect(tomorrowMorningTurf.status).toBe(201);

      // 5. Admin Facilities & Slot Manager still exposes all recurring slots across all hours
      const adminFacilitiesRes = await request(app)
        .get(`/api/admin/facilities?date=${thuDate}`)
        .set('Cookie', adminCookie);
      expect(adminFacilitiesRes.status).toBe(200);
      const adminFootball = adminFacilitiesRes.body.data.facilities.find(
        (f: any) => f.code === 'FOOTBALL_GROUND'
      );
      const adminTurf = adminFacilitiesRes.body.data.facilities.find(
        (f: any) => f.code === 'POLICE_TURF'
      );
      expect(adminFootball.slots).toHaveLength(16);
      expect(adminTurf.slots).toHaveLength(18);
    });

    it('rejects past calendar dates (yesterday) with HTTP 400 PAST_SLOT_NOT_ALLOWED across all booking types and flags them PAST in /slots and /availability-summary', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // Today = future Thursday 10:00 IST -> Yesterday = Wednesday (thuDate - 1 day)
      vi.setSystemTime(new Date(`${thuDate}T10:00:00+05:30`));
      activeDb = createInMemoryPrisma();

      const yesterdayDate = addDaysUtc(thuDate, -1);
      const memberCookie = await registerUser('ist_past_date_member', 'Meera T', 'PUBLIC');

      // Activate a Synthetic Track pass so TRACK_CHECKIN hits the date cutoff cleanly
      const memApply = await request(app)
        .post('/api/memberships/apply')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'SYNTHETIC_TRACK',
          duration_months: 6,
          session_window: 'MORNING',
          instant_checkout: true,
          declaration_accepted: true,
        });
      expect(memApply.status).toBe(201);
      const memSettle = await request(app)
        .post('/api/payments/settle')
        .set('Cookie', memberCookie)
        .send({ reference_type: 'MEMBERSHIP', reference_id: memApply.body.data.membership.id });
      expect(memSettle.status).toBe(201);

      // /slots on yesterday flags every slot PAST + is_past_date = true
      const yestSlotsRes = await request(app).get(
        `/api/facilities/POLICE_TURF/slots?date=${yesterdayDate}`
      );
      expect(yestSlotsRes.status).toBe(200);
      expect(yestSlotsRes.body.data.is_past_date).toBe(true);
      expect(
        yestSlotsRes.body.data.slots.every(
          (s: any) => s.status === 'PAST' && s.is_past === true && s.is_available === false
        )
      ).toBe(true);

      // /availability-summary marks yesterday open_slots = 0, status = UNAVAILABLE
      const yestSummaryRes = await request(app).get(
        `/api/facilities/POLICE_TURF/availability-summary?start_date=${yesterdayDate}&days=2`
      );
      expect(yestSummaryRes.status).toBe(200);
      expect(yestSummaryRes.body.data.summary[0]).toMatchObject({
        date: yesterdayDate,
        open_slots: 0,
        status: 'UNAVAILABLE',
      });

      // Rejects REGULAR, ATHLETIC_MEET, TOURNAMENT_HIRE, and TRACK_CHECKIN on yesterday
      const payloads = [
        {
          facility_code: 'POLICE_TURF',
          booking_date: yesterdayDate,
          start_time: '18:00',
          end_time: '19:00',
          court_partition: 'FULL',
        },
        {
          facility_code: 'FOOTBALL_GROUND',
          booking_date: yesterdayDate,
          activity_mode: 'ATHLETIC_MEET',
        },
        {
          facility_code: 'BADMINTON_COURT',
          booking_date: yesterdayDate,
          start_time: '11:00',
          end_time: '14:00',
          duration_hours: 3,
          activity_mode: 'TOURNAMENT_HIRE',
        },
        {
          facility_code: 'FOOTBALL_GROUND',
          booking_date: yesterdayDate,
          start_time: '05:30',
          end_time: '09:00',
          activity_mode: 'TRACK_CHECKIN',
        },
      ];

      for (const payload of payloads) {
        const res = await request(app)
          .post('/api/bookings/reserve')
          .set('Cookie', memberCookie)
          .send(payload);
        expect(res.status).toBe(400);
        expect(res.body.errorCode).toBe('PAST_SLOT_NOT_ALLOWED');
      }
    });

    it('allows Walking & Track check-in during an in-progress window (07:00 IST for 05:30–09:00) and rejects once the window ends (10:00 IST)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // 07:00 IST on future Thursday -> inside Morning 05:30–09:00 window
      vi.setSystemTime(new Date(`${thuDate}T07:00:00+05:30`));
      activeDb = createInMemoryPrisma();

      const memberCookie = await registerUser('ist_track_window_user', 'Deepthi N', 'PUBLIC');
      const memApply = await request(app)
        .post('/api/memberships/apply')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'SYNTHETIC_TRACK',
          duration_months: 6,
          session_window: 'MORNING',
          instant_checkout: true,
          declaration_accepted: true,
        });
      expect(memApply.status).toBe(201);
      const memSettle = await request(app)
        .post('/api/payments/settle')
        .set('Cookie', memberCookie)
        .send({ reference_type: 'MEMBERSHIP', reference_id: memApply.body.data.membership.id });
      expect(memSettle.status).toBe(201);

      // At 07:00 IST: in-progress Morning (05:30–09:00) check-in MUST SUCCEED
      const inProgressRes = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'FOOTBALL_GROUND',
          booking_date: thuDate,
          start_time: '05:30',
          end_time: '09:00',
          activity_mode: 'TRACK_CHECKIN',
        });
      expect(inProgressRes.status).toBe(201);
      expect(inProgressRes.body.data.booking.activity_mode).toBe('TRACK_CHECKIN');

      // Advance IST clock to 10:00 IST -> Morning (05:30–09:00) has ENDED, Evening (18:00–21:00) is UPCOMING
      vi.setSystemTime(new Date(`${thuDate}T10:00:00+05:30`));

      const endedMorningRes = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'FOOTBALL_GROUND',
          booking_date: thuDate,
          start_time: '05:30',
          end_time: '09:00',
          activity_mode: 'TRACK_CHECKIN',
        });
      expect(endedMorningRes.status).toBe(400);
      expect(endedMorningRes.body.errorCode).toBe('PAST_SLOT_NOT_ALLOWED');

      const upcomingEveningRes = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'FOOTBALL_GROUND',
          booking_date: thuDate,
          start_time: '18:00',
          end_time: '21:00',
          activity_mode: 'TRACK_CHECKIN',
        });
      expect(upcomingEveningRes.status).toBe(201);

      // Advance IST clock to 21:15 IST (>12h later, refresh JWT session) -> Evening (18:00–21:00) has now ENDED too
      vi.setSystemTime(new Date(`${thuDate}T21:15:00+05:30`));
      const refreshedLogin = await request(app).post('/api/auth/login').send({
        username: 'ist_track_window_user',
        password: 'OfficialOrder@2026!',
      });
      expect(refreshedLogin.status).toBe(200);
      const refreshedCookie = refreshedLogin.headers['set-cookie'];

      const endedEveningRes = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', refreshedCookie)
        .send({
          facility_code: 'FOOTBALL_GROUND',
          booking_date: thuDate,
          start_time: '18:00',
          end_time: '21:00',
          activity_mode: 'TRACK_CHECKIN',
        });
      expect(endedEveningRes.status).toBe(400);
      expect(endedEveningRes.body.errorCode).toBe('PAST_SLOT_NOT_ALLOWED');
    });

    it('serves all 7 official 90-minute Badminton slots with IST PAST vs OPEN statuses, enrolled_count/10, Govt-only 17:30–19:00, exact 7-day summary counts (7 future, 0 at 21:54 IST), and strict 17:30 Tournament cap', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // Future Thursday at 21:54 IST -> all 7 Today batches (last starts 20:30) have passed
      vi.setSystemTime(new Date(`${thuDate}T21:54:00+05:30`));
      activeDb = createInMemoryPrisma();

      const memberCookie = await registerUser('badm_cap_member', 'Sreelakshmi K', 'PUBLIC');

      // 1a. Today (2026-12-10) at 21:54 IST -> all 7 official 90-min slots returned as PAST
      const todayBadmRes = await request(app).get(
        `/api/facilities/BADMINTON_COURT/slots?date=${thuDate}`
      );
      expect(todayBadmRes.status).toBe(200);
      const todayBadmSlots: any[] = todayBadmRes.body.data.slots;
      expect(todayBadmSlots).toHaveLength(7);
      expect(todayBadmSlots.map((s) => `${s.start_time}-${s.end_time}`)).toEqual([
        '05:00-06:30',
        '06:30-08:00',
        '08:00-09:30',
        '09:30-11:00',
        '17:30-19:00',
        '19:00-20:30',
        '20:30-22:00',
      ]);
      expect(todayBadmSlots.every((s) => s.status === 'PAST' && s.is_past === true)).toBe(true);

      // 1b. Future date (2026-12-11) -> all 7 official 90-min slots AVAILABLE with enrolled_count/10 & Govt-only 17:30–19:00
      const tomorrowBadmRes = await request(app).get(
        `/api/facilities/BADMINTON_COURT/slots?date=${friDate}`
      );
      expect(tomorrowBadmRes.status).toBe(200);
      const tomorrowBadmSlots: any[] = tomorrowBadmRes.body.data.slots;
      expect(tomorrowBadmSlots).toHaveLength(7);
      expect(
        tomorrowBadmSlots.every(
          (s) =>
            s.status === 'AVAILABLE' &&
            s.is_past === false &&
            s.max_capacity === 10 &&
            s.min_batch_members === 8 &&
            typeof s.enrolled_count === 'number'
        )
      ).toBe(true);

      const govtEveningSlot = tomorrowBadmSlots.find((s) => s.start_time === '17:30');
      expect(govtEveningSlot).toMatchObject({
        start_time: '17:30',
        end_time: '19:00',
        restricted_to_role: 'GOVT_PERSONNEL',
        effective_public_rate: 600,
        effective_govt_rate: 600,
        max_capacity: 10,
        enrolled_count: 0,
      });

      // Book one regular batch seat on 05:00–06:30 tomorrow -> enrolled_count increments to 1/10 while slot stays OPEN
      const seatReserve = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'BADMINTON_COURT',
          booking_date: friDate,
          start_time: '05:00',
          end_time: '06:30',
          court_partition: 'FULL',
        });
      expect(seatReserve.status).toBe(201);

      const tomorrowAfterSeat = await request(app).get(
        `/api/facilities/BADMINTON_COURT/slots?date=${friDate}`
      );
      const slot05After = tomorrowAfterSeat.body.data.slots.find(
        (s: any) => s.start_time === '05:00'
      );
      expect(slot05After).toMatchObject({
        status: 'AVAILABLE',
        enrolled_count: 1,
        booked_count: 1,
        max_capacity: 10,
        remaining_capacity: 9,
      });

      // 2. 7-day /availability-summary: Today at 21:54 IST -> open_slots: 0 (UNAVAILABLE); Tomorrow & future dates -> open_slots: 7 (OPEN)
      const summaryRes = await request(app).get(
        `/api/facilities/BADMINTON_COURT/availability-summary?start_date=${thuDate}&days=7`
      );
      expect(summaryRes.status).toBe(200);
      expect(summaryRes.body.data.summary).toHaveLength(7);
      expect(summaryRes.body.data.summary[0]).toMatchObject({
        date: thuDate,
        open_slots: 0,
        total_slots: 7,
        status: 'UNAVAILABLE',
      });
      // Even with 1/10 enrolled on 05:00–06:30, all 7 shared batches remain open
      expect(summaryRes.body.data.summary[1]).toMatchObject({
        date: friDate,
        open_slots: 7,
        total_slots: 7,
        status: 'OPEN',
      });
      expect(summaryRes.body.data.summary[2]).toMatchObject({
        date: satDate,
        open_slots: 7,
        total_slots: 7,
        status: 'OPEN',
      });

      // Mid-day IST (07:00 IST on thuDate): 05:00 & 06:30 passed -> 5 open batches remaining
      vi.setSystemTime(new Date(`${thuDate}T07:00:00+05:30`));
      const morningMidRes = await request(app).get(
        `/api/facilities/BADMINTON_COURT/slots?date=${thuDate}`
      );
      expect(morningMidRes.status).toBe(200);
      const midSlots: any[] = morningMidRes.body.data.slots;
      expect(midSlots.filter((s) => s.is_past)).toHaveLength(2);
      expect(midSlots.filter((s) => !s.is_past && s.status === 'AVAILABLE')).toHaveLength(5);

      const morningSummaryRes = await request(app).get(
        `/api/facilities/BADMINTON_COURT/availability-summary?start_date=${thuDate}&days=2`
      );
      expect(morningSummaryRes.body.data.summary[0]).toMatchObject({
        date: thuDate,
        open_slots: 5,
        total_slots: 7,
        status: 'OPEN',
      });

      // 3. Tournament Hire strict 17:30 cap:
      // Reject 14:00 for 4 hours (14:00–18:00 overflows 17:30 into Govt 17:30 batch)
      const overflow4h = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'BADMINTON_COURT',
          booking_date: satDate,
          start_time: '14:00',
          duration_hours: 4,
          activity_mode: 'TOURNAMENT_HIRE',
        });
      expect(overflow4h.status).toBe(409);
      expect(overflow4h.body.errorCode).toBe('TOURNAMENT_WINDOW_CONFLICT');

      // Reject 15:00 for 3 hours (15:00–18:00) and 16:00 for 2 hours (16:00–18:00)
      const overflow3h = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'BADMINTON_COURT',
          booking_date: satDate,
          start_time: '15:00',
          duration_hours: 3,
          activity_mode: 'TOURNAMENT_HIRE',
        });
      expect(overflow3h.status).toBe(409);
      expect(overflow3h.body.errorCode).toBe('TOURNAMENT_WINDOW_CONFLICT');

      const overflow2h = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'BADMINTON_COURT',
          booking_date: satDate,
          start_time: '16:00',
          duration_hours: 2,
          activity_mode: 'TOURNAMENT_HIRE',
        });
      expect(overflow2h.status).toBe(409);
      expect(overflow2h.body.errorCode).toBe('TOURNAMENT_WINDOW_CONFLICT');

      // Accept 13:30 for 4 hours (13:30–17:30 exact boundary!)
      const exactBoundary4h = await request(app)
        .post('/api/bookings/reserve')
        .set('Cookie', memberCookie)
        .send({
          facility_code: 'BADMINTON_COURT',
          booking_date: satDate,
          start_time: '13:30',
          duration_hours: 4,
          activity_mode: 'TOURNAMENT_HIRE',
        });
      expect(exactBoundary4h.status).toBe(201);
      expect(exactBoundary4h.body.data.booking.start_time_formatted).toBe('13:30');
      expect(exactBoundary4h.body.data.booking.end_time_formatted).toBe('17:30');
      expect(exactBoundary4h.body.data.booking.duration_hours).toBe(4);
    });
  });
});
