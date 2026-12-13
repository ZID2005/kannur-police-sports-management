import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import {
  addCalendarMonthsUtc,
  computeMembershipRenewalStatus,
} from '../src/utils/membershipRenewal';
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

async function loginAs(identifier: string, password: string): Promise<string[]> {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ identifier, password });
  expect(res.status).toBe(200);
  const cookies = res.headers['set-cookie'];
  expect(cookies).toBeDefined();
  return Array.isArray(cookies) ? cookies : [cookies];
}

function assertNoAdminReceiptLeak(payload: unknown): void {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain('admin_receipt_no');
  expect(serialized).not.toContain('member_admin_receipt_no');
}

describe('Admin-Only Locked 6-Digit Receipt Numbers, IST Renewal Status & On-Site Renewal', () => {
  beforeEach(() => {
    activeDb = createInMemoryPrisma();
  });

  describe('1. IST-Aware computeMembershipRenewalStatus(validUntil, nowIst)', () => {
    it('classifies expired, expiring soon (0..5 days), and active (>5 days) strictly in Asia/Kolkata IST', () => {
      // 2026-12-09 00:15 IST === 2026-12-08 18:45 UTC (verifies UTC-vs-IST date rollover)
      const justAfterMidnightIst = new Date('2026-12-08T18:45:00.000Z');

      // Yesterday in IST (2026-12-08) -> RENEWAL_NEEDED (1 day overdue)
      const expired = computeMembershipRenewalStatus('2026-12-08', justAfterMidnightIst);
      expect(expired.today_ist).toBe('2026-12-09');
      expect(expired.renewal_status).toBe('RENEWAL_NEEDED');
      expect(expired.days_remaining).toBe(0);
      expect(expired.days_overdue).toBe(1);

      // Today in IST (2026-12-09) -> EXPIRING_SOON (0 days remaining)
      const expiresToday = computeMembershipRenewalStatus('2026-12-09', justAfterMidnightIst);
      expect(expiresToday.renewal_status).toBe('EXPIRING_SOON');
      expect(expiresToday.days_remaining).toBe(0);
      expect(expiresToday.days_overdue).toBe(0);

      // 3 days left (2026-12-12) -> EXPIRING_SOON
      const threeDaysLeft = computeMembershipRenewalStatus('2026-12-12', justAfterMidnightIst);
      expect(threeDaysLeft.renewal_status).toBe('EXPIRING_SOON');
      expect(threeDaysLeft.days_remaining).toBe(3);

      // Exactly 5 days left (2026-12-14) -> EXPIRING_SOON boundary
      const fiveDaysLeft = computeMembershipRenewalStatus('2026-12-14', justAfterMidnightIst);
      expect(fiveDaysLeft.renewal_status).toBe('EXPIRING_SOON');
      expect(fiveDaysLeft.days_remaining).toBe(5);

      // 6 days left (2026-12-15) -> ACTIVE
      const sixDaysLeft = computeMembershipRenewalStatus('2026-12-15', justAfterMidnightIst);
      expect(sixDaysLeft.renewal_status).toBe('ACTIVE');
      expect(sixDaysLeft.days_remaining).toBe(6);
      expect(sixDaysLeft.days_overdue).toBe(0);
    });
  });

  describe('2. Locked 6-Digit Sequential Receipt Numbers & Strict Admin-Only Visibility', () => {
    it('assigns sequential 6-digit receipt numbers starting from 000001 and increments atomically on registration', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

      const initialRes = await request(app)
        .get('/api/admin/members')
        .set('Cookie', adminCookie);
      expect(initialRes.status).toBe(200);

      const seededMembers = initialRes.body.data.members as Array<any>;
      const receiptByUsername = new Map(
        seededMembers.map((m) => [m.username, m.admin_receipt_no])
      );

      expect(receiptByUsername.get('priya_mohan')).toBe('000001');
      expect(receiptByUsername.get('si_anand')).toBe('000002');
      expect(receiptByUsername.get('arjun_menon')).toBe('000003');
      expect(receiptByUsername.get('cpo_rahul')).toBe('000004');
      expect(receiptByUsername.get('deepak_raj')).toBe('000005');
      expect(receiptByUsername.get('kavya_nair')).toBe('000006');

      // Every receipt number must be a unique 6-digit numeric string
      const receiptSet = new Set(seededMembers.map((m) => m.admin_receipt_no));
      expect(receiptSet.size).toBe(seededMembers.length);
      for (const r of receiptSet) {
        expect(r).toMatch(/^\d{6}$/);
      }

      // Register two new members -> must auto-receive 000008 and 000009 (000007 is insp_rajeev)
      const reg1 = await request(app).post('/api/auth/register').send({
        username: 'seq_member_one',
        email: 'seq1@example.com',
        password: 'Password@123',
        full_name: 'Sequential Member One',
        role: 'PUBLIC',
      });
      expect(reg1.status).toBe(201);
      assertNoAdminReceiptLeak(reg1.body);

      const reg2 = await request(app).post('/api/auth/register').send({
        username: 'seq_member_two',
        email: 'seq2@example.com',
        password: 'Password@123',
        full_name: 'Sequential Member Two',
        role: 'GOVT_PERSONNEL',
        penNumber: '411223',
      });
      expect(reg2.status).toBe(201);
      assertNoAdminReceiptLeak(reg2.body);

      const afterRes = await request(app)
        .get('/api/admin/members')
        .set('Cookie', adminCookie);
      expect(afterRes.status).toBe(200);
      const afterMap = new Map(
        (afterRes.body.data.members as Array<any>).map((m) => [m.username, m.admin_receipt_no])
      );
      expect(afterMap.get('seq_member_one')).toBe('000008');
      expect(afterMap.get('seq_member_two')).toBe('000009');

      // Search by locked 6-digit receipt no. works inside Admin directory
      const searchRes = await request(app)
        .get('/api/admin/members?search=000008')
        .set('Cookie', adminCookie);
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data.members).toHaveLength(1);
      expect(searchRes.body.data.members[0].username).toBe('seq_member_one');
      expect(searchRes.body.data.members[0].admin_receipt_no).toBe('000008');

      // Permanently locked: mutating admin_receipt_no on User must fail
      const userOneId = reg1.body.data.user.id;
      await expect(
        activeDb.user.update({
          where: { id: userOneId },
          data: { admin_receipt_no: '999999' } as any,
        })
      ).rejects.toThrow(/permanently locked|cannot be modified/i);

      const unchanged = await activeDb.user.findUnique({ where: { id: userOneId } });
      expect((unchanged as any).admin_receipt_no).toBe('000008');
    });

    it('never exposes admin_receipt_no on any public/member API and blocks non-admins from on-site renewal (HTTP 403)', async () => {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ identifier: 'arjun_menon', password: 'ArjunSports@2026!' });
      expect(loginRes.status).toBe(200);
      assertNoAdminReceiptLeak(loginRes.body);

      const memberCookie = Array.isArray(loginRes.headers['set-cookie'])
        ? loginRes.headers['set-cookie']
        : [loginRes.headers['set-cookie']];

      const [meRes, membershipsRes, bookingsRes, paymentsRes] = await Promise.all([
        request(app).get('/api/auth/me').set('Cookie', memberCookie),
        request(app).get('/api/memberships/my').set('Cookie', memberCookie),
        request(app).get('/api/bookings/my').set('Cookie', memberCookie),
        request(app).get('/api/payments/my').set('Cookie', memberCookie),
      ]);

      expect(meRes.status).toBe(200);
      expect(membershipsRes.status).toBe(200);
      expect(bookingsRes.status).toBe(200);
      expect(paymentsRes.status).toBe(200);

      assertNoAdminReceiptLeak(meRes.body);
      assertNoAdminReceiptLeak(membershipsRes.body);
      assertNoAdminReceiptLeak(bookingsRes.body);
      assertNoAdminReceiptLeak(paymentsRes.body);

      // Sync verification: member's own endpoints report RENEWAL_NEEDED without admin_receipt_no
      expect(meRes.body.data.membership_summary).toMatchObject({
        pass_code: 'KCP-MEM-000003',
        renewal_status: 'RENEWAL_NEEDED',
        days_remaining: 0,
      });
      expect(membershipsRes.body.data.memberships[0]).toMatchObject({
        pass_code: 'KCP-MEM-000003',
        renewal_status: 'RENEWAL_NEEDED',
        days_remaining: 0,
      });

      const arjunMembershipId = membershipsRes.body.data.memberships[0].id;
      const arjunUserId = meRes.body.data.user.id;

      // Non-admin PUBLIC member attempting on-site renewal must receive HTTP 403
      const forbiddenMembershipRenew = await request(app)
        .post(`/api/admin/memberships/${arjunMembershipId}/renew`)
        .set('Cookie', memberCookie)
        .send({ payment_method: 'CASH' });
      expect(forbiddenMembershipRenew.status).toBe(403);

      const forbiddenUserRenew = await request(app)
        .post(`/api/admin/users/${arjunUserId}/renew-membership`)
        .set('Cookie', memberCookie)
        .send({ payment_method: 'UPI_ONSITE' });
      expect(forbiddenUserRenew.status).toBe(403);

      // GOVT_PERSONNEL attempting on-site renewal must also receive HTTP 403
      const govtCookie = await loginAs('si_anand', 'AnandPolice@2026!');
      const forbiddenGovtRenew = await request(app)
        .post(`/api/admin/memberships/${arjunMembershipId}/renew`)
        .set('Cookie', govtCookie)
        .send({ payment_method: 'UPI_ONSITE' });
      expect(forbiddenGovtRenew.status).toBe(403);
    });
  });

  describe('3. Admin On-Site Subscription Renewal (Department UPI / Cash)', () => {
    it('renews an expired Synthetic Track member in place via Department UPI without duplicates, updates revenue/audit, and syncs Member Portal', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const arjunCookie = await loginAs('arjun_menon', 'ArjunSports@2026!');

      const [beforeMembersRes, beforeMemberships, beforeUsers, beforeOverview] =
        await Promise.all([
          request(app).get('/api/admin/members').set('Cookie', adminCookie),
          activeDb.membership.findMany({}),
          activeDb.user.findMany({}),
          request(app).get('/api/admin/dashboard-overview').set('Cookie', adminCookie),
        ]);
      const beforeMembershipsCount = beforeMemberships.length;
      const beforeUsersCount = beforeUsers.length;

      expect(beforeMembersRes.status).toBe(200);
      expect(beforeMembersRes.body.data.summary.renewal_needed_count).toBeGreaterThanOrEqual(2);
      expect(beforeMembersRes.body.data.summary.expiring_soon_count).toBeGreaterThanOrEqual(1);

      const arjunRow = (beforeMembersRes.body.data.members as Array<any>).find(
        (m) => m.username === 'arjun_menon'
      );
      expect(arjunRow).toBeDefined();
      expect(arjunRow.admin_receipt_no).toBe('000003');
      expect(arjunRow.renewal_status).toBe('RENEWAL_NEEDED');
      expect(arjunRow.membership_pass_code).toBe('KCP-MEM-000003');

      const oldValidUntil = arjunRow.valid_until;
      const beforeMonthlyRevenue = Number(beforeOverview.body.data.kpis.monthly_revenue);

      // Renew on-site via Department UPI QR
      const renewRes = await request(app)
        .post(`/api/admin/memberships/${arjunRow.membership_id}/renew`)
        .set('Cookie', adminCookie)
        .send({
          payment_method: 'UPI_ONSITE',
          reference_no: 'UTR202612090001',
          notes: 'Scanned Kannur Police Sports Dept UPI QR at morning counter',
        });

      expect(renewRes.status).toBe(200);
      expect(renewRes.body.success).toBe(true);

      const expectedNewValidUntil = formatDateOnly(
        addCalendarMonthsUtc(parseDateOnly(getTodayIstDateStr()), 6)
      );

      // Verify existing membership updated in place + locked receipt preserved + official fee (₹2,000 + 18% GST = ₹2,360)
      expect(renewRes.body.data.membership.id).toBe(arjunRow.membership_id);
      expect(renewRes.body.data.membership.pass_code).toBe('KCP-MEM-000003');
      expect(renewRes.body.data.membership.status).toBe('ACTIVE');
      expect(renewRes.body.data.membership.renewal_status).toBe('ACTIVE');
      expect(renewRes.body.data.membership.valid_until).toBe(expectedNewValidUntil);
      expect(renewRes.body.data.membership.admin_receipt_no).toBe('000003');

      expect(renewRes.body.data.renewal).toMatchObject({
        admin_receipt_no: '000003',
        membership_id: arjunRow.membership_id,
        payment_method: 'UPI_ONSITE',
        payment_method_label: 'Department UPI (On-Site QR)',
        reference_no: 'UTR202612090001',
        old_valid_until: oldValidUntil,
        new_valid_until: expectedNewValidUntil,
        renewal_status: 'ACTIVE',
      });
      expect(renewRes.body.data.renewal.pricing_breakdown).toMatchObject({
        base_fee: '2000.00',
        taxable_subtotal: '2000.00',
        gst_rate: 18,
        gst_amount: '360.00',
        final_total_paid: '2360.00',
      });
      expect(renewRes.body.data.payment.admission_fee).toBe('0.00');

      // Zero duplicate users or memberships created
      expect((await activeDb.membership.findMany({})).length).toBe(beforeMembershipsCount);
      expect((await activeDb.user.findMany({})).length).toBe(beforeUsersCount);

      // Admin Dashboard & Payments ledger reflect the ₹2,360.00 collection referencing locked receipt #000003
      const [afterOverview, adminPaymentsRes, auditLogsRes] = await Promise.all([
        request(app).get('/api/admin/dashboard-overview').set('Cookie', adminCookie),
        request(app).get('/api/admin/payments?search=000003').set('Cookie', adminCookie),
        request(app)
          .get('/api/admin/audit-logs?action_category=ADMIN_MEMBERSHIP_RENEWED')
          .set('Cookie', adminCookie),
      ]);

      const afterMonthlyRevenue = Number(afterOverview.body.data.kpis.monthly_revenue);
      expect(Number((afterMonthlyRevenue - beforeMonthlyRevenue).toFixed(2))).toBe(2360);

      expect(adminPaymentsRes.status).toBe(200);
      const renewalPayment = (adminPaymentsRes.body.data.payments as Array<any>).find(
        (p) => p.id === renewRes.body.data.payment.id
      );
      expect(renewalPayment).toBeDefined();
      expect(renewalPayment.member_admin_receipt_no).toBe('000003');
      expect(renewalPayment.payment_channel).toBe('UPI_ONSITE');
      expect(renewalPayment.external_reference_no).toBe('UTR202612090001');
      expect(renewalPayment.total_amount).toBe('2360.00');

      // Immutable ADMIN_MEMBERSHIP_RENEWED audit log recorded with full metadata
      expect(auditLogsRes.status).toBe(200);
      const auditEntry = (auditLogsRes.body.data.audit_logs as Array<any>).find(
        (l) => l.details?.membership_id === arjunRow.membership_id
      );
      expect(auditEntry).toBeDefined();
      expect(auditEntry.action_category).toBe('ADMIN_MEMBERSHIP_RENEWED');
      expect(auditEntry.details).toMatchObject({
        admin_receipt_no: '000003',
        member_id: arjunRow.id,
        payment_method: 'UPI_ONSITE',
        amount: '2360.00',
        old_valid_until: oldValidUntil,
        new_valid_until: expectedNewValidUntil,
      });

      // Member's own APIs immediately show ACTIVE + new valid_until, with zero admin_receipt_no leaked
      const [memberMeAfter, memberPassAfter] = await Promise.all([
        request(app).get('/api/auth/me').set('Cookie', arjunCookie),
        request(app).get('/api/memberships/my').set('Cookie', arjunCookie),
      ]);
      assertNoAdminReceiptLeak(memberMeAfter.body);
      assertNoAdminReceiptLeak(memberPassAfter.body);
      expect(memberMeAfter.body.data.membership_summary).toMatchObject({
        status: 'ACTIVE',
        renewal_status: 'ACTIVE',
        valid_until: expectedNewValidUntil,
      });
      expect(memberPassAfter.body.data.memberships[0]).toMatchObject({
        id: arjunRow.membership_id,
        status: 'ACTIVE',
        renewal_status: 'ACTIVE',
        valid_until: expectedNewValidUntil,
      });
    });

    it('extends an EXPIRING_SOON pass from its existing valid_until (preserving remaining days) on early Cash renewal', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const kavyaCookie = await loginAs('kavya_nair', 'KavyaSports@2026!');

      const membersRes = await request(app)
        .get('/api/admin/members?renewal_status=EXPIRING_SOON')
        .set('Cookie', adminCookie);
      expect(membersRes.status).toBe(200);
      const kavyaRow = (membersRes.body.data.members as Array<any>).find(
        (m) => m.username === 'kavya_nair'
      );
      expect(kavyaRow).toBeDefined();
      expect(kavyaRow.admin_receipt_no).toBe('000006');
      expect(kavyaRow.renewal_status).toBe('EXPIRING_SOON');
      expect(kavyaRow.days_remaining).toBe(3);

      const existingValidUntil = kavyaRow.valid_until as string;
      const expectedExtendedValidUntil = formatDateOnly(
        addCalendarMonthsUtc(parseDateOnly(existingValidUntil), 6)
      );

      // Member view before renewal matches EXPIRING_SOON (3 days left)
      const kavyaBefore = await request(app).get('/api/memberships/my').set('Cookie', kavyaCookie);
      expect(kavyaBefore.body.data.memberships[0]).toMatchObject({
        renewal_status: 'EXPIRING_SOON',
        days_remaining: 3,
      });
      assertNoAdminReceiptLeak(kavyaBefore.body);

      // Admin renews early via Counter Cash
      const renewRes = await request(app)
        .post(`/api/admin/memberships/${kavyaRow.membership_id}/renew`)
        .set('Cookie', adminCookie)
        .send({
          payment_method: 'CASH',
          reference_no: 'CASH-COUNTER-06',
          notes: 'Early renewal paid in cash at desk',
        });

      expect(renewRes.status).toBe(200);
      expect(renewRes.body.data.renewal.admin_receipt_no).toBe('000006');
      expect(renewRes.body.data.renewal.old_valid_until).toBe(existingValidUntil);
      // Preserves remaining 3 days by extending from existing valid_until
      expect(renewRes.body.data.renewal.new_valid_until).toBe(expectedExtendedValidUntil);
      expect(renewRes.body.data.renewal.renewal_status).toBe('ACTIVE');
      expect(renewRes.body.data.renewal.days_remaining).toBeGreaterThan(180);

      // Member portal clears EXPIRING_SOON alert immediately
      const kavyaAfter = await request(app).get('/api/memberships/my').set('Cookie', kavyaCookie);
      expect(kavyaAfter.body.data.memberships[0]).toMatchObject({
        status: 'ACTIVE',
        renewal_status: 'ACTIVE',
        valid_until: expectedExtendedValidUntil,
      });
      assertNoAdminReceiptLeak(kavyaAfter.body);
    });

    it('renews an expired Monthly Indoor Badminton Batch via user endpoint with +1 month and strictly ZERO duplicate admission fee', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

      const membersRes = await request(app)
        .get('/api/admin/members')
        .set('Cookie', adminCookie);
      const deepakRow = (membersRes.body.data.members as Array<any>).find(
        (m) => m.username === 'deepak_raj'
      );
      expect(deepakRow).toBeDefined();
      expect(deepakRow.admin_receipt_no).toBe('000005');
      expect(deepakRow.renewal_status).toBe('RENEWAL_NEEDED');
      expect(deepakRow.membership_facility_code).toBe('BADMINTON_COURT');

      const expectedNewValidUntil = formatDateOnly(
        addCalendarMonthsUtc(parseDateOnly(getTodayIstDateStr()), 1)
      );

      const renewRes = await request(app)
        .post(`/api/admin/users/${deepakRow.id}/renew-membership`)
        .set('Cookie', adminCookie)
        .send({
          payment_method: 'CASH',
          notes: 'Badminton monthly batch renewal at desk',
        });

      expect(renewRes.status).toBe(200);
      expect(renewRes.body.data.renewal).toMatchObject({
        admin_receipt_no: '000005',
        membership_id: deepakRow.membership_id,
        duration_months: 1,
        payment_method: 'CASH',
        new_valid_until: expectedNewValidUntil,
        renewal_status: 'ACTIVE',
      });
      // ₹1,000.00 incl. 18% GST -> taxable ₹847.46 + GST ₹152.54, admission_fee strictly ₹0.00
      expect(renewRes.body.data.renewal.pricing_breakdown).toMatchObject({
        base_fee: '1000.00',
        taxable_subtotal: '847.46',
        gst_rate: 18,
        gst_amount: '152.54',
        final_total_paid: '1000.00',
      });
      expect(renewRes.body.data.payment.admission_fee).toBe('0.00');
    });

    it('calculates official Govt Track renewal (₹1,500 + 18% GST = ₹1,770) and Police Waiver renewal (₹0.00) accurately', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const trackFacility = await activeDb.facility.findUnique({
        where: { code: 'SYNTHETIC_TRACK' },
      });
      expect(trackFacility).toBeTruthy();

      // 1) Other Govt Personnel renewing 6-month Track pass
      const govtReg = await request(app).post('/api/auth/register').send({
        username: 'govt_renew_test',
        email: 'govt.renew@kerala.gov.in',
        password: 'Password@123',
        full_name: 'Govt Renewal Officer',
        role: 'GOVT_PERSONNEL',
        penNumber: '422334',
      });
      expect(govtReg.status).toBe(201);
      const govtUserId = govtReg.body.data.user.id;

      const govtExpiredMembership = await activeDb.membership.create({
        data: {
          pass_code: 'KCP-GOV-2026-8801',
          user_id: govtUserId,
          facility_id: trackFacility!.id,
          duration_months: 6,
          session_window: 'MORNING',
          start_date: parseDateOnly('2026-05-01'),
          end_date: parseDateOnly('2026-11-01'),
          status: 'EXPIRED',
          is_police_waiver: false,
        } as any,
      });

      const govtRenewRes = await request(app)
        .post(`/api/admin/memberships/${govtExpiredMembership.id}/renew`)
        .set('Cookie', adminCookie)
        .send({ payment_method: 'UPI_ONSITE', reference_no: 'UTR-GOVT-1770' });

      expect(govtRenewRes.status).toBe(200);
      expect(govtRenewRes.body.data.renewal.admin_receipt_no).toBe('000008');
      expect(govtRenewRes.body.data.renewal.pricing_breakdown).toMatchObject({
        base_fee: '2000.00',
        concession_discount: '500.00',
        taxable_subtotal: '1500.00',
        gst_rate: 18,
        gst_amount: '270.00',
        final_total_paid: '1770.00',
      });

      // 2) Serving / Retired Police Waiver renewal -> ₹0.00
      const policeReg = await request(app).post('/api/auth/register').send({
        username: 'police_waiver_renew',
        email: 'police.waiver@keralapolice.gov.in',
        password: 'Password@123',
        full_name: 'ASI Suresh Kumar',
        role: 'GOVT_PERSONNEL',
        penNumber: '433445',
      });
      expect(policeReg.status).toBe(201);
      const policeUserId = policeReg.body.data.user.id;

      const policeExpiredMembership = await activeDb.membership.create({
        data: {
          pass_code: 'KCP-GOV-2026-8802',
          user_id: policeUserId,
          facility_id: trackFacility!.id,
          duration_months: 6,
          session_window: 'EVENING',
          start_date: parseDateOnly('2026-05-01'),
          end_date: parseDateOnly('2026-11-01'),
          status: 'EXPIRED',
          is_police_waiver: true,
        } as any,
      });

      const policeRenewRes = await request(app)
        .post(`/api/admin/memberships/${policeExpiredMembership.id}/renew`)
        .set('Cookie', adminCookie)
        .send({ payment_method: 'CASH', notes: 'Serving police waiver verified at desk' });

      expect(policeRenewRes.status).toBe(200);
      expect(policeRenewRes.body.data.renewal.admin_receipt_no).toBe('000009');
      expect(policeRenewRes.body.data.renewal.pricing_breakdown).toMatchObject({
        taxable_subtotal: '0.00',
        gst_amount: '0.00',
        final_total_paid: '0.00',
      });
    });
  });

  describe('4. Member Self-Service Online Renewal (POST /api/memberships/:membershipId/renew)', () => {
    it('renews an EXPIRING_SOON pass online from existing valid_until (preserving remaining days), syncs Admin Revenue via internal locked receipt, and never leaks admin_receipt_no', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const kavyaCookie = await loginAs('kavya_nair', 'KavyaSports@2026!');

      const [beforeMemberships, beforeUsers, beforeOverview, kavyaMyBefore] = await Promise.all([
        activeDb.membership.findMany({}),
        activeDb.user.findMany({}),
        request(app).get('/api/admin/dashboard-overview').set('Cookie', adminCookie),
        request(app).get('/api/memberships/my').set('Cookie', kavyaCookie),
      ]);

      expect(kavyaMyBefore.status).toBe(200);
      assertNoAdminReceiptLeak(kavyaMyBefore.body);
      const kavyaPass = kavyaMyBefore.body.data.memberships[0];
      expect(kavyaPass.pass_code).toBe('KCP-MEM-000004');
      expect(kavyaPass.renewal_status).toBe('EXPIRING_SOON');
      expect(kavyaPass.days_remaining).toBe(3);
      expect(kavyaPass.renewal_fee_preview).toBeDefined();

      const existingValidUntil = kavyaPass.valid_until as string;
      const expectedExtendedValidUntil = formatDateOnly(
        addCalendarMonthsUtc(parseDateOnly(existingValidUntil), 6)
      );
      const beforeMonthlyRevenue = Number(beforeOverview.body.data.kpis.monthly_revenue);

      // Member self-service online renewal
      const renewRes = await request(app)
        .post(`/api/memberships/${kavyaPass.id}/renew`)
        .set('Cookie', kavyaCookie)
        .send({});

      expect(renewRes.status).toBe(200);
      expect(renewRes.body.success).toBe(true);
      // Strict Admin-Only Receipt Boundary: NEVER exposed in member renewal response
      assertNoAdminReceiptLeak(renewRes.body);

      // Same membership row updated in place with preserved remaining days
      expect(renewRes.body.data.membership).toMatchObject({
        id: kavyaPass.id,
        pass_code: 'KCP-MEM-000004',
        status: 'ACTIVE',
        renewal_status: 'ACTIVE',
        valid_until: expectedExtendedValidUntil,
      });
      expect(renewRes.body.data.membership.days_remaining).toBeGreaterThan(180);
      expect(renewRes.body.data.payment).toMatchObject({
        payment_mode: 'ONLINE_GATEWAY',
        payment_channel: 'ONLINE',
        status: 'SETTLED',
        admission_fee: '0.00',
        total_amount: '2360.00',
      });
      expect(renewRes.body.data.receipt).toMatchObject({
        booking_or_pass_code: 'KCP-MEM-000004',
        payment_mode: 'ONLINE_GATEWAY',
        end_date: expectedExtendedValidUntil,
      });
      expect(renewRes.body.data.renewal).toMatchObject({
        membership_id: kavyaPass.id,
        payment_method: 'ONLINE',
        old_valid_until: existingValidUntil,
        new_valid_until: expectedExtendedValidUntil,
        renewal_status: 'ACTIVE',
      });

      // Zero duplicate users or memberships created
      expect((await activeDb.membership.findMany({})).length).toBe(beforeMemberships.length);
      expect((await activeDb.user.findMany({})).length).toBe(beforeUsers.length);

      // Admin Revenue & Payments ledger track the online renewal linked internally to locked receipt #000006
      const [afterOverview, adminPaymentsRes, adminMembersRes, kavyaMyAfter, kavyaMeAfter] =
        await Promise.all([
          request(app).get('/api/admin/dashboard-overview').set('Cookie', adminCookie),
          request(app).get('/api/admin/payments?search=000006').set('Cookie', adminCookie),
          request(app).get('/api/admin/members?search=kavya_nair').set('Cookie', adminCookie),
          request(app).get('/api/memberships/my').set('Cookie', kavyaCookie),
          request(app).get('/api/auth/me').set('Cookie', kavyaCookie),
        ]);

      const afterMonthlyRevenue = Number(afterOverview.body.data.kpis.monthly_revenue);
      expect(Number((afterMonthlyRevenue - beforeMonthlyRevenue).toFixed(2))).toBe(2360);

      const ledgerPayment = (adminPaymentsRes.body.data.payments as Array<any>).find(
        (p) => p.id === renewRes.body.data.payment.id
      );
      expect(ledgerPayment).toBeDefined();
      expect(ledgerPayment.member_admin_receipt_no).toBe('000006');
      expect(ledgerPayment.payment_mode).toBe('ONLINE_GATEWAY');
      expect(ledgerPayment.payment_channel).toBe('ONLINE');
      expect(ledgerPayment.total_amount).toBe('2360.00');

      // Locked admin_receipt_no untouched on User
      expect(adminMembersRes.body.data.members[0].admin_receipt_no).toBe('000006');
      expect(adminMembersRes.body.data.members[0].renewal_status).toBe('ACTIVE');

      // Member APIs reflect ACTIVE + new valid_until cleanly without leaking admin_receipt_no
      assertNoAdminReceiptLeak(kavyaMyAfter.body);
      assertNoAdminReceiptLeak(kavyaMeAfter.body);
      expect(kavyaMyAfter.body.data.memberships[0]).toMatchObject({
        id: kavyaPass.id,
        status: 'ACTIVE',
        renewal_status: 'ACTIVE',
        valid_until: expectedExtendedValidUntil,
      });
      expect(kavyaMeAfter.body.data.membership_summary).toMatchObject({
        status: 'ACTIVE',
        renewal_status: 'ACTIVE',
        valid_until: expectedExtendedValidUntil,
      });
    });

    it('renews RENEWAL_NEEDED expired passes online (Synthetic Track & Badminton Monthly Batch) forward from today IST with ₹0.00 duplicate admission fee and locked admin_receipt_no', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const arjunCookie = await loginAs('arjun_menon', 'ArjunSports@2026!');
      const deepakCookie = await loginAs('deepak_raj', 'DeepakSports@2026!');

      const todayIst = getTodayIstDateStr();
      const expectedTrackEnd = formatDateOnly(addCalendarMonthsUtc(parseDateOnly(todayIst), 6));
      const expectedBadmintonEnd = formatDateOnly(addCalendarMonthsUtc(parseDateOnly(todayIst), 1));

      // 1) Arjun Menon — expired 6-month Synthetic Track pass (#000003)
      const arjunMyBefore = await request(app).get('/api/memberships/my').set('Cookie', arjunCookie);
      const arjunPass = arjunMyBefore.body.data.memberships[0];
      expect(arjunPass.renewal_status).toBe('RENEWAL_NEEDED');

      const arjunRenewRes = await request(app)
        .post(`/api/memberships/${arjunPass.id}/renew`)
        .set('Cookie', arjunCookie)
        .send({});

      expect(arjunRenewRes.status).toBe(200);
      assertNoAdminReceiptLeak(arjunRenewRes.body);
      expect(arjunRenewRes.body.data.membership).toMatchObject({
        id: arjunPass.id,
        status: 'ACTIVE',
        renewal_status: 'ACTIVE',
        valid_until: expectedTrackEnd,
      });
      expect(arjunRenewRes.body.data.renewal.pricing_breakdown).toMatchObject({
        base_fee: '2000.00',
        taxable_subtotal: '2000.00',
        gst_rate: 18,
        gst_amount: '360.00',
        final_total_paid: '2360.00',
      });
      expect(arjunRenewRes.body.data.payment.admission_fee).toBe('0.00');

      // 2) Deepak Rajendran — expired Monthly Indoor Badminton Batch (#000005)
      const deepakMyBefore = await request(app).get('/api/memberships/my').set('Cookie', deepakCookie);
      const deepakPass = deepakMyBefore.body.data.memberships[0];
      expect(deepakPass.renewal_status).toBe('RENEWAL_NEEDED');
      expect(deepakPass.facility.code).toBe('BADMINTON_COURT');

      const deepakRenewRes = await request(app)
        .post(`/api/memberships/${deepakPass.id}/renew`)
        .set('Cookie', deepakCookie)
        .send({});

      expect(deepakRenewRes.status).toBe(200);
      assertNoAdminReceiptLeak(deepakRenewRes.body);
      expect(deepakRenewRes.body.data.membership).toMatchObject({
        id: deepakPass.id,
        status: 'ACTIVE',
        renewal_status: 'ACTIVE',
        duration_months: 1,
        valid_until: expectedBadmintonEnd,
      });
      // ₹1,000.00 incl. 18% GST with strictly ₹0.00 duplicate admission fee
      expect(deepakRenewRes.body.data.renewal.pricing_breakdown).toMatchObject({
        base_fee: '1000.00',
        taxable_subtotal: '847.46',
        gst_rate: 18,
        gst_amount: '152.54',
        final_total_paid: '1000.00',
      });
      expect(deepakRenewRes.body.data.payment.admission_fee).toBe('0.00');

      // Verify Admin ledger & locked receipt numbers remain intact and linked
      const adminMembersAfter = await request(app)
        .get('/api/admin/members')
        .set('Cookie', adminCookie);
      const memberMap = new Map(
        (adminMembersAfter.body.data.members as Array<any>).map((m) => [m.username, m])
      );
      expect(memberMap.get('arjun_menon').admin_receipt_no).toBe('000003');
      expect(memberMap.get('arjun_menon').renewal_status).toBe('ACTIVE');
      expect(memberMap.get('deepak_raj').admin_receipt_no).toBe('000005');
      expect(memberMap.get('deepak_raj').renewal_status).toBe('ACTIVE');
    });

    it('rejects another logged-in member attempting to renew someone else’s membership (HTTP 403) and returns 404 for unknown membership UUIDs', async () => {
      const kavyaCookie = await loginAs('kavya_nair', 'KavyaSports@2026!');
      const arjunCookie = await loginAs('arjun_menon', 'ArjunSports@2026!');

      const kavyaMy = await request(app).get('/api/memberships/my').set('Cookie', kavyaCookie);
      const kavyaMembershipId = kavyaMy.body.data.memberships[0].id;
      const kavyaOriginalValidUntil = kavyaMy.body.data.memberships[0].valid_until;

      // Arjun tries to renew Kavya's membership -> HTTP 403 FORBIDDEN_MEMBERSHIP_ACCESS
      const crossUserRes = await request(app)
        .post(`/api/memberships/${kavyaMembershipId}/renew`)
        .set('Cookie', arjunCookie)
        .send({});
      expect(crossUserRes.status).toBe(403);
      expect(crossUserRes.body.errorCode).toBe('FORBIDDEN_MEMBERSHIP_ACCESS');
      assertNoAdminReceiptLeak(crossUserRes.body);

      // Kavya's membership remains completely unchanged
      const kavyaAfter = await request(app).get('/api/memberships/my').set('Cookie', kavyaCookie);
      expect(kavyaAfter.body.data.memberships[0].valid_until).toBe(kavyaOriginalValidUntil);
      expect(kavyaAfter.body.data.memberships[0].renewal_status).toBe('EXPIRING_SOON');

      // Unknown valid UUID -> HTTP 404 MEMBERSHIP_NOT_FOUND
      const notFoundRes = await request(app)
        .post('/api/memberships/99999999-9999-4999-8999-999999999999/renew')
        .set('Cookie', kavyaCookie)
        .send({});
      expect(notFoundRes.status).toBe(404);
      expect(notFoundRes.body.errorCode).toBe('MEMBERSHIP_NOT_FOUND');
    });

    it('supports early 1-month (MONTHLY_PASS) & 6-month (SIX_MONTH_PASS) active track renewals and returns sanitized receipt history via GET /api/payments/my without admin_receipt_no', async () => {
      const priyaCookie = await loginAs('priya_mohan', 'PriyaSports@2026!');

      const beforeMemRes = await request(app).get('/api/memberships/my').set('Cookie', priyaCookie);
      expect(beforeMemRes.status).toBe(200);
      assertNoAdminReceiptLeak(beforeMemRes.body);

      const priyaPass = beforeMemRes.body.data.memberships[0];
      expect(priyaPass.status).toBe('ACTIVE');
      expect(priyaPass.pass_code).toBe('KCP-MEM-000001');
      const initialValidUntil = priyaPass.valid_until as string;

      // 1) Active member extends early by 1 month (MONTHLY_PASS: ₹333.33 + 18% GST = ₹393.33)
      const oneMonthRenew = await request(app)
        .post(`/api/memberships/${priyaPass.id}/renew`)
        .set('Cookie', priyaCookie)
        .send({ duration_months: 1 });

      expect(oneMonthRenew.status).toBe(200);
      assertNoAdminReceiptLeak(oneMonthRenew.body);

      const expectedAfter1Mo = formatDateOnly(
        addCalendarMonthsUtc(parseDateOnly(initialValidUntil), 1)
      );
      expect(oneMonthRenew.body.data.membership).toMatchObject({
        id: priyaPass.id,
        pass_code: 'KCP-MEM-000001',
        status: 'ACTIVE',
        valid_until: expectedAfter1Mo,
      });
      expect(oneMonthRenew.body.data.renewal.pricing_breakdown).toMatchObject({
        base_fee: '333.33',
        taxable_subtotal: '333.33',
        gst_rate: 18,
        gst_amount: '60.00',
        final_total_paid: '393.33',
      });
      const monthlyReceiptNo = oneMonthRenew.body.data.payment.receipt_no as string;
      expect(monthlyReceiptNo).toMatch(/^KCP-\d{4}-\d{6,}$/);

      // 2) Active member then extends early by 6 months (SIX_MONTH_PASS: ₹2,000 + 18% GST = ₹2,360.00)
      const sixMonthRenew = await request(app)
        .post(`/api/memberships/${priyaPass.id}/renew`)
        .set('Cookie', priyaCookie)
        .send({ duration_months: 6 });

      expect(sixMonthRenew.status).toBe(200);
      assertNoAdminReceiptLeak(sixMonthRenew.body);

      const expectedAfter6Mo = formatDateOnly(
        addCalendarMonthsUtc(parseDateOnly(expectedAfter1Mo), 6)
      );
      expect(sixMonthRenew.body.data.membership).toMatchObject({
        id: priyaPass.id,
        pass_code: 'KCP-MEM-000001',
        status: 'ACTIVE',
        valid_until: expectedAfter6Mo,
      });
      expect(sixMonthRenew.body.data.renewal.pricing_breakdown).toMatchObject({
        base_fee: '2000.00',
        taxable_subtotal: '2000.00',
        gst_rate: 18,
        gst_amount: '360.00',
        final_total_paid: '2360.00',
      });
      const sixMonthReceiptNo = sixMonthRenew.body.data.payment.receipt_no as string;
      expect(sixMonthReceiptNo).not.toBe(monthlyReceiptNo);

      // 3) GET /api/payments/my returns real settled membership receipts with distinct plan labels & zero admin_receipt_no
      const paymentsRes = await request(app).get('/api/payments/my').set('Cookie', priyaCookie);
      expect(paymentsRes.status).toBe(200);
      assertNoAdminReceiptLeak(paymentsRes.body);

      const membershipReceipts = (paymentsRes.body.data.payments as Array<any>).filter(
        (p) => p.reference_type === 'MEMBERSHIP' && p.status === 'SETTLED'
      );
      expect(membershipReceipts.length).toBeGreaterThanOrEqual(3);

      const oneMoRow = membershipReceipts.find((p) => p.receipt_no === monthlyReceiptNo);
      const sixMoRow = membershipReceipts.find((p) => p.receipt_no === sixMonthReceiptNo);
      expect(oneMoRow).toMatchObject({
        receipt_no: monthlyReceiptNo,
        pass_or_booking_code: 'KCP-MEM-000001',
        payment_mode: 'ONLINE_GATEWAY',
        plan_label: '1-Month Synthetic Track Pass',
        total_amount: '393.33',
      });
      expect(sixMoRow).toMatchObject({
        receipt_no: sixMonthReceiptNo,
        pass_or_booking_code: 'KCP-MEM-000001',
        payment_mode: 'ONLINE_GATEWAY',
        plan_label: '6-Month Synthetic Track Pass',
        total_amount: '2360.00',
      });
    });
  });
});
