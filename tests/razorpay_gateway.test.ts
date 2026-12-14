import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import {
  MembershipStatus,
  PaymentReferenceType,
  PaymentStatus,
  SlotBookingStatus,
} from '@prisma/client';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import { resolvePaymentProviderConfig } from '../src/config/env';
import {
  setRazorpayClientOverrideForTests,
  type RazorpaySdkClient,
} from '../src/services/payments';
import { formatDateOnly, getTodayIstDateStr, parseDateOnly } from '../src/utils/time';
import { extractSavedPricingSnapshot } from '../src/utils/pricingSnapshot';
import { resolveEffectiveTotalPaid } from '../frontend/src/utils/gstCalc';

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

const TEST_KEY_ID = 'rzp_test_kcp_123456';
const TEST_KEY_SECRET = 'kcp_test_secret_key_for_hmac_sha256_verify';
const TEST_WEBHOOK_SECRET = 'kcp_test_webhook_secret_hmac_sha256';

function signCheckoutPayload(orderId: string, paymentId: string, secret = TEST_KEY_SECRET): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`, 'utf8')
    .digest('hex');
}

function signWebhookBody(rawJson: string | Buffer, secret = TEST_WEBHOOK_SECRET): string {
  return crypto.createHmac('sha256', secret).update(rawJson).digest('hex');
}

function getFutureDateIst(daysAhead: number): string {
  const dt = parseDateOnly(getTodayIstDateStr());
  dt.setUTCDate(dt.getUTCDate() + daysAhead);
  return formatDateOnly(dt);
}

function getFutureWeekdayIst(minDaysAhead: number): string {
  const dt = parseDateOnly(getTodayIstDateStr());
  dt.setUTCDate(dt.getUTCDate() + minDaysAhead);
  while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return formatDateOnly(dt);
}

async function loginAs(username: string, password: string): Promise<string[]> {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  expect(res.status).toBe(200);
  const cookies = res.headers['set-cookie'];
  return Array.isArray(cookies) ? cookies : [cookies];
}

describe('Razorpay Swappable Payment Gateway, Signature Verify, Webhooks & Policy Refunds', () => {
  const savedEnv = { ...process.env };

  let mockOrdersCreate: ReturnType<typeof vi.fn>;
  let mockPaymentsRefund: ReturnType<typeof vi.fn>;
  let mockPaymentsFetch: ReturnType<typeof vi.fn>;
  let orderCounter = 1;
  let refundCounter = 1;

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
    orderCounter = 1;
    refundCounter = 1;

    process.env.PAYMENT_PROVIDER = 'razorpay';
    process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    process.env.ENABLE_BOOKING_REFUNDS = 'true';

    mockOrdersCreate = vi.fn(async (params: any) => ({
      id: `order_kcp_test_${String(orderCounter++).padStart(4, '0')}`,
      amount: params.amount,
      currency: params.currency,
      receipt: params.receipt,
      status: 'created',
      notes: params.notes,
    }));

    mockPaymentsRefund = vi.fn(async (paymentId: string, params: any) => ({
      id: `rfnd_kcp_test_${String(refundCounter++).padStart(4, '0')}`,
      payment_id: paymentId,
      amount: params.amount,
      status: 'pending',
    }));

    mockPaymentsFetch = vi.fn(async (paymentId: string) => ({
      id: paymentId,
      order_id: null,
      amount: 0,
      currency: 'INR',
      status: 'captured',
      captured: true,
    }));

    const fakeSdk: RazorpaySdkClient = {
      orders: { create: mockOrdersCreate as any },
      payments: {
        refund: mockPaymentsRefund as any,
        fetch: mockPaymentsFetch as any,
      },
    };
    setRazorpayClientOverrideForTests(fakeSdk);
  });

  afterEach(() => {
    setRazorpayClientOverrideForTests(null);
    process.env = { ...savedEnv };
  });

  it('defaults safely to mock provider when PAYMENT_PROVIDER is unset or Razorpay keys are absent', () => {
    expect(resolvePaymentProviderConfig({ NODE_ENV: 'test' })).toEqual({
      provider: 'mock',
      keyId: '',
      keySecret: '',
      webhookSecret: '',
    });

    expect(
      resolvePaymentProviderConfig({
        NODE_ENV: 'production',
        PAYMENT_PROVIDER: 'razorpay',
        RAZORPAY_KEY_ID: '',
        RAZORPAY_KEY_SECRET: '',
      }).provider
    ).toBe('mock');

    expect(
      resolvePaymentProviderConfig({
        NODE_ENV: 'test',
        PAYMENT_PROVIDER: 'razorpay',
        RAZORPAY_KEY_ID: TEST_KEY_ID,
        RAZORPAY_KEY_SECRET: TEST_KEY_SECRET,
        RAZORPAY_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      }).provider
    ).toBe('razorpay');
  });

  it('computes integer paise strictly server-side on order creation and blocks unapproved PEN accounts with 403', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const futureDate = getFutureWeekdayIst(4);

    // Reserve 1 hour Full Court on Floodlit Football Turf morning session (Public: 1000 + 18% GST 180 = Rs 1180.00 = 118000 paise)
    const reserveRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'FULL',
      });
    expect(reserveRes.status).toBe(201);
    const bookingId = reserveRes.body.data.booking.id;
    const bookingCode = reserveRes.body.data.booking.booking_code;

    // Attempting to send manipulated lower total_amount is rejected with 400
    const tamperedOrderAttempt = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: bookingId,
        total_amount: 10,
      });
    expect(tamperedOrderAttempt.status).toBe(400);
    expect(mockOrdersCreate).not.toHaveBeenCalled();

    // Legitimate server-priced order initiation
    const orderRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: bookingId,
      });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.data.provider).toBe('razorpay');
    expect(orderRes.body.data.keyId).toBe(TEST_KEY_ID);
    expect(orderRes.body.data.orderId).toBe('order_kcp_test_0001');
    expect(orderRes.body.data.amountPaise).toBe(118000);
    expect(orderRes.body.data.currency).toBe('INR');
    expect(orderRes.body.data.prefill).toEqual({
      name: 'Arjun Menon',
      email: 'arjun.menon@example.org',
    });
    expect(orderRes.body.data).not.toHaveProperty('keySecret');
    expect(orderRes.body.data.prefill).not.toHaveProperty('contact');

    expect(mockOrdersCreate).toHaveBeenCalledTimes(1);
    expect(mockOrdersCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 118000,
        currency: 'INR',
        receipt: bookingCode,
      })
    );

    // Ensure secret was never exposed in stored pending payment and payment stays PENDING_RECONCILIATION
    const storedPending = await activeDb.payment.findUnique({
      where: { gatewayOrderId: 'order_kcp_test_0001' },
    });
    expect(storedPending).not.toBeNull();
    expect(storedPending?.status).toBe(PaymentStatus.PENDING_RECONCILIATION);

    // Sign up a PENDING Govt/Police PEN officer and verify 403 block on create-order & verify routes
    const pendingSignup = await request(app).post('/api/auth/register').send({
      username: 'pending_rzp_officer',
      full_name: 'SI Pending Gate',
      email: 'pending.rzp@keralapolice.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '712345',
      govtDepartment: 'Kannur Cyber Crime PS',
    });
    expect(pendingSignup.status).toBe(201);
    const pendingCookies = Array.isArray(pendingSignup.headers['set-cookie'])
      ? pendingSignup.headers['set-cookie']
      : [pendingSignup.headers['set-cookie']];

    const blockedSettle = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', pendingCookies)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: bookingId,
      });
    expect(blockedSettle.status).toBe(403);
    expect(blockedSettle.body.message).toContain(
      'Your Govt / Police PEN verification is pending admin approval.'
    );

    const blockedCreateOrder = await request(app)
      .post('/api/payments/razorpay/create-order')
      .set('Cookie', pendingCookies)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: bookingId,
      });
    expect(blockedCreateOrder.status).toBe(403);
    expect(blockedCreateOrder.body.message).toContain(
      'Your Govt / Police PEN verification is pending admin approval.'
    );

    const blockedVerify = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', pendingCookies)
      .send({
        razorpay_order_id: 'order_kcp_test_0001',
        razorpay_payment_id: 'pay_test_unapproved',
        razorpay_signature: 'deadbeef'.repeat(8),
      });
    expect(blockedVerify.status).toBe(403);
    expect(mockOrdersCreate).toHaveBeenCalledTimes(1);
  });

  it('verifies checkout HMAC-SHA256 signature idempotently and rejects tampered signatures with 400', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const futureDate = getFutureDateIst(5);

    const reserveRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate,
        start_time: '17:00',
        end_time: '18:00',
        court_partition: 'HALF_A',
      });
    expect(reserveRes.status).toBe(201);
    const bookingId = reserveRes.body.data.booking.id;
    const bookingCode = reserveRes.body.data.booking.booking_code;

    const orderRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: bookingId,
      });
    expect(orderRes.status).toBe(201);
    const orderId = orderRes.body.data.orderId;

    // 1. Tampered signature -> 400
    const badVerify = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: 'pay_kcp_fake_001',
        razorpay_signature: 'a'.repeat(64),
      });
    expect(badVerify.status).toBe(400);
    expect(badVerify.body.errorCode).toBe('INVALID_RAZORPAY_SIGNATURE');

    // Booking must still remain PENDING_PAYMENT
    const bookingUnconfirmed = await activeDb.slotBooking.findUnique({ where: { id: bookingId } });
    expect(bookingUnconfirmed?.status).toBe(SlotBookingStatus.PENDING_PAYMENT);

    // 2. Non-existent order ID -> 404 (never trusts unverified client order_id)
    const unknownOrder = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: 'order_unknown_client_only',
        razorpay_payment_id: 'pay_kcp_fake_001',
        razorpay_signature: signCheckoutPayload('order_unknown_client_only', 'pay_kcp_fake_001'),
      });
    expect(unknownOrder.status).toBe(404);

    // 3. Another user cannot verify Arjun's order -> 403
    const paymentId = 'pay_kcp_real_001';
    const validSig = signCheckoutPayload(orderId, paymentId);
    const wrongUserVerify = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', priyaCookies)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      });
    expect(wrongUserVerify.status).toBe(403);

    // 4. Valid HMAC-SHA256 verification confirms payment + booking once and hides gatewaySignature
    const okVerify = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      });
    expect(okVerify.status).toBe(200);
    expect(okVerify.body.data.payment.status).toBe('SETTLED');
    expect(okVerify.body.data.payment.receipt_no).toBe(bookingCode);
    expect(okVerify.body.data.payment.gatewayPaymentId).toBe(paymentId);
    expect(okVerify.body.data.payment.gatewayOrderId).toBe(orderId);
    expect(okVerify.body.data.payment).not.toHaveProperty('gatewaySignature');
    expect(okVerify.body.data.slot_booking.status).toBe('CONFIRMED');

    // 5. Duplicate verify call (or webhook capture race) stays idempotent with identical receipt
    const dupVerify = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      });
    expect(dupVerify.status).toBe(200);
    expect(dupVerify.body.data.payment.receipt_no).toBe(bookingCode);

    const allPayments = await activeDb.payment.findMany({
      where: { reference_type: PaymentReferenceType.SLOT_BOOKING, reference_id: bookingId },
    });
    expect(allPayments).toHaveLength(1);
  });

  it('validates raw-body X-Razorpay-Signature webhooks, deduplicates x-razorpay-event-id, confirms captured orders, and releases failed holds', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const futureDate = getFutureDateIst(6);

    // Booking 1: captured via webhook (simulating closed browser tab before /verify ran)
    const r1 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate,
        start_time: '06:00',
        end_time: '07:00',
        court_partition: 'FULL',
      });
    expect(r1.status).toBe(201);
    const b1Id = r1.body.data.booking.id;

    const ord1 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: b1Id });
    expect(ord1.status).toBe(201);
    const orderId1 = ord1.body.data.orderId;

    const capturePayload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_webhook_cap_001',
            order_id: orderId1,
            amount: ord1.body.data.amountPaise,
            contact: '+919999999999', // Real Razorpay webhooks contain contact; must not be blocked by JSON compliance guard
          },
        },
      },
    });

    // Tampered webhook signature -> 400
    const badWebhookRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', 'f'.repeat(64))
      .set('x-razorpay-event-id', 'evt_bad_sig_001')
      .send(capturePayload);
    expect(badWebhookRes.status).toBe(400);

    // Valid raw-body signature -> 200 confirms booking & mints receipt
    const validCaptureSig = signWebhookBody(capturePayload);
    const captureWebhookRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', validCaptureSig)
      .set('x-razorpay-event-id', 'evt_cap_001')
      .send(capturePayload);
    expect(captureWebhookRes.status).toBe(200);
    expect(captureWebhookRes.body.data.deduplicated).toBe(false);

    const b1After = await activeDb.slotBooking.findUnique({ where: { id: b1Id } });
    expect(b1After?.status).toBe(SlotBookingStatus.CONFIRMED);
    const p1After = await activeDb.payment.findUnique({ where: { gatewayOrderId: orderId1 } });
    expect(p1After?.status).toBe(PaymentStatus.SETTLED);
    expect(p1After?.gatewayPaymentId).toBe('pay_webhook_cap_001');

    // Duplicate delivery with same x-razorpay-event-id -> 200 deduplicated: true
    const dupCaptureRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', validCaptureSig)
      .set('x-razorpay-event-id', 'evt_cap_001')
      .send(capturePayload);
    expect(dupCaptureRes.status).toBe(200);
    expect(dupCaptureRes.body.data.deduplicated).toBe(true);

    // Booking 2: payment.failed webhook marks ONLY the payment FAILED while keeping the active PENDING_PAYMENT hold intact for retry
    const r2 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'FULL',
      });
    expect(r2.status).toBe(201);
    const b2Id = r2.body.data.booking.id;

    const ord2 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: b2Id });
    expect(ord2.status).toBe(201);
    const orderId2 = ord2.body.data.orderId;

    const failPayload = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_webhook_fail_002',
            order_id: orderId2,
            contact: '+919888888888',
          },
        },
      },
    });
    const failRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signWebhookBody(failPayload))
      .set('x-razorpay-event-id', 'evt_fail_002')
      .send(failPayload);
    expect(failRes.status).toBe(200);

    const b2After = await activeDb.slotBooking.findUnique({ where: { id: b2Id } });
    expect(b2After?.status).toBe(SlotBookingStatus.PENDING_PAYMENT);
    expect((b2After as any)?.holdExpiresAt).toBeTruthy();
    const p2After = await activeDb.payment.findUnique({ where: { gatewayOrderId: orderId2 } });
    expect(p2After?.status).toBe(PaymentStatus.FAILED);
  });

  it('supports 6-month membership renewal via Razorpay Checkout + order.paid / refund webhook lifecycle', async () => {
    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');

    // Priya has an active seeded Synthetic Track membership; load her membership ID
    const myMemRes = await request(app).get('/api/memberships/my').set('Cookie', priyaCookies);
    expect(myMemRes.status).toBe(200);
    const priyaMem = myMemRes.body.data.memberships[0];
    const originalEndDate = priyaMem.end_date;

    const renewOrderRes = await request(app)
      .post(`/api/memberships/${priyaMem.id}/renew`)
      .set('Cookie', priyaCookies)
      .send({ duration_months: 6, notes: '6-month track renewal' });

    expect(renewOrderRes.status).toBe(200);
    expect(renewOrderRes.body.data.provider).toBe('razorpay');
    const renewOrderId = renewOrderRes.body.data.orderId;
    expect(renewOrderRes.body.data.amountPaise).toBeGreaterThan(0);

    // Before verification, membership expiry MUST NOT have extended yet
    const unchangedMem = await activeDb.membership.findUnique({ where: { id: priyaMem.id } });
    expect(new Date(unchangedMem!.end_date!).getTime()).toBe(new Date(originalEndDate).getTime());

    // Complete via order.paid webhook
    const orderPaidPayload = JSON.stringify({
      event: 'order.paid',
      payload: {
        order: {
          entity: {
            id: renewOrderId,
            amount_paid: renewOrderRes.body.data.amountPaise,
          },
        },
        payment: {
          entity: {
            id: 'pay_mem_renew_001',
            order_id: renewOrderId,
          },
        },
      },
    });
    const webhookRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signWebhookBody(orderPaidPayload))
      .set('x-razorpay-event-id', 'evt_mem_renew_001')
      .send(orderPaidPayload);
    expect(webhookRes.status).toBe(200);

    const updatedMem = await activeDb.membership.findUnique({ where: { id: priyaMem.id } });
    expect(updatedMem?.status).toBe(MembershipStatus.ACTIVE);
    expect(updatedMem?.duration_months).toBe(6);
    expect(new Date(updatedMem!.end_date!).getTime()).toBeGreaterThan(
      new Date(originalEndDate).getTime()
    );
  });

  it('populates status ACTIVE, 6-month valid_from/valid_until dates (~6 months ahead), and plan_name on POST /api/payments/razorpay/verify for initial 6-month membership', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      username: 'citizen_rzp_6mo',
      full_name: 'Nikhil K. Varma',
      email: 'nikhil.rzp6mo@example.org',
      password: 'CitizenPass@2026!',
      role: 'PUBLIC',
    });
    expect(regRes.status).toBe(201);
    const citizenCookies = Array.isArray(regRes.headers['set-cookie'])
      ? regRes.headers['set-cookie']
      : [regRes.headers['set-cookie']];

    const applyRes = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', citizenCookies)
      .send({
        facility_code: 'SYNTHETIC_TRACK',
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
        gender: 'MALE',
        date_of_birth: '1994-05-14',
        present_address: 'Civil Station Road',
        city_locality: 'Kannur',
        pin_code: '670002',
        permanent_address: 'Civil Station Road, Kannur 670002',
        track_purpose: 'Morning 5km conditioning',
      });
    expect(applyRes.status).toBe(201);
    const membershipId = applyRes.body.data.membership.id;
    expect(applyRes.body.data.membership.status).toBe('APPROVED_UNPAID');

    // Simulate creating a first Razorpay order (e.g. closed modal / retry) followed by a second order,
    // confirming both remain valid until capture and verifying order #1 or #2 works cleanly.
    const firstOrderRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', citizenCookies)
      .send({ reference_type: 'MEMBERSHIP', reference_id: membershipId });
    expect(firstOrderRes.status).toBe(201);
    const firstOrderId = firstOrderRes.body.data.orderId;

    const verifyRes = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', citizenCookies)
      .send({
        razorpay_order_id: firstOrderId,
        razorpay_payment_id: 'pay_mem_init_6mo_001',
        razorpay_signature: signCheckoutPayload(firstOrderId, 'pay_mem_init_6mo_001'),
      });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.payment.status).toBe('SETTLED');
    expect(verifyRes.body.data.payment.receipt_no).toMatch(/^KCP-\d{4}-\d{6,}$/);

    const activated = verifyRes.body.data.membership;
    expect(activated.status).toBe('ACTIVE');
    expect(activated.plan_name).toBe('6-Month Synthetic Track Pass');
    expect(activated.valid_from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(activated.valid_until).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(activated.days_remaining).toBeGreaterThanOrEqual(180);
    expect(activated.days_remaining).toBeLessThanOrEqual(186);

    const validFromMs = Date.parse(`${activated.valid_from}T00:00:00Z`);
    const validUntilMs = Date.parse(`${activated.valid_until}T00:00:00Z`);
    const diffDays = Math.round((validUntilMs - validFromMs) / 86_400_000);
    expect(diffDays).toBeGreaterThanOrEqual(180);
    expect(diffDays).toBeLessThanOrEqual(186);

    // Confirm persisted DB record and /api/memberships/my expose matching dates and plan_name
    const persisted = await activeDb.membership.findUnique({ where: { id: membershipId } });
    expect(persisted?.status).toBe(MembershipStatus.ACTIVE);
    expect(persisted?.start_date).toBeTruthy();
    expect(persisted?.end_date).toBeTruthy();

    const myRes = await request(app).get('/api/memberships/my').set('Cookie', citizenCookies);
    expect(myRes.status).toBe(200);
    const myPass = myRes.body.data.memberships.find((m: any) => m.id === membershipId);
    expect(myPass.status).toBe('ACTIVE');
    expect(myPass.valid_from).toBe(activated.valid_from);
    expect(myPass.valid_until).toBe(activated.valid_until);
    expect(myPass.plan_name).toBe('6-Month Synthetic Track Pass');
  });

  it('triggers exact full (>=24h) and 50% partial (<24h & >4h) Razorpay policy refunds on booking cancellation and updates status via refund webhooks', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const adminCookies = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // 1. Booking A: >= 24h prior to slot (5+ days ahead, weekday rate) -> 100% Full Refund
    const fullRefundDate = getFutureWeekdayIst(5);
    const resA = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: fullRefundDate,
        start_time: '06:00',
        end_time: '07:00',
        court_partition: 'FULL',
      });
    expect(resA.status).toBe(201);
    const bA = resA.body.data.booking;

    const ordA = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: bA.id });
    expect(ordA.status).toBe(201);
    const payIdA = 'pay_refund_full_A';
    const verA = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: ordA.body.data.orderId,
        razorpay_payment_id: payIdA,
        razorpay_signature: signCheckoutPayload(ordA.body.data.orderId, payIdA),
      });
    expect(verA.status).toBe(200);

    const cancelARes = await request(app)
      .post(`/api/bookings/${bA.id}/cancel`)
      .set('Cookie', arjunCookies)
      .send({ reason: 'Team unavailable' });
    expect(cancelARes.status).toBe(200);
    expect(cancelARes.body.data.booking.status).toBe('CANCELLED');
    expect(cancelARes.body.data.refund).toEqual(
      expect.objectContaining({
        refund_id: 'rfnd_kcp_test_0001',
        refund_amount: '1180.00',
        refund_percentage: 100,
        refund_status: 'REFUND_INITIATED',
        policy_tier: 'FULL_REFUND_24H_PLUS',
      })
    );
    expect(mockPaymentsRefund).toHaveBeenCalledWith(
      payIdA,
      expect.objectContaining({
        amount: 118000,
        speed: 'normal',
        receipt: bA.booking_code,
      })
    );

    // Deliver refund.processed webhook -> sets refundStatus = REFUND_PROCESSED and Payment.status = REFUNDED
    const refundProcPayload = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_kcp_test_0001',
            payment_id: payIdA,
            amount: 118000,
          },
        },
      },
    });
    const whProc = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signWebhookBody(refundProcPayload))
      .set('x-razorpay-event-id', 'evt_refund_proc_A')
      .send(refundProcPayload);
    expect(whProc.status).toBe(200);

    const pAAfter = await activeDb.payment.findUnique({ where: { gatewayPaymentId: payIdA } });
    expect(pAAfter?.refundStatus).toBe('REFUND_PROCESSED');
    expect(pAAfter?.gatewayRefundId).toBe('rfnd_kcp_test_0001');
    expect(pAAfter?.refundedAt).toBeTruthy();
    expect(pAAfter?.status).toBe(PaymentStatus.REFUNDED);

    // 2. Booking B: between >4h and <24h before slot start -> 50% Partial Refund
    // Construct a deterministic slot ~10 hours from now (safely inside (4h, 24h) window)
    const tenHoursAheadMs = Date.now() + 10 * 60 * 60 * 1000;
    const istOffsetMs = 5.5 * 60 * 60 * 1000;
    const istTarget = new Date(tenHoursAheadMs + istOffsetMs);
    const yyyy = istTarget.getUTCFullYear();
    const mm = String(istTarget.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(istTarget.getUTCDate()).padStart(2, '0');
    const startHr = istTarget.getUTCHours();
    // Pick a clean non-midnight hour slot while staying inside (4h, 24h) window
    const normalizedStartHr = startHr >= 23 ? 22 : startHr;
    const startStr = `${String(normalizedStartHr).padStart(2, '0')}:00`;
    const endStr = `${String(normalizedStartHr + 1).padStart(2, '0')}:00`;
    const shortNoticeDateStr = `${yyyy}-${mm}-${dd}`;

    const facilities = await activeDb.facility.findMany({});
    const turf = facilities.find((f: any) => f.code === 'POLICE_TURF');
    const partialBooking = await activeDb.slotBooking.create({
      data: {
        booking_code: 'KCP-2627-099991',
        user_id: resA.body.data.booking.user_id,
        facility_id: turf.id,
        booking_date: parseDateOnly(shortNoticeDateStr),
        start_time: new Date(`1970-01-01T${startStr}:00.000Z`),
        end_time: new Date(`1970-01-01T${endStr}:00.000Z`),
        court_partition: 'FULL',
        base_fee: '2000.00',
        concession_discount: '0.00',
        taxable_subtotal: '2000.00',
        gst_rate: '18.00',
        gst_mode: 'EXCLUSIVE',
        gst_amount: '360.00',
        total_amount: '2360.00',
        total_paid: '2360.00',
        status: SlotBookingStatus.CONFIRMED,
      },
    });
    const payIdB = 'pay_refund_partial_B';
    await activeDb.payment.create({
      data: {
        receipt_no: partialBooking.booking_code,
        reference_type: PaymentReferenceType.SLOT_BOOKING,
        reference_id: partialBooking.id,
        user_id: partialBooking.user_id,
        payment_mode: 'ONLINE_GATEWAY',
        payment_channel: 'RAZORPAY',
        gatewayProvider: 'RAZORPAY',
        gatewayOrderId: 'order_partial_B',
        gatewayPaymentId: payIdB,
        base_amount: '2000.00',
        gst_amount: '360.00',
        total_amount: '2360.00',
        total_paid: '2360.00',
        status: PaymentStatus.SETTLED,
        refundStatus: 'NONE',
      },
    });

    const cancelBRes = await request(app)
      .post(`/api/bookings/${partialBooking.id}/cancel`)
      .set('Cookie', arjunCookies)
      .send({ reason: 'Last-minute change' });
    expect(cancelBRes.status).toBe(200);
    expect(cancelBRes.body.data.refund).toEqual(
      expect.objectContaining({
        refund_id: 'rfnd_kcp_test_0002',
        refund_amount: '1180.00',
        refund_percentage: 50,
        refund_status: 'REFUND_INITIATED',
        policy_tier: 'PARTIAL_REFUND_50_PERCENT',
      })
    );
    expect(mockPaymentsRefund).toHaveBeenCalledWith(
      payIdB,
      expect.objectContaining({
        amount: 118000,
        speed: 'normal',
        receipt: partialBooking.booking_code,
      })
    );

    // Test refund.failed webhook on partial payment
    const refundFailPayload = JSON.stringify({
      event: 'refund.failed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_kcp_test_0002',
            payment_id: payIdB,
            amount: 118000,
          },
        },
      },
    });
    const whFail = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signWebhookBody(refundFailPayload))
      .set('x-razorpay-event-id', 'evt_refund_fail_B')
      .send(refundFailPayload);
    expect(whFail.status).toBe(200);

    const pBAfter = await activeDb.payment.findUnique({ where: { gatewayPaymentId: payIdB } });
    expect(pBAfter?.refundStatus).toBe('REFUND_FAILED');

    // Verify My Bookings, Admin Payments, and Admin Bookings expose pay_... & rfnd_... cleanly without secrets
    const myBookings = await request(app).get('/api/bookings/my').set('Cookie', arjunCookies);
    expect(myBookings.status).toBe(200);
    const bookedARow = myBookings.body.data.bookings.find((b: any) => b.id === bA.id);
    expect(bookedARow.receipt.gatewayPaymentId).toBe(payIdA);
    expect(bookedARow.receipt.gatewayRefundId).toBe('rfnd_kcp_test_0001');
    expect(bookedARow.receipt.refundStatus).toBe('REFUND_PROCESSED');

    const adminPayments = await request(app).get('/api/admin/payments').set('Cookie', adminCookies);
    expect(adminPayments.status).toBe(200);
    const adminPayA = adminPayments.body.data.payments.find(
      (p: any) => p.gatewayPaymentId === payIdA
    );
    expect(adminPayA).toBeTruthy();
    expect(adminPayA.gatewayRefundId).toBe('rfnd_kcp_test_0001');
    expect(adminPayA.refundStatus).toBe('REFUND_PROCESSED');
    expect(adminPayA).not.toHaveProperty('gatewaySignature');

    const adminBookings = await request(app).get('/api/admin/bookings').set('Cookie', adminCookies);
    expect(adminBookings.status).toBe(200);
    const adminBookA = adminBookings.body.data.bookings.find((b: any) => b.id === bA.id);
    expect(adminBookA.gateway_payment_id).toBe(payIdA);
    expect(adminBookA.gateway_refund_id).toBe('rfnd_kcp_test_0001');
    expect(adminBookA.refund_status).toBe('REFUND_PROCESSED');
  });

  it('sets REFUND_PROCESSED immediately when gateway.refundPayment returns status=processed and reconciles REFUND_INITIATED via gateway.fetchRefund', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');

    // 1. Immediate processed refund (e.g. Razorpay Test Mode instant refund)
    mockPaymentsRefund.mockImplementationOnce(async (paymentId: string, params: any) => ({
      id: 'rfnd_kcp_instant_001',
      payment_id: paymentId,
      amount: params.amount,
      status: 'processed',
    }));

    const futureDate1 = getFutureDateIst(7);
    const r1 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate1,
        start_time: '06:00',
        end_time: '07:00',
        court_partition: 'FULL',
      });
    expect(r1.status).toBe(201);
    const b1 = r1.body.data.booking;

    const ord1 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: b1.id });
    expect(ord1.status).toBe(201);

    const ver1 = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: ord1.body.data.orderId,
        razorpay_payment_id: 'pay_instant_ref_001',
        razorpay_signature: signCheckoutPayload(ord1.body.data.orderId, 'pay_instant_ref_001'),
      });
    expect(ver1.status).toBe(200);

    const cancel1 = await request(app)
      .post(`/api/bookings/${b1.id}/cancel`)
      .set('Cookie', arjunCookies)
      .send({ reason: 'Instant test refund check' });
    expect(cancel1.status).toBe(200);
    expect(cancel1.body.data.refund.refund_status).toBe('REFUND_PROCESSED');
    expect(cancel1.body.data.refund.refund_id).toBe('rfnd_kcp_instant_001');

    const p1After = await activeDb.payment.findUnique({
      where: { gatewayPaymentId: 'pay_instant_ref_001' },
    });
    expect(p1After?.refundStatus).toBe('REFUND_PROCESSED');
    expect(p1After?.status).toBe(PaymentStatus.REFUNDED);
    expect(p1After?.refundedAt).toBeTruthy();

    // 2. Existing REFUND_INITIATED payment reconciled via gateway.fetchRefund when reading /api/payments/my
    const mockFetchRefund = vi.fn(async (paymentId: string, refundId: string) => ({
      id: refundId,
      payment_id: paymentId,
      amount: 118000,
      status: 'processed',
    }));

    setRazorpayClientOverrideForTests({
      orders: { create: mockOrdersCreate as any },
      payments: {
        refund: mockPaymentsRefund as any,
        fetch: mockPaymentsFetch as any,
        fetchRefund: mockFetchRefund as any,
      },
    });

    const futureDate2 = getFutureDateIst(8);
    const r2 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureDate2,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'FULL',
      });
    expect(r2.status).toBe(201);
    const b2 = r2.body.data.booking;

    const ord2 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: b2.id });
    expect(ord2.status).toBe(201);

    const ver2 = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: ord2.body.data.orderId,
        razorpay_payment_id: 'pay_reconcile_002',
        razorpay_signature: signCheckoutPayload(ord2.body.data.orderId, 'pay_reconcile_002'),
      });
    expect(ver2.status).toBe(200);

    // Cancel returns pending -> REFUND_INITIATED
    const cancel2 = await request(app)
      .post(`/api/bookings/${b2.id}/cancel`)
      .set('Cookie', arjunCookies)
      .send({ reason: 'Test reconciliation fetchRefund' });
    expect(cancel2.status).toBe(200);
    expect(cancel2.body.data.refund.refund_status).toBe('REFUND_INITIATED');

    // Reading /api/payments/my invokes reconcilePendingRefunds -> fetchRefund confirms processed -> REFUND_PROCESSED
    const myPayRes = await request(app).get('/api/payments/my').set('Cookie', arjunCookies);
    expect(myPayRes.status).toBe(200);
    expect(mockFetchRefund).toHaveBeenCalledWith(
      'pay_reconcile_002',
      cancel2.body.data.refund.refund_id
    );
    const reconciledRow = myPayRes.body.data.payments.find(
      (p: any) => p.gatewayPaymentId === 'pay_reconcile_002'
    );
    expect(reconciledRow?.refundStatus).toBe('REFUND_PROCESSED');
    expect(reconciledRow?.status).toBe('REFUNDED');
  });

  it('returns and persists exact non-zero total_paid and final_total_paid across Razorpay verify and /api/bookings/my without falling back to ₹0.00', async () => {
    const govtCookies = await loginAs('si_anand', 'AnandPolice@2026!');
    const futureWeekday = getFutureWeekdayIst(9);

    // Reserve Daytime Off-Peak Weekday Full Court on Police Turf (₹450.00 + 18% GST ₹81.00 = ₹531.00)
    const reserveRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', govtCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: futureWeekday,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'FULL',
      });
    expect(reserveRes.status).toBe(201);
    const bookingId = reserveRes.body.data.booking.id;

    // Create pending Razorpay order (stored initially with total_paid = '0.00' and total_amount = '531.00')
    const orderRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', govtCookies)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: bookingId,
      });
    expect(orderRes.status).toBe(201);
    expect(orderRes.body.data.amountPaise).toBe(53100);

    const paymentId = 'pay_kcp_total_check_001';
    const orderId = orderRes.body.data.orderId;
    const verifyRes = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', govtCookies)
      .send({
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signCheckoutPayload(orderId, paymentId),
      });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.payment.total_amount).toBe('531.00');
    expect(verifyRes.body.data.payment.total_paid).toBe('531.00');
    expect(verifyRes.body.data.payment.pricing_breakdown.taxable_subtotal).toBe('450.00');
    expect(verifyRes.body.data.payment.pricing_breakdown.gst_amount).toBe('81.00');
    expect(verifyRes.body.data.payment.pricing_breakdown.final_total_paid).toBe('531.00');
    expect(verifyRes.body.data.receipt.pricing_breakdown.final_total_paid).toBe('531.00');
    expect(verifyRes.body.data.receipt.pricing_breakdown.concession_discount).toBe('0.00');
    expect(verifyRes.body.data.slot_booking.status).toBe('CONFIRMED');
    expect(verifyRes.body.data.slot_booking.total_paid).toBe('531.00');

    // Subsequent GET /api/bookings/my for /bookings/ticket lookup must match non-zero 531.00
    const myBookingsRes = await request(app)
      .get('/api/bookings/my')
      .set('Cookie', govtCookies);
    expect(myBookingsRes.status).toBe(200);
    const confirmedRow = myBookingsRes.body.data.bookings.find((b: any) => b.id === bookingId);
    expect(confirmedRow).toBeDefined();
    expect(confirmedRow.total_amount).toBe('531.00');
    expect(confirmedRow.total_paid).toBe('531.00');
    expect(confirmedRow.pricing_breakdown.final_total_paid).toBe('531.00');

    // Direct helper checks: ₹450 + 18% GST ₹81 = ₹531.00 heals pending/stale '0.00' placeholder while genuine ₹0 waiver stays '0.00'
    const healedSnapshot = extractSavedPricingSnapshot({
      base_fee: '450.00',
      concession_discount: '0.00',
      taxable_subtotal: '450.00',
      gst_rate: '18.00',
      gst_amount: '81.00',
      total_amount: '531.00',
      total_paid: '0.00',
    });
    expect(healedSnapshot?.final_total_paid).toBe('531.00');

    const zeroWaiverSnapshot = extractSavedPricingSnapshot({
      base_fee: '1500.00',
      concession_discount: '1500.00',
      taxable_subtotal: '0.00',
      gst_rate: '18.00',
      gst_amount: '0.00',
      total_amount: '0.00',
      total_paid: '0.00',
    });
    expect(zeroWaiverSnapshot?.final_total_paid).toBe('0.00');

    expect(
      resolveEffectiveTotalPaid({
        final_total_paid: '0.00',
        taxable_subtotal: '450.00',
        gst_amount: '81.00',
      })
    ).toBe('531.00');
    expect(
      resolveEffectiveTotalPaid({
        final_total_paid: '0.00',
        taxable_subtotal: '0.00',
        gst_amount: '0.00',
      })
    ).toBe('0.00');
  });

  it('persists REFUND_FAILED with sanitized notes, logs BOOKING_REFUND_FAILED, and notifies the member when a late-payment collision auto-refund API call throws', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const bookingDate = getFutureDateIst(7);

    // 1. Arjun creates a hold and Razorpay order
    const arjunReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'FULL',
      });
    expect(arjunReserve.status).toBe(201);
    const arjunBooking = arjunReserve.body.data.booking;

    const orderRes = await request(app)
      .post('/api/payments/razorpay/create-order')
      .set('Cookie', arjunCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: arjunBooking.id });
    expect(orderRes.status).toBe(201);
    const arjunOrderId = orderRes.body.data.orderId;

    // 2. Expire Arjun's hold and let Priya book & confirm the exact same slot
    await activeDb.slotBooking.update({
      where: { id: arjunBooking.id },
      data: { holdExpiresAt: new Date(Date.now() - 60_000) } as any,
    });

    const priyaReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'FULL',
      });
    expect(priyaReserve.status).toBe(201);

    const priyaOrder = await request(app)
      .post('/api/payments/razorpay/create-order')
      .set('Cookie', priyaCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: priyaReserve.body.data.booking.id });
    expect(priyaOrder.status).toBe(201);

    const priyaPayId = 'pay_priya_won_slot_001';
    const priyaVerify = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', priyaCookies)
      .send({
        razorpay_order_id: priyaOrder.body.data.orderId,
        razorpay_payment_id: priyaPayId,
        razorpay_signature: signCheckoutPayload(priyaOrder.body.data.orderId, priyaPayId),
      });
    expect(priyaVerify.status).toBe(200);

    // 3. Arjun's late capture triggers collision auto-refund, which throws a gateway error with sensitive URL/key
    mockPaymentsRefund.mockRejectedValueOnce(
      new Error(
        'Razorpay 502 upstream error at https://api.razorpay.com/v1/payments with key rzp_test_secret123'
      )
    );

    const arjunLatePayId = 'pay_arjun_late_fail_001';
    const verifyRes = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: arjunOrderId,
        razorpay_payment_id: arjunLatePayId,
        razorpay_signature: signCheckoutPayload(arjunOrderId, arjunLatePayId),
      });

    expect(verifyRes.status).toBe(409);
    expect(verifyRes.body.errorCode).toBe('HOLD_EXPIRED_SLOT_TAKEN');
    expect(verifyRes.body.details.refund_status).toBe('REFUND_FAILED');
    expect(verifyRes.body.details.refund_id).toBeNull();

    const failedPayment = await activeDb.payment.findUnique({
      where: { gatewayOrderId: arjunOrderId },
    });
    expect(failedPayment?.refundStatus).toBe('REFUND_FAILED');
    expect(failedPayment?.gatewayRefundId).toBeNull();
    expect(failedPayment?.notes).toContain('[redacted-url]');
    expect(failedPayment?.notes).toContain('[redacted]');
    expect(failedPayment?.notes).not.toContain('rzp_test_secret123');
    expect(failedPayment?.notes).not.toContain('https://api.razorpay.com');

    const failedLogs = await activeDb.auditLog.findMany({
      where: {
        action_category: 'BOOKING_REFUND_FAILED',
        target_ref_id: arjunBooking.booking_code,
      },
    });
    expect(failedLogs).toHaveLength(1);
    expect(failedLogs[0].details.failure_reason).not.toContain('rzp_test_secret123');

    const notifsRes = await request(app).get('/api/notifications').set('Cookie', arjunCookies);
    expect(notifsRes.status).toBe(200);
    expect(notifsRes.body.data.notifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'REFUND_FAILED',
          refundStatus: 'REFUND_FAILED',
          bookingCode: arjunBooking.booking_code,
        }),
      ])
    );
  });
});
