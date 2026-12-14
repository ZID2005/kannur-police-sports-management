import crypto from 'crypto';
import {
  AccountStatus,
  FacilityCode,
  GovtVerificationStatus,
  MembershipStatus,
  PaymentMode,
  PaymentReferenceType,
  PaymentStatus,
  SlotBookingStatus,
  UserRole,
} from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import {
  setRazorpayClientOverrideForTests,
  type RazorpaySdkClient,
} from '../src/services/payments';
import {
  formatDateOnly,
  getIstDayOfWeek,
  getTodayIstDateStr,
  parseDateOnly,
  parseTimeToDate,
} from '../src/utils/time';
import { MembershipsService } from '../src/modules/memberships/memberships.service';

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
  isUsingInMemoryDb: true,
}));

import app from '../src/app';

const TEST_KEY_ID = 'rzp_test_upb1_123456';
const TEST_KEY_SECRET = 'kcp_test_upb1_secret_key_for_hmac_sha256';
const TEST_WEBHOOK_SECRET = 'kcp_test_upb1_webhook_secret_hmac_sha256';

function signCheckoutPayload(orderId: string, paymentId: string): string {
  return crypto
    .createHmac('sha256', TEST_KEY_SECRET)
    .update(`${orderId}|${paymentId}`, 'utf8')
    .digest('hex');
}

function signWebhookBody(rawJson: string | Buffer): string {
  return crypto.createHmac('sha256', TEST_WEBHOOK_SECRET).update(rawJson).digest('hex');
}

async function loginAs(username: string, password: string): Promise<string[]> {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  expect(res.status).toBe(200);
  const cookies = res.headers['set-cookie'];
  expect(cookies).toBeDefined();
  return Array.isArray(cookies) ? cookies : [cookies];
}

function getNonFridayFutureDateStr(daysFromNow: number): string {
  const dt = parseDateOnly(getTodayIstDateStr());
  dt.setUTCDate(dt.getUTCDate() + daysFromNow);
  if (dt.getUTCDay() === 5) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return formatDateOnly(dt);
}

