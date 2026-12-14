import { Request, Response, NextFunction } from 'express';
import {
  AdminMembershipFilterQuery,
  ApplyMembershipInput,
  RenewMyMembershipInput,
  ReviewMembershipInput,
  UpdateMembershipPeriodInput,
} from './memberships.schema';
import { MembershipsService } from './memberships.service';

export class MembershipsController {
  /**
   * POST /api/memberships/apply
   */
  static async apply(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as ApplyMembershipInput;
      const result = await MembershipsService.applyForMembership(req.user!, payload);
      const requiresAdminVerification = Boolean((result as any).requires_admin_verification);

      res.status(201).json({
        success: true,
        message: requiresAdminVerification
          ? 'Police fee waiver application submitted for admin verification. Your pass remains pending approval (no Gate QR or ID card access) until Sports Administration verifies and approves eligibility.'
          : payload.instant_checkout
            ? 'Synthetic Track membership onboarding submitted and unlocked for instant activation.'
            : 'Synthetic Track membership application submitted. Payment remains locked until officer verification.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/memberships/my
   */
  static async getMyMemberships(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await MembershipsService.getMyMemberships(req.user!);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/memberships/:membershipId/id-card
   * Returns live Member ID Card payload with signed Gate QR URL (owner only, zero admin_receipt_no).
   */
  static async getMemberIdCard(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await MembershipsService.getMemberIdCard(
        req.params.membershipId,
        req.user!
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
   * POST /api/memberships/:membershipId/id-card-saved
   * Marks `id_card_saved_at = new Date()` for the owner's membership, unlocking the mandatory Save ID Card gate.
   */
  static async markIdCardSaved(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await MembershipsService.markIdCardSaved(
        req.params.membershipId,
        req.user!
      );

      res.status(200).json({
        success: true,
        message: 'Official Member ID Card marked as saved.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/memberships/:id/period
   */
  static async updatePeriod(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as UpdateMembershipPeriodInput;
      const result = await MembershipsService.updateMembershipPeriod(
        req.params.id,
        req.user!,
        payload
      );

      res.status(200).json({
        success: true,
        message: 'Membership period updated successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/memberships/:membershipId/renew
   * Self-service online renewal for a logged-in member's own subscription.
   */
  static async renewMyMembership(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = (req.body ?? {}) as RenewMyMembershipInput;
      const result = await MembershipsService.renewMyMembershipOnline(
        req.params.membershipId,
        req.user!,
        payload
      );

      const isGatewayOrder =
        result &&
        typeof result === 'object' &&
        'provider' in result &&
        (result as Record<string, unknown>).provider === 'razorpay';

      res.status(200).json({
        success: true,
        message: isGatewayOrder
          ? 'Razorpay renewal payment order prepared cleanly.'
          : 'Membership renewed online successfully.',
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/memberships
   */
  static async listAdminMemberships(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const filters = req.query as unknown as AdminMembershipFilterQuery;
      const result = await MembershipsService.listAdminMemberships(filters);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/admin/memberships/:id
   */
  static async getAdminMembershipById(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const result = await MembershipsService.getAdminMembershipById(req.params.id);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/admin/memberships/:id/review
   */
  static async reviewMembership(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as ReviewMembershipInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await MembershipsService.reviewMembership(
        req.params.id,
        req.user!,
        payload,
        ipAddress
      );

      res.status(200).json({
        success: true,
        message: `Membership review action '${payload.action}' recorded successfully.`,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }
}
