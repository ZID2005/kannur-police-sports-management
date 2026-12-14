import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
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

const TEST_KEY_ID = 'rzp_test_notif_123456';
const TEST_KEY_SECRET = 'kcp_test_notif_secret_key_for_hmac_sha256';
const TEST_WEBHOOK_SECRET = 'kcp_test_notif_webhook_secret_hmac_sha256';

function signCheckoutPayload(orderId: string, paymentId: string): string {
  return crypto
    .createHmac('sha256', TEST_KEY_SECRET)
    .update(`${orderId}|${paymentId}`, 'utf8')
    .digest('hex');
}

function signWebhookBody(rawJson: string | Buffer): string {
  return crypto.createHmac('sha256', TEST_WEBHOOK_SECRET).update(rawJson).digest('hex');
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

describe('User Notifications Feed (GET /api/notifications & POST /api/notifications/read-all)', () => {
  const savedEnv = { ...process.env };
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

    const fakeSdk: RazorpaySdkClient = {
      orders: {
        create: vi.fn(async (params: any) => ({
          id: `order_notif_${String(orderCounter++).padStart(4, '0')}`,
          amount: params.amount,
          currency: params.currency,
          receipt: params.receipt,
          status: 'created',
        })) as any,
      },
      payments: {
        refund: vi.fn(async (paymentId: string, params: any) => ({
          id: `rfnd_notif_${String(refundCounter++).padStart(4, '0')}`,
          payment_id: paymentId,
          amount: params.amount,
          status: 'pending',
        })) as any,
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

  it('rejects unauthenticated requests with 401', async () => {
    const getRes = await request(app).get('/api/notifications');
    expect(getRes.status).toBe(401);

    const postRes = await request(app).post('/api/notifications/read-all');
    expect(postRes.status).toBe(401);
  });

  it('surfaces REFUND_INITIATED -> REFUND_PROCESSED transitions, admin slot block overrides, and tracks read-all cleanly', async () => {
    process.env.ENABLE_BOOKING_REFUNDS = 'true';
    const arjunCookies = await loginAs('arjun_menon', 'ArjunSports@2026!');
    const adminCookies = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // Initially no unread notifications for Arjun
    const initialNotifs = await request(app).get('/api/notifications').set('Cookie', arjunCookies);
    expect(initialNotifs.status).toBe(200);
    expect(initialNotifs.body.data.unreadCount).toBe(0);
    expect(initialNotifs.body.data.notifications).toEqual([]);

    // 1. Arjun books & pays for a future weekday slot, then cancels -> REFUND_INITIATED notification
    const bookingDate1 = getFutureWeekdayIst(5);
    const res1 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate1,
        start_time: '06:00',
        end_time: '07:00',
        court_partition: 'FULL',
      });
    expect(res1.status).toBe(201);
    const booking1 = res1.body.data.booking;

    const order1 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', arjunCookies)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: booking1.id });
    expect(order1.status).toBe(201);

    const payId1 = 'pay_notif_refund_001';
    const verify1 = await request(app)
      .post('/api/payments/razorpay/verify')
      .set('Cookie', arjunCookies)
      .send({
        razorpay_order_id: order1.body.data.orderId,
        razorpay_payment_id: payId1,
        razorpay_signature: signCheckoutPayload(order1.body.data.orderId, payId1),
      });
    expect(verify1.status).toBe(200);

    const cancel1 = await request(app)
      .post(`/api/bookings/${booking1.id}/cancel`)
      .set('Cookie', arjunCookies)
      .send({ reason: 'Rescheduling match' });
    expect(cancel1.status).toBe(200);
    expect(cancel1.body.data.refund.refund_status).toBe('REFUND_INITIATED');

    const afterCancelNotifs = await request(app)
      .get('/api/notifications')
      .set('Cookie', arjunCookies);
    expect(afterCancelNotifs.status).toBe(200);
    expect(afterCancelNotifs.body.data.unreadCount).toBe(1);
    expect(afterCancelNotifs.body.data.notifications[0]).toEqual(
      expect.objectContaining({
        type: 'REFUND_INITIATED',
        category: 'REFUND',
        bookingCode: booking1.booking_code,
        refundId: 'rfnd_notif_0001',
        amount: '1180.00',
        refundStatus: 'REFUND_INITIATED',
        read: false,
        link: '/my-bookings',
      })
    );

    // 2. Mark all as read -> unreadCount drops to 0 and persists on re-fetch
    const markReadRes = await request(app)
      .post('/api/notifications/read-all')
      .set('Cookie', arjunCookies);
    expect(markReadRes.status).toBe(200);
    expect(markReadRes.body.data.unreadCount).toBe(0);

    const afterReadNotifs = await request(app)
      .get('/api/notifications')
      .set('Cookie', arjunCookies);
    expect(afterReadNotifs.status).toBe(200);
    expect(afterReadNotifs.body.data.unreadCount).toBe(0);
    expect(afterReadNotifs.body.data.notifications[0].read).toBe(true);

    // Small delay so the webhook event timestamp is strictly after notificationsReadAt
    await new Promise((r) => setTimeout(r, 15));

    // 3. Deliver refund.processed webhook -> payment updates to REFUND_PROCESSED and notification becomes UNREAD again
    const webhookPayload = JSON.stringify({
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_notif_0001',
            payment_id: payId1,
            amount: 118000,
          },
        },
      },
    });
    const whRes = await request(app)
      .post('/api/payments/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', signWebhookBody(webhookPayload))
      .set('x-razorpay-event-id', 'evt_notif_proc_001')
      .send(webhookPayload);
    expect(whRes.status).toBe(200);

    const afterProcNotifs = await request(app)
      .get('/api/notifications')
      .set('Cookie', arjunCookies);
    expect(afterProcNotifs.status).toBe(200);
    expect(afterProcNotifs.body.data.unreadCount).toBe(1);
    expect(afterProcNotifs.body.data.notifications[0]).toEqual(
      expect.objectContaining({
        type: 'REFUND_PROCESSED',
        refundStatus: 'REFUND_PROCESSED',
        bookingCode: booking1.booking_code,
        refundId: 'rfnd_notif_0001',
        read: false,
      })
    );

    // 4. Admin creates an authority slot block overriding a second booking -> BOOKING_CANCELLED_BY_ADMIN notification
    const bookingDate2 = getFutureDateIst(6);
    const res2 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', arjunCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: bookingDate2,
        start_time: '14:00',
        end_time: '15:00',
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
        start_time: '14:00',
        end_time: '15:00',
        internal_reason: 'District Police Parade Rehearsal',
        force_override: true,
      });
    expect(blockRes.status).toBe(201);

    const afterAdminBlockNotifs = await request(app)
      .get('/api/notifications')
      .set('Cookie', arjunCookies);
    expect(afterAdminBlockNotifs.status).toBe(200);
    const blockNotif = afterAdminBlockNotifs.body.data.notifications.find(
      (n: any) => n.type === 'BOOKING_CANCELLED_BY_ADMIN' && n.bookingCode === booking2.booking_code
    );
    expect(blockNotif).toBeTruthy();
    expect(blockNotif.message).not.toContain('District Police Parade Rehearsal');
    expect(blockNotif.message).toContain(
      'official department schedule update or maintenance block'
    );
    expect(blockNotif.read).toBe(false);
  });

  it('surfaces PEN verification APPROVED and DECLINED notifications for Govt / Police applicants', async () => {
    const adminCookies = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    // Register a new Govt/Police officer (starts PENDING)
    const regRes = await request(app).post('/api/auth/register').send({
      username: 'pen_notif_officer',
      full_name: 'SI Meera Krishnan',
      email: 'meera.notif@keralapolice.gov.in',
      password: 'OfficerPass@2026!',
      role: 'GOVT_PERSONNEL',
      penNumber: '654321',
      govtDepartment: 'Kannur Traffic Unit',
    });
    expect(regRes.status).toBe(201);
    const officerId = regRes.body.data.user.id;
    const officerCookies = Array.isArray(regRes.headers['set-cookie'])
      ? regRes.headers['set-cookie']
      : [regRes.headers['set-cookie']];

    // Admin declines first
    const declineRes = await request(app)
      .post(`/api/admin/approvals/${officerId}/decline`)
      .set('Cookie', adminCookies)
      .send({ note: 'PEN digit mismatch with unit roster' });
    expect(declineRes.status).toBe(200);

    const declinedNotifs = await request(app)
      .get('/api/notifications')
      .set('Cookie', officerCookies);
    expect(declinedNotifs.status).toBe(200);
    expect(declinedNotifs.body.data.unreadCount).toBe(1);
    expect(declinedNotifs.body.data.notifications[0]).toEqual(
      expect.objectContaining({
        type: 'PEN_REJECTED',
        category: 'PEN_VERIFICATION',
        read: false,
      })
    );
    expect(declinedNotifs.body.data.notifications[0].message).toContain(
      'PEN digit mismatch with unit roster'
    );

    // Admin approves -> PEN_APPROVED notification
    const approveRes = await request(app)
      .post(`/api/admin/approvals/${officerId}/approve`)
      .set('Cookie', adminCookies)
      .send({ note: 'Verified with district roster' });
    expect(approveRes.status).toBe(200);

    const approvedNotifs = await request(app)
      .get('/api/notifications')
      .set('Cookie', officerCookies);
    expect(approvedNotifs.status).toBe(200);
    expect(approvedNotifs.body.data.unreadCount).toBe(1);
    expect(approvedNotifs.body.data.notifications[0]).toEqual(
      expect.objectContaining({
        type: 'PEN_APPROVED',
        category: 'PEN_VERIFICATION',
        read: false,
      })
    );
    expect(approvedNotifs.body.data.notifications[0].message).toContain(
      'Verified with district roster'
    );
  });
});
