import {
  BookingActivityMode,
  CourtPartition,
  FacilityCode,
  GovtVerificationStatus,
  MembershipStatus,
  PaymentMode,
  PaymentReferenceType,
  PaymentStatus,
  SlotBookingStatus,
  UserRole,
} from '@prisma/client';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryPrisma } from '../src/config/inMemoryDb';
import { getTodayIstDateStr, parseDateOnly, parseTimeToDate } from '../src/utils/time';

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

function getNonFridayFutureDateStr(daysFromNow: number): string {
  const dt = new Date(`${getTodayIstDateStr()}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + daysFromNow);
  if (dt.getUTCDay() === 5) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return dt.toISOString().slice(0, 10);
}

describe('Admin Portal Batch 1 Backend Fixes & Coverage', () => {
  beforeEach(() => {
    delete process.env.ENABLE_BOOKING_REFUNDS;
    activeDb = createInMemoryPrisma();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.ENABLE_BOOKING_REFUNDS;
  });

  describe('1. GET /api/admin/bookings (Email search, GST snapshot, hold_expired_count & refund sanitization)', () => {
    it('supports member_email search, distinguishes total_paid vs total_amount, separates hold_expired_count, and nulls refund fields when disabled', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

      const turfFac = await activeDb.facility.findUnique({
        where: { code: FacilityCode.POLICE_TURF },
      });
      const priya = await activeDb.user.findUnique({ where: { username: 'priya_mohan' } });
      expect(turfFac).toBeTruthy();
      expect(priya).toBeTruthy();

      const futureDate = parseDateOnly(getFutureDateStr(4));
      const pastHoldExpiry = new Date(Date.now() - 5 * 60000);

      // Expired hold booking -> releaseExpiredBookingHolds sets status CANCELLED leaving holdExpiresAt set
      await activeDb.slotBooking.create({
        data: {
          booking_code: 'KCP-2627-900101',
          user_id: priya!.id,
          facility_id: turfFac!.id,
          booking_date: futureDate,
          start_time: parseTimeToDate('13:00'),
          end_time: parseTimeToDate('14:00'),
          court_partition: CourtPartition.FULL,
          base_fee: '1000.00',
          concession_discount: '0.00',
          taxable_subtotal: '1000.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          gst_amount: '180.00',
          total_amount: '1180.00',
          total_paid: null,
          status: SlotBookingStatus.PENDING_PAYMENT,
          holdExpiresAt: pastHoldExpiry,
        } as any,
      });

      // Manual cancellation -> CANCELLED with holdExpiresAt: null
      await activeDb.slotBooking.create({
        data: {
          booking_code: 'KCP-2627-900102',
          user_id: priya!.id,
          facility_id: turfFac!.id,
          booking_date: futureDate,
          start_time: parseTimeToDate('14:00'),
          end_time: parseTimeToDate('15:00'),
          court_partition: CourtPartition.FULL,
          base_fee: '1000.00',
          concession_discount: '0.00',
          taxable_subtotal: '1000.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          gst_amount: '180.00',
          total_amount: '1180.00',
          total_paid: null,
          status: SlotBookingStatus.CANCELLED,
          holdExpiresAt: null,
        } as any,
      });

      // Simulate legacy refund metadata on Priya's confirmed booking payment
      const allPayments = await activeDb.payment.findMany();
      const priyaTurfPay = allPayments.find(
        (p: any) => p.reference_type === PaymentReferenceType.SLOT_BOOKING && p.status === PaymentStatus.SETTLED
      );
      expect(priyaTurfPay).toBeTruthy();
      await activeDb.payment.update({
        where: { id: priyaTurfPay!.id },
        data: {
          gatewayRefundId: 'rfnd_secret_9988',
          refundStatus: 'PROCESSED',
          refundedAmount: '944.00',
          refundedAt: new Date(),
        } as any,
      });

      // Search by Priya's email -> finds all her bookings with full GST snapshot & sanitized refund fields
      const res = await request(app)
        .get(`/api/admin/bookings?search=${encodeURIComponent(priya!.email!)}`)
        .set('Cookie', adminCookie);

      expect(res.status).toBe(200);
      const { summary, bookings } = res.body.data;
      expect(summary.hold_expired_count).toBeGreaterThanOrEqual(1);
      expect(summary.cancelled_count).toBeGreaterThanOrEqual(1);

      const expiredItem = bookings.find((b: any) => b.booking_code === 'KCP-2627-900101');
      const manualCancelItem = bookings.find((b: any) => b.booking_code === 'KCP-2627-900102');
      const confirmedItem = bookings.find(
        (b: any) => b.id === priyaTurfPay!.reference_id
      );

      expect(expiredItem).toBeTruthy();
      expect(expiredItem.status).toBe(SlotBookingStatus.CANCELLED);
      expect(expiredItem.is_hold_expired).toBe(true);
      expect(expiredItem.total_paid).toBeNull();
      expect(expiredItem.total_amount).toBe('1180.00');
      expect(expiredItem.member_email).toBe(priya!.email);
      expect(expiredItem.pricing_breakdown).toMatchObject({
        base_fee: '1000.00',
        gst_amount: '180.00',
        final_total_paid: '1180.00',
      });

      expect(manualCancelItem).toBeTruthy();
      expect(manualCancelItem.is_hold_expired).toBe(false);

      expect(confirmedItem).toBeTruthy();
      expect(confirmedItem.total_paid).toBe('944.00');
      expect(confirmedItem.gateway_refund_id).toBeNull();
      expect(confirmedItem.refund_status).toBeNull();
      expect(confirmedItem.refunded_amount).toBeNull();
      expect(confirmedItem.refunded_at).toBeNull();

      // Admin Payments also strips refund fields & blocks searching by gatewayRefundId when disabled
      const paymentsRes = await request(app)
        .get('/api/admin/payments')
        .set('Cookie', adminCookie);
      expect(paymentsRes.status).toBe(200);
      const targetPay = paymentsRes.body.data.payments.find(
        (p: any) => p.id === priyaTurfPay!.id
      );
      expect(targetPay.gatewayRefundId).toBeNull();
      expect(targetPay.refundStatus).toBeNull();
      expect(targetPay.refundedAmount).toBeNull();
      expect(targetPay.refundedAt).toBeNull();

      const refundSearchRes = await request(app)
        .get('/api/admin/payments?search=rfnd_secret_9988')
        .set('Cookie', adminCookie);
      expect(refundSearchRes.status).toBe(200);
      expect(refundSearchRes.body.data.payments).toHaveLength(0);
    });
  });

  describe('2. Dashboard IST Month Boundary, Zero Fallback, Exclusions & KPIs', () => {
    it('uses IST month boundaries at 01:30 AM IST on the 1st of month, returns 0.00 with no all-time fallback, excludes expired holds & TRACK_CHECKIN, and counts active_track_passes', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // 2026-04-30T20:00:00.000Z == 2026-05-01 01:30:00 IST (still April 30 in UTC, already May 1 in IST)
      vi.setSystemTime(new Date('2026-04-30T20:00:00.000Z'));
      activeDb = createInMemoryPrisma();

      // Rewind all seeded payments to April 30 15:30 IST (2026-04-30T10:00:00.000Z — same UTC day!)
      const seededPayments = await activeDb.payment.findMany();
      let seededSettledSum = 0;
      for (const p of seededPayments) {
        if (p.status === PaymentStatus.SETTLED) {
          seededSettledSum += Number(p.total_amount);
        }
        await activeDb.payment.update({
          where: { id: p.id },
          data: { created_at: new Date('2026-04-30T10:00:00.000Z') },
        });
      }

      const priya = await activeDb.user.findUnique({ where: { username: 'priya_mohan' } });
      const footballFac = await activeDb.facility.findUnique({
        where: { code: FacilityCode.FOOTBALL_GROUND },
      });
      expect(priya).toBeTruthy();
      expect(footballFac).toBeTruthy();

      const todayIst = parseDateOnly('2026-05-01');

      // Add a TRACK_CHECKIN booking today + an expired hold today on FOOTBALL_GROUND
      await activeDb.slotBooking.create({
        data: {
          booking_code: 'KCP-TRK-2627-001',
          user_id: priya!.id,
          facility_id: footballFac!.id,
          booking_date: todayIst,
          start_time: parseTimeToDate('06:00'),
          end_time: parseTimeToDate('09:00'),
          court_partition: CourtPartition.FULL,
          activity_mode: BookingActivityMode.TRACK_CHECKIN,
          base_fee: '0.00',
          concession_discount: '0.00',
          taxable_subtotal: '0.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          gst_amount: '0.00',
          total_amount: '0.00',
          total_paid: '0.00',
          status: SlotBookingStatus.CONFIRMED,
        } as any,
      });

      await activeDb.slotBooking.create({
        data: {
          booking_code: 'KCP-EXP-2627-001',
          user_id: priya!.id,
          facility_id: footballFac!.id,
          booking_date: todayIst,
          start_time: parseTimeToDate('15:00'),
          end_time: parseTimeToDate('16:00'),
          court_partition: CourtPartition.FULL,
          base_fee: '2000.00',
          concession_discount: '0.00',
          taxable_subtotal: '2000.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          gst_amount: '360.00',
          total_amount: '2360.00',
          status: SlotBookingStatus.PENDING_PAYMENT,
          holdExpiresAt: new Date(Date.now() - 60_000),
        } as any,
      });

      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

      const dashZeroMay = await request(app)
        .get('/api/admin/dashboard-overview')
        .set('Cookie', adminCookie);
      expect(dashZeroMay.status).toBe(200);
      expect(dashZeroMay.body.data.date).toBe('2026-05-01');
      // Zero settlements in May IST -> strictly 0.00 (no silent fallback to April total!)
      expect(dashZeroMay.body.data.kpis.monthly_revenue).toBe('0.00');
      expect(dashZeroMay.body.data.kpis.todays_revenue).toBe('0.00');
      expect(dashZeroMay.body.data.kpis.total_revenue).toBe(seededSettledSum.toFixed(2));
      // Seeded has 2 non-expired ACTIVE Synthetic Track passes (Priya & Kavya; Arjun is EXPIRED)
      expect(dashZeroMay.body.data.kpis.active_track_passes).toBe(2);

      // Neither TRACK_CHECKIN nor the expired hold appears in todays_bookings or Football breakdown
      const todaysCodes = dashZeroMay.body.data.todays_bookings.map(
        (b: any) => b.booking_code
      );
      expect(todaysCodes).not.toContain('KCP-TRK-2627-001');
      expect(todaysCodes).not.toContain('KCP-EXP-2627-001');
      const fbBreakdown = dashZeroMay.body.data.kpis.facility_bookings_breakdown.find(
        (f: any) => f.facility_code === FacilityCode.FOOTBALL_GROUND
      );
      expect(fbBreakdown.confirmed_count).toBe(1); // Only seeded hourly booking, not TRACK_CHECKIN

      // Now add a May 1 01:30 IST settlement (2026-04-30T20:00:00.000Z)
      await activeDb.payment.create({
        data: {
          receipt_no: 'KCP-2627-990001',
          reference_type: PaymentReferenceType.SLOT_BOOKING,
          reference_id: '20000000-0000-4000-8000-000000000099',
          user_id: priya!.id,
          payment_mode: PaymentMode.ONLINE_GATEWAY,
          base_fee: '1000.00',
          concession_discount: '0.00',
          taxable_subtotal: '1000.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          base_amount: '1000.00',
          gst_amount: '180.00',
          total_amount: '1180.00',
          total_paid: '1180.00',
          status: PaymentStatus.SETTLED,
          created_at: new Date('2026-04-30T20:00:00.000Z'),
        } as any,
      });

      const dashWithMay = await request(app)
        .get('/api/admin/dashboard-overview')
        .set('Cookie', adminCookie);
      expect(dashWithMay.status).toBe(200);
      expect(dashWithMay.body.data.kpis.monthly_revenue).toBe('1180.00');
      expect(dashWithMay.body.data.kpis.todays_revenue).toBe('1180.00');
      expect(dashWithMay.body.data.kpis.total_revenue).toBe((seededSettledSum + 1180).toFixed(2));
    });
  });

  describe('3. Officer Approval Guards, Revocation & Member Search', () => {
    it('enforces PEN presence and valid state transitions on approve/decline/revoke and supports PEN/department member search', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

      // User missing PEN number -> 400 MISSING_PEN_NUMBER on approve
      const publicUser = await activeDb.user.findUnique({ where: { username: 'priya_mohan' } });
      expect(publicUser).toBeTruthy();
      const missingPenApprove = await request(app)
        .post(`/api/admin/approvals/${publicUser!.id}/approve`)
        .set('Cookie', adminCookie)
        .send({ note: 'Attempt without PEN' });
      expect(missingPenApprove.status).toBe(400);
      expect(missingPenApprove.body.errorCode).toBe('MISSING_PEN_NUMBER');

      // Already APPROVED officer -> 409 ALREADY_REVIEWED on approve AND decline
      const alreadyApproved = await activeDb.user.findUnique({
        where: { username: 'si_anand' },
      });
      expect(alreadyApproved).toBeTruthy();
      const dupApprove = await request(app)
        .post(`/api/admin/approvals/${alreadyApproved!.id}/approve`)
        .set('Cookie', adminCookie)
        .send({});
      expect(dupApprove.status).toBe(409);
      expect(dupApprove.body.errorCode).toBe('ALREADY_REVIEWED');

      const declineApproved = await request(app)
        .post(`/api/admin/approvals/${alreadyApproved!.id}/decline`)
        .set('Cookie', adminCookie)
        .send({ reason: 'Invalid transition' });
      expect(declineApproved.status).toBe(409);
      expect(declineApproved.body.errorCode).toBe('ALREADY_REVIEWED');

      // Pending officer approval flow: decline -> re-decline fails 409 -> approve -> revoke -> verify member search & audit
      const pendingUser = await activeDb.user.create({
        data: {
          username: 'asi_meera',
          email: 'meera.police@keralapolice.gov.in',
          password_hash: alreadyApproved!.password_hash,
          full_name: 'ASI Meera Nair',
          role: UserRole.GOVT_PERSONNEL,
          penNumber: '774411',
          govtDepartment: 'Kannur Traffic Enforcement',
          govtVerificationStatus: GovtVerificationStatus.PENDING,
          govtSubmittedAt: new Date(),
        } as any,
      });

      const declinePending = await request(app)
        .post(`/api/admin/approvals/${pendingUser.id}/decline`)
        .set('Cookie', adminCookie)
        .send({ reason: 'Awaiting clear ID scan' });
      expect(declinePending.status).toBe(200);
      expect(declinePending.body.data.user.role).toBe(UserRole.PUBLIC);
      expect(declinePending.body.data.user.govtVerificationStatus).toBe(
        GovtVerificationStatus.DECLINED
      );

      const dupDecline = await request(app)
        .post(`/api/admin/approvals/${pendingUser.id}/decline`)
        .set('Cookie', adminCookie)
        .send({ reason: 'Second decline' });
      expect(dupDecline.status).toBe(409);
      expect(dupDecline.body.errorCode).toBe('ALREADY_REVIEWED');

      // Approve from DECLINED is explicitly permitted
      const approveFromDeclined = await request(app)
        .post(`/api/admin/approvals/${pendingUser.id}/approve`)
        .set('Cookie', adminCookie)
        .send({ note: 'Verified manually' });
      expect(approveFromDeclined.status).toBe(200);
      expect(approveFromDeclined.body.data.user.role).toBe(UserRole.GOVT_PERSONNEL);
      expect(approveFromDeclined.body.data.user.govtVerificationStatus).toBe(
        GovtVerificationStatus.APPROVED
      );

      // Member search by PEN number & govtDepartment
      const penSearch = await request(app)
        .get('/api/admin/members?search=774411')
        .set('Cookie', adminCookie);
      expect(penSearch.status).toBe(200);
      expect(penSearch.body.data.members.some((m: any) => m.username === 'asi_meera')).toBe(true);
      const foundMember = penSearch.body.data.members.find(
        (m: any) => m.username === 'asi_meera'
      );
      expect(foundMember.pen_number).toBe('774411');
      expect(foundMember.govt_department).toBe('Kannur Traffic Enforcement');
      expect(foundMember.govt_verification_status).toBe(GovtVerificationStatus.APPROVED);

      const deptSearch = await request(app)
        .get('/api/admin/members?search=Traffic%20Enforcement')
        .set('Cookie', adminCookie);
      expect(deptSearch.status).toBe(200);
      expect(deptSearch.body.data.members.some((m: any) => m.username === 'asi_meera')).toBe(true);

      // Revoke officer privileges -> returns to PUBLIC & NONE
      const revokeRes = await request(app)
        .post(`/api/admin/approvals/${pendingUser.id}/revoke`)
        .set('Cookie', adminCookie)
        .send({ reason: 'Transferred out of district' });
      expect(revokeRes.status).toBe(200);
      expect(revokeRes.body.data.user.role).toBe(UserRole.PUBLIC);
      expect(revokeRes.body.data.user.govtVerificationStatus).toBe(GovtVerificationStatus.NONE);

      // Audit logs filter action_category=ACCOUNTS includes GOVT_PEN_APPROVED, GOVT_PEN_DECLINED, GOVT_PEN_REVOKED, and MEMBERSHIP_REVIEW
      const reviewTarget = await activeDb.membership.findFirst({
        where: { pass_code: 'KCP-MEM-000001' },
      });
      await activeDb.auditLog.create({
        data: {
          officer_id: alreadyApproved!.id,
          action_category: 'MEMBERSHIP_REVIEW',
          action_description: 'Reviewed track pass application',
          target_ref_id: reviewTarget?.id ?? pendingUser.id,
          details: { reason: 'Annual renewal audit' },
          ip_address: '127.0.0.1',
        },
      });

      const accountsAuditRes = await request(app)
        .get('/api/admin/audit-logs?action_category=ACCOUNTS')
        .set('Cookie', adminCookie);
      expect(accountsAuditRes.status).toBe(200);
      const categories = new Set(
        accountsAuditRes.body.data.audit_logs.map((l: any) => l.action_category)
      );
      expect(categories.has('GOVT_PEN_APPROVED')).toBe(true);
      expect(categories.has('GOVT_PEN_DECLINED')).toBe(true);
      expect(categories.has('GOVT_PEN_REVOKED')).toBe(true);
      expect(categories.has('MEMBERSHIP_REVIEW')).toBe(true);
      expect(accountsAuditRes.body.data.summary.account_actions_count).toBeGreaterThanOrEqual(4);
      const revLog = accountsAuditRes.body.data.audit_logs.find(
        (l: any) => l.action_category === 'GOVT_PEN_REVOKED'
      );
      expect(revLog.target_entity).toBe('USER');
      const memReviewLog = accountsAuditRes.body.data.audit_logs.find(
        (l: any) => l.action_category === 'MEMBERSHIP_REVIEW'
      );
      expect(memReviewLog.target_entity).toBe('USER');

      const entityUserAuditRes = await request(app)
        .get('/api/admin/audit-logs?entity_type=USER')
        .set('Cookie', adminCookie);
      expect(entityUserAuditRes.status).toBe(200);
      expect(
        entityUserAuditRes.body.data.audit_logs.some(
          (l: any) => l.action_category === 'MEMBERSHIP_REVIEW'
        )
      ).toBe(true);
    });
  });

  describe('4. toggleFacilitySlotBlock (Unpaid Holds, TRACK_CHECKIN & Recurring Template Preservation)', () => {
    it('cancels overlapping PENDING_PAYMENT holds and fails Razorpay drafts without force_override, ignores TRACK_CHECKIN, and preserves recurring templates on unblock', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

      const turfFac = await activeDb.facility.findUnique({
        where: { code: FacilityCode.POLICE_TURF },
      });
      const footballFac = await activeDb.facility.findUnique({
        where: { code: FacilityCode.FOOTBALL_GROUND },
      });
      const priya = await activeDb.user.findUnique({ where: { username: 'priya_mohan' } });
      expect(turfFac && footballFac && priya).toBeTruthy();

      const targetDateStr = getNonFridayFutureDateStr(5);
      const targetDateObj = parseDateOnly(targetDateStr);

      // Find recurring slot on POLICE_TURF for 11:00-12:00
      const turfRecurringSlots = await activeDb.facilitySlot.findMany({
        where: { facility_id: turfFac!.id, slot_date: null },
      });
      const targetSlot = turfRecurringSlots.find(
        (s: any) => s.start_time.toISOString().slice(11, 16) === '11:00'
      );
      expect(targetSlot).toBeTruthy();

      // Create an active PENDING_PAYMENT hold + unpaid Razorpay draft order on 11:00-12:00
      const pendingBooking = await activeDb.slotBooking.create({
        data: {
          booking_code: 'KCP-HLD-2627-001',
          user_id: priya!.id,
          facility_id: turfFac!.id,
          booking_date: targetDateObj,
          start_time: parseTimeToDate('11:00'),
          end_time: parseTimeToDate('12:00'),
          court_partition: CourtPartition.HALF_A,
          base_fee: '750.00',
          concession_discount: '0.00',
          taxable_subtotal: '750.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          gst_amount: '135.00',
          total_amount: '885.00',
          status: SlotBookingStatus.PENDING_PAYMENT,
          holdExpiresAt: new Date(Date.now() + 8 * 60000),
        } as any,
      });

      const unpaidDraft = await activeDb.payment.create({
        data: {
          receipt_no: 'KCP-DRF-2627-001',
          reference_type: PaymentReferenceType.SLOT_BOOKING,
          reference_id: pendingBooking.id,
          user_id: priya!.id,
          payment_mode: PaymentMode.ONLINE_GATEWAY,
          gatewayProvider: 'RAZORPAY',
          gatewayOrderId: 'order_unpaid_draft_001',
          base_fee: '750.00',
          concession_discount: '0.00',
          taxable_subtotal: '750.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          base_amount: '750.00',
          gst_amount: '135.00',
          total_amount: '885.00',
          status: PaymentStatus.PENDING_RECONCILIATION,
        } as any,
      });

      // Block WITHOUT force_override -> succeeds and cleans up unpaid hold & Razorpay draft cleanly
      const blockRes = await request(app)
        .patch(`/api/admin/facilities/${turfFac!.id}/slots/${targetSlot!.id}/block`)
        .set('Cookie', adminCookie)
        .send({
          date: targetDateStr,
          blocked: true,
          block_status: 'RESERVED_DEPARTMENT',
          reason: 'Department squad drill',
          force_override: false,
        });

      expect(blockRes.status).toBe(200);
      const updatedPendingBooking = await activeDb.slotBooking.findUnique({
        where: { id: pendingBooking.id },
      });
      const updatedDraftPayment = await activeDb.payment.findUnique({
        where: { id: unpaidDraft.id },
      });
      expect(updatedPendingBooking?.status).toBe(SlotBookingStatus.CANCELLED);
      expect((updatedPendingBooking as any)?.holdExpiresAt).toBeNull();
      expect(updatedDraftPayment?.status).toBe(PaymentStatus.FAILED);
      expect((updatedDraftPayment as any)?.gatewayRefundId ?? null).toBeNull();

      // Unblock recurring slot -> recurring template remains intact & date block deactivated
      const unblockRes = await request(app)
        .patch(`/api/admin/facilities/${turfFac!.id}/slots/${targetSlot!.id}/block`)
        .set('Cookie', adminCookie)
        .send({
          date: targetDateStr,
          blocked: false,
        });
      expect(unblockRes.status).toBe(200);
      const recurringTemplateAfter = await activeDb.facilitySlot.findUnique({
        where: { id: targetSlot!.id },
      });
      expect(recurringTemplateAfter?.slot_date).toBeNull();
      expect(recurringTemplateAfter?.status).toBe('OPEN');

      // Now test TRACK_CHECKIN non-interference on FOOTBALL_GROUND
      const fbSlots = await activeDb.facilitySlot.findMany({
        where: { facility_id: footballFac!.id, slot_date: null },
      });
      const fbMorningSlot = fbSlots.find(
        (s: any) => s.start_time.toISOString().slice(11, 16) === '07:00'
      );
      expect(fbMorningSlot).toBeTruthy();

      await activeDb.slotBooking.create({
        data: {
          booking_code: 'KCP-TRK-2627-002',
          user_id: priya!.id,
          facility_id: footballFac!.id,
          booking_date: targetDateObj,
          start_time: parseTimeToDate('05:30'),
          end_time: parseTimeToDate('09:00'),
          court_partition: CourtPartition.FULL,
          activity_mode: BookingActivityMode.TRACK_CHECKIN,
          base_fee: '0.00',
          concession_discount: '0.00',
          taxable_subtotal: '0.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          gst_amount: '0.00',
          total_amount: '0.00',
          total_paid: '0.00',
          status: SlotBookingStatus.CONFIRMED,
        } as any,
      });

      const fbBlockRes = await request(app)
        .patch(`/api/admin/facilities/${footballFac!.id}/slots/${fbMorningSlot!.id}/block`)
        .set('Cookie', adminCookie)
        .send({
          date: targetDateStr,
          blocked: true,
          block_status: 'BLOCKED_MAINTENANCE',
          reason: 'Lawn mowing',
          force_override: false,
        });
      expect(fbBlockRes.status).toBe(200);

      // Admin slots endpoint reflects managed windows cleanly & ignores TRACK_CHECKIN as slot occupancy
      const adminSlotsRes = await request(app)
        .get(`/api/admin/facilities/FOOTBALL_GROUND/slots?date=${targetDateStr}`)
        .set('Cookie', adminCookie);
      expect(adminSlotsRes.status).toBe(200);
      const sevenAmSlot = adminSlotsRes.body.data.slots.find(
        (s: any) => s.start_time === '07:00' && s.end_time === '08:00'
      );
      const eightAmSlot = adminSlotsRes.body.data.slots.find(
        (s: any) => s.start_time === '08:00' && s.end_time === '09:00'
      );
      expect(sevenAmSlot.status).toBe('AUTHORITY_BLOCKED');
      expect(eightAmSlot.status).toBe('AVAILABLE');
    });
  });

  describe('5. Gate Verification Decisions (INACTIVE, FRIDAY PARADE CLOSED & WRONG_SESSION)', () => {
    it('returns ACCESS_HOLD_INACTIVE, ACCESS_HOLD_FACILITY_CLOSED on Friday Parade morning, and ACCESS_HOLD_WRONG_SESSION on session mismatch', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // Monday 2026-12-14 07:00 IST -> inside MORNING window
      vi.setSystemTime(new Date('2026-12-14T01:30:00.000Z'));
      activeDb = createInMemoryPrisma();

      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const priya = await activeDb.user.findUnique({ where: { username: 'priya_mohan' } });
      const trackFac = await activeDb.facility.findUnique({
        where: { code: FacilityCode.SYNTHETIC_TRACK },
      });
      expect(priya && trackFac).toBeTruthy();

      // 1. Inactive/unpaid pass -> ACCESS_HOLD_INACTIVE
      await activeDb.membership.create({
        data: {
          pass_code: 'KCP-MEM-990001',
          user_id: priya!.id,
          facility_id: trackFac!.id,
          duration_months: 6,
          session_window: 'MORNING',
          status: MembershipStatus.APPROVED_UNPAID,
          fee_amount: '2360.00',
        } as any,
      });

      const inactiveRes = await request(app)
        .get('/api/admin/verify-pass?code=KCP-MEM-990001')
        .set('Cookie', adminCookie);
      expect(inactiveRes.status).toBe(200);
      expect(inactiveRes.body.data.gate_decision).toBe('ACCESS_HOLD_INACTIVE');

      // 2. Wrong session -> Priya's MORNING pass KCP-MEM-000001 scanned at Monday 19:00 IST (13:30Z)
      vi.setSystemTime(new Date('2026-12-14T13:30:00.000Z'));
      const eveningAdminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const wrongSessionRes = await request(app)
        .get('/api/admin/verify-pass?code=KCP-MEM-000001')
        .set('Cookie', eveningAdminCookie);
      expect(wrongSessionRes.status).toBe(200);
      expect(wrongSessionRes.body.data.gate_decision).toBe('ACCESS_HOLD_WRONG_SESSION');
      expect(wrongSessionRes.body.data.expected_session_window).toBe('MORNING');
      expect(wrongSessionRes.body.data.current_ist_time).toBe('19:00');

      // 3. Friday Morning Parade closure -> active MORNING pass scanned at Friday 2026-12-18 07:00 IST (01:30Z)
      vi.setSystemTime(new Date('2026-12-18T01:30:00.000Z'));
      const fridayAdminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');
      const fridayParadeRes = await request(app)
        .get('/api/admin/verify-pass?code=KCP-MEM-000001')
        .set('Cookie', fridayAdminCookie);
      expect(fridayParadeRes.status).toBe(200);
      expect(fridayParadeRes.body.data.gate_decision).toBe('ACCESS_HOLD_FACILITY_CLOSED');
      expect(fridayParadeRes.body.data.closure_reason).toContain('Friday Parade');
      expect(fridayParadeRes.body.data.closure_window).toContain('05:00');
    });
  });

  describe('6. CSV Formula Injection Protection & Unsettled Draft Payment CSV Columns', () => {
    it('prefixes formula payloads with a single quote while preserving numeric amounts and outputs 0.00 final_total_paid + quoted_total for unpaid payment drafts', async () => {
      const adminCookie = await loginAs('insp_rajeev', 'KcpAdmin@2026!');

      const priya = await activeDb.user.findUnique({ where: { username: 'priya_mohan' } });
      const turfFac = await activeDb.facility.findUnique({
        where: { code: FacilityCode.POLICE_TURF },
      });
      expect(priya && turfFac).toBeTruthy();

      const formulaUser = await activeDb.user.create({
        data: {
          username: 'csv_test_user',
          email: 'csv.test@example.org',
          password_hash: priya!.password_hash,
          full_name: '=SUM(A1)',
          role: UserRole.PUBLIC,
        } as any,
      });

      await activeDb.payment.create({
        data: {
          receipt_no: 'KCP-2627-990777',
          reference_type: PaymentReferenceType.SLOT_BOOKING,
          reference_id: '20000000-0000-4000-8000-000000000777',
          user_id: formulaUser.id,
          payment_mode: PaymentMode.ONLINE_GATEWAY,
          base_fee: '1000.00',
          concession_discount: '0.00',
          taxable_subtotal: '1000.00',
          gst_rate: '18.00',
          gst_mode: 'EXCLUSIVE' as any,
          base_amount: '1000.00',
          gst_amount: '180.00',
          total_amount: '1180.00',
          status: PaymentStatus.FAILED,
        } as any,
      });

      const payCsvRes = await request(app)
        .get('/api/admin/payments?search=KCP-2627-990777&format=csv')
        .set('Cookie', adminCookie);
      expect(payCsvRes.status).toBe(200);
      expect(payCsvRes.text).toContain('final_total_paid,quoted_total,status');
      expect(payCsvRes.text).toContain("'=SUM(A1)");
      // Numeric fees unaffected, FAILED payment reports final_total_paid = 0.00 and quoted_total = 1180.00
      expect(payCsvRes.text).toContain('1000.00,0.00,1000.00,18,180.00,0.00,1180.00,FAILED');

      await activeDb.auditLog.create({
        data: {
          officer_id: priya!.id,
          action_category: 'FACILITY_UPDATED',
          action_description: '+CMD|"/C calc"!A0',
          target_ref_id: turfFac!.id,
          details: { reason: 'Formula test 1' },
          ip_address: '127.0.0.1',
        },
      });
      await activeDb.auditLog.create({
        data: {
          officer_id: priya!.id,
          action_category: 'FACILITY_UPDATED',
          action_description: '@HYPERLINK("https://evil.example","click")',
          target_ref_id: turfFac!.id,
          details: { reason: 'Formula test 2' },
          ip_address: '127.0.0.1',
        },
      });
      await activeDb.auditLog.create({
        data: {
          officer_id: priya!.id,
          action_category: 'FACILITY_UPDATED',
          action_description: '  -2+3+cmd',
          target_ref_id: turfFac!.id,
          details: { reason: 'Formula test 3' },
          ip_address: '127.0.0.1',
        },
      });

      const auditCsvRes = await request(app)
        .get('/api/admin/audit-logs?format=csv')
        .set('Cookie', adminCookie);
      expect(auditCsvRes.status).toBe(200);
      expect(auditCsvRes.text).toContain("'+CMD");
      expect(auditCsvRes.text).toContain("'@HYPERLINK");
      expect(auditCsvRes.text).toContain("'  -2+3+cmd");
    });
  });
});
