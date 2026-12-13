import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import {
  generateSequentialMembershipPassCode,
  generateUnifiedGstReceiptId,
} from '../src/utils/sequenceIds';
import { getIndianFinancialYearCodeIst, getTodayIstDateStr } from '../src/utils/time';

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

async function loginAs(identifier: string, password: string): Promise<string[]> {
  const res = await request(app).post('/api/auth/login').send({ identifier, password });
  expect(res.status).toBe(200);
  const cookies = res.headers['set-cookie'];
  expect(cookies).toBeDefined();
  return Array.isArray(cookies) ? cookies : [cookies];
}

function getFutureDateStr(daysFromNow: number): string {
  const dt = new Date(`${getTodayIstDateStr()}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + daysFromNow);
  return dt.toISOString().slice(0, 10);
}

function assertNoAdminReceiptLeak(payload: unknown): void {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain('admin_receipt_no');
  expect(serialized).not.toContain('member_admin_receipt_no');
}

describe('Unified GST Sequential IDs (KCP-<FY>-000001+) & Sequential Membership Passes (KCP-MEM-000001+)', () => {
  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  it('1. getIndianFinancialYearCodeIst accurately computes Apr 1 – Mar 31 IST financial year codes including midnight rollover', () => {
    // March 31, 2026 23:59:59 IST -> FY 2025-26 ("2526")
    expect(getIndianFinancialYearCodeIst(new Date('2026-03-31T18:29:59.000Z'))).toBe('2526');
    // April 1, 2026 00:00:00 IST -> FY 2026-27 ("2627")
    expect(getIndianFinancialYearCodeIst(new Date('2026-03-31T18:30:00.000Z'))).toBe('2627');
    // Mid-year Dec 2026 -> "2627"
    expect(getIndianFinancialYearCodeIst(new Date('2026-12-10T09:00:00.000Z'))).toBe('2627');
    // March 2027 -> "2627"
    expect(getIndianFinancialYearCodeIst(new Date('2027-03-15T12:00:00.000Z'))).toBe('2627');
    // March 31, 2027 23:59:59 IST -> still "2627"
    expect(getIndianFinancialYearCodeIst(new Date('2027-03-31T18:29:59.000Z'))).toBe('2627');
    // April 1, 2027 00:00:00 IST -> rolls over to FY 2027-28 ("2728")
    expect(getIndianFinancialYearCodeIst(new Date('2027-03-31T18:30:00.000Z'))).toBe('2728');
    // April 15, 2027 -> "2728"
    expect(getIndianFinancialYearCodeIst(new Date('2027-04-15T06:00:00.000Z'))).toBe('2728');
  });

  it('2. Consecutive bookings produce unified GST IDs (booking_reference === receipt_number, <= 16 chars, strictly consecutive) and reset cleanly on new FY', async () => {
    const priyaCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const currentFy = getIndianFinancialYearCodeIst();
    const targetDate = getFutureDateStr(4);

    // Verify seeded data already starts cleanly at 000001..000008 with matching booking/receipt IDs
    const seededPaymentsRes = await request(app)
      .get('/api/admin/payments')
      .set('Cookie', adminCookie);
    expect(seededPaymentsRes.status).toBe(200);
    const seededReceiptNos = (seededPaymentsRes.body.data.payments as Array<any>)
      .map((p) => p.receipt_no)
      .sort();
    expect(seededReceiptNos).toEqual([
      `KCP-${currentFy}-000001`,
      `KCP-${currentFy}-000002`,
      `KCP-${currentFy}-000003`,
      `KCP-${currentFy}-000004`,
      `KCP-${currentFy}-000005`,
      `KCP-${currentFy}-000006`,
      `KCP-${currentFy}-000007`,
      `KCP-${currentFy}-000008`,
    ]);

    // First live booking after seed -> MUST be KCP-<FY>-000009
    const reserve1 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '07:00',
        end_time: '08:00',
        court_partition: 'HALF_A',
      });
    expect(reserve1.status).toBe(201);
    assertNoAdminReceiptLeak(reserve1.body);
    const b1 = reserve1.body.data.booking;
    expect(b1.booking_code).toBe(`KCP-${currentFy}-000009`);
    expect(b1.booking_code.length).toBeLessThanOrEqual(16);

    const settle1 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: b1.id,
      });
    expect(settle1.status).toBe(201);
    assertNoAdminReceiptLeak(settle1.body);
    expect(settle1.body.data.payment.receipt_no).toBe(b1.booking_code);
    expect(settle1.body.data.receipt.receipt_no).toBe(b1.booking_code);
    expect(settle1.body.data.receipt.booking_or_pass_code).toBe(b1.booking_code);

    // Second consecutive live booking -> MUST be KCP-<FY>-000010 (exact same user!)
    const reserve2 = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookie)
      .send({
        facility_code: 'POLICE_TURF',
        booking_date: targetDate,
        start_time: '08:00',
        end_time: '09:00',
        court_partition: 'HALF_A',
      });
    expect(reserve2.status).toBe(201);
    assertNoAdminReceiptLeak(reserve2.body);
    const b2 = reserve2.body.data.booking;
    expect(b2.booking_code).toBe(`KCP-${currentFy}-000010`);
    expect(b2.booking_code.length).toBeLessThanOrEqual(16);

    const settle2 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookie)
      .send({
        reference_type: 'SLOT_BOOKING',
        reference_id: b2.id,
      });
    expect(settle2.status).toBe(201);
    assertNoAdminReceiptLeak(settle2.body);
    expect(settle2.body.data.payment.receipt_no).toBe(`KCP-${currentFy}-000010`);
    expect(settle2.body.data.receipt.receipt_no).toBe(`KCP-${currentFy}-000010`);
    expect(settle2.body.data.receipt.booking_or_pass_code).toBe(`KCP-${currentFy}-000010`);

    // Admin Bookings & Payments search accept KCP-<FY>-000010 seamlessly
    const adminSearchPayments = await request(app)
      .get(`/api/admin/payments?search=${encodeURIComponent(b2.booking_code)}`)
      .set('Cookie', adminCookie);
    expect(adminSearchPayments.status).toBe(200);
    expect(adminSearchPayments.body.data.payments).toHaveLength(1);
    expect(adminSearchPayments.body.data.payments[0].receipt_no).toBe(b2.booking_code);

    // Verify FY rollover starts cleanly from 000001 for FY 2027-28 ("2728")
    const fy2728First = await generateUnifiedGstReceiptId(
      activeDb,
      new Date('2027-04-01T00:05:00+05:30')
    );
    const fy2728Second = await generateUnifiedGstReceiptId(
      activeDb,
      new Date('2027-04-02T09:00:00+05:30')
    );
    expect(fy2728First).toBe('KCP-2728-000001');
    expect(fy2728Second).toBe('KCP-2728-000002');
    expect(fy2728First.length).toBe(15);
  });

  it('3. Multiple bookings by the same user generate distinct consecutive GST receipt IDs while locked admin_receipt_no stays unchanged and never leaks', async () => {
    const priyaCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
    const currentFy = getIndianFinancialYearCodeIst();
    const targetDate = getFutureDateStr(5);

    const reserveA = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: targetDate,
        start_time: '10:00',
        end_time: '11:00',
      });
    expect(reserveA.status).toBe(201);
    const settleA = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookie)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: reserveA.body.data.booking.id });
    expect(settleA.status).toBe(201);

    const reserveB = await request(app)
      .post('/api/bookings/reserve')
      .set('Cookie', priyaCookie)
      .send({
        facility_code: 'FOOTBALL_GROUND',
        booking_date: targetDate,
        start_time: '11:00',
        end_time: '12:00',
      });
    expect(reserveB.status).toBe(201);
    const settleB = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', priyaCookie)
      .send({ reference_type: 'SLOT_BOOKING', reference_id: reserveB.body.data.booking.id });
    expect(settleB.status).toBe(201);

    expect(settleA.body.data.receipt.receipt_no).toBe(`KCP-${currentFy}-000009`);
    expect(settleB.body.data.receipt.receipt_no).toBe(`KCP-${currentFy}-000010`);
    expect(settleA.body.data.receipt.receipt_no).not.toBe(settleB.body.data.receipt.receipt_no);

    // Verify citizen endpoints NEVER leak admin_receipt_no
    const [meRes, myBookingsRes, myPaymentsRes, myMembershipsRes] = await Promise.all([
      request(app).get('/api/auth/me').set('Cookie', priyaCookie),
      request(app).get('/api/bookings/my').set('Cookie', priyaCookie),
      request(app).get('/api/payments/my').set('Cookie', priyaCookie),
      request(app).get('/api/memberships/my').set('Cookie', priyaCookie),
    ]);
    assertNoAdminReceiptLeak(meRes.body);
    assertNoAdminReceiptLeak(myBookingsRes.body);
    assertNoAdminReceiptLeak(myPaymentsRes.body);
    assertNoAdminReceiptLeak(myMembershipsRes.body);

    // Verify Admin directory confirms priya_mohan's locked admin_receipt_no is untouched at '000001'
    const adminMembersRes = await request(app)
      .get('/api/admin/members?search=priya_mohan')
      .set('Cookie', adminCookie);
    expect(adminMembersRes.status).toBe(200);
    expect(adminMembersRes.body.data.members[0].admin_receipt_no).toBe('000001');
  });

  it('4. Consecutive memberships generate KCP-MEM-000001+ cleanly, preserve pass_code across renewals, issue consecutive GST receipts, and produce compact QR URLs (< 120 chars)', async () => {
    // 4a. Clean unit check starting from 000001 on an empty mock store
    const emptyMockDb = {
      membership: {
        findMany: async () => [],
        findUnique: async () => null,
      },
    };
    const firstPass = await generateSequentialMembershipPassCode(emptyMockDb);
    expect(firstPass).toBe('KCP-MEM-000001');

    const onePassMockDb = {
      membership: {
        findMany: async () => [{ pass_code: 'KCP-MEM-000001' }],
        findUnique: async ({ where }: any) =>
          where.pass_code === 'KCP-MEM-000001' ? { id: 'm1' } : null,
      },
    };
    const secondPass = await generateSequentialMembershipPassCode(onePassMockDb);
    expect(secondPass).toBe('KCP-MEM-000002');

    // 4b. Live consecutive enrollments after seeded KCP-MEM-000001..000005 -> MUST be KCP-MEM-000006 & KCP-MEM-000007
    const currentFy = getIndianFinancialYearCodeIst();
    const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

    const reg1 = await request(app).post('/api/auth/register').send({
      username: 'mem_seq_alpha',
      email: 'alpha.seq@example.org',
      password: 'Password@123',
      full_name: 'Alpha Sequential Member',
      role: 'PUBLIC',
    });
    expect(reg1.status).toBe(201);
    const cookie1 = Array.isArray(reg1.headers['set-cookie'])
      ? reg1.headers['set-cookie']
      : [reg1.headers['set-cookie']];

    const reg2 = await request(app).post('/api/auth/register').send({
      username: 'mem_seq_beta',
      email: 'beta.seq@example.org',
      password: 'Password@123',
      full_name: 'Beta Sequential Member',
      role: 'GOVT_PERSONNEL',
      penNumber: '512345',
    });
    expect(reg2.status).toBe(201);
    await request(app)
      .post(`/api/admin/approvals/${reg2.body.data.user.id}/approve`)
      .set('Cookie', adminCookie)
      .send({})
      .expect(200);
    const cookie2 = Array.isArray(reg2.headers['set-cookie'])
      ? reg2.headers['set-cookie']
      : [reg2.headers['set-cookie']];

    const apply1 = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', cookie1)
      .send({
        duration_months: 6,
        session_window: 'MORNING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(apply1.status).toBe(201);
    const mem1 = apply1.body.data.membership;
    expect(mem1.pass_code).toBe('KCP-MEM-000006');

    const apply2 = await request(app)
      .post('/api/memberships/apply')
      .set('Cookie', cookie2)
      .send({
        duration_months: 6,
        session_window: 'EVENING',
        instant_checkout: true,
        declaration_accepted: true,
      });
    expect(apply2.status).toBe(201);
    const mem2 = apply2.body.data.membership;
    expect(mem2.pass_code).toBe('KCP-MEM-000007');

    // Settle both enrollments -> consecutive GST receipts 000009 & 000010
    const pay1 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', cookie1)
      .send({ reference_type: 'MEMBERSHIP', reference_id: mem1.id });
    expect(pay1.status).toBe(201);
    expect(pay1.body.data.receipt.receipt_no).toBe(`KCP-${currentFy}-000009`);
    expect(pay1.body.data.receipt.booking_or_pass_code).toBe('KCP-MEM-000006');

    const pay2 = await request(app)
      .post('/api/payments/settle')
      .set('Cookie', cookie2)
      .send({ reference_type: 'MEMBERSHIP', reference_id: mem2.id });
    expect(pay2.status).toBe(201);
    expect(pay2.body.data.receipt.receipt_no).toBe(`KCP-${currentFy}-000010`);
    expect(pay2.body.data.receipt.booking_or_pass_code).toBe('KCP-MEM-000007');

    // Online renewal of mem1 keeps KCP-MEM-000006 permanent and allocates KCP-<FY>-000011
    const onlineRenew = await request(app)
      .post(`/api/memberships/${mem1.id}/renew`)
      .set('Cookie', cookie1)
      .send({});
    expect(onlineRenew.status).toBe(200);
    assertNoAdminReceiptLeak(onlineRenew.body);
    expect(onlineRenew.body.data.membership.pass_code).toBe('KCP-MEM-000006');
    expect(onlineRenew.body.data.payment.receipt_no).toBe(`KCP-${currentFy}-000011`);

    // Admin on-site renewal of mem2 keeps KCP-MEM-000007 permanent and allocates KCP-<FY>-000012
    const onsiteRenew = await request(app)
      .post(`/api/admin/memberships/${mem2.id}/renew`)
      .set('Cookie', adminCookie)
      .send({ payment_method: 'CASH' });
    expect(onsiteRenew.status).toBe(200);
    expect(onsiteRenew.body.data.membership.pass_code).toBe('KCP-MEM-000007');
    expect(onsiteRenew.body.data.payment.receipt_no).toBe(`KCP-${currentFy}-000012`);

    // Verify compact scannable QR URL (< 120 chars) and live Admin Gate Verification
    const idCard1 = await request(app)
      .get(`/api/memberships/${mem1.id}/id-card`)
      .set('Cookie', cookie1);
    expect(idCard1.status).toBe(200);
    assertNoAdminReceiptLeak(idCard1.body);
    const qrToken = idCard1.body.data.id_card.qr_token as string;
    const qrUrl = idCard1.body.data.id_card.qr_verification_url as string;
    expect(qrToken).toMatch(/^kcp1\.KCP-MEM-000006\.[A-Za-z0-9_-]{16}$/);
    expect(qrUrl.length).toBeLessThan(120);

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // Monday 07:00 IST -> valid MORNING window for KCP-MEM-000006
      vi.setSystemTime(new Date('2026-12-14T01:30:00.000Z'));
      const morningAdminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const gateQrVerify = await request(app)
        .get(`/api/admin/verify-pass?token=${encodeURIComponent(qrToken)}`)
        .set('Cookie', morningAdminCookie);
      expect(gateQrVerify.status).toBe(200);
      expect(gateQrVerify.body.data.gate_decision).toBe('ENTRY_APPROVED');
      expect(gateQrVerify.body.data.membership.pass_code).toBe('KCP-MEM-000006');

      // Monday 19:00 IST -> valid EVENING window for KCP-MEM-000007
      vi.setSystemTime(new Date('2026-12-14T13:30:00.000Z'));
      const eveningAdminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const gateManualVerify = await request(app)
        .get('/api/admin/verify-pass?code=KCP-MEM-000007')
        .set('Cookie', eveningAdminCookie);
      expect(gateManualVerify.status).toBe(200);
      expect(gateManualVerify.body.data.gate_decision).toBe('ENTRY_APPROVED');
      expect(gateManualVerify.body.data.membership.pass_code).toBe('KCP-MEM-000007');
    } finally {
      vi.useRealTimers();
    }
  });
});
