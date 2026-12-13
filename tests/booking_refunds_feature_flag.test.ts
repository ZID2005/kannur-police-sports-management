import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { PaymentStatus, SlotBookingStatus } from '@prisma/client';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import {
  setRazorpayClientOverrideForTests,
  type RazorpaySdkClient,
} from '../src/services/payments';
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

const TEST_KEY_ID = 'rzp_test_kcp_flag_123456';
const TEST_KEY_SECRET = 'kcp_test_flag_secret_key_for_hmac_sha256';
const TEST_WEBHOOK_SECRET = 'kcp_test_flag_webhook_secret_hmac_sha256';

function signCheckoutPayload(orderId: string, paymentId: string): string {
  return crypto
    .createHmac('sha256', TEST_KEY_SECRET)
    .update(`${orderId}|${paymentId}`, 'utf8')
    .digest('hex');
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

describe('Booking Refunds Feature Flag (ENABLE_BOOKING_REFUNDS=false default lock-off)', () => {
  const savedEnv = { ...process.env };
  let mockPaymentsRefund: ReturnType<typeof vi.fn>;
  let orderCounter = 1;

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
    orderCounter = 1;

    process.env.ENABLE_BOOKING_REFUNDS = 'false';
    process.env.PAYMENT_PROVIDER = 'razorpay';
    process.env.RAZORPAY_KEY_ID = TEST_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;

    mockPaymentsRefund = vi.fn(async () => ({
      id: 'rfnd_should_never_be_called',
      payment_id: 'pay_x',
      amount: 0,
      status: 'pending',
    }));

    const fakeSdk: RazorpaySdkClient = {
      orders: {
        create: vi.fn(async (params: any) => ({
          id: `order_flag_${String(orderCounter++).padStart(4, '0')}`,
          amount: params.amount,
          currency: params.currency,
          receipt: params.receipt,
          status: 'created',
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
    setRazorpayClientOverrideForTests(null);
    process.env = { ...savedEnv };
  });

  it('1) GET /api/config/features is public and returns { bookingRefundsEnabled: false } when locked off', async () => {
    const lockedRes = await request(app).get('/api/config/features');
    expect(lockedRes.status).toBe(200);
    expect(lockedRes.body).toEqual({ bookingRefundsEnabled: false });

    process.env.ENABLE_BOOKING_REFUNDS = 'true';
    const enabledRes = await request(app).get('/api/config/features');
    expect(enabledRes.status).toBe(200);
    expect(enabledRes.body).toEqual({ bookingRefundsEnabled: true });
  });

  it('2) allows users to cancel PENDING_PAYMENT holds cleanly (holdExpiresAt = null, releases slot, zero refunds)', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const otherCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const bookingDate = getFutureDateIst(3);

    const holdRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'FULL',
      });
    expect(holdRes.status).toBe(201);
    const heldBooking = holdRes.body.data.booking;
    expect(heldBooking.status).toBe(SlotBookingStatus.PENDING_PAYMENT);
    expect(heldBooking.holdExpiresAt).toBeTruthy();

    // Initiate an unpaid Razorpay checkout order draft attached to the hold
    const settleRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: heldBooking.id });
    expect(settleRes.status).toBe(201);

    // /api/bookings/my marks PENDING_PAYMENT hold as cancellable even when refunds are locked off
    const myRes = await request(app).get('/api/bookings/my').set('Cookie', arjunCookies);
    expect(myRes.status).toBe(200);
    const myHold = myRes.body.data.bookings.find((b: any) => b.id === heldBooking.id);
    expect(myHold.can_cancel).toBe(true);

    // Cancel the unpaid hold
    const cancelRes = await request(app)
      .post(`/api/bookings/${heldBooking.id}/cancel`)
      .set('Cookie', arjunCookies)
      .send({ reason: 'Changed my mind before paying' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.booking.status).toBe(SlotBookingStatus.CANCELLED);
    expect(cancelRes.body.data.booking.holdExpiresAt).toBeNull();
    expect(cancelRes.body.data.refund).toBeUndefined();
    expect(mockPaymentsRefund).not.toHaveBeenCalled();

    // Unpaid Razorpay order draft should transition cleanly to FAILED
    const draftPayments = await (activeDb as any).payment.findMany({
      where: { reference_id: heldBooking.id },
    });
    expect(draftPayments[0]?.status).toBe(PaymentStatus.FAILED);

    // Released slot can immediately be reserved by another user
    const rebookRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', otherCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'FULL',
      });
    expect(rebookRes.status).toBe(201);
  });

  it('3) rejects cancelling a CONFIRMED booking with HTTP 400 and zero gateway refund calls', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const bookingDate = getFutureDateIst(5);

    const holdRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'FULL',
      });
    expect(holdRes.status).toBe(201);
    const booking = holdRes.body.data.booking;

    const orderRes = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: booking.id });
    expect(orderRes.status).toBe(201);

    const payId = 'pay_flag_locked_001';
    const verifyRes = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: orderRes.body.data.orderId,
        razorpay_payment_id: payId,
        razorpay_signature: signCheckoutPayload(orderRes.body.data.orderId, payId),
      });
    expect(verifyRes.status).toBe(200);

    // /api/bookings/my exposes can_cancel = false for CONFIRMED bookings
    const myRes = await request(app).get('/api/bookings/my').set('Cookie', arjunCookies);
    expect(myRes.status).toBe(200);
    const confirmedItem = myRes.body.data.bookings.find((b: any) => b.id === booking.id);
    expect(confirmedItem.status).toBe(SlotBookingStatus.CONFIRMED);
    expect(confirmedItem.can_cancel).toBe(false);

    // POST /cancel rejects with 400 Confirmed bookings are final and non-refundable.
    const cancelRes = await request(app)
      .post(`/api/bookings/${booking.id}/cancel`)
      .set('Cookie', arjunCookies)
      .send({ reason: 'Requesting refund' });
    expect(cancelRes.status).toBe(400);
    expect(cancelRes.body.message).toBe('Confirmed bookings are final and non-refundable.');
    expect(cancelRes.body.errorCode).toBe('CONFIRMED_BOOKING_NON_REFUNDABLE');
    expect(mockPaymentsRefund).not.toHaveBeenCalled();

    // Booking remains CONFIRMED in DB
    const stored = await activeDb.slotBooking.findUnique({ where: { id: booking.id } });
    expect(stored?.status).toBe(SlotBookingStatus.CONFIRMED);
  });

  it('4) omits booking-refund notifications from GET /api/notifications while keeping PEN and admin notices', async () => {
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const adminCookies = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // Create a booking + refund record directly (simulating historical/dormant refund row in DB)
    const arjunUser = await activeDb.user.findUnique({ where: { username: 'arjun_menon' } });
    expect(arjunUser).toBeTruthy();

    const bookingDate1 = getFutureDateIst(6);
    const res1 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate1,
        start_time: '09:00',
        end_time: '10:00',
        court_partition: 'FULL',
      });
    expect(res1.status).toBe(201);
    const booking1 = res1.body.data.booking;

    await (activeDb as any).payment.create({
      data: {
        receipt_no: 'KCP-HIST-REFUND-001',
        user_id: arjunUser!.id,
        reference_type: 'SLOT_BOOKING',
        reference_id: booking1.id,
        amount: 1000,
        gst_percent: 18,
        gst_amount: 180,
        total_amount: 1180,
        total_paid: 1180,
        payment_mode: 'ONLINE_GATEWAY',
        status: PaymentStatus.REFUNDED,
        gatewayPaymentId: 'pay_hist_001',
        gatewayRefundId: 'rfnd_hist_001',
        refundStatus: 'REFUND_PROCESSED',
        refundedAmount: 1180,
        refundedAt: new Date(),
      },
    });

    // Also create an admin authority slot block notice on a second booking
    const bookingDate2 = getFutureDateIst(7);
    const res2 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: bookingDate2,
        start_time: '15:00',
        end_time: '16:00',
        court_partition: 'FULL',
      });
    expect(res2.status).toBe(201);
    const booking2 = res2.body.data.booking;

    const blockRes = await request(app)
      .post('/api/admin/slots/block')
      .set('Cookie', adminCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        block_date: bookingDate2,
        start_time: '15:00',
        end_time: '16:00',
        internal_reason: 'Annual Police Sports Meet Inspection',
        force_override: true,
      });
    expect(blockRes.status).toBe(201);

    // GET /api/notifications hides refund notification while keeping admin block notice
    const arjunNotifs = await request(app).get('/api/notifications').set('Cookie', arjunCookies);
    expect(arjunNotifs.status).toBe(200);
    expect(
      arjunNotifs.body.data.notifications.some((n: any) => n.category === 'REFUND')
    ).toBe(false);
    expect(
      arjunNotifs.body.data.notifications.some(
        (n: any) =>
          n.type === 'BOOKING_CANCELLED_BY_ADMIN' && n.bookingCode === booking2.booking_code
      )
    ).toBe(true);

    // PEN verification updates still surface for Govt/Police applicants when refunds are locked off
    const regRes = await request(app).post('/api/auth/register').send({
      username: 'pen_flag_officer',
      full_name: 'SI Karthik Nair',
      email: 'karthik.flag@keralapolice.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '778899',
      govtDepartment: 'Kannur Armed Reserve',
    });
    expect(regRes.status).toBe(201);
    const officerCookies = Array.isArray(regRes.headers['set-cookie'])
      ? regRes.headers['set-cookie']
      : [regRes.headers['set-cookie']];

    const approveRes = await request(app)
      .post(`/api/admin/approvals/${regRes.body.data.user.id}/approve`)
      .set('Cookie', adminCookies)
      .send({ note: 'PEN verified' });
    expect(approveRes.status).toBe(200);

    const officerNotifs = await request(app)
      .get('/api/notifications')
      .set('Cookie', officerCookies);
    expect(officerNotifs.status).toBe(200);
    expect(officerNotifs.body.data.notifications[0]).toEqual(
      expect.objectContaining({
        type: 'PEN_APPROVED',
        category: 'PEN_VERIFICATION',
      })
    );
  });
});
