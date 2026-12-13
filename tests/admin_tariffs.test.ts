import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import { getIndianFinancialYearCodeIst } from '../src/utils/time';
import { formatDateOnly, getTodayIstDateStr, parseDateOnly } from '../src/utils/time';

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

function getNextWeekdayIso(minDaysAhead: number): string {
  const dt = parseDateOnly(getTodayIstDateStr());
  dt.setUTCDate(dt.getUTCDate() + minDaysAhead);
  while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6 || dt.getUTCDay() === 5) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return formatDateOnly(dt);
}

describe('Dynamic Admin Tariff & Pricing Manager, Historical Snapshot Protection & Live Sync', () => {
  const futureDate1 = getNextWeekdayIso(2);
  const futureDate2 = getNextWeekdayIso(6);

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  it('allows STAFF_ADMIN to inspect and update Public, Govt/Police, Half-Court, Track Monthly, Custom Facility tariffs and GST % with revision reason, rejecting invalid inputs', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // 1. Fetch structured tariffs for Police Turf
    const getTurfRes = await request(app)
      .get('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', adminCookie);

    expect(getTurfRes.status).toBe(200);
    expect(getTurfRes.body.success).toBe(true);
    expect(getTurfRes.body.data.facility.code).toBe('POLICE_TURF');
    expect(getTurfRes.body.data.tariffs).toHaveLength(4);
    expect(getTurfRes.body.data.pricing).toMatchObject({
      gst_percent: 18,
      public_rate: 1000,
      govt_rate: 1000,
      half_court_public_rate: 750,
      half_court_govt_rate: 750,
    });

    // 2. Reject negative base price -> 400
    const negFeeRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          {
            user_category: 'PUBLIC',
            booking_type: 'FULL_COURT',
            base_price: -100,
            gst_percent: 18,
          },
        ],
      });
    expect(negFeeRes.status).toBe(400);

    // 3. Reject invalid GST % (>100 and <0) -> 400
    const invalidGstHigh = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          {
            user_category: 'PUBLIC',
            booking_type: 'FULL_COURT',
            base_price: 1500,
            gst_percent: 120,
          },
        ],
      });
    expect(invalidGstHigh.status).toBe(400);

    const invalidGstLow = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          {
            user_category: 'PUBLIC',
            booking_type: 'FULL_COURT',
            base_price: 1500,
            gst_percent: -5,
          },
        ],
      });
    expect(invalidGstLow.status).toBe(400);

    // 4. Reject duplicate (user_category, booking_type) in payload -> 400
    const dupRowRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 1500, gst_percent: 12 },
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 1600, gst_percent: 12 },
        ],
      });
    expect(dupRowRes.status).toBe(400);

    // 5. Reject HALF_COURT on non-partitionable facility (FOOTBALL_GROUND) -> 400
    const nonPartRes = await request(app)
      .patch('/api/admin/facilities/FOOTBALL_GROUND/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'HALF_COURT', base_price: 900, gst_percent: 18 },
        ],
      });
    expect(nonPartRes.status).toBe(400);
    expect(nonPartRes.body.errorCode).toBe('PARTITION_NOT_SUPPORTED');

    // 6. Atomically update Police Turf Full & Half-Court Public/Govt rates + GST 12%
    const updateTurfRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 1800, gst_percent: 12 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'FULL_COURT', base_price: 1000, gst_percent: 12 },
          { user_category: 'PUBLIC', booking_type: 'HALF_COURT', base_price: 1000, gst_percent: 12 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'HALF_COURT', base_price: 600, gst_percent: 12 },
        ],
        revision_reason: 'GO Ref #142 — Turf Tariff Revision 2027',
      });

    expect(updateTurfRes.status).toBe(200);
    expect(updateTurfRes.body.data.pricing).toMatchObject({
      public_rate: 1800,
      govt_rate: 1000,
      half_court_public_rate: 1000,
      half_court_govt_rate: 600,
      gst_percent: 12,
      half_court_gst_percent: 12,
    });
    expect(updateTurfRes.body.data.revision_reason).toBe('GO Ref #142 — Turf Tariff Revision 2027');
    expect(updateTurfRes.body.data.changes).toHaveLength(4);

    // 7. Update Synthetic Athletic Track monthly + 6-month pass rates + GST 5%
    const updateTrackRes = await request(app)
      .patch('/api/admin/facilities/SYNTHETIC_TRACK/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'SIX_MONTH_PASS', base_price: 2400, gst_percent: 5 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'SIX_MONTH_PASS', base_price: 1200, gst_percent: 5 },
          { user_category: 'PUBLIC', booking_type: 'MONTHLY_PASS', base_price: 800, gst_percent: 5 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'MONTHLY_PASS', base_price: 400, gst_percent: 5 },
        ],
        revision_reason: 'Annual Track Fee Revision 2027',
      });

    expect(updateTrackRes.status).toBe(200);
    expect(updateTrackRes.body.data.pricing).toMatchObject({
      unit: 'per_6_months',
      public_rate: 2400,
      govt_rate: 1200,
      monthly_public_rate: 800,
      monthly_govt_rate: 400,
      gst_percent: 5,
    });

    // 8. Create a custom facility with 12% GST, then revise its tariffs to 0% GST
    const createCustomRes = await request(app)
      .post('/api/admin/facilities')
      .set('Cookie', adminCookie)
      .send({
        name: 'Kannur Police Volleyball Arena',
        category: 'Outdoor Court Complex',
        court_count: 2,
        court_unit_label: 'Courts',
        max_capacity_per_slot: 2,
        operating_start: '06:00',
        operating_end: '20:00',
        slot_duration_mins: 60,
        daily_user_hour_cap: 2,
        public_rate: 600,
        govt_rate: 300,
        gst_percent: 12,
        description: 'Floodlit regulation volleyball court.',
      });

    expect(createCustomRes.status).toBe(201);
    const customFacility = createCustomRes.body.data.facility;
    expect(customFacility.pricing.gst_percent).toBe(12);

    const reviseCustomRes = await request(app)
      .patch(`/api/admin/facilities/${customFacility.id}/tariffs`)
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 750, gst_percent: 0 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'FULL_COURT', base_price: 350, gst_percent: 0 },
        ],
        revision_reason: 'GST Exemption Circular #09',
      });

    expect(reviseCustomRes.status).toBe(200);
    expect(reviseCustomRes.body.data.pricing).toMatchObject({
      public_rate: 750,
      govt_rate: 350,
      gst_percent: 0,
    });
  });

  it('syncs updated prices and GST % immediately to public /api/facilities, new slot bookings, new scaled memberships, and office receipts', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const publicCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const govtCookie = await loginAs('si_anand', 'AnandPolice@2026!');

    // Revise Police Turf to 12% GST and Synthetic Track to 5% GST
    await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 2000, gst_percent: 12 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'FULL_COURT', base_price: 1200, gst_percent: 12 },
          { user_category: 'PUBLIC', booking_type: 'HALF_COURT', base_price: 1000, gst_percent: 12 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'HALF_COURT', base_price: 600, gst_percent: 12 },
        ],
        revision_reason: 'Live Sync Revision',
      })
      .expect(200);

    await request(app)
      .patch('/api/admin/facilities/SYNTHETIC_TRACK/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'MONTHLY_PASS', base_price: 700, gst_percent: 5 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'MONTHLY_PASS', base_price: 350, gst_percent: 5 },
        ],
        revision_reason: 'Track Live Sync Revision',
      })
      .expect(200);

    // 1. Public /api/facilities reflects updated Public & Govt tariffs immediately
    const pubFacRes = await request(app).get('/api/facilities').set('Cookie', publicCookie);
    expect(pubFacRes.status).toBe(200);
    const pubTurf = pubFacRes.body.data.facilities.find((f: any) => f.code === 'POLICE_TURF');
    const pubTurfFull = pubTurf.tariffs.find((t: any) => t.booking_type === 'FULL_COURT');
    expect(pubTurfFull).toMatchObject({
      base_price: '2000.00',
      gst_percent: '12.00',
      gst_amount: '240.00',
      total_price: '2240.00',
    });

    const govFacRes = await request(app).get('/api/facilities').set('Cookie', govtCookie);
    expect(govFacRes.status).toBe(200);
    const govTurf = govFacRes.body.data.facilities.find((f: any) => f.code === 'POLICE_TURF');
    const govTurfHalf = govTurf.tariffs.find((t: any) => t.booking_type === 'HALF_COURT');
    expect(govTurfHalf).toMatchObject({
      base_price: '600.00',
      standard_base_price: '1000.00',
      concession_discount: '400.00',
      concession_percent: 40,
      gst_percent: '12.00',
      gst_amount: '72.00',
      total_price: '672.00',
    });

    const govTrack = govFacRes.body.data.facilities.find((f: any) => f.code === 'SYNTHETIC_TRACK');
    const govTrackMonthly = govTrack.tariffs.find((t: any) => t.booking_type === 'MONTHLY_PASS');
    expect(govTrackMonthly).toMatchObject({
      base_price: '350.00',
      standard_base_price: '700.00',
      concession_discount: '350.00',
      concession_percent: 50,
      gst_percent: '5.00',
      gst_amount: '17.50',
      total_price: '367.50',
    });

    // 2. New Govt Half-Court Booking + Online Settlement uses revised ₹600 + 12% GST = ₹672
    const reserveRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate1,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'HALF_A',
      });
    expect(reserveRes.status).toBe(201);
    expect(reserveRes.body.data.booking.pricing_breakdown).toMatchObject({
      base_fee: '1000.00',
      concession_discount: '400.00',
      taxable_subtotal: '600.00',
      gst_rate: 12,
      gst_amount: '72.00',
      final_total_paid: '672.00',
    });

    const settleRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', govtCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: reserveRes.body.data.booking.id,
      });
    expect(settleRes.status).toBe(201);
    expect(settleRes.body.data.receipt.pricing_breakdown).toMatchObject({
      base_fee: '1000.00',
      concession_discount: '400.00',
      taxable_subtotal: '600.00',
      gst_rate: 12,
      gst_amount: '72.00',
      final_total_paid: '672.00',
    });

    // 3. New Synthetic Track 3-Month Membership scales 3x cleanly with revised ₹700/mo + 5% GST
    const registerPub = await request(app).post('/api/auth/register').send({
      username: 'track_live_pub',
      password: 'Password@2026!',
      full_name: 'Deepak Nair',
      email: 'deepak@example.com',
      role: 'PUBLIC',
    });
    expect(registerPub.status).toBe(201);
    const newPubCookie = registerPub.headers['set-cookie'];

    const applyMemRes = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', newPubCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 3,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(applyMemRes.status).toBe(201);
    // 3 * 700 = 2100 taxable, 5% GST = 105, total = 2205
    expect(applyMemRes.body.data.membership.pricing_breakdown).toMatchObject({
      base_fee: '2100.00',
      concession_discount: '0.00',
      taxable_subtotal: '2100.00',
      gst_rate: 5,
      gst_amount: '105.00',
      final_total_paid: '2205.00',
    });

    const settleMemRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', newPubCookie)
      .send({
        reference_type: 'MEMBERSHIP',
        reference_id: applyMemRes.body.data.membership.id,
      });
    expect(settleMemRes.status).toBe(201);
    expect(settleMemRes.body.data.receipt.pricing_breakdown).toMatchObject({
      base_fee: '2100.00',
      taxable_subtotal: '2100.00',
      gst_rate: 5,
      gst_amount: '105.00',
      final_total_paid: '2205.00',
    });

    // 4. New Admin Office Receipt settles a Public Full-Court booking with revised ₹2000 + 12% GST = ₹2240
    const pubReserveRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', publicCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate1,
        start_time: '09:00',
        end_time: '10:00',
        court_partition: 'FULL',
      });
    expect(pubReserveRes.status).toBe(201);

    const officeReceiptRes = await request(app)
      .post('/api/admin/payments/office-receipt')
      .set('Cookie', adminCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        pass_or_booking_code: pubReserveRes.body.data.booking.booking_code,
        treasury_challan_no: 'TR-KCP-2027-001',
      });
    expect(officeReceiptRes.status).toBe(201);
    expect(officeReceiptRes.body.data.receipt.pricing_breakdown).toMatchObject({
      base_fee: '2000.00',
      concession_discount: '0.00',
      taxable_subtotal: '2000.00',
      gst_rate: 12,
      gst_amount: '240.00',
      final_total_paid: '2240.00',
    });
  });

  it('preserves exact historical payment and booking/membership receipt snapshots after subsequent price and GST revisions', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const govtCookie = await loginAs('si_anand', 'AnandPolice@2026!');

    // Step 1: BEFORE any price revision, create & settle a Govt Half-Court Police Turf Morning booking (08:00-09:00 inherits base tariff)
    // Original seeded weekday Morning Half-Court rate: ₹750, GST 18% (₹135), Total ₹885
    const preBookingRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate1,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'HALF_A',
      });
    expect(preBookingRes.status).toBe(201);
    const preBookingId = preBookingRes.body.data.booking.id;

    const preSettleRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', govtCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: preBookingId,
      });
    expect(preSettleRes.status).toBe(201);
    const preReceiptNo = preSettleRes.body.data.payment.receipt_no;
    expect(preSettleRes.body.data.receipt.pricing_breakdown).toMatchObject({
      base_fee: '750.00',
      concession_discount: '0.00',
      taxable_subtotal: '750.00',
      gst_rate: 18,
      gst_amount: '135.00',
      final_total_paid: '885.00',
    });

    // Also create & settle a pre-revision Synthetic Track Official 6-Month Govt membership
    // Original seeded DO 704/2025/KC rates: Public ₹2,000, Other Govt ₹1,500 (Concession ₹500), GST 18% (₹270), Total ₹1,770
    const regGovt = await request(app).post('/api/auth/register').send({
      username: 'constable_hist',
      password: 'Password@2026!',
      full_name: 'Suresh Babu',
      email: 'suresh@kcp.gov.in',
      role: 'GOVT_PERSONNEL',
      penNumber: '519001',
      govtDepartment: 'Kannur Town Police Station',
    });
    expect(regGovt.status).toBe(201);
    const freshGovtCookie = regGovt.headers['set-cookie'];

    // Approve Govt / Police officer PEN before membership enrollment
    await request(app)
      .post(`/api/admin/approvals/${regGovt.body.data.user.id}/approve`)
      .set('Cookie', adminCookie)
      .send({})
      .expect(200);

    const preMemApply = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', freshGovtCookie)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'EVENING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(preMemApply.status).toBe(201);
    const preMemId = preMemApply.body.data.membership.id;

    const preMemSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', freshGovtCookie)
      .send({
        reference_type: 'MEMBERSHIP',
        reference_id: preMemId,
      });
    expect(preMemSettle.status).toBe(201);
    const preMemReceiptNo = preMemSettle.body.data.payment.receipt_no;

    // Step 2: Admin drastically revises prices AND GST rates for BOTH Police Turf and Synthetic Track
    await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 2500, gst_percent: 5 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'FULL_COURT', base_price: 1500, gst_percent: 5 },
          { user_category: 'PUBLIC', booking_type: 'HALF_COURT', base_price: 1500, gst_percent: 5 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'HALF_COURT', base_price: 900, gst_percent: 5 },
        ],
        revision_reason: 'Major 2027 Fee & GST Overhaul',
      })
      .expect(200);

    await request(app)
      .patch('/api/admin/facilities/SYNTHETIC_TRACK/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'SIX_MONTH_PASS', base_price: 3600, gst_percent: 12 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'SIX_MONTH_PASS', base_price: 2400, gst_percent: 12 },
          { user_category: 'PUBLIC', booking_type: 'MONTHLY_PASS', base_price: 1200, gst_percent: 12 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'MONTHLY_PASS', base_price: 600, gst_percent: 12 },
        ],
        revision_reason: 'Major 2027 Track Overhaul',
      })
      .expect(200);

    // Step 3: Verify pre-revision settled booking & membership keep their EXACT original snapshot in Admin Ledger
    const adminPayRes = await request(app)
      .get('/api/admin/payments')
      .set('Cookie', adminCookie);
    expect(adminPayRes.status).toBe(200);

    const adminPreBookingPay = adminPayRes.body.data.payments.find(
      (p: any) => p.receipt_no === preReceiptNo
    );
    expect(adminPreBookingPay).toBeDefined();
    expect(adminPreBookingPay.pricing_breakdown).toMatchObject({
      base_fee: '750.00',
      concession_discount: '0.00',
      taxable_subtotal: '750.00',
      gst_rate: 18,
      gst_amount: '135.00',
      final_total_paid: '885.00',
    });

    const adminPreMemPay = adminPayRes.body.data.payments.find(
      (p: any) => p.receipt_no === preMemReceiptNo
    );
    expect(adminPreMemPay).toBeDefined();
    expect(adminPreMemPay.pricing_breakdown).toMatchObject({
      base_fee: '2000.00',
      concession_discount: '500.00',
      taxable_subtotal: '1500.00',
      gst_rate: 18,
      gst_amount: '270.00',
      final_total_paid: '1770.00',
    });

    const currentFy = getIndianFinancialYearCodeIst();
    // Seeded historical payments KCP-<FY>-000001 (Track) and KCP-<FY>-000002 (Police Turf Half-Court)
    // also remain completely immutable at their original 18% GST snapshots after the overhaul
    const seededTrackPay = adminPayRes.body.data.payments.find(
      (p: any) => p.receipt_no === `KCP-${currentFy}-000001`
    );
    expect(seededTrackPay).toBeDefined();
    expect(seededTrackPay.pricing_breakdown).toMatchObject({
      base_fee: '1500.00',
      concession_discount: '0.00',
      taxable_subtotal: '1500.00',
      gst_rate: 18,
      gst_amount: '270.00',
      final_total_paid: '1770.00',
    });

    const seededTurfPay = adminPayRes.body.data.payments.find(
      (p: any) => p.receipt_no === `KCP-${currentFy}-000002`
    );
    expect(seededTurfPay).toBeDefined();
    expect(seededTurfPay.pricing_breakdown).toMatchObject({
      base_fee: '800.00',
      concession_discount: '0.00',
      taxable_subtotal: '800.00',
      gst_rate: 18,
      gst_amount: '144.00',
      final_total_paid: '944.00',
    });

    // Step 4: Verify Member Portal receipt endpoints ALSO return frozen pre-revision values
    const myPayRes = await request(app).get('/api/payments/my').set('Cookie', govtCookie);
    expect(myPayRes.status).toBe(200);
    const memberPrePay = myPayRes.body.data.payments.find((p: any) => p.receipt_no === preReceiptNo);
    expect(memberPrePay.pricing_breakdown).toMatchObject({
      base_fee: '750.00',
      concession_discount: '0.00',
      taxable_subtotal: '750.00',
      gst_rate: 18,
      gst_amount: '135.00',
      final_total_paid: '885.00',
    });

    const myBookingsRes = await request(app).get('/api/bookings/my').set('Cookie', govtCookie);
    expect(myBookingsRes.status).toBe(200);
    const memberPreBooking = myBookingsRes.body.data.bookings.find(
      (b: any) => b.id === preBookingId
    );
    expect(memberPreBooking.pricing_breakdown).toMatchObject({
      base_fee: '750.00',
      concession_discount: '0.00',
      taxable_subtotal: '750.00',
      gst_rate: 18,
      gst_amount: '135.00',
      final_total_paid: '885.00',
    });

    const myMemRes = await request(app).get('/api/memberships/my').set('Cookie', freshGovtCookie);
    expect(myMemRes.status).toBe(200);
    const memberPreMem = myMemRes.body.data.memberships.find((m: any) => m.id === preMemId);
    expect(memberPreMem.pricing_breakdown).toMatchObject({
      base_fee: '2000.00',
      concession_discount: '500.00',
      taxable_subtotal: '1500.00',
      gst_rate: 18,
      gst_amount: '270.00',
      final_total_paid: '1770.00',
    });

    // Step 5: Verify a NEW booking settled AFTER the revision uses the new base rates (₹1500/₹900 @ 5% GST)
    const postBookingRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate2,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'HALF_A',
      });
    expect(postBookingRes.status).toBe(201);

    const postSettleRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', govtCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: postBookingRes.body.data.booking.id,
      });
    expect(postSettleRes.status).toBe(201);
    expect(postSettleRes.body.data.receipt.pricing_breakdown).toMatchObject({
      base_fee: '1500.00',
      concession_discount: '600.00',
      taxable_subtotal: '900.00',
      gst_rate: 5,
      gst_amount: '45.00',
      final_total_paid: '945.00',
    });
  });

  it('appends an immutable Audit Log entry capturing officer metadata, exact before-and-after tariff diff, and revision reason', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    const patchRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', adminCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 1650, gst_percent: 12 },
          { user_category: 'GOVT_PERSONNEL', booking_type: 'FULL_COURT', base_price: 950, gst_percent: 12 },
        ],
        revision_reason: 'GO Ref #142 — Annual Fee Revision 2027',
      });
    expect(patchRes.status).toBe(200);

    // Query Audit Logs filtered by FACILITIES category & exact action
    const auditRes = await request(app)
      .get('/api/admin/audit-logs?action_category=FACILITIES')
      .set('Cookie', adminCookie);

    expect(auditRes.status).toBe(200);
    const tariffLog = auditRes.body.data.audit_logs.find(
      (log: any) =>
        log.action_category === 'FACILITY_TARIFF_UPDATED' &&
        log.target_ref_id === 'POLICE_TURF'
    );
    expect(tariffLog).toBeDefined();
    expect(tariffLog.officer_username).toBe('insp_rajeev');
    expect(tariffLog.officer_role).toBe('STAFF_ADMIN');
    expect(tariffLog.target_entity).toBe('FACILITY');
    expect(tariffLog.reason).toBe('GO Ref #142 — Annual Fee Revision 2027');
    expect(tariffLog.details.revision_reason).toBe('GO Ref #142 — Annual Fee Revision 2027');
    expect(tariffLog.details.revised_at).toBeTruthy();

    const fullCourtDiff = tariffLog.details.tier_diffs.find(
      (td: any) => td.booking_type === 'FULL_COURT'
    );
    expect(fullCourtDiff).toMatchObject({
      booking_type: 'FULL_COURT',
      old_public_rate: 1000,
      new_public_rate: 1650,
      old_govt_rate: 1000,
      new_govt_rate: 950,
      old_gst_percent: 18,
      new_gst_percent: 12,
    });
  });

  it('enforces STAFF_ADMIN RBAC on tariff GET and PATCH endpoints (401 unauthenticated, 403 for PUBLIC and GOVT_PERSONNEL)', async () => {
    const publicCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const govtCookie = await loginAs('si_anand', 'AnandPolice@2026!');

    // Unauthenticated -> 401
    const unauthGet = await request(app).get('/api/admin/facilities/POLICE_TURF/tariffs');
    expect(unauthGet.status).toBe(401);

    const unauthPatch = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 100, gst_percent: 0 },
        ],
      });
    expect(unauthPatch.status).toBe(401);

    // PUBLIC -> 403
    const pubGet = await request(app)
      .get('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', publicCookie);
    expect(pubGet.status).toBe(403);
    expect(pubGet.body.errorCode).toBe('INSUFFICIENT_ROLE_PERMISSIONS');

    const pubPatch = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', publicCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 100, gst_percent: 0 },
        ],
      });
    expect(pubPatch.status).toBe(403);
    expect(pubPatch.body.errorCode).toBe('INSUFFICIENT_ROLE_PERMISSIONS');

    // GOVT_PERSONNEL -> 403
    const govGet = await request(app)
      .get('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', govtCookie);
    expect(govGet.status).toBe(403);
    expect(govGet.body.errorCode).toBe('INSUFFICIENT_ROLE_PERMISSIONS');

    const govPatch = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/tariffs')
      .set('Cookie', govtCookie)
      .send({
        tariffs: [
          { user_category: 'PUBLIC', booking_type: 'FULL_COURT', base_price: 100, gst_percent: 0 },
        ],
      });
    expect(govPatch.status).toBe(403);
    expect(govPatch.body.errorCode).toBe('INSUFFICIENT_ROLE_PERMISSIONS');
  });
});