describe('Main User Portal Batch 1 Security, Booking, Payment & Regression Fixes', () => {
  const savedEnv = { ...process.env };
  let orderCounter = 1;
  let refundCounter = 1;
  let mockPaymentsRefund: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
    orderCounter = 1;
    refundCounter = 1;
    delete process.env.ENABLE_BOOKING_REFUNDS;
    delete process.env.PAYMENT_PROVIDER;

    mockPaymentsRefund = vi.fn(async (paymentId: string, params: any) => ({
      id: `rfnd_upb1_${String(refundCounter++).padStart(4, '0')}`,
      payment_id: paymentId,
      amount: params.amount,
      status: 'pending',
    }));

    const fakeSdk: RazorpaySdkClient = {
      orders: {
        create: vi.fn(async (params: any) => ({
          id: `order_upb1_${String(orderCounter++).padStart(4, '0')}`,
          amount: params.amount,
          currency: params.currency,
          receipt: params.receipt,
          status: 'created',
          notes: params.notes,
        })) as any,
      },
      payments: {
        refund: mockPaymentsRefund as any,
        fetch: vi.fn(async (id: string) => ({
          id,
          status: 'captured',
          captured: true,
        })) as any,
      },
    };
    setRazorpayClientOverrideForTests(fakeSdk);
  });

  afterEach(() => {
    vi.useRealTimers();
    setRazorpayClientOverrideForTests(null);
    process.env = { ...savedEnv };
  });

  it('1. Helmet CSP response headers allowlist Razorpay Checkout & Carto/MapLibre GL blob workers', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    const csp = String(res.headers['content-security-policy'] ?? '');

    expect(csp).toContain("script-src 'self' https://checkout.razorpay.com");
    expect(csp).toContain(
      "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com"
    );
    expect(csp).toContain(
      "connect-src 'self' https://api.razorpay.com https://lumberjack.razorpay.com https://*.basemaps.cartocdn.com"
    );
    expect(csp).toContain("img-src 'self' data: blob: https://*.basemaps.cartocdn.com");
    expect(csp).toContain("worker-src 'self' blob:");
  });

  it('2. Enforces Option A authorization for is_police_waiver: verified APPROVED officers settle ₹0 immediately, while PUBLIC or PENDING users route to PENDING_APPROVAL with zero Gate QR/ID card', async () => {
    // 2a. Verified APPROVED officer (si_anand) -> instant_checkout + is_police_waiver succeeds at ₹0
    const anandCookies = await loginAs('si_anand', 'AnandPolice@2026!');
    // Cancel Anand's seeded PENDING_APPROVAL membership so he can submit a clean test application
    const seededAnandMem = await activeDb.membership.findFirst({
      where: { pass_code: 'KCP-MEM-000002' },
    });
    if (seededAnandMem) {
      await activeDb.membership.update({
        where: { id: seededAnandMem.id },
        data: { status: MembershipStatus.REJECTED },
      });
    }

    const officerApply = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', anandCookies)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
        is_police_waiver: true,
      });
    expect(officerApply.status).toBe(201);
    expect(officerApply.body.data.requires_admin_verification).toBe(false);
    expect(officerApply.body.data.membership.status).toBe(MembershipStatus.APPROVED_UNPAID);
    expect(officerApply.body.data.membership.payment_unlocked).toBe(true);
    expect(officerApply.body.data.membership.pricing_breakdown.final_total_paid).toBe('0.00');

    const officerSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', anandCookies)
      .send({
        reference_type: 'MEMBERSHIP',
        reference_id: officerApply.body.data.membership.id,
      });
    expect(officerSettle.status).toBe(201);
    expect(officerSettle.body.data.membership.status).toBe(MembershipStatus.ACTIVE);
    expect(officerSettle.body.data.payment.total_amount).toBe('0.00');

    const officerIdCard = await request(app)
      .get(`/api/memberships/${officerApply.body.data.membership.id}/id-card`)
      .set('Cookie', anandCookies);
    expect(officerIdCard.status).toBe(200);
    expect(officerIdCard.body.data.id_card.qr_token).toBeTruthy();

    // 2b. PUBLIC citizen claiming Retired Police waiver with instant_checkout: true -> forced PENDING_APPROVAL
    const pubReg = await request(app).post('/api/auth/register').send({
      username: 'retired_police_pub',
      full_name: 'Retired ASI Raghu',
      email: 'raghu.retired@example.org',
      password: 'CitizenPass@2026!',
      role: 'PUBLIC',
    });
    expect(pubReg.status).toBe(201);
    const pubCookies = Array.isArray(pubReg.headers['set-cookie'])
      ? pubReg.headers['set-cookie']
      : [pubReg.headers['set-cookie']];

    const pubApply = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', pubCookies)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
        is_police_waiver: true,
      });
    expect(pubApply.status).toBe(201);
    expect(pubApply.body.data.requires_admin_verification).toBe(true);
    expect(pubApply.body.data.membership.requires_admin_verification).toBe(true);
    expect(pubApply.body.data.membership.status).toBe(MembershipStatus.PENDING_APPROVAL);
    expect(pubApply.body.data.membership.payment_locked).toBe(true);
    expect(pubApply.body.data.membership.payment_unlocked).toBe(false);
    expect(pubApply.body.message).toContain('admin verification');

    const pubMemId = pubApply.body.data.membership.id;

    // Zero Gate QR / ID card access while PENDING_APPROVAL
    const pubMy = await request(app).get('/api/memberships/my').set('Cookie', pubCookies);
    expect(pubMy.status).toBe(200);
    expect(pubMy.body.data.memberships[0].qr_token).toBeNull();
    expect(pubMy.body.data.memberships[0].qr_verification_url).toBeNull();

    const pubIdCard = await request(app)
      .get(`/api/memberships/${pubMemId}/id-card`)
      .set('Cookie', pubCookies);
    expect(pubIdCard.status).toBe(403);
    expect(pubIdCard.body.errorCode).toBe('ID_CARD_NOT_ISSUED');

    const pubSettleAttempt = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', pubCookies)
      .send({ reference_type: 'MEMBERSHIP', reference_id: pubMemId });
    expect(pubSettleAttempt.status).toBe(400);
    expect(pubSettleAttempt.body.errorCode).toBe('MEMBERSHIP_NOT_ELIGIBLE_FOR_PAYMENT');

    // 2c. PENDING GOVT_PERSONNEL is blocked at route (403) and service forces PENDING_APPROVAL
    const pendingReg = await request(app).post('/api/auth/register').send({
      username: 'pending_waiver_cop',
      full_name: 'CPO Unverified Waiver',
      email: 'pending.waiver@keralapolice.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '818283',
      govtDepartment: 'Kannur Town',
    });
    expect(pendingReg.status).toBe(201);
    const pendingCookies = Array.isArray(pendingReg.headers['set-cookie'])
      ? pendingReg.headers['set-cookie']
      : [pendingReg.headers['set-cookie']];

    const routeBlocked = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', pendingCookies)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
        is_police_waiver: true,
      });
    expect(routeBlocked.status).toBe(403);
    expect(routeBlocked.body.errorCode).toBe('GOVT_VERIFICATION_PENDING');

    const pendingUserRecord = await activeDb.user.findUnique({
      where: { id: pendingReg.body.data.user.id },
    });
    const serviceResult = await MembershipsService.applyForMembership(
      {
        id: pendingUserRecord!.id,
        username: pendingUserRecord!.username,
        full_name: pendingUserRecord!.full_name,
        email: pendingUserRecord!.email,
        role: pendingUserRecord!.role,
        account_status: pendingUserRecord!.account_status,
        govtVerificationStatus: GovtVerificationStatus.PENDING,
        profile_photo_url: null,
        token_version: 0,
        must_change_password: false,
      },
      {
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        govt_service_proof_url: null,
        instant_checkout: true,
        declaration_accepted: true,
        is_police_waiver: true,
      }
    );
    expect(serviceResult.requires_admin_verification).toBe(true);
    expect(serviceResult.membership.status).toBe(MembershipStatus.PENDING_APPROVAL);
    expect(serviceResult.membership.payment_locked).toBe(true);
  });

  it('3. Late-payment collision rejects confirmation for AuthorityBlock, FacilityWeeklyBlock & past IST cutoff; payment.failed webhook preserves active hold', async () => {
    process.env.PAYMENT_PROVIDER = 'razorpay';
    process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

    vi.useFakeTimers({ toFake: ['Date'] });
    // Monday 2026-12-14 08:00 IST
    vi.setSystemTime(new Date('2026-12-14T08:00:00+05:30'));
    activeDb = createInMemoryPrisma();

    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const adminUser = await activeDb.user.findUnique({ where: { username: 'insp_rajeev' } });
    const turfFac = await activeDb.facility.findUnique({
      where: { code: FacilityCode.POLICE_TURF },
    });
    expect(adminUser && turfFac).toBeTruthy();

    const dateA = '2026-12-16';
    // 3a. Expired hold + AuthorityBlock covering the slot -> collision refund
    const resA = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: dateA,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'FULL',
      });
    expect(resA.status).toBe(201);
    const bookingAId = resA.body.data.booking.id;

    const orderA = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: bookingAId });
    expect(orderA.status).toBe(201);
    const orderAId = orderA.body.data.orderId;

    // 3b. Expired hold + FacilityWeeklyBlock covering the slot -> collision refund
    const resB = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: dateA,
        start_time: '12:00',
        end_time: '13:00',
        court_partition: 'FULL',
      });
    expect(resB.status).toBe(201);
    const bookingBId = resB.body.data.booking.id;

    const orderB = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: bookingBId });
    expect(orderB.status).toBe(201);
    const orderBId = orderB.body.data.orderId;

    // 3c. Hold at 10:00-11:00 today (2026-12-14) whose hold expires and clock moves past 10:00 IST
    const resC = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: '2026-12-14',
        start_time: '09:00',
        end_time: '10:00',
        court_partition: 'FULL',
      });
    expect(resC.status).toBe(201);
    const bookingCId = resC.body.data.booking.id;

    const orderC = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: bookingCId });
    expect(orderC.status).toBe(201);
    const orderCId = orderC.body.data.orderId;

    // 3d. Active hold + payment.failed webhook from attempt #1 -> keeps hold active so attempt #2 succeeds
    const resD = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: '2026-12-17',
        start_time: '15:00',
        end_time: '16:00',
        court_partition: 'FULL',
      });
    expect(resD.status).toBe(201);
    const bookingDId = resD.body.data.booking.id;

    const orderD1 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: bookingDId });
    expect(orderD1.status).toBe(201);
    const orderD1Id = orderD1.body.data.orderId;

    const failWebhookBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_attempt1_failed',
            order_id: orderD1Id,
          },
        },
      },
    });
    const failWhRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signWebhookBody(failWebhookBody))
      .set('x-razorpay-event-id', 'evt_upb1_fail_d1')
      .send(failWebhookBody);
    expect(failWhRes.status).toBe(200);

    const pD1After = await activeDb.payment.findUnique({ where: { gatewayOrderId: orderD1Id } });
    expect(pD1After?.status).toBe(PaymentStatus.FAILED);
    const bDAfterFail = await activeDb.slotBooking.findUnique({ where: { id: bookingDId } });
    expect(bDAfterFail?.status).toBe(SlotBookingStatus.PENDING_PAYMENT);
    expect((bDAfterFail as any)?.holdExpiresAt).toBeTruthy();

    // Retry payment within active hold window -> succeeds
    const orderD2 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: bookingDId });
    expect(orderD2.status).toBe(201);
    const orderD2Id = orderD2.body.data.orderId;

    const verifyD2 = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', priyaCookies)
      .send({
        razorpay_order_id: orderD2Id,
        razorpay_payment_id: 'pay_attempt2_ok',
        razorpay_signature: signCheckoutPayload(orderD2Id, 'pay_attempt2_ok'),
      });
    expect(verifyD2.status).toBe(200);
    expect(verifyD2.body.data.slot_booking.status).toBe(SlotBookingStatus.CONFIRMED);

    // Advance time by 70 minutes (09:10 IST on 2026-12-14):
    // - Holds for A, B, C have expired (> 10 mins)
    // - Slot C (09:00 on 2026-12-14) is now in the past in IST
    vi.setSystemTime(new Date('2026-12-14T09:10:00+05:30'));
    const freshPriyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');

    // Add AuthorityBlock covering A (10:00-11:00 on 2026-12-16) and FacilityWeeklyBlock covering B (12:00-13:00 on Wednesday)
    await activeDb.authorityBlock.create({
      data: {
        facility_id: turfFac!.id,
        block_date: parseDateOnly(dateA),
        start_time: parseTimeToDate('10:00'),
        end_time: parseTimeToDate('11:00'),
        court_partition: 'FULL',
        internal_reason: 'Admin Turf Maintenance',
        created_by_officer_id: adminUser!.id,
        is_active: true,
      },
    });
    await (activeDb as any).facilityWeeklyBlock.create({
      data: {
        facility_id: turfFac!.id,
        day_of_week: getIstDayOfWeek(dateA),
        start_time: parseTimeToDate('12:00'),
        end_time: parseTimeToDate('13:00'),
        public_label: 'Weekly Squad Drill',
        is_active: true,
      },
    });

    for (const [ordId, payId, bId] of [
      [orderAId, 'pay_late_auth_block', bookingAId],
      [orderBId, 'pay_late_weekly_block', bookingBId],
      [orderCId, 'pay_late_past_slot', bookingCId],
    ]) {
      const verifyLate = await request(app)
        .post('/api/payments/razorpay/verify')
        .set('Cookie', freshPriyaCookies)
        .send({
          razorpay_order_id: ordId,
          razorpay_payment_id: payId,
          razorpay_signature: signCheckoutPayload(ordId, payId),
        });
      expect(verifyLate.status).toBe(409);
      expect(verifyLate.body.errorCode).toBe('HOLD_EXPIRED_SLOT_TAKEN');
      const bAfter = await activeDb.slotBooking.findUnique({ where: { id: bId } });
      expect(bAfter?.status).toBe(SlotBookingStatus.CANCELLED);
    }

    expect(mockPaymentsRefund).toHaveBeenCalledTimes(3);
  });

  it('4. Redacts confidential AuthorityBlock.internal_reason from citizen notifications', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const adminCookies = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const targetDate = getNonFridayFutureDateStr(6);

    const res = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: targetDate,
        start_time: '15:00',
        end_time: '16:00',
        court_partition: 'FULL',
      });
    expect(res.status).toBe(201);
    const bookingCode = res.body.data.booking.booking_code;

    const blockRes = await request(app)
      .post('/api/admin/slots/block')
      .set('Cookie', adminCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        block_date: targetDate,
        start_time: '15:00',
        end_time: '16:00',
        internal_reason: 'TOP_SECRET_VIP_CONVOY_DETAIL',
        force_override: true,
      });
    expect(blockRes.status).toBe(201);

    const notifsRes = await request(app).get('/api/notifications').set('Cookie', arjunCookies);
    expect(notifsRes.status).toBe(200);
    const notif = notifsRes.body.data.notifications.find(
      (n: any) => n.type === 'BOOKING_CANCELLED_BY_ADMIN' && n.bookingCode === bookingCode
    );
    expect(notif).toBeTruthy();
    expect(notif.message).not.toContain('TOP_SECRET_VIP_CONVOY_DETAIL');
    expect(notif.message).toContain(
      'Your reserved slot was affected by an official department schedule update or maintenance block'
    );
  });

  it('5. Returns Public tariffs for PENDING/DECLINED PEN applicants, Govt tariffs for APPROVED officers, and falls back to guest browsing on stale/invalid cookies', async () => {
    const adminCookies = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    const regRes = await request(app).post('/api/auth/register').send({
      username: 'tariff_pen_user',
      full_name: 'SI Tariff Test',
      email: 'tariff.pen@keralapolice.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '909192',
      govtDepartment: 'Kannur Cyber Cell',
    });
    expect(regRes.status).toBe(201);
    const userId = regRes.body.data.user.id;
    const officerCookies = Array.isArray(regRes.headers['set-cookie'])
      ? regRes.headers['set-cookie']
      : [regRes.headers['set-cookie']];

    // PENDING -> PUBLIC category & Public rates
    const pendingFacRes = await request(app).get('/api/facilities').set('Cookie', officerCookies);
    expect(pendingFacRes.status).toBe(200);
    const pendingTrack = pendingFacRes.body.data.facilities.find(
      (f: any) => f.code === 'SYNTHETIC_TRACK'
    );
    expect(pendingTrack.user_category).toBe('PUBLIC');
    expect(
      pendingTrack.tariffs.find((t: any) => t.booking_type === 'SIX_MONTH_PASS').base_price
    ).toBe('2000.00');

    // DECLINED -> still PUBLIC category & Public rates
    const declineRes = await request(app)
      .post(`/api/admin/approvals/${userId}/decline`)
      .set('Cookie', adminCookies)
      .send({ note: 'Verification pending docs' });
    expect(declineRes.status).toBe(200);

    const declinedFacRes = await request(app).get('/api/facilities').set('Cookie', officerCookies);
    expect(declinedFacRes.status).toBe(200);
    const declinedTrack = declinedFacRes.body.data.facilities.find(
      (f: any) => f.code === 'SYNTHETIC_TRACK'
    );
    expect(declinedTrack.user_category).toBe('PUBLIC');
    expect(
      declinedTrack.tariffs.find((t: any) => t.booking_type === 'SIX_MONTH_PASS').base_price
    ).toBe('2000.00');

    // APPROVED -> GOVT_PERSONNEL category & concessional Govt rates
    const approveRes = await request(app)
      .post(`/api/admin/approvals/${userId}/approve`)
      .set('Cookie', adminCookies)
      .send({ note: 'PEN verified' });
    expect(approveRes.status).toBe(200);

    const approvedFacRes = await request(app).get('/api/facilities').set('Cookie', officerCookies);
    expect(approvedFacRes.status).toBe(200);
    const approvedTrack = approvedFacRes.body.data.facilities.find(
      (f: any) => f.code === 'SYNTHETIC_TRACK'
    );
    expect(approvedTrack.user_category).toBe('GOVT_PERSONNEL');
    expect(
      approvedTrack.tariffs.find((t: any) => t.booking_type === 'SIX_MONTH_PASS').base_price
    ).toBe('1500.00');
    const approvedBadminton = approvedFacRes.body.data.facilities.find(
      (f: any) => f.code === 'BADMINTON_COURT'
    );
    expect(
      approvedBadminton.tariffs.find((t: any) => t.booking_type === 'MONTHLY_PASS').base_price
    ).toBe('600.00');

    // Stale / invalid / expired / revoked / suspended cookies on optionalAuthenticate endpoints -> 200 guest fallback
    const futureDate = getNonFridayFutureDateStr(4);
    const expiredToken = jwt.sign(
      {
        sub: userId,
        username: 'tariff_pen_user',
        role: UserRole.GOVT_PERSONNEL,
        token_version: 0,
      },
      env.JWT_SECRET,
      { expiresIn: -10 }
    );

    for (const badCookie of [
      `${env.SESSION_COOKIE_NAME}=not-a-valid-jwt`,
      `${env.SESSION_COOKIE_NAME}=${expiredToken}`,
    ]) {
      const facGuest = await request(app).get('/api/facilities').set('Cookie', [badCookie]);
      expect(facGuest.status).toBe(200);
      expect(facGuest.body.data.facilities[0].user_category).toBe('PUBLIC');
      expect(String(facGuest.headers['set-cookie'] ?? '')).toContain(`${env.SESSION_COOKIE_NAME}=;`);

      const slotsGuest = await request(app)
        .get(`/api/facilities/POLICE_TURF/slots?date=${futureDate}`)
        .set('Cookie', [badCookie]);
      expect(slotsGuest.status).toBe(200);

      const summaryGuest = await request(app)
        .get(`/api/facilities/POLICE_TURF/availability-summary?start_date=${futureDate}&days=3`)
        .set('Cookie', [badCookie]);
      expect(summaryGuest.status).toBe(200);

      // Strict authenticate route still rejects with 401
      const strictMe = await request(app).get('/api/auth/me').set('Cookie', [badCookie]);
      expect(strictMe.status).toBe(401);
    }

    // Suspended user cookie -> public endpoints succeed as guest; strict /api/auth/me returns 403 ACCOUNT_SUSPENDED
    await activeDb.user.update({
      where: { id: userId },
      data: { account_status: AccountStatus.SUSPENDED, ban_reason: 'Routine audit' },
    });

    const suspendedPublic = await request(app).get('/api/facilities').set('Cookie', officerCookies);
    expect(suspendedPublic.status).toBe(200);
    expect(suspendedPublic.body.data.facilities[0].user_category).toBe('PUBLIC');

    const suspendedMe = await request(app).get('/api/auth/me').set('Cookie', officerCookies);
    expect(suspendedMe.status).toBe(403);
    expect(suspendedMe.body.errorCode).toBe('ACCOUNT_SUSPENDED');
  });

  it('6. Enforces FacilityWeeklyBlock on TOURNAMENT_HIRE, rejects expired TRACK_CHECKIN passes, and blocks duplicate same-session TRACK_CHECKIN (409 ALREADY_CHECKED_IN)', async () => {
    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const targetDate = getNonFridayFutureDateStr(4);

    // 6a. Add a FacilityWeeklyBlock covering 11:00-15:00 on BADMINTON_COURT for targetDate's weekday
    const badmintonFac = await activeDb.facility.findUnique({
      where: { code: FacilityCode.BADMINTON_COURT },
    });
    expect(badmintonFac).toBeTruthy();
    await (activeDb as any).facilityWeeklyBlock.create({
      data: {
        facility_id: badmintonFac!.id,
        day_of_week: getIstDayOfWeek(targetDate),
        start_time: parseTimeToDate('11:00'),
        end_time: parseTimeToDate('15:00'),
        public_label: 'Weekly Court Polishing & Maintenance',
        is_active: true,
      },
    });

    const blockedTourney = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'BADMINTON_COURT',
        booking_date: targetDate,
        start_time: '11:00',
        end_time: '14:00',
        duration_hours: 3,
        activity_mode: 'TOURNAMENT_HIRE',
      });
    expect(blockedTourney.status).toBe(409);
    expect(blockedTourney.body.errorCode).toBe('WEEKLY_BLOCK_CONFLICT');

    // 6b. TRACK_CHECKIN with status=ACTIVE pass whose end_date is in the past -> 403 TRACK_MEMBERSHIP_EXPIRED
    const arjunUser = await activeDb.user.findUnique({ where: { username: 'arjun_menon' } });
    const trackFac = await activeDb.facility.findUnique({
      where: { code: FacilityCode.SYNTHETIC_TRACK },
    });
    expect(arjunUser && trackFac).toBeTruthy();

    const yesterdayDt = parseDateOnly(getTodayIstDateStr());
    yesterdayDt.setUTCDate(yesterdayDt.getUTCDate() - 1);
    const sixMonthsAgo = parseDateOnly(getTodayIstDateStr());
    sixMonthsAgo.setUTCMonth(sixMonthsAgo.getUTCMonth() - 6);

    await activeDb.membership.create({
      data: {
        pass_code: 'KCP-MEM-880001',
        user_id: arjunUser!.id,
        facility_id: trackFac!.id,
        duration_months: 6,
        start_date: sixMonthsAgo,
        end_date: yesterdayDt,
        session_window: 'MORNING',
        status: MembershipStatus.ACTIVE,
      } as any,
    });

    const expiredTrackCheckIn = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: targetDate,
        start_time: '05:30',
        end_time: '09:00',
        activity_mode: 'TRACK_CHECKIN',
      });
    expect(expiredTrackCheckIn.status).toBe(403);
    expect(expiredTrackCheckIn.body.errorCode).toBe('TRACK_MEMBERSHIP_EXPIRED');

    // 6c. Priya has an unexpired ACTIVE pass: first check-in succeeds, duplicate same-session fails 409 ALREADY_CHECKED_IN
    const firstCheckIn = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: targetDate,
        start_time: '05:30',
        end_time: '09:00',
        activity_mode: 'TRACK_CHECKIN',
      });
    expect(firstCheckIn.status).toBe(201);
    expect(firstCheckIn.body.data.booking.status).toBe(SlotBookingStatus.CONFIRMED);

    const dupCheckIn = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: targetDate,
        start_time: '05:30',
        end_time: '09:00',
        activity_mode: 'TRACK_CHECKIN',
      });
    expect(dupCheckIn.status).toBe(409);
    expect(dupCheckIn.body.errorCode).toBe('ALREADY_CHECKED_IN');

    // Different session (evening 18:00-21:00) on the same date is still permitted
    const eveningCheckIn = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: targetDate,
        start_time: '18:00',
        end_time: '21:00',
        activity_mode: 'TRACK_CHECKIN',
      });
    expect(eveningCheckIn.status).toBe(201);
  });

  it('7. Clamps month-end membership expiry in payments.service.ts (2026-08-31 + 6 months -> 2027-02-28)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-31T11:30:00+05:30'));
    activeDb = createInMemoryPrisma();

    const regRes = await request(app).post('/api/auth/register').send({
      username: 'aug31_member',
      full_name: 'August ThirtyOne',
      email: 'aug31@example.org',
      password: 'CitizenPass@2026!',
      role: 'PUBLIC',
    });
    expect(regRes.status).toBe(201);
    const memberCookies = Array.isArray(regRes.headers['set-cookie'])
      ? regRes.headers['set-cookie']
      : [regRes.headers['set-cookie']];

    const applyRes = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', memberCookies)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(applyRes.status).toBe(201);

    const settleRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', memberCookies)
      .send({
        reference_type: 'MEMBERSHIP',
        reference_id: applyRes.body.data.membership.id,
      });
    expect(settleRes.status).toBe(201);
    expect(settleRes.body.data.membership.start_date_formatted).toBe('2026-08-31');
    expect(settleRes.body.data.membership.end_date_formatted).toBe('2027-02-28');
  });

  it('8. Sanitizes refund fields on GET /api/bookings/my and GET /api/payments/my when ENABLE_BOOKING_REFUNDS=false', async () => {
    process.env.ENABLE_BOOKING_REFUNDS = 'false';
    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');

    const priya = await activeDb.user.findUnique({ where: { username: 'priya_mohan' } });
    expect(priya).toBeTruthy();
    const priyaPayments = await activeDb.payment.findMany({
      where: { user_id: priya!.id, reference_type: PaymentReferenceType.SLOT_BOOKING },
    });
    const settledBookingPay = priyaPayments.find((p) => p.status === PaymentStatus.SETTLED);
    expect(settledBookingPay).toBeTruthy();

    await activeDb.payment.update({
      where: { id: settledBookingPay!.id },
      data: {
        gatewayRefundId: 'rfnd_secret_member_01',
        refundStatus: 'REFUND_PROCESSED',
        refundedAmount: '944.00',
        refundedAt: new Date(),
      } as any,
    });

    const myBookings = await request(app).get('/api/bookings/my').set('Cookie', priyaCookies);
    expect(myBookings.status).toBe(200);
    const matchingBooking = myBookings.body.data.bookings.find(
      (b: any) => b.id === settledBookingPay!.reference_id
    );
    expect(matchingBooking).toBeTruthy();
    expect(matchingBooking.receipt.gatewayRefundId).toBeNull();
    expect(matchingBooking.receipt.refundStatus).toBeNull();
    expect(matchingBooking.receipt.refundedAmount).toBeNull();
    expect(matchingBooking.receipt.refundedAt).toBeNull();

    const myPayments = await request(app).get('/api/payments/my').set('Cookie', priyaCookies);
    expect(myPayments.status).toBe(200);
    const matchingPay = myPayments.body.data.payments.find(
      (p: any) => p.id === settledBookingPay!.id
    );
    expect(matchingPay).toBeTruthy();
    expect(matchingPay.gatewayRefundId).toBeNull();
    expect(matchingPay.refundStatus).toBeNull();
    expect(matchingPay.refundedAmount).toBeNull();
    expect(matchingPay.refundedAt).toBeNull();

    // When ENABLE_BOOKING_REFUNDS=true, refund fields are exposed cleanly
    process.env.ENABLE_BOOKING_REFUNDS = 'true';
    const myBookingsEnabled = await request(app).get('/api/bookings/my').set('Cookie', priyaCookies);
    expect(myBookingsEnabled.status).toBe(200);
    const enabledBooking = myBookingsEnabled.body.data.bookings.find(
      (b: any) => b.id === settledBookingPay!.reference_id
    );
    expect(enabledBooking.receipt.gatewayRefundId).toBe('rfnd_secret_member_01');
    expect(enabledBooking.receipt.refundStatus).toBe('REFUND_PROCESSED');
    expect(enabledBooking.receipt.refundedAmount).toBe('944.00');
    expect(enabledBooking.receipt.refundedAt).toBeTruthy();

    const myPaymentsEnabled = await request(app).get('/api/payments/my').set('Cookie', priyaCookies);
    expect(myPaymentsEnabled.status).toBe(200);
    const enabledPay = myPaymentsEnabled.body.data.payments.find(
      (p: any) => p.id === settledBookingPay!.id
    );
    expect(enabledPay.gatewayRefundId).toBe('rfnd_secret_member_01');
    expect(enabledPay.refundStatus).toBe('REFUND_PROCESSED');
    expect(enabledPay.refundedAmount).toBe('944.00');
    expect(enabledPay.refundedAt).toBeTruthy();
  });
});
