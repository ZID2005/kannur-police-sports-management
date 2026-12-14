import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { authenticate, requireRole } from '../../middleware/auth.middleware';
import { adminActionLimiter, gateVerifyLimiter } from '../../middleware/rateLimit';
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../../middleware/validate.middleware';
import { FacilitiesController } from '../facilities/facilities.controller';
import {
  facilityCodeParamSchema,
  facilitySlotsQuerySchema,
} from '../facilities/facilities.schema';
import { MembershipsController } from '../memberships/memberships.controller';
import {
  adminMembershipFilterSchema,
  membershipIdParamSchema,
  reviewMembershipSchema,
} from '../memberships/memberships.schema';
import { PaymentsController } from '../payments/payments.controller';
import { officeReceiptSchema } from '../payments/payments.schema';
import { AdminController } from './admin.controller';
import {
  adminApprovalsQuerySchema,
  adminAuditLogsQuerySchema,
  adminBookingsQuerySchema,
  adminFacilitiesQuerySchema,
  adminFacilityScheduleQuerySchema,
  adminMembersQuerySchema,
  adminPaymentsQuerySchema,
  adminVerifyPassQuerySchema,
  approvalUserIdParamSchema,
  approveOfficerBodySchema,
  blockIdParamSchema,
  bulkUpdateSlotPricingSchema,
  createAuthorityBlockSchema,
  createFacilitySchema,
  createFacilitySlotSchema,
  createWeeklyBlockSchema,
  declineOfficerBodySchema,
  deleteSlotQuerySchema,
  facilityIdParamSchema,
  facilityParamSchema,
  facilitySlotParamsSchema,
  facilityWeeklyBlockParamsSchema,
  financialReportQuerySchema,
  renewMembershipOnSiteSchema,
  renewMembershipParamSchema,
  renewUserMembershipParamSchema,
  resetUserPasswordBodySchema,
  resetUserPasswordParamSchema,
  revokeOfficerBodySchema,
  toggleSlotBlockSchema,
  updateFacilitySchema,
  updateFacilitySlotSchema,
  updateFacilityStatusSchema,
  updateFacilityTariffsSchema,
  updateUserStatusSchema,
  updateWeeklyBlockSchema,
  userIdParamSchema,
} from './admin.schema';

const adminRouter = Router();

// All /api/admin/* endpoints strictly require STAFF_ADMIN authentication
adminRouter.use(authenticate, requireRole(UserRole.STAFF_ADMIN));

// 1. Synthetic Track Membership Dossier Queue & Officer Review
adminRouter.get(
  '/memberships',
  validateQuery(adminMembershipFilterSchema),
  MembershipsController.listAdminMemberships
);

adminRouter.get(
  '/memberships/:id',
  validateParams(membershipIdParamSchema),
  MembershipsController.getAdminMembershipById
);

adminRouter.post(
  '/memberships/:id/review',
  validateParams(membershipIdParamSchema),
  validateBody(reviewMembershipSchema),
  MembershipsController.reviewMembership
);

adminRouter.post(
  '/memberships/:membershipId/renew',
  validateParams(renewMembershipParamSchema),
  validateBody(renewMembershipOnSiteSchema),
  AdminController.renewMembershipOnSite
);

// 2. Facilities & Slot Schedule Manager (`STAFF_ADMIN` only)
adminRouter.get(
  '/facilities',
  validateQuery(adminFacilitiesQuerySchema),
  AdminController.listFacilities
);

adminRouter.post(
  '/facilities',
  validateBody(createFacilitySchema),
  AdminController.createFacility
);

adminRouter.patch(
  '/facilities/:id',
  validateParams(facilityIdParamSchema),
  validateBody(updateFacilitySchema),
  AdminController.updateFacility
);

adminRouter.patch(
  '/facilities/:id/status',
  validateParams(facilityIdParamSchema),
  validateBody(updateFacilityStatusSchema),
  AdminController.updateFacilityStatus
);

adminRouter.get(
  '/facilities/:facilityId/tariffs',
  validateParams(facilityParamSchema),
  AdminController.getFacilityTariffs
);

adminRouter.patch(
  '/facilities/:facilityId/tariffs',
  validateParams(facilityParamSchema),
  validateBody(updateFacilityTariffsSchema),
  AdminController.updateFacilityTariffs
);

adminRouter.get(
  '/facilities/:facilityId/schedule',
  validateParams(facilityParamSchema),
  validateQuery(adminFacilityScheduleQuerySchema),
  AdminController.getFacilitySchedule
);

// Unmasked Facility Slots View (shows BOOKED vs AUTHORITY_BLOCKED + internal_reason)
adminRouter.get(
  '/facilities/:code/slots',
  validateParams(facilityCodeParamSchema),
  validateQuery(facilitySlotsQuerySchema),
  FacilitiesController.getAdminSlots
);

adminRouter.post(
  '/facilities/:facilityId/slots',
  validateParams(facilityParamSchema),
  validateBody(createFacilitySlotSchema),
  AdminController.createFacilitySlot
);

adminRouter.patch(
  '/facilities/:facilityId/slots/pricing',
  validateParams(facilityParamSchema),
  validateBody(bulkUpdateSlotPricingSchema),
  AdminController.bulkUpdateSlotPricing
);

