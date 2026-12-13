import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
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

describe('Admin Slot-Based Pricing, Effective Rate Resolution, Historical Immutability & Audit Logging', () => {
  const futureDate1 = getNextWeekdayIso(4);
  const futureDate2 = getNextWeekdayIso(8);

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  it('demonstrates seeded Police Turf slot pricing alongside base-tariff fallback, single-slot override (with auto-derived Govt ratio), bulk time-band pricing, and reset to facility Base Tariff', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // 1. Inspect seeded Police Turf schedule: 18 hourly slots 06:00-24:00 (Morning inherits Base Tariff Mon–Fri, 10:00-17:00 Daytime Off-Peak, 18:00-24:00 Floodlight Prime)
    const initialSchedule = await request(app)
      .get(`/api/admin/facilities/POLICE_TURF/schedule?date=${futureDate1}`)
      .set('Cookie', adminCookie);

    expect(initialSchedule.status).toBe(200);
    const turfSlots: any[] = initialSchedule.body.data.facility.slots;
    expect(turfSlots).toHaveLength(18);

    const morningSlot06 = turfSlots.find((s) => s.start_time === '06:00');
    expect(morningSlot06).toMatchObject({
      pricing_tier_label: 'Morning',
      effective_public_rate: 1000,
      effective_govt_rate: 1000,
      effective_half_court_public_rate: 750,
      effective_half_court_govt_rate: 750,
      effective_gst_percent: 18,
    });

    const offPeakSlot13 = turfSlots.find((s) => s.start_time === '13:00');
    expect(offPeakSlot13).toMatchObject({
      pricing_tier_label: 'Daytime Off-Peak',
      is_custom_slot_price: true,
      effective_public_rate: 450,
      effective_govt_rate: 450,
      effective_half_court_public_rate: 350,
      effective_half_court_govt_rate: 350,
    });

    const primeSlot19 = turfSlots.find((s) => s.start_time === '19:00');
    expect(primeSlot19).toMatchObject({
      pricing_tier_label: 'Floodlight Prime',
      is_custom_slot_price: true,
      effective_public_rate: 3000,
      effective_govt_rate: 3000,
      effective_half_court_public_rate: 1500,
      effective_half_court_govt_rate: 1500,
    });

    // 2. Single-slot override on BADMINTON_COURT 06:30-08:00 with Public rate ONLY -> Govt rate auto-derived via facility ratio (1000 / 1000 = 1.0 -> 1200)
    const badmSchedule = await request(app)
      .get(`/api/admin/facilities/BADMINTON_COURT/schedule?date=${futureDate1}`)
      .set('Cookie', adminCookie);
    expect(badmSchedule.status).toBe(200);
    const badmSlot0630 = badmSchedule.body.data.facility.slots.find(
      (s: any) => s.start_time === '06:30'
    );

    const singleOverrideRes = await request(app)
      .patch(`/api/admin/facilities/BADMINTON_COURT/slots/${badmSlot0630.id}`)
      .set('Cookie', adminCookie)
      .send({
        pricing_tier_label: 'Morning Peak',
        public_rate_override: 1200,
        govt_rate_override: null,
        revision_reason: 'Early morning indoor lighting peak rate',
      });

    expect(singleOverrideRes.status).toBe(200);
    expect(singleOverrideRes.body.data.slot).toMatchObject({
      pricing_tier_label: 'Morning Peak',
      is_custom_slot_price: true,
      public_rate_override: 1200,
      govt_rate_override: null,
      effective_public_rate: 1200,
      effective_govt_rate: 1200,
      is_govt_rate_auto_derived: true,
    });

    // 3. Bulk time-band pricing update on BADMINTON_COURT EVENING (17:30-22:00 -> 3 90-min slots)
    const bulkEveningRes = await request(app)
      .patch('/api/admin/facilities/BADMINTON_COURT/slots/pricing')
      .set('Cookie', adminCookie)
      .send({
        time_band: 'EVENING',
        pricing_tier_label: 'Evening Prime',
        public_rate_override: 1250,
        govt_rate_override: 750,
        revision_reason: 'Evening prime badminton revision',
      });

    expect(bulkEveningRes.status).toBe(200);
    expect(bulkEveningRes.body.data.affected_count).toBe(3);
    expect(bulkEveningRes.body.data.updated_slots).toHaveLength(3);
    for (const s of bulkEveningRes.body.data.updated_slots) {
      expect(s.pricing_tier_label).toBe('Evening Prime');
      expect(s.is_custom_slot_price).toBe(true);
      expect(s.effective_public_rate).toBe(1250);
      expect(s.effective_govt_rate).toBe(750);
      expect(s.is_govt_rate_auto_derived).toBe(false);
    }

    // 4. Reset BADMINTON_COURT EVENING back to facility Base Tariff (null fallback -> Public 1000 / Govt 1000)
    const resetRes = await request(app)
      .patch('/api/admin/facilities/BADMINTON_COURT/slots/pricing')
      .set('Cookie', adminCookie)
      .send({
        time_band: 'EVENING',
        reset_to_base: true,
        revision_reason: 'Restored evening badminton slots to base tariff',
      });

    expect(resetRes.status).toBe(200);
    expect(resetRes.body.data.affected_count).toBe(3);
    for (const s of resetRes.body.data.updated_slots) {
      expect(s.pricing_tier_label).toBeNull();
      expect(s.is_custom_slot_price).toBe(false);
      expect(s.public_rate_override).toBeNull();
      expect(s.govt_rate_override).toBeNull();
      expect(s.effective_public_rate).toBe(1000);
      expect(s.effective_govt_rate).toBe(1000);
    }
  });

  it('supports Half-Court slot overrides on partitionable POLICE_TURF and rejects half-court overrides on non-partitionable venues, negative rates, and invalid label lengths with HTTP 400', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    const turfSchedule = await request(app)
      .get(`/api/admin/facilities/POLICE_TURF/schedule?date=${futureDate1}`)
      .set('Cookie', adminCookie);
    const turfSlot20 = turfSchedule.body.data.facility.slots.find(
      (s: any) => s.start_time === '20:00'
    );

    // 1. Valid Half-Court + Full-Court override on partitionable POLICE_TURF
    const turfOverrideRes = await request(app)
      .patch(`/api/admin/facilities/POLICE_TURF/slots/${turfSlot20.id}`)
      .set('Cookie', adminCookie)
      .send({
        pricing_tier_label: 'Floodlight Super Prime',
        public_rate_override: 2200,
        govt_rate_override: 1400,
        half_court_public_override: 1200,
        half_court_govt_override: 750,
      });

    expect(turfOverrideRes.status).toBe(200);
    expect(turfOverrideRes.body.data.slot).toMatchObject({
      pricing_tier_label: 'Floodlight Super Prime',
      effective_public_rate: 2200,
      effective_govt_rate: 1400,
      effective_half_court_public_rate: 1200,
      effective_half_court_govt_rate: 750,
      is_custom_slot_price: true,
    });

    // 2. Reject Half-Court override on non-partitionable FOOTBALL_GROUND (bulk & single slot) -> 400 PARTITION_NOT_SUPPORTED
    const nonPartBulkRes = await request(app)
      .patch('/api/admin/facilities/FOOTBALL_GROUND/slots/pricing')
      .set('Cookie', adminCookie)
      .send({
        time_band: 'EVENING',
        pricing_tier_label: 'Evening Prime',
        half_court_public_override: 900,
      });
    expect(nonPartBulkRes.status).toBe(400);
    expect(nonPartBulkRes.body.errorCode).toBe('PARTITION_NOT_SUPPORTED');

    const badmSchedule = await request(app)
      .get(`/api/admin/facilities/BADMINTON_COURT/schedule?date=${futureDate1}`)
      .set('Cookie', adminCookie);
    const badmSlot0630 = badmSchedule.body.data.facility.slots.find(
      (s: any) => s.start_time === '06:30'
    );

    const nonPartSingleRes = await request(app)
      .patch(`/api/admin/facilities/BADMINTON_COURT/slots/${badmSlot0630.id}`)
      .set('Cookie', adminCookie)
      .send({
        half_court_govt_override: 150,
      });
    expect(nonPartSingleRes.status).toBe(400);
    expect(nonPartSingleRes.body.errorCode).toBe('PARTITION_NOT_SUPPORTED');

    // 3. Reject negative rates -> 400
    const negPublicRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/slots/pricing')
      .set('Cookie', adminCookie)
      .send({
        time_band: 'AFTERNOON',
        public_rate_override: -250,
      });
    expect(negPublicRes.status).toBe(400);

    const negGovtRes = await request(app)
      .patch(`/api/admin/facilities/POLICE_TURF/slots/${turfSlot20.id}`)
      .set('Cookie', adminCookie)
      .send({
        govt_rate_override: -10,
      });
    expect(negGovtRes.status).toBe(400);

    // 4. Reject invalid label lengths (1 char and > 64 chars) -> 400
    const shortLabelRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/slots/pricing')
      .set('Cookie', adminCookie)
      .send({
        time_band: 'MORNING',
        pricing_tier_label: 'X',
        public_rate_override: 1200,
      });
    expect(shortLabelRes.status).toBe(400);

    const longLabelRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/slots/pricing')
      .set('Cookie', adminCookie)
      .send({
        time_band: 'MORNING',
        pricing_tier_label: 'A'.repeat(65),
        public_rate_override: 1200,
      });
    expect(longLabelRes.status).toBe(400);
  });

  it('reflects slot pricing immediately in GET /api/facilities/:code/slots and newly reserved/settled Public & Govt/Police bookings with exact concession + GST math', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const publicCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const govtCookie = await loginAs('si_anand', 'AnandPolice@2026!');

    // Update Police Turf Evening band (17:00-24:00) via bulk endpoint
    // Full: Public 2000, Govt 1200 (40% concession); Half: Public 1200, Govt explicit 750 (37.5% concession)
    const bulkRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/slots/pricing')
      .set('Cookie', adminCookie)
      .send({
        time_band: 'EVENING',
        pricing_tier_label: 'Floodlight Prime',
        public_rate_override: 2000,
        govt_rate_override: 1200,
        half_court_public_override: 1200,
        half_court_govt_override: 750,
        revision_reason: 'Floodlight evening pricing sync test',
      });
    expect(bulkRes.status).toBe(200);

    // 1. Public slots endpoint immediately reflects resolved slot pricing for both custom & base-tariff slots
    const pubSlotsRes = await request(app).get(
      `/api/facilities/POLICE_TURF/slots?date=${futureDate1}`
    );
    expect(pubSlotsRes.status).toBe(200);
    const pubSlots: any[] = pubSlotsRes.body.data.slots;

    const slot19 = pubSlots.find((s) => s.start_time === '19:00');
    expect(slot19).toMatchObject({
      pricing_tier_label: 'Floodlight Prime',
      is_custom_slot_price: true,
      effective_public_rate: 2000,
      effective_govt_rate: 1200,
      effective_gst_percent: 18,
      effective_half_court_public_rate: 1200,
      effective_half_court_govt_rate: 750,
    });

    const slot08 = pubSlots.find((s) => s.start_time === '08:00');
    expect(slot08).toMatchObject({
      pricing_tier_label: 'Morning',
      effective_public_rate: 1000,
      effective_govt_rate: 1000,
      effective_gst_percent: 18,
      effective_half_court_public_rate: 750,
      effective_half_court_govt_rate: 750,
    });

    // 2. PUBLIC user reserves & settles Floodlight Prime FULL slot (19:00-20:00): ₹2000 + 18% GST (₹360) = ₹2360
    const pubReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', publicCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate1,
        start_time: '19:00',
        end_time: '20:00',
        court_partition: 'FULL',
      });
    expect(pubReserve.status).toBe(201);
    expect(pubReserve.body.data.booking.pricing_tier_label).toBe('Floodlight Prime');
    expect(pubReserve.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '2000.00',
      gst_rate: 18,
      gst_amount: '360.00',
      final_total_paid: '2360.00',
    });

    const pubSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', publicCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: pubReserve.body.data.booking.id,
      });
    expect(pubSettle.status).toBe(201);
    expect(pubSettle.body.data.receipt.pricing_tier_label).toBe('Floodlight Prime');
    expect(pubSettle.body.data.receipt.pricing_breakdown).toEqual({
      base_fee: '2000.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '2000.00',
      gst_rate: 18,
      gst_amount: '360.00',
      final_total_paid: '2360.00',
    });

    // 3. GOVT_PERSONNEL user reserves & settles Floodlight Prime HALF_A slot (20:00-21:00):
    //    Public Half ₹1200, auto-derived Govt Half ₹750 -> Concession ₹450 (37.5%), GST 18% of 750 = ₹135, Total = ₹885
    const govtReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate1,
        start_time: '20:00',
        end_time: '21:00',
        court_partition: 'HALF_A',
      });
    expect(govtReserve.status).toBe(201);
    expect(govtReserve.body.data.booking.pricing_tier_label).toBe('Floodlight Prime');
    expect(govtReserve.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '1200.00',
      concession_discount: '450.00',
      concession_percent: 37.5,
      taxable_subtotal: '750.00',
      gst_rate: 18,
      gst_amount: '135.00',
      final_total_paid: '885.00',
    });

    const govtSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', govtCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: govtReserve.body.data.booking.id,
      });
    expect(govtSettle.status).toBe(201);
    expect(govtSettle.body.data.receipt.pricing_tier_label).toBe('Floodlight Prime');
    expect(govtSettle.body.data.receipt.pricing_breakdown).toEqual({
      base_fee: '1200.00',
      concession_discount: '450.00',
      concession_percent: 37.5,
      taxable_subtotal: '750.00',
      gst_rate: 18,
      gst_amount: '135.00',
      final_total_paid: '885.00',
    });
  });

  it('preserves immutable historical receipt snapshots after subsequent slot pricing edits and resets', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const govtCookie = await loginAs('si_anand', 'AnandPolice@2026!');

    // Step 1: Reserve & settle seeded Police Turf Daytime Off-Peak (13:00-14:00 FULL Mon-Fri)
    // Official Daytime Off-Peak: ₹450 + 18% GST (₹81) = ₹531
    const preReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate1,
        start_time: '13:00',
        end_time: '14:00',
        court_partition: 'FULL',
      });
    expect(preReserve.status).toBe(201);
    const preBookingId = preReserve.body.data.booking.id;

    const preSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', govtCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: preBookingId,
      });
    expect(preSettle.status).toBe(201);
    const preReceiptNo = preSettle.body.data.payment.receipt_no;
    expect(preSettle.body.data.receipt.pricing_tier_label).toBe('Daytime Off-Peak');
    expect(preSettle.body.data.receipt.pricing_breakdown).toEqual({
      base_fee: '450.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '450.00',
      gst_rate: 18,
      gst_amount: '81.00',
      final_total_paid: '531.00',
    });

    // Step 2: Admin drastically changes Afternoon slot pricing to ₹2500 / ₹1500 ("Tournament Special")
    const reviseRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/slots/pricing')
      .set('Cookie', adminCookie)
      .send({
        time_band: 'AFTERNOON',
        pricing_tier_label: 'Tournament Special',
        public_rate_override: 2500,
        govt_rate_override: 1500,
        revision_reason: 'District tournament afternoon schedule revision',
      });
    expect(reviseRes.status).toBe(200);

    // Step 3: Verify earlier settled receipt stays 100% immutable across Member Bookings, Member Payments, and Admin Payments Ledger
    const myBookingsRes = await request(app).get('/api/bookings/my').set('Cookie', govtCookie);
    const histBooking = myBookingsRes.body.data.bookings.find((b: any) => b.id === preBookingId);
    expect(histBooking.pricing_tier_label).toBe('Daytime Off-Peak');
    expect(histBooking.pricing_breakdown).toEqual({
      base_fee: '450.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '450.00',
      gst_rate: 18,
      gst_amount: '81.00',
      final_total_paid: '531.00',
    });

    const myPaymentsRes = await request(app).get('/api/payments/my').set('Cookie', govtCookie);
    const histMemberPayment = myPaymentsRes.body.data.payments.find(
      (p: any) => p.receipt_no === preReceiptNo
    );
    expect(histMemberPayment.pricing_breakdown).toEqual({
      base_fee: '450.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '450.00',
      gst_rate: 18,
      gst_amount: '81.00',
      final_total_paid: '531.00',
    });

    const adminPaymentsRes = await request(app)
      .get('/api/admin/payments')
      .set('Cookie', adminCookie);
    const histAdminPayment = adminPaymentsRes.body.data.payments.find(
      (p: any) => p.receipt_no === preReceiptNo
    );
    expect(histAdminPayment.pricing_breakdown).toEqual({
      base_fee: '450.00',
      concession_discount: '0.00',
      concession_percent: 0,
      taxable_subtotal: '450.00',
      gst_rate: 18,
      gst_amount: '81.00',
      final_total_paid: '531.00',
    });

    // Step 4: Verify a NEW booking on 13:00-14:00 (futureDate2) uses the revised ₹2500 / ₹1500 rate
    const postReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate2,
        start_time: '13:00',
        end_time: '14:00',
        court_partition: 'FULL',
      });
    expect(postReserve.status).toBe(201);
    expect(postReserve.body.data.booking.pricing_tier_label).toBe('Tournament Special');
    expect(postReserve.body.data.booking.pricing_breakdown).toEqual({
      base_fee: '2500.00',
      concession_discount: '1000.00',
      concession_percent: 40,
      taxable_subtotal: '1500.00',
      gst_rate: 18,
      gst_amount: '270.00',
      final_total_paid: '1770.00',
    });
  });

  it('appends immutable SLOT_PRICING_UPDATED Audit Log entries with before -> after diff and revision reason, and enforces 401/403 RBAC', async () => {
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const publicCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const govtCookie = await loginAs('si_anand', 'AnandPolice@2026!');

    // 1. RBAC checks: unauthenticated -> 401; PUBLIC & GOVT_PERSONNEL -> 403
    const unauthRes = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/slots/pricing')
      .send({ time_band: 'MORNING', public_rate_override: 1100 });
    expect(unauthRes.status).toBe(401);

    const pubForbidden = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/slots/pricing')
      .set('Cookie', publicCookie)
      .send({ time_band: 'MORNING', public_rate_override: 1100 });
    expect(pubForbidden.status).toBe(403);
    expect(pubForbidden.body.errorCode).toBe('INSUFFICIENT_ROLE_PERMISSIONS');

    const govtForbidden = await request(app)
      .patch('/api/admin/facilities/POLICE_TURF/slots/pricing')
      .set('Cookie', govtCookie)
      .send({ time_band: 'MORNING', public_rate_override: 1100 });
    expect(govtForbidden.status).toBe(403);
    expect(govtForbidden.body.errorCode).toBe('INSUFFICIENT_ROLE_PERMISSIONS');

    // 2. Authorized STAFF_ADMIN bulk update on FOOTBALL_GROUND EVENING band
    const patchRes = await request(app)
      .patch('/api/admin/facilities/FOOTBALL_GROUND/slots/pricing')
      .set('Cookie', adminCookie)
      .send({
        time_band: 'EVENING',
        pricing_tier_label: 'Stadium Floodlight',
        public_rate_override: 2600,
        govt_rate_override: 1500,
        revision_reason: 'GO Ref #219 — Stadium Floodlight Tariff',
      });
    expect(patchRes.status).toBe(200);

    // 3. Query Audit Logs under SLOTS filter and verify exact immutable metadata & diff
    const auditRes = await request(app)
      .get('/api/admin/audit-logs?action_category=SLOTS')
      .set('Cookie', adminCookie);
    expect(auditRes.status).toBe(200);

    const pricingLog = auditRes.body.data.audit_logs.find(
      (l: any) =>
        l.action_category === 'SLOT_PRICING_UPDATED' &&
        l.target_ref_id === 'FOOTBALL_GROUND'
    );
    expect(pricingLog).toBeDefined();
    expect(pricingLog.officer_username).toBe('insp_rajeev');
    expect(pricingLog.officer_role).toBe('STAFF_ADMIN');
    expect(pricingLog.target_entity).toBe('SLOT');
    expect(pricingLog.reason).toBe('GO Ref #219 — Stadium Floodlight Tariff');
    expect(pricingLog.details.pricing_tier_label).toBe('Stadium Floodlight');
    expect(pricingLog.details.revision_reason).toBe('GO Ref #219 — Stadium Floodlight Tariff');
    expect(pricingLog.details.affected_slots_count).toBe(5);
    expect(pricingLog.details.affected_slot_windows).toContain('18:00-19:00');

    const diff18 = pricingLog.details.slot_pricing_diffs.find(
      (d: any) => d.start_time === '18:00'
    );
    expect(diff18).toMatchObject({
      start_time: '18:00',
      end_time: '19:00',
      before: {
        pricing_tier_label: 'Floodlight Prime',
        effective_public_rate: 5000,
        effective_govt_rate: 5000,
      },
      after: {
        pricing_tier_label: 'Stadium Floodlight',
        effective_public_rate: 2600,
        effective_govt_rate: 1500,
      },
    });
  });
});
