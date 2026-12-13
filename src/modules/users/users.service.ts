import { GovtVerificationStatus, UserRole } from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../utils/AppError';
import { signSessionToken } from '../../utils/jwt';
import { sanitizeUserRecord, USER_PUBLIC_SELECT } from '../auth/auth.service';
import { PenResubmitInput } from './users.schema';

export class UsersService {
  /**
   * PATCH /api/users/me/pen-resubmit
   * Allows a DECLINED or PENDING Govt / Police user to update their 6-digit PEN number
   * and optional Police Station / Department, resetting verification status to PENDING.
   */
  static async resubmitPen(userId: string, input: PenResubmitInput) {
    const existing = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        govtVerificationStatus: true,
        govtDepartment: true,
      },
    });

    if (!existing) {
      throw new AppError('Authenticated user record not found.', 404, 'USER_NOT_FOUND');
    }

    if (existing.role === UserRole.STAFF_ADMIN) {
      throw new AppError(
        'Staff Admin accounts do not use PEN verification resubmission.',
        400,
        'ADMIN_ACCOUNT_NOT_ELIGIBLE'
      );
    }

    const currentStatus = existing.govtVerificationStatus ?? GovtVerificationStatus.NONE;
    if (
      currentStatus !== GovtVerificationStatus.DECLINED &&
      currentStatus !== GovtVerificationStatus.PENDING
    ) {
      throw new AppError(
        'Only pending or declined Govt / Police verification requests can resubmit PEN details.',
        400,
        'PEN_RESUBMIT_NOT_ALLOWED'
      );
    }

    const updatedUser = await prisma.user.update({
      where: { id: existing.id },
      data: {
        role: UserRole.GOVT_PERSONNEL,
        govtVerificationStatus: GovtVerificationStatus.PENDING,
        penNumber: input.penNumber.trim(),
        govtDepartment:
          input.govtDepartment !== undefined
            ? input.govtDepartment
            : existing.govtDepartment,
        govtSubmittedAt: new Date(),
        govtReviewedAt: null,
        govtReviewedById: null,
        govtReviewNote: null,
      },
      select: USER_PUBLIC_SELECT,
    });

    return { user: sanitizeUserRecord(updatedUser) };
  }

  /**
   * POST /api/users/me/switch-to-public
   * Allows a PENDING or DECLINED Govt / Police user to switch their account to
   * General Public (`role = PUBLIC`, `govtVerificationStatus = NONE`) for immediate
   * portal access at standard General Public tariffs.
   */
  static async switchToPublic(userId: string) {
    const existing = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        role: true,
        token_version: true,
        govtVerificationStatus: true,
      },
    });

    if (!existing) {
      throw new AppError('Authenticated user record not found.', 404, 'USER_NOT_FOUND');
    }

    if (existing.role === UserRole.STAFF_ADMIN) {
      throw new AppError(
        'Staff Admin accounts cannot be switched to General Public.',
        400,
        'ADMIN_ACCOUNT_NOT_ELIGIBLE'
      );
    }

    const currentStatus = existing.govtVerificationStatus ?? GovtVerificationStatus.NONE;
    if (
      currentStatus !== GovtVerificationStatus.PENDING &&
      currentStatus !== GovtVerificationStatus.DECLINED
    ) {
      throw new AppError(
        'Only pending or declined Govt / Police accounts can switch to General Public.',
        400,
        'SWITCH_TO_PUBLIC_NOT_ALLOWED'
      );
    }

    const updatedUser = await prisma.user.update({
      where: { id: existing.id },
      data: {
        role: UserRole.PUBLIC,
        govtVerificationStatus: GovtVerificationStatus.NONE,
        penNumber: null,
        govtDepartment: null,
        govtSubmittedAt: null,
        govtReviewedAt: null,
        govtReviewedById: null,
        govtReviewNote: null,
      },
      select: USER_PUBLIC_SELECT,
    });

    const refreshedToken = signSessionToken({
      id: updatedUser.id,
      username: updatedUser.username,
      role: updatedUser.role,
      token_version: Number(existing.token_version ?? 0),
    });

    return {
      user: sanitizeUserRecord(updatedUser),
      token: refreshedToken,
    };
  }
}