adminRouter.patch(
  '/facilities/:facilityId/slots/:slotId',
  validateParams(facilitySlotParamsSchema),
  validateBody(updateFacilitySlotSchema),
  AdminController.updateFacilitySlot
);

adminRouter.patch(
  '/facilities/:facilityId/slots/:slotId/block',
  validateParams(facilitySlotParamsSchema),
  validateBody(toggleSlotBlockSchema),
  AdminController.toggleFacilitySlotBlock
);

adminRouter.delete(
  '/facilities/:facilityId/slots/:slotId',
  validateParams(facilitySlotParamsSchema),
  validateQuery(deleteSlotQuerySchema),
  AdminController.deleteFacilitySlot
);

// 2B. Recurring Weekly Department Blocks (e.g., Friday Morning Parade)
adminRouter.get(
  '/facilities/:facilityId/weekly-blocks',
  validateParams(facilityParamSchema),
  AdminController.listWeeklyBlocks
);

adminRouter.post(
  '/facilities/:facilityId/weekly-blocks',
  validateParams(facilityParamSchema),
  validateBody(createWeeklyBlockSchema),
  AdminController.createWeeklyBlock
);

adminRouter.patch(
  '/facilities/:facilityId/weekly-blocks/:blockId',
  validateParams(facilityWeeklyBlockParamsSchema),
  validateBody(updateWeeklyBlockSchema),
  AdminController.updateWeeklyBlock
);

adminRouter.delete(
  '/facilities/:facilityId/weekly-blocks/:blockId',
  validateParams(facilityWeeklyBlockParamsSchema),
  AdminController.deleteWeeklyBlock
);

// 3. Authority Slot Blocking & Deactivation
adminRouter.post(
  '/slots/block',
  validateBody(createAuthorityBlockSchema),
  AdminController.createAuthorityBlock
);

adminRouter.delete(
  '/slots/block/:id',
  validateParams(blockIdParamSchema),
  AdminController.deactivateAuthorityBlock
);

// 4. User Account Moderation (ACTIVE | SUSPENDED | BANNED) & Admin Desk Password Reset
adminRouter.patch(
  '/users/:id/status',
  adminActionLimiter,
  validateParams(userIdParamSchema),
  validateBody(updateUserStatusSchema),
  AdminController.updateUserStatus
);

adminRouter.post(
  '/users/:userId/reset-password',
  adminActionLimiter,
  validateParams(resetUserPasswordParamSchema),
  validateBody(resetUserPasswordBodySchema),
  AdminController.resetUserPassword
);

adminRouter.get(
  '/users/:userId/id-card',
  validateParams(renewUserMembershipParamSchema),
  AdminController.getUserIdCard
);

adminRouter.post(
  '/users/:userId/renew-membership',
  validateParams(renewUserMembershipParamSchema),
  validateBody(renewMembershipOnSiteSchema),
  AdminController.renewUserMembershipOnSite
);

// 5. Admin Payments & Financial Ledger + Offline Office Receipts (`STAFF_ADMIN` only)
adminRouter.get(
  '/payments',
  validateQuery(adminPaymentsQuerySchema),
  AdminController.listPayments
);

adminRouter.post(
  '/payments/office-receipt',
  adminActionLimiter,
  validateBody(officeReceiptSchema),
  PaymentsController.recordOfficeReceipt
);

// 6. Immutable Audit Logs Ledger (strictly read-only GET — no edit/delete routes) & Financial Reporting
adminRouter.get(
  '/audit-logs',
  validateQuery(adminAuditLogsQuerySchema),
  AdminController.listAuditLogs
);

adminRouter.get(
  '/reports/financial',
  validateQuery(financialReportQuerySchema),
  AdminController.getFinancialReport
);

// 7. Admin Dashboard Overview, Bookings Schedule & Member Directory (`STAFF_ADMIN` only)
adminRouter.get('/dashboard-overview', AdminController.getDashboardOverview);

adminRouter.get(
  '/bookings',
  validateQuery(adminBookingsQuerySchema),
  AdminController.listBookings
);

adminRouter.get(
  '/members',
  validateQuery(adminMembersQuerySchema),
  AdminController.listMembers
);

// 8. Privacy-Safe Gate Pass & Signed QR Code Verification (`STAFF_ADMIN` only)
adminRouter.get(
  '/verify-pass',
  gateVerifyLimiter,
  validateQuery(adminVerifyPassQuerySchema),
  AdminController.verifyGatePass
);

// 9. Govt / Police Officer PEN Verification Approvals (`STAFF_ADMIN` only, rate-limited & audit-logged)
adminRouter.get(
  '/approvals',
  validateQuery(adminApprovalsQuerySchema),
  AdminController.listOfficerApprovals
);

adminRouter.post(
  '/approvals/:userId/approve',
  adminActionLimiter,
  validateParams(approvalUserIdParamSchema),
  validateBody(approveOfficerBodySchema),
  AdminController.approveOfficer
);

adminRouter.post(
  '/approvals/:userId/decline',
  adminActionLimiter,
  validateParams(approvalUserIdParamSchema),
  validateBody(declineOfficerBodySchema),
  AdminController.declineOfficer
);

adminRouter.post(
  '/approvals/:userId/revoke',
  adminActionLimiter,
  validateParams(approvalUserIdParamSchema),
  validateBody(revokeOfficerBodySchema),
  AdminController.revokeOfficer
);

export default adminRouter;
