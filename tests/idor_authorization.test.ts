import crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { PaymentStatus } from '@prisma/client';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import {
  setRazorpayClientOverrideForTests,
  type RazorpaySdkClient,
} from '../src/services/payments';
import { formatDateOnly, getTodayIstDateStr, parseDateOnly } from '../src/utils/time';

let activeDb = createInMemoryPrisma();

vi.mock('../src/config/database', () => ({
  get prisma() {
    return activeDb;
  },
  isUsingInMemoryDb: true,
}));

import app from '../src/app';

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

async function registerCitizen(username: string, email: string, fullName: string) {
  const res = await request(app).post('/api/auth/register').send({
    username,
    email,
    full_name: fullName,
    password: 'StrongCitizen@2026!',
    role: 'PUBLIC',
  });
  expect(res.status).toBe(201);
  const cookies = res.headers['set-cookie'];
  return {
    user: res.body.data.user,
    cookies: Array.isArray(cookies) ? cookies : [cookies],
  };
}

describe('Cross-User IDOR Authorization & Scoped Notifications Security Suite', () => {
  const savedEnv = { ...process.env };
  let mockOrdersCreate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    activeDb = createInMemoryPrisma();
    mockOrdersCreate = vi.fn(async (params: any) => ({
      id: `order_idor_${Date.now()}`,
      amount: params.amount,
      currency: params.currency,
      receipt: params.receipt,
      status: 'created',
    }));
  });

  afterEach(() => {
    setRazorpayClientOverrideForTests(null);
    process.env = { ...savedEnv };
  });

  it('blocks User B (HTTP 403) from cancelling User A booking, mutating User A membership period, settling payments, or creating Razorpay orders by ID or code', async () => {
    const adminCookies = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const owner = await registerCitizen('idor_owner', 'idor.owner@example.org', 'Owner Citizen');
    const attackerCookies = await loginAs('priya_mohan', 'PriyaSports@2026!');

    // 1. Owner reserves a future slot (PENDING_PAYMENT)
    const bookingDate = getFutureDateIst(5);
    const reserveRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', owner.cookies)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: bookingDate,
        start_time: '06:00',
        end_time: '07:00',
        court_partition: 'FULL',
      });
    expect(reserveRes.status).toBe(201);
    const booking = reserveRes.body.data.booking;

    // 2. Owner applies for a new Synthetic Track membership (PENDING_APPROVAL)
    const applyRes = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', owner.cookies)
      .send({
        duration_months: 1,
        session_window: 'MORNING',
      });
    expect(applyRes.status).toBe(201);
    const membership = applyRes.body.data.membership;

    // 3. Attacker tries POST /api/bookings/:id/cancel -> 403 FORBIDDEN_BOOKING_ACCESS
    const cancelRes = await request(app)
      .post(`/api/bookings/${booking.id}/cancel`)
      .set('Cookie', attackerCookies)
      .send({ reason: 'Unauthorized cross-user cancel' });
    expect(cancelRes.status).toBe(403);
    expect(cancelRes.body.errorCode).toBe('FORBIDDEN_BOOKING_ACCESS');

    const storedBooking = await activeDb.slotBooking.findUnique({ where: { id: booking.id } });
    expect(storedBooking.status).toBe('PENDING_PAYMENT');

    // 4. Attacker tries PATCH /api/memberships/:id/period -> 403 FORBIDDEN_MEMBERSHIP_ACCESS
    const periodRes = await request(app)
      .patch(`/api/memberships/${membership.id}/period`)
      .set('Cookie', attackerCookies)
      .send({ duration_months: 6 });
    expect(periodRes.status).toBe(403);
    expect(periodRes.body.errorCode).toBe('FORBIDDEN_MEMBERSHIP_ACCESS');

    const storedMembershipBefore = await activeDb.membership.findUnique({
      where: { id: membership.id },
    });
    expect(storedMembershipBefore.duration_months).toBe(1);

    // Approve owner's membership so it enters APPROVED_UNPAID (payable) state
    const reviewRes = await request(app)
      .post(`/api/admin/memberships/${membership.id}/review`)
      .set('Cookie', adminCookies)
      .send({ action: 'APPROVE', officer_remarks: 'Approved for payment checkout' });
    expect(reviewRes.status).toBe(200);

    // 5. Attacker tries POST /api/payments/settle on BOTH SLOT_BOOKING and MEMBERSHIP (by ID and code) -> 403 FORBIDDEN_PAYMENT_ACCESS
    const settlePayloads = [
      { reference_type: 'SLOT_BOOKING', reference_id: booking.id },
      { reference_type: 'SLOT_BOOKING', pass_or_booking_code: booking.booking_code },
      { reference_type: 'MEMBERSHIP', reference_id: membership.id },
      { reference_type: 'MEMBERSHIP', pass_or_booking_code: membership.pass_code },
    ];

    for (const payload of settlePayloads) {
      const res = await request(app)
        .post('/api/payments/settle')
        .set('Cookie', attackerCookies)
        .send(payload);
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('FORBIDDEN_PAYMENT_ACCESS');
    }

    // Confirm zero settled payments were created
    const settledPayments = await activeDb.payment.findMany({
      where: { user_id: owner.user.id, status: PaymentStatus.SETTLED },
    });
    expect(settledPayments).toHaveLength(0);

    // 6. Enable Razorpay mode and verify POST /api/payments/razorpay/create-order rejects all 4 cross-user calls with 403
    process.env.PAYMENT_PROVIDER = 'razorpay';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_idor_123';
    process.env.RAZORPAY_KEY_SECRET = 'kcp_test_idor_secret_1234567890';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'kcp_test_idor_wh_secret_123456';
    const fakeSdk: RazorpaySdkClient = {
      orders: { create: mockOrdersCreate as any },
      payments: {
        refund: vi.fn() as any,
        fetch: vi.fn() as any,
      },
    };
    setRazorpayClientOverrideForTests(fakeSdk);

    for (const payload of settlePayloads) {
      const res = await request(app)
        .post('/api/payments/razorpay/create-order')
        .set('Cookie', attackerCookies)
        .send(payload);
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('FORBIDDEN_PAYMENT_ACCESS');
    }
    expect(mockOrdersCreate).not.toHaveBeenCalled();
  });

  it('scopes GET /api/notifications auditLog queries to user-owned target_ref_ids / cancelled codes and isolates User A notifications from User B', async () => {
    const adminCookies = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const owner = await registerCitizen('notif_owner', 'notif.owner@example.org', 'Notif Owner');
    const bystander = await registerCitizen(
      'notif_bystander',
      'notif.bystander@example.org',
      'Notif Bystander'
    );

    const bookingDate = getFutureDateIst(6);
    const reserveRes = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', owner.cookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: bookingDate,
        start_time: '14:00',
        end_time: '15:00',
        court_partition: 'FULL',
      });
    expect(reserveRes.status).toBe(201);
    const ownerBooking = reserveRes.body.data.booking;

    // Admin overrides owner's booking -> emits AUTHORITY_SLOT_BLOCK + user-scoped BOOKING_BLOCK_OVERRIDE
    const blockRes = await request(app)
      .post('/api/admin/slots/block')
      .set('Cookie', adminCookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        block_date: bookingDate,
        start_time: '14:00',
        end_time: '15:00',
        internal_reason: 'Classified VVIP Security Drill',
        force_override: true,
      });
    expect(blockRes.status).toBe(201);

    // Add a historical legacy AUTHORITY_SLOT_BLOCK record with NO BOOKING_BLOCK_OVERRIDE child log for bystander
    const bystanderReserve = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', bystander.cookies)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: getFutureDateIst(7),
        start_time: '15:00',
        end_time: '16:00',
        court_partition: 'FULL',
      });
    expect(bystanderReserve.status).toBe(201);
    const bystanderBooking = bystanderReserve.body.data.booking;

    const auditSpy = vi.spyOn(activeDb.auditLog, 'findMany');

    // Bystander fetches notifications (should NOT see owner's booking code, and auditLog query must stay scoped!)
    const bystanderNotifs = await request(app)
      .get('/api/notifications')
      .set('Cookie', bystander.cookies);
    expect(bystanderNotifs.status).toBe(200);
    expect(JSON.stringify(bystanderNotifs.body)).not.toContain(ownerBooking.booking_code);
    expect(JSON.stringify(bystanderNotifs.body)).not.toContain('Classified VVIP Security Drill');

    expect(auditSpy).toHaveBeenCalled();
    for (const call of auditSpy.mock.calls) {
      const arg = (call[0] ?? {}) as any;
      expect(arg.where).toBeDefined();
      const hasTargetRefScope = Array.isArray(arg.where?.target_ref_id?.in);
      const hasLegacyOrScope = Array.isArray(arg.where?.OR);
      expect(hasTargetRefScope || hasLegacyOrScope).toBe(true);
      if (hasTargetRefScope) {
        expect(arg.where.target_ref_id.in).toContain(bystander.user.id);
        expect(arg.where.target_ref_id.in).not.toContain(ownerBooking.booking_code);
      }
    }

    auditSpy.mockClear();

    // Owner receives their BOOKING_CANCELLED_BY_ADMIN notification via scoped target_ref_id query
    const ownerNotifs = await request(app).get('/api/notifications').set('Cookie', owner.cookies);
    expect(ownerNotifs.status).toBe(200);
    const blockNotif = ownerNotifs.body.data.notifications.find(
      (n: any) =>
        n.type === 'BOOKING_CANCELLED_BY_ADMIN' && n.bookingCode === ownerBooking.booking_code
    );
    expect(blockNotif).toBeTruthy();
    expect(blockNotif.message).not.toContain('Classified VVIP Security Drill');

    expect(auditSpy).toHaveBeenCalledTimes(1);
    const ownerAuditWhere = (auditSpy.mock.calls[0]?.[0] as any)?.where;
    expect(ownerAuditWhere.target_ref_id.in).toContain(ownerBooking.booking_code);
    expect(bystanderBooking.booking_code).toBeTruthy();
    expect(crypto.randomUUID()).toBeTruthy();
  });
});
