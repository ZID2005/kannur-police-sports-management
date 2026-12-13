import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { PaymentStatus, SlotBookingStatus } from '@prisma/client';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import {
  setRazorpayClientOverrideForTests,
  type RazorpaySdkClient,
} from '../src/services/payments';
import { releaseExpiredBookingHolds, SLOT_HELD_CONFLICT_MESSAGE } from '../src/modules/bookings/bookings.service';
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

const TEST_KEY_ID = 'rzp_test_kcp_hold_123456';
const TEST_KEY_SECRET = 'kcp_test_hold_secret_key_for_hmac_sha256';
const TEST_WEBHOOK_SECRET = 'kcp_test_hold_webhook_secret_hmac_sha256';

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

async function loginAs(username: string, password: string): Promise<string[]> {
  const res = await request(app).post('/api/auth/login').send({ username, password });
  expect(res.status).toBe(200);
  const cookies = res.headers['set-cookie'];
  return Array.isArray(cookies) ? cookies : [cookies];
}

describe('Atomic Slot Locking, 10-Minute Payment Hold Expiry & Late-Payment Collision Refund', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T10:00:00+05:30'));
    activeDb = createInMemoryPrisma();
    process.env.PAYMENT_PROVIDER = 'mock';
  });

  afterEach(() => {
    setRazorpayClientOverrideForTests(null);
    vi.useRealTimers();
    process.env = { ...savedEnv };
  });

  it('prevents concurrent double-booking for the exact same 10:00 AM - 11:00 AM slot (1 PENDING_PAYMENT hold + 1 409 Conflict) and marks slot HELD', async () => {
    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const targetDate = getFutureDateIst(3);

    const payload = {
      facility_code: 'POLICE_TURF',
      booking_date: targetDate,
      start_time: '10:00',
      end_time: '11:00',
      court_partition: 'FULL',
    };

    // Fire both requests simultaneously for the exact same 10:00-11:00 FULL court slot
    const [resA, resB] = await Promise.all([
      request(app).post('/api/bookings/reserve').set('Cookie', priyaCookies).send(payload),
      request(app).post('/api/bookings/reserve').set('Cookie', arjunCookies).send(payload),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const winnerRes = resA.status === 201 ? resA : resB;
    const loserRes = resA.status === 409 ? resA : resB;

    const winnerBooking = winnerRes.body.data.booking;
    expect(winnerBooking.status).toBe(SlotBookingStatus.PENDING_PAYMENT);
    expect(winnerBooking.holdExpiresAt).toBeTruthy();

    // Hold expiry must be ~10 minutes ahead
    const holdDeltaMs = new Date(winnerBooking.holdExpiresAt).getTime() - Date.now();
    expect(holdDeltaMs).toBeGreaterThanOrEqual(9 * 60 * 1000);
    expect(holdDeltaMs).toBeLessThanOrEqual(10 * 60 * 1000 + 1000);

    // Rejected concurrent user sees clear 409 conflict hold message
    expect(loserRes.body.errorCode).toBe('SLOT_ALREADY_BOOKED');
    expect(loserRes.body.message).toBe(SLOT_HELD_CONFLICT_MESSAGE);

    // Availability endpoint shows the 10:00-11:00 slot as held while active
    const slotsRes = await request(app).get(
      `/api/facilities/POLICE_TURF/slots?date=${targetDate}`
    );
    expect(slotsRes.status).toBe(200);
    const slot10 = slotsRes.body.data.slots.find((s: any) => s.start_time === '10:00');
    expect(slot10).toMatchObject({
      status: 'ALREADY_BOOKED',
      is_available: false,
      operational_status: 'HELD',
      operational_label: 'Payment in Progress (Held)',
    });
  });

  it('automatically unlocks the slot once the 10-minute holdExpiresAt passes without payment so a second user can book it', async () => {
    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const targetDate = getFutureDateIst(3);

    // 1. Priya locks 10:00 AM - 11:00 AM
    const priyaReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'FULL',
      });
    expect(priyaReserve.status).toBe(201);
    const priyaBookingId = priyaReserve.body.data.booking.id;

    // 2. While inside the 10-minute window (at +5 min), Arjun is still blocked
    vi.setSystemTime(new Date(Date.now() + 5 * 60 * 1000));
    const midWindowAttempt = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'FULL',
      });
    expect(midWindowAttempt.status).toBe(409);
    expect(midWindowAttempt.body.message).toBe(SLOT_HELD_CONFLICT_MESSAGE);

    // 3. Advance clock past 10 minutes (+6 min more = 11 min total elapsed) without payment
    vi.setSystemTime(new Date(Date.now() + 6 * 60 * 1000));

    // Lazy sweep during availability check unlocks 10:00-11:00 immediately
    const slotsAfterExpiry = await request(app).get(
      `/api/facilities/POLICE_TURF/slots?date=${targetDate}`
    );
    expect(slotsAfterExpiry.status).toBe(200);
    const slot10After = slotsAfterExpiry.body.data.slots.find(
      (s: any) => s.start_time === '10:00'
    );
    expect(slot10After).toMatchObject({
      status: 'AVAILABLE',
      is_available: true,
      operational_status: 'OPEN',
    });

    // Priya's expired hold is marked CANCELLED and can no longer be settled via mock settle
    const expiredRecord = await activeDb.slotBooking.findUnique({ where: { id: priyaBookingId } });
    expect(expiredRecord?.status).toBe(SlotBookingStatus.CANCELLED);

    // Arjun can now book the exact same 10:00 AM - 11:00 AM slot cleanly
    const arjunReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'FULL',
      });
    expect(arjunReserve.status).toBe(201);
    expect(arjunReserve.body.data.booking.status).toBe(SlotBookingStatus.PENDING_PAYMENT);
    expect(arjunReserve.body.data.booking.holdExpiresAt).toBeTruthy();
  });

  it('confirms the booking and clears holdExpiresAt when paid within the 10-minute window', async () => {
    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const targetDate = getFutureDateIst(3);

    const reserveRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'FULL',
      });
    expect(reserveRes.status).toBe(201);
    const bookingId = reserveRes.body.data.booking.id;
    expect(reserveRes.body.data.booking.holdExpiresAt).toBeTruthy();

    // Pay within 3 minutes
    vi.setSystemTime(new Date(Date.now() + 3 * 60 * 1000));
    const settleRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookies)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: bookingId,
      });
    expect(settleRes.status).toBe(201);
    expect(settleRes.body.data.slot_booking.status).toBe(SlotBookingStatus.CONFIRMED);
    expect(settleRes.body.data.slot_booking.holdExpiresAt).toBeNull();

    const stored = await activeDb.slotBooking.findUnique({ where: { id: bookingId } });
    expect(stored?.status).toBe(SlotBookingStatus.CONFIRMED);
    expect(stored?.holdExpiresAt).toBeNull();

    // Advancing past 15 minutes must NOT expire the CONFIRMED booking
    vi.setSystemTime(new Date(Date.now() + 15 * 60 * 1000));
    const sweepResult = await releaseExpiredBookingHolds(activeDb);
    expect(sweepResult.expiredBookingIds).not.toContain(bookingId);

    const recheck = await activeDb.slotBooking.findUnique({ where: { id: bookingId } });
    expect(recheck?.status).toBe(SlotBookingStatus.CONFIRMED);

    // Arjun remains blocked with confirmed booking message
    const blockedRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'FULL',
      });
    expect(blockedRes.status).toBe(409);
    expect(blockedRes.body.errorCode).toBe('SLOT_ALREADY_BOOKED');
    expect(blockedRes.body.message).not.toBe(SLOT_HELD_CONFLICT_MESSAGE);
  });

  it('triggers automatic refund (REFUND_INITIATED) and prevents double-booking if late Razorpay capture arrives after hold expired and another user confirmed', async () => {
    process.env.PAYMENT_PROVIDER = 'razorpay';
    process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

    let orderCounter = 1;
    let refundCounter = 1;
    const mockOrdersCreate = vi.fn(async (params: any) => ({
      id: `order_hold_test_${String(orderCounter++).padStart(4, '0')}`,
      amount: params.amount,
      currency: params.currency,
      receipt: params.receipt,
      status: 'created',
      notes: params.notes,
    }));
    const mockPaymentsRefund = vi.fn(async (paymentId: string, params: any) => ({
      id: `rfnd_hold_test_${String(refundCounter++).padStart(4, '0')}`,
      payment_id: paymentId,
      amount: params.amount,
      status: 'pending',
    }));
    const fakeSdk: RazorpaySdkClient = {
      orders: { create: mockOrdersCreate as any },
      payments: {
        refund: mockPaymentsRefund as any,
        fetch: vi.fn(async (id: string) => ({ id, status: 'captured', captured: true })) as any,
      },
    };
    setRazorpayClientOverrideForTests(fakeSdk);

    const priyaCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const targetDate = getFutureDateIst(4);

    // 1. Priya reserves 10:00-11:00 and opens Razorpay Checkout (order_hold_test_0001)
    const priyaReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'FULL',
      });
    expect(priyaReserve.status).toBe(201);
    const priyaBookingId = priyaReserve.body.data.booking.id;

    const priyaOrderRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookies)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: priyaBookingId,
      });
    expect(priyaOrderRes.status).toBe(201);
    const priyaOrderId = priyaOrderRes.body.data.orderId;
    const priyaAmountPaise = priyaOrderRes.body.data.amountPaise;

    // 2. 11 minutes elapse -> hold expires; sweep releases the slot & marks uncaptured draft FAILED
    vi.setSystemTime(new Date(Date.now() + 11 * 60 * 1000));
    const sweepRes = await releaseExpiredBookingHolds(activeDb);
    expect(sweepRes.expiredCount).toBe(1);
    expect(sweepRes.expiredBookingIds).toContain(priyaBookingId);

    const priyaDraftAfterSweep = await activeDb.payment.findUnique({
      where: { gatewayOrderId: priyaOrderId },
    });
    expect(priyaDraftAfterSweep?.status).toBe(PaymentStatus.FAILED);

    // 3. Arjun books the unlocked 10:00-11:00 slot and settles via Razorpay within the window
    const arjunReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '10:00',
        end_time: '11:00',
        court_partition: 'FULL',
      });
    expect(arjunReserve.status).toBe(201);
    const arjunBookingId = arjunReserve.body.data.booking.id;

    const arjunOrderRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: arjunBookingId,
      });
    expect(arjunOrderRes.status).toBe(201);
    const arjunOrderId = arjunOrderRes.body.data.orderId;

    const arjunVerifyRes = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: arjunOrderId,
        razorpay_payment_id: 'pay_arjun_ontime_0001',
        razorpay_signature: signCheckoutPayload(arjunOrderId, 'pay_arjun_ontime_0001'),
      });
    expect(arjunVerifyRes.status).toBe(200);
    expect(arjunVerifyRes.body.data.slot_booking.status).toBe(SlotBookingStatus.CONFIRMED);
    expect(arjunVerifyRes.body.data.slot_booking.holdExpiresAt).toBeNull();

    // 4. Priya completes payment late on her already-open expired Razorpay tab!
    const lateVerifyRes = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', priyaCookies)
      .send({
        razorpay_order_id: priyaOrderId,
        razorpay_payment_id: 'pay_priya_late_0001',
        razorpay_signature: signCheckoutPayload(priyaOrderId, 'pay_priya_late_0001'),
      });

    expect(lateVerifyRes.status).toBe(409);
    expect(lateVerifyRes.body.errorCode).toBe('HOLD_EXPIRED_SLOT_TAKEN');
    expect(mockPaymentsRefund).toHaveBeenCalledTimes(1);
    expect(mockPaymentsRefund).toHaveBeenCalledWith(
      'pay_priya_late_0001',
      expect.objectContaining({
        amount: priyaAmountPaise,
      })
    );

    // Priya's booking MUST stay CANCELLED; Arjun's booking MUST stay CONFIRMED
    const priyaDbBooking = await activeDb.slotBooking.findUnique({ where: { id: priyaBookingId } });
    const arjunDbBooking = await activeDb.slotBooking.findUnique({ where: { id: arjunBookingId } });
    expect(priyaDbBooking?.status).toBe(SlotBookingStatus.CANCELLED);
    expect(arjunDbBooking?.status).toBe(SlotBookingStatus.CONFIRMED);

    // Priya's payment record captures REFUND_INITIATED + gatewayRefundId
    const priyaPayment = await activeDb.payment.findUnique({
      where: { gatewayOrderId: priyaOrderId },
    });
    expect(priyaPayment?.gatewayPaymentId).toBe('pay_priya_late_0001');
    expect(priyaPayment?.gatewayRefundId).toBe('rfnd_hold_test_0001');
    expect(priyaPayment?.refundStatus).toBe('REFUND_INITIATED');

    // 5. Duplicate late payment.captured webhook must return 200 idempotently without refunding again
    const webhookBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_priya_late_0001',
            order_id: priyaOrderId,
            amount: priyaAmountPaise,
          },
        },
      },
    });
    const webhookRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signWebhookBody(webhookBody))
      .set('x-razorpay-event-id', 'evt_late_collision_0001')
      .send(webhookBody);

    expect(webhookRes.status).toBe(200);
    expect(mockPaymentsRefund).toHaveBeenCalledTimes(1);
  });
});
