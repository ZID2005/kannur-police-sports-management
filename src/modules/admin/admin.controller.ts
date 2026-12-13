import { Request, Response, NextFunction } from 'express';
import {
  AdminApprovalsQuery,
  AdminAuditLogsQuery,
  AdminBookingsQuery,
  AdminFacilitiesQuery,
  AdminFacilityScheduleQuery,
  AdminMembersQuery,
  AdminPaymentsQuery,
  AdminVerifyPassQuery,
  ApproveOfficerInput,
  BulkUpdateSlotPricingInput,
  CreateAuthorityBlockInput,
  CreateFacilityInput,
  CreateFacilitySlotInput,
  CreateWeeklyBlockInput,
  DeclineOfficerInput,
  DeleteSlotQuery,
  FinancialReportQuery,
  RenewMembershipOnSiteInput,
  ResetUserPasswordInput,
  RevokeOfficerInput,
  ToggleSlotBlockInput,
  UpdateFacilityInput,
  UpdateFacilitySlotInput,
  UpdateFacilityStatusInput,
  UpdateFacilityTariffsInput,
  UpdateUserStatusInput,
  UpdateWeeklyBlockInput,
} from './admin.schema';
import { AdminService } from './admin.service';

export class AdminController {
  /**
   * POST /api/admin/slots/block
   */
  static async createAuthorityBlock(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as CreateAuthorityBlockInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await AdminService.createAuthorityBlock(req.user!, payload, ipAddress);

      res.status(201).json({
        success: true,
        message: 'Authority slot block created successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * DELETE /api/admin/slots/block/:id
   */
  static async deactivateAuthorityBlock(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await AdminService.deactivateAuthorityBlock(
        req.params.id,
        req.user!,
        ipAddress
      );

      res.status(200).json({
        success: true,
        message: 'Authority slot block deactivated successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/admin/users/:id/status
   */
  static async updateUserStatus(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as UpdateUserStatusInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await AdminService.updateUserAccountStatus(
        req.params.id,
        req.user!,
        payload,
        ipAddress
      );

      res.status(200).json({
        success: true,
        message: `User account status updated to '${payload.account_status}'.`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/users/:userId/reset-password
   * Admin-only Desk Password Reset: issues a one-time temporary password, enforces
   * mandatory password replacement on next login, revokes all prior sessions, and
   * writes an immutable ADMIN_PASSWORD_RESET Audit Log entry.
   */
  static async resetUserPassword(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = (req.body ?? {}) as ResetUserPasswordInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await AdminService.resetUserPassword(
        req.params.userId,
        req.user!,
        ipAddress,
        payload?.reason
      );

      res.status(200).json({
        success: true,
        message:
          'Temporary password generated. Share it securely with the verified member—they will be required to set a new password on next login. It will not be shown again.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/audit-logs
   */
  static async listAuditLogs(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as AdminAuditLogsQuery;
      const result = await AdminService.listAuditLogs(query);

      if (result.format === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="kcp-audit-logs.csv"'
        );
        res.status(200).send(result.csv);
        return;
      }

      res.status(200).json({
        success: true,
        data: {
          summary: result.summary,
          pagination: result.pagination,
          audit_logs: result.audit_logs,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/payments
   */
  static async listPayments(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as AdminPaymentsQuery;
      const result = await AdminService.listPayments(query);

      if (result.format === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="kcp-payments-ledger.csv"'
        );
        res.status(200).send(result.csv);
        return;
      }

      res.status(200).json({
        success: true,
        data: {
          summary: result.summary,
          facilities: result.facilities,
          payments: result.payments,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/reports/financial
   */
  static async getFinancialReport(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as FinancialReportQuery;
      const result = await AdminService.getFinancialReport(query);

      if (result.format === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="kcp-financial-report.csv"'
        );
        res.status(200).send(result.csv);
        return;
      }

      res.status(200).json({
        success: true,
        data: result.report,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/dashboard-overview
   */
  static async getDashboardOverview(
    _req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const result = await AdminService.getDashboardOverview();
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/bookings
   */
  static async listBookings(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as AdminBookingsQuery;
      const result = await AdminService.listBookings(query);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/verify-pass?token=<qr_token>&code=<pass_code>
   * Privacy-safe Admin-only Gate Pass & QR Verification endpoint.
   */
  static async verifyGatePass(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as AdminVerifyPassQuery;
      const result = await AdminService.verifyGatePass(query);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/members
   */
  static async listMembers(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as AdminMembersQuery;
      const result = await AdminService.listMembers(query);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/memberships/:membershipId/renew
   */
  static async renewMembershipOnSite(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as RenewMembershipOnSiteInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.renewMembershipOnSite(
        req.params.membershipId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: `Subscription renewed on-site for locked Receipt #${result.renewal.admin_receipt_no}. Valid until ${result.renewal.new_valid_until}.`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/users/:userId/renew-membership
   */
  static async renewUserMembershipOnSite(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as RenewMembershipOnSiteInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.renewUserMembershipOnSite(
        req.params.userId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: `Subscription renewed on-site for locked Receipt #${result.renewal.admin_receipt_no}. Valid until ${result.renewal.new_valid_until}.`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/users/:userId/id-card
   */
  static async getUserIdCard(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const result = await AdminService.getUserIdCard(req.params.userId);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/facilities
   */
  static async listFacilities(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as AdminFacilitiesQuery;
      const result = await AdminService.listFacilitiesWithSlots(query);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/facilities/:facilityId/schedule
   */
  static async getFacilitySchedule(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as AdminFacilityScheduleQuery;
      const result = await AdminService.getFacilitySchedule(
        req.params.facilityId,
        query.date
      );
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/facilities
   */
  static async createFacility(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as CreateFacilityInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.createFacility(req.user!, payload, ipAddress);
      res.status(201).json({
        success: true,
        message: 'Sports facility created successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/admin/facilities/:id
   */
  static async updateFacility(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as UpdateFacilityInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.updateFacility(
        req.params.id,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: 'Facility details updated successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/admin/facilities/:id/status
   */
  static async updateFacilityStatus(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as UpdateFacilityStatusInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.updateFacilityStatus(
        req.params.id,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: `Facility operational status updated to '${payload.operational_status}'.`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/facilities/:facilityId/tariffs
   */
  static async getFacilityTariffs(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const result = await AdminService.getFacilityTariffs(req.params.facilityId);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/tariffs
   */
  static async updateFacilityTariffs(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as UpdateFacilityTariffsInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.updateFacilityTariffs(
        req.params.facilityId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: 'Facility tariffs and GST rates updated successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/facilities/:facilityId/slots
   */
  static async createFacilitySlot(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as CreateFacilitySlotInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.createFacilitySlot(
        req.params.facilityId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(201).json({
        success: true,
        message: 'Facility time slot created successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/slots/pricing
   */
  static async bulkUpdateSlotPricing(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as BulkUpdateSlotPricingInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.bulkUpdateSlotPricing(
        req.params.facilityId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: payload.reset_to_base
          ? `Reset ${result.affected_count} time slot(s) back to facility Base Tariff.`
          : `Updated slot pricing across ${result.affected_count} time slot(s).`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/slots/:slotId
   */
  static async updateFacilitySlot(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as UpdateFacilitySlotInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.updateFacilitySlot(
        req.params.facilityId,
        req.params.slotId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: 'Facility time slot updated successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/slots/:slotId/block
   */
  static async toggleFacilitySlotBlock(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as ToggleSlotBlockInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.toggleFacilitySlotBlock(
        req.params.facilityId,
        req.params.slotId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: payload.blocked
          ? 'Time slot blocked successfully.'
          : 'Time slot unblocked and reopened.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * DELETE /api/admin/facilities/:facilityId/slots/:slotId
   */
  static async deleteFacilitySlot(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as DeleteSlotQuery;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.deleteFacilitySlot(
        req.params.facilityId,
        req.params.slotId,
        req.user!,
        ipAddress,
        query.date
      );
      res.status(200).json({
        success: true,
        message: 'Facility time slot deleted successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/facilities/:facilityId/weekly-blocks
   */
  static async listWeeklyBlocks(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const result = await AdminService.listWeeklyBlocks(req.params.facilityId);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/facilities/:facilityId/weekly-blocks
   */
  static async createWeeklyBlock(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as CreateWeeklyBlockInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.createWeeklyBlock(
        req.params.facilityId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(201).json({
        success: true,
        message: 'Recurring weekly block created successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/admin/facilities/:facilityId/weekly-blocks/:blockId
   */
  static async updateWeeklyBlock(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = req.body as UpdateWeeklyBlockInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.updateWeeklyBlock(
        req.params.facilityId,
        req.params.blockId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: 'Recurring weekly block updated successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * DELETE /api/admin/facilities/:facilityId/weekly-blocks/:blockId
   */
  static async deleteWeeklyBlock(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.deleteWeeklyBlock(
        req.params.facilityId,
        req.params.blockId,
        req.user!,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: 'Recurring weekly block deleted successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/approvals?status=PENDING|APPROVED|DECLINED|ALL
   */
  static async listOfficerApprovals(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const query = req.query as unknown as AdminApprovalsQuery;
      const result = await AdminService.listOfficerApprovals(query);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/approvals/:userId/approve
   */
  static async approveOfficer(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = (req.body ?? {}) as ApproveOfficerInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.approveOfficer(
        req.params.userId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: `Officer '${result.user.full_name}' has been approved for Govt / Police access.`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/approvals/:userId/decline
   */
  static async declineOfficer(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = (req.body ?? {}) as DeclineOfficerInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.declineOfficer(
        req.params.userId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: `Officer verification for '${result.user.full_name}' has been declined.`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/approvals/:userId/revoke
   */
  static async revokeOfficer(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const payload = (req.body ?? {}) as RevokeOfficerInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await AdminService.revokeOfficer(
        req.params.userId,
        req.user!,
        payload,
        ipAddress
      );
      res.status(200).json({
        success: true,
        message: `Govt / Police verification for '${result.user.full_name}' has been revoked.`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
}
