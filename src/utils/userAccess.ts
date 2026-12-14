import { GovtVerificationStatus, UserCategory, UserRole } from '@prisma/client';

export interface UserVerificationContext {
  role?: UserRole | string | null;
  govtVerificationStatus?: GovtVerificationStatus | string | null;
}

/**
 * Returns true strictly for Admin-approved Government / Police personnel.
 * Pending, declined, or public accounts must never receive Govt tariffs or auto-waivers.
 */
export function isVerifiedGovtUser(user?: UserVerificationContext | null): boolean {
  return (
    Boolean(user) &&
    user!.role === UserRole.GOVT_PERSONNEL &&
    user!.govtVerificationStatus === GovtVerificationStatus.APPROVED
  );
}

/**
 * Resolves the effective tariff/pricing UserCategory for a user context.
 */
export function resolveEffectiveUserCategory(
  user?: UserVerificationContext | null
): UserCategory {
  return isVerifiedGovtUser(user) ? UserCategory.GOVT_PERSONNEL : UserCategory.PUBLIC;
}
