import { Request, Response, NextFunction } from 'express';
import { extractSessionToken } from '../../middleware/auth.middleware';
import { clearSessionCookie, setSessionCookie } from '../../utils/jwt';
import { AuthService } from './auth.service';
import {
  ChangePasswordInput,
  ForgotPasswordInput,
  LoginInput,
  RegisterInput,
  ResetPasswordInput,
  UpdateProfileInput,
} from './auth.schema';

export class AuthController {
  /**
   * POST /api/auth/register
   * Public & Govt Personnel self-registration (email + username + password, no mobile/OTP/Government ID).
   */
  static async register(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as RegisterInput;
      const { user, token } = await AuthService.register(payload);

      setSessionCookie(res, token);

      res.status(201).json({
        success: true,
        message: 'Account registered successfully.',
        data: { user },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/auth/login
   * Standard username/email & password login; blocks BANNED and SUSPENDED users.
   */
  static async login(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as LoginInput;
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const { user, token } = await AuthService.login(payload, ipAddress);

      setSessionCookie(res, token);

      res.status(200).json({
        success: true,
        message: 'Authentication successful.',
        data: { user },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/auth/logout
   * Revokes active sessions server-side (`token_version += 1`) and clears the HttpOnly cookie.
   */
  static async logout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const token = extractSessionToken(req);
      await AuthService.logout(token);
      clearSessionCookie(res);

      res.status(200).json({
        success: true,
        message: 'Logged out successfully. Session revoked and cookie cleared.',
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/auth/change-password
   * Authenticated user replaces their password, clears `must_change_password`,
   * increments `token_version`, and receives a fresh HttpOnly session cookie.
   */
  static async changePassword(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as ChangePasswordInput;
      const { user, token } = await AuthService.changePassword(req.user!.id, payload);

      setSessionCookie(res, token);

      res.status(200).json({
        success: true,
        message: 'Password changed successfully. A fresh session has been issued.',
        data: { user },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/auth/recovery-config
   * Reports whether SMTP self-service recovery is active alongside Kannur City Police desk details.
   */
  static async recoveryConfig(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const config = AuthService.getRecoveryConfig();

      res.status(200).json({
        success: true,
        ...config,
        data: config,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/auth/forgot-password
   * Pluggable SMTP self-service reset trigger with uniform anti-enumeration response.
   */
  static async forgotPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as ForgotPasswordInput;
      const result = await AuthService.forgotPassword(payload);

      res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/auth/reset-password
   * Consumes single-use SHA-256 hashed reset token, updates password, and revokes prior sessions.
   */
  static async resetPassword(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as ResetPasswordInput;
      const result = await AuthService.resetPassword(payload);

      clearSessionCookie(res);

      res.status(200).json({
        success: true,
        message: result.message,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/auth/me
   * Returns the currently authenticated user profile, IST-aware membership renewal summary,
   * and mandatory post-membership `pending_id_card_save` gate indicator
   * (strictly excluding `admin_receipt_no`).
   */
  static async me(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const [user, membershipSummary, pendingIdCardSave] = await Promise.all([
        AuthService.getMe(req.user!.id),
        AuthService.getMembershipRenewalSummary(req.user!.id),
        AuthService.getPendingIdCardSave(req.user!.id),
      ]);

      res.status(200).json({
        success: true,
        data: {
          user,
          photo_data_url: (user as any).photo_data_url ?? null,
          membership_summary: membershipSummary,
          pending_id_card_save: pendingIdCardSave,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/auth/me & PATCH /api/auth/profile
   * Updates the currently authenticated user's benign profile, onboarding details, and optional photo_data_url.
   */
  static async updateProfile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payload = req.body as UpdateProfileInput;
      const user = await AuthService.updateProfile(req.user!.id, payload);

      res.status(200).json({
        success: true,
        message: 'Profile onboarding details updated successfully.',
        data: {
          user,
          photo_data_url: (user as any).photo_data_url ?? null,
        },
      });
    } catch (error) {
      next(error);
    }
  }
}
