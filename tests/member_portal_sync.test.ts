import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import { formatDateOnly } from '../src/utils/time';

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

function getFutureDate(minDaysAhead: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + minDaysAhead);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || d.getUTCDay() === 5) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return formatDateOnly(d);
}

describe('Member Portal Cleanup, Receipt Breakdown & Live Admin Sync', () => {
  const bookingDate = getFutureDate(3);

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  it('activates self-registered PUBLIC users immediately and gates GOVT_PERSONNEL until PEN admin approval', async () => {
    const EXPECTED_USER_KEYS = [
      'account_status',
      'association_details',
      'city_locality',
      'created_at',
      'date_of_birth',
      'designation',
      'email',
      'full_name',
      'gender',
      'govtDepartment',
      'govtReviewNote',
      'govtVerificationStatus',
      'id',
      'is_registered_sportsperson',
      'must_change_password',
      'office_address',
      'parent_name',
      'penNumber',
      'permanent_address',
      'pin_code',
      'present_address',
      'profile_photo_url',
      'role',
      'sport_discipline',
      'track_purpose',
      'updated_at',
      'username',
    ];

    // 1. Self-register a brand new General Public member
    const publicReg = await request(app).post('/api/auth/register').send({
      username: 'new_citizen_runner',
      password: 'RunnerPass@2026!',
      full_name: 'Deepak Menon',
      role: 'PUBLIC',
    });

    expect(publicReg.status).toBe(201);
    expect(publicReg.body.data.user.account_status).toBe('ACTIVE');
    expect(publicReg.body.data.user.role).toBe('PUBLIC');
    expect(Object.keys(publicReg.body.data.user).sort()).toEqual(EXPECTED_USER_KEYS);
    const publicCookie = publicReg.headers['set-cookie'];

    const publicMe = await request(app).get('/api/auth/me').set('Cookie', publicCookie);
    expect(publicMe.status).toBe(200);
    expect(Object.keys(publicMe.body.data.user).sort()).toEqual(EXPECTED_USER_KEYS);

    // Immediately book an Indoor Badminton 90-min slot (first enrollment includes ₹1,000 one-time admission fee + ₹1,000 rent = ₹2,000 incl. 18% GST)
    const pubReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', publicCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: bookingDate,
        start_time: '06:30',
        end_time: '08:00',
        court_partition: 'FULL',
      });

    expect(pubReserve.status).toBe(201);
    const pubBooking = pubReserve.body.data.booking;
    expect(pubBooking.booking_code).toMatch(/^KCP-\d{4}-\d{6}$/);
    expect(pubBooking.booking_code.length).toBeLessThanOrEqual(16);
    expect(pubBooking.gst_mode).toBe('INCLUSIVE');
    expect(pubBooking.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1694.92',
      gst_rate: 18,
      gst_amount: '305.08',
      admission_fee: '1000.00',
      final_total_paid: '2000.00',
    });

    // Settle payment and verify receipt breakdown
    const pubSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', publicCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: pubBooking.id,
      });

    expect(pubSettle.status).toBe(201);
    expect(Object.keys(pubSettle.body.data).sort()).toEqual([
      'payment',
      'receipt',
      'slot_booking',
    ]);
    expect(pubSettle.body.data.receipt).toBeDefined();
    expect(pubSettle.body.data.receipt.booking_or_pass_code).toBe(pubBooking.booking_code);
    expect(pubSettle.body.data.receipt.receipt_no).toBe(pubBooking.booking_code);
    expect(pubSettle.body.data.payment.receipt_no).toBe(pubBooking.booking_code);
    expect(pubSettle.body.data.receipt.gst_mode).toBe('INCLUSIVE');
    expect(pubSettle.body.data.receipt.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1694.92',
      gst_rate: 18,
      gst_amount: '305.08',
      admission_fee: '1000.00',
      final_total_paid: '2000.00',
    });

    // GET /api/bookings/my returns structured receipt & pricing_breakdown
    const pubMyRes = await request(app)
      .get('/api/bookings/my')
      .set('Cookie', publicCookie);
    expect(pubMyRes.status).toBe(200);
    expect(pubMyRes.body.data.bookings).toHaveLength(1);
    const fetchedPubBooking = pubMyRes.body.data.bookings[0];
    expect(fetchedPubBooking.status).toBe('CONFIRMED');
    expect(fetchedPubBooking.pricing_breakdown.final_total_paid).toBe('2000.00');
    expect(fetchedPubBooking.receipt.receipt_no).toBe(pubSettle.body.data.payment.receipt_no);

    // 2. Self-register a brand new GOVT_PERSONNEL user with 6-digit PEN (starts PENDING -> blocked until admin approves)
    const govtReg = await request(app).post('/api/auth/register').send({
      username: 'new_govt_officer',
      password: 'OfficerPass@2026!',
      full_name: 'SI Kiran Raj',
      role: 'GOVT_PERSONNEL',
      penNumber: '482915',
      govtDepartment: 'Kannur Town Police Station',
    });

    expect(govtReg.status).toBe(201);
    expect(govtReg.body.data.user.account_status).toBe('ACTIVE');
    expect(govtReg.body.data.user.role).toBe('GOVT_PERSONNEL');
    expect(govtReg.body.data.user.govtVerificationStatus).toBe('PENDING');
    expect(Object.keys(govtReg.body.data.user).sort()).toEqual(EXPECTED_USER_KEYS);
    const govtCookie = govtReg.headers['set-cookie'];

    const govtMe = await request(app).get('/api/auth/me').set('Cookie', govtCookie);
    expect(govtMe.status).toBe(200);
    expect(govtMe.body.data.user.govtVerificationStatus).toBe('PENDING');
    expect(Object.keys(govtMe.body.data.user).sort()).toEqual(EXPECTED_USER_KEYS);

    // Blocked (403) before Staff Admin approval
    const blockedBeforeApproval = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'FULL',
      });
    expect(blockedBeforeApproval.status).toBe(403);
    expect(blockedBeforeApproval.body.message).toBe(
      'Your Govt / Police PEN verification is pending admin approval.'
    );

    // Staff Admin approves the officer -> unlocks bookings & memberships immediately
    const adminLoginRes = await request(app).post('/api/auth/login').send({
      username: 'insp_rajeev',
      password: 'KcpAdmin@2026!',
    });
    expect(adminLoginRes.status).toBe(200);
    const adminCookie = adminLoginRes.headers['set-cookie'];

    const approveRes = await request(app)
      .post(`/api/admin/approvals/${govtReg.body.data.user.id}/approve`)
      .set('Cookie', adminCookie)
      .send({});
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.user.govtVerificationStatus).toBe('APPROVED');

    // Book Police Turf Morning Full Court on Weekday -> Official Rate ₹1,000 + 18% GST (₹180) = ₹1,180
    const govtReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'FULL',
      });

    expect(govtReserve.status).toBe(201);
    const govtBooking = govtReserve.body.data.booking;
    expect(govtBooking.user_category).toBe('GOVT_PERSONNEL');
    expect(govtBooking.pricing_breakdown).toEqual({
      base_fee: '1000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '1000.00',
      gst_rate: 18,
      gst_amount: '180.00',
      final_total_paid: '1180.00',
    });

    // Instant checkout for Synthetic Track Official 6-Month Pass (Other Govt: ₹1,500 + 18% GST = ₹1,770)
    const instantTrackRes = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
      });

    expect(instantTrackRes.status).toBe(201);
    expect(instantTrackRes.body.data.membership.status).toBe('APPROVED_UNPAID');
    expect(instantTrackRes.body.data.membership.payment_locked).toBe(false);
    expect(instantTrackRes.body.data.membership.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '500.00',
      concession_percent: 25,
      taxable_subtotal: '1500.00',
      gst_rate: 18,
      gst_amount: '270.00',
      final_total_paid: '1770.00',
    });

    const settleTrackRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', govtCookie)
      .send({
        reference_type: 'MEMBERSHIP',
        reference_id: instantTrackRes.body.data.membership.id,
      });
    expect(settleTrackRes.status).toBe(201);
    expect(Object.keys(settleTrackRes.body.data).sort()).toEqual([
      'membership',
      'payment',
      'receipt',
    ]);
    expect(settleTrackRes.body.data.membership.status).toBe('ACTIVE');
  });

  it('rejects member booking attempts on MAINTENANCE/CLOSED venues and Admin-blocked slots (BLOCKED_MAINTENANCE & RESERVED_DEPARTMENT)', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const reg = await request(app).post('/api/auth/register').send({
      username: 'sync_member_01',
      password: 'SyncMember@2026!',
      full_name: 'Meera Nair',
      role: 'PUBLIC',
    });
    const memberCookie = reg.headers['set-cookie'];

    const adminList = await request(app)
      .get(`/api/admin/facilities?date=${bookingDate}`)
      .set('Cookie', adminCookie);
    const badminton = adminList.body.data.facilities.find(
      (f: any) => f.code === 'BADMINTON_COURT'
    );
    const turf = adminList.body.data.facilities.find((f: any) => f.code === 'POLICE_TURF');

    // 1. Toggle Badminton Court to MAINTENANCE -> member slots show FACILITY_MAINTENANCE & reserve returns 409 FACILITY_UNAVAILABLE
    await request(app)
      .patch(`/api/admin/facilities/${badminton.id}/status`)
      .set('Cookie', adminCookie)
      .send({ operational_status: 'MAINTENANCE', reason: 'Court surface recoating' })
      .expect(200);

    const maintSlots = await request(app).get(
      `/api/facilities/BADMINTON_COURT/slots?date=${bookingDate}`
    );
    expect(maintSlots.status).toBe(200);
    expect(maintSlots.body.data.facility.operational_status).toBe('MAINTENANCE');
    expect(
      maintSlots.body.data.slots.every(
        (s: any) => s.status === 'ALREADY_BOOKED' && s.operational_status === 'FACILITY_MAINTENANCE'
      )
    ).toBe(true);

    const maintReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: bookingDate,
        start_time: '09:00',
        end_time: '10:00',
      });
    expect(maintReserve.status).toBe(409);
    expect(maintReserve.body.errorCode).toBe('FACILITY_UNAVAILABLE');

    // 2. Toggle Badminton Court to CLOSED -> member reserve still rejected with 409 FACILITY_UNAVAILABLE
    await request(app)
      .patch(`/api/admin/facilities/${badminton.id}/status`)
      .set('Cookie', adminCookie)
      .send({ operational_status: 'CLOSED', reason: 'Annual inventory audit' })
      .expect(200);

    const closedSlots = await request(app).get(
      `/api/facilities/BADMINTON_COURT/slots?date=${bookingDate}`
    );
    expect(closedSlots.body.data.facility.operational_status).toBe('CLOSED');
    expect(closedSlots.body.data.slots[0].operational_status).toBe('FACILITY_CLOSED');

    const closedReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: bookingDate,
        start_time: '09:00',
        end_time: '10:00',
      });
    expect(closedReserve.status).toBe(409);
    expect(closedReserve.body.errorCode).toBe('FACILITY_UNAVAILABLE');

    // 3. Block a Police Turf slot as BLOCKED_MAINTENANCE and another as RESERVED_DEPARTMENT
    const turfSlot09 = turf.slots.find((s: any) => s.start_time === '09:00');
    const turfSlot10 = turf.slots.find((s: any) => s.start_time === '10:00');

    await request(app)
      .patch(`/api/admin/facilities/${turf.id}/slots/${turfSlot09.id}/block`)
      .set('Cookie', adminCookie)
      .send({
        blocked: true,
        date: bookingDate,
        block_status: 'BLOCKED_MAINTENANCE',
        reason: 'Floodlight tower calibration',
      })
      .expect(200);

    await request(app)
      .patch(`/api/admin/facilities/${turf.id}/slots/${turfSlot10.id}/block`)
      .set('Cookie', adminCookie)
      .send({
        blocked: true,
        date: bookingDate,
        block_status: 'RESERVED_DEPARTMENT',
        reason: 'District Police Squad Drill',
      })
      .expect(200);

    // Public slots API exposes operational labels/reasons for both managed block types
    const turfPublicSlots = await request(app).get(
      `/api/facilities/POLICE_TURF/slots?date=${bookingDate}`
    );
    expect(turfPublicSlots.status).toBe(200);

    const pubSlot09 = turfPublicSlots.body.data.slots.find((s: any) => s.start_time === '09:00');
    expect(pubSlot09.status).toBe('ALREADY_BOOKED');
    expect(pubSlot09.operational_status).toBe('BLOCKED_MAINTENANCE');
    expect(pubSlot09.operational_label).toBe('Blocked for Maintenance');
    expect(pubSlot09.operational_reason).toContain('Floodlight tower calibration');

    const pubSlot10 = turfPublicSlots.body.data.slots.find((s: any) => s.start_time === '10:00');
    expect(pubSlot10.status).toBe('ALREADY_BOOKED');
    expect(pubSlot10.operational_status).toBe('RESERVED_DEPARTMENT');
    expect(pubSlot10.operational_label).toBe('Reserved for Department');
    expect(pubSlot10.operational_reason).toContain('District Police Squad Drill');

    // Member reservation attempts on both blocked slots must return 409 SLOT_BLOCKED
    const blockMaintAttempt = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '09:00',
        end_time: '10:00',
        court_partition: 'FULL',
      });
    expect(blockMaintAttempt.status).toBe(409);
    expect(blockMaintAttempt.body.errorCode).toBe('SLOT_BLOCKED');

    const deptReservedAttempt = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'HALF_A',
      });
    expect(deptReservedAttempt.status).toBe(409);
    expect(deptReservedAttempt.body.errorCode).toBe('SLOT_BLOCKED');
  });

  it('syncs custom Admin-created venues to members and preserves partitionable turf & daily hour cap rules', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const reg = await request(app).post('/api/auth/register').send({
      username: 'custom_venue_player',
      password: 'PlayerPass@2026!',
      full_name: 'Nikhil Varma',
      role: 'PUBLIC',
    });
    const memberCookie = reg.headers['set-cookie'];

    // Admin creates a new custom venue ("Floodlit Basketball Arena")
    const createRes = await request(app)
      .post('/api/admin/facilities')
      .set('Cookie', adminCookie)
      .send({
        name: 'Floodlit Basketball Arena',
        code: 'BASKETBALL_ARENA',
        category: 'Outdoor Court',
        court_count: 2,
        court_unit_label: 'Courts',
        max_capacity_per_slot: 1,
        operating_start: '06:00',
        operating_end: '21:00',
        slot_duration_mins: 60,
        daily_user_hour_cap: 2,
        booking_mode: 'HOURLY_SLOTS',
        public_rate: 600,
        govt_rate: 300,
        description: 'Synthetic acrylic basketball court with LED floodlights.',
      });
    expect(createRes.status).toBe(201);

    // Custom venue immediately appears in member GET /api/facilities
    const facListRes = await request(app)
      .get('/api/facilities')
      .set('Cookie', memberCookie);
    expect(facListRes.status).toBe(200);
    const customFac = facListRes.body.data.facilities.find(
      (f: any) => f.code === 'BASKETBALL_ARENA'
    );
    expect(customFac).toBeDefined();
    expect(customFac.name).toBe('Floodlit Basketball Arena');
    expect(customFac.operational_status).toBe('ACTIVE');

    // Member can view slots and book the custom venue cleanly
    const customSlots = await request(app).get(
      `/api/facilities/BASKETBALL_ARENA/slots?date=${bookingDate}`
    );
    expect(customSlots.status).toBe(200);
    expect(customSlots.body.data.slots.length).toBe(15); // 06:00-21:00

    const customBook = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'BASKETBALL_ARENA',
        booking_date: bookingDate,
        start_time: '06:00',
        end_time: '07:00',
      });
    expect(customBook.status).toBe(201);
    expect(customBook.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '600.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '600.00',
      gst_rate: 18,
      gst_amount: '108.00',
      final_total_paid: '708.00',
    });

    // Partitionable Police Turf rules + 2-hour daily cap enforcement
    const halfA = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '15:00',
        end_time: '16:00',
        court_partition: 'HALF_A',
      });
    expect(halfA.status).toBe(201);

    // FULL on same slot must be rejected because HALF_A is already booked
    const fullConflict = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '15:00',
        end_time: '16:00',
        court_partition: 'FULL',
      });
    expect(fullConflict.status).toBe(409);
    expect(fullConflict.body.errorCode).toBe('SLOT_ALREADY_BOOKED');

    // HALF_B on same slot is allowed (second hour hits the 2-hour daily cap)
    const halfB = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '15:00',
        end_time: '16:00',
        court_partition: 'HALF_B',
      });
    expect(halfB.status).toBe(201);

    // Third hour on Police Turf same day must reject with DAILY_HOUR_CAP_EXCEEDED
    const thirdHour = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '16:00',
        end_time: '17:00',
        court_partition: 'FULL',
      });
    expect(thirdHour.status).toBe(409);
    expect(thirdHour.body.errorCode).toBe('DAILY_HOUR_CAP_EXCEEDED');
  });

  it('persists full multi-step membership onboarding (Gender incl. TRANSGENDER & Address), syncs to Account Profile & Admin Member Directory, and activates immediately with GST receipt', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // 1. Self-register a new PUBLIC athlete
    const regRes = await request(app).post('/api/auth/register').send({
      username: 'neethu_track_athlete',
      password: 'AthletePass@2026!',
      full_name: 'Neethu Krishnan',
      email: 'neethu.k@example.org',
      role: 'PUBLIC',
    });
    expect(regRes.status).toBe(201);
    const memberCookie = regRes.headers['set-cookie'];

    // 2. Submit multi-step Membership Onboarding (Official 6-Month Public Pass: ₹2,000 + 18% GST = ₹2,360)
    const applyRes = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', memberCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'EVENING',
        instant_checkout: true,
        declaration_accepted: true,
        gender: 'TRANSGENDER',
        date_of_birth: '1996-03-11',
        parent_name: 'Krishnan Nair',
        present_address: 'Surya Apartments, Flat 4B, Fort Road',
        city_locality: 'Talap, Kannur',
        pin_code: '670002',
        permanent_address: 'Surya Apartments, Flat 4B, Fort Road, Talap, Kannur 670002',
        track_purpose: 'State athletics trials and 800m endurance conditioning',
        is_registered_sportsperson: true,
        sport_discipline: '800m Athletics',
        association_details: 'Kerala State Athletics Association',
      });

    expect(applyRes.status).toBe(201);
    const membership = applyRes.body.data.membership;
    expect(membership.status).toBe('APPROVED_UNPAID');
    expect(membership.payment_locked).toBe(false);
    expect(membership.declaration_accepted).toBe(true);
    expect(membership.track_purpose).toBe(
      'State athletics trials and 800m endurance conditioning'
    );
    expect(membership.is_registered_sportsperson).toBe(true);
    expect(membership.sport_discipline).toBe('800m Athletics');
    expect(membership.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '2000.00',
      gst_rate: 18,
      gst_amount: '360.00',
      final_total_paid: '2360.00',
    });

    // 3. Complete instant online checkout -> ACTIVE pass + official GST receipt
    const settleRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', memberCookie)
      .send({
        reference_type: 'MEMBERSHIP',
        reference_id: membership.id,
      });

    expect(settleRes.status).toBe(201);
    expect(Object.keys(settleRes.body.data).sort()).toEqual([
      'membership',
      'payment',
      'receipt',
    ]);
    expect(settleRes.body.data.membership.status).toBe('ACTIVE');
    expect(settleRes.body.data.receipt.receipt_no).toMatch(/^KCP-\d{4}-\d{6}$/);
    expect(settleRes.body.data.receipt.receipt_no.length).toBeLessThanOrEqual(16);
    expect(settleRes.body.data.receipt.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '2000.00',
      gst_rate: 18,
      gst_amount: '360.00',
      final_total_paid: '2360.00',
    });

    // 4. Verify saved onboarding fields persisted onto GET /api/auth/me
    const meRes = await request(app).get('/api/auth/me').set('Cookie', memberCookie);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user).toMatchObject({
      username: 'neethu_track_athlete',
      gender: 'TRANSGENDER',
      date_of_birth: '1996-03-11',
      parent_name: 'Krishnan Nair',
      present_address: 'Surya Apartments, Flat 4B, Fort Road',
      city_locality: 'Talap, Kannur',
      pin_code: '670002',
      track_purpose: 'State athletics trials and 800m endurance conditioning',
      is_registered_sportsperson: true,
      sport_discipline: '800m Athletics',
      association_details: 'Kerala State Athletics Association',
    });

    // 5. Update address from Account Profile via PATCH /api/auth/me and confirm persistence
    const updateProfileRes = await request(app)
      .patch('/api/auth/me')
      .set('Cookie', memberCookie)
      .send({
        present_address: 'Lotus Villa, House No. 18, Beach Road',
        city_locality: 'Payyambalam, Kannur',
        pin_code: '670001',
      });
    expect(updateProfileRes.status).toBe(200);
    expect(updateProfileRes.body.data.user.city_locality).toBe('Payyambalam, Kannur');
    expect(updateProfileRes.body.data.user.pin_code).toBe('670001');

    // 6. Verify visibility in Admin Member Directory (including ?gender=TRANSGENDER filter)
    const adminDirRes = await request(app)
      .get('/api/admin/members?gender=TRANSGENDER')
      .set('Cookie', adminCookie);
    expect(adminDirRes.status).toBe(200);
    expect(adminDirRes.body.data.members).toHaveLength(1);
    const dirRecord = adminDirRes.body.data.members[0];
    expect(dirRecord).toMatchObject({
      username: 'neethu_track_athlete',
      full_name: 'Neethu Krishnan',
      gender: 'TRANSGENDER',
      date_of_birth: '1996-03-11',
      present_address: 'Lotus Villa, House No. 18, Beach Road',
      city_locality: 'Payyambalam, Kannur',
      pin_code: '670001',
      track_purpose: 'State athletics trials and 800m endurance conditioning',
      is_registered_sportsperson: true,
      sport_discipline: '800m Athletics',
      association_details: 'Kerala State Athletics Association',
      active_pass_code: membership.pass_code,
    });

    // Confirm strict response key allowlists across profile & Admin Member Directory
    expect(Object.keys(meRes.body.data.user).sort()).toEqual([
      'account_status',
      'association_details',
      'city_locality',
      'created_at',
      'date_of_birth',
      'designation',
      'email',
      'full_name',
      'gender',
      'govtDepartment',
      'govtReviewNote',
      'govtVerificationStatus',
      'id',
      'is_registered_sportsperson',
      'must_change_password',
      'office_address',
      'parent_name',
      'penNumber',
      'permanent_address',
      'pin_code',
      'present_address',
      'profile_photo_url',
      'role',
      'sport_discipline',
      'track_purpose',
      'updated_at',
      'username',
    ]);
    expect(Object.keys(dirRecord).sort()).toEqual([
      'account_status',
      'active_pass_code',
      'active_pass_plan',
      'admin_receipt_no',
      'association_details',
      'city_locality',
      'confirmed_bookings_count',
      'created_at',
      'date_of_birth',
      'days_overdue',
      'days_remaining',
      'designation',
      'email',
      'full_name',
      'gender',
      'govtDepartment',
      'govtReviewNote',
      'govtVerificationStatus',
      'govt_department',
      'govt_verification_status',
      'id',
      'is_registered_sportsperson',
      'membership_duration_months',
      'membership_facility_code',
      'membership_facility_name',
      'membership_id',
      'membership_is_police_waiver',
      'membership_pass_code',
      'membership_session_window',
      'membership_status',
      'must_change_password',
      'office_address',
      'parent_name',
      'penNumber',
      'pen_number',
      'permanent_address',
      'pin_code',
      'present_address',
      'renewal_fee_preview',
      'renewal_status',
      'role',
      'sport_discipline',
      'track_purpose',
      'username',
      'valid_until',
    ]);
  });
});
