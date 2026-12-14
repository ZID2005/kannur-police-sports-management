import crypto from 'crypto';
import {
  AccountStatus,
  GovtVerificationStatus,
  MembershipStatus,
  UserRole,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { AppError } from '../../utils/AppError';
import { recordAuditLog } from '../../utils/auditLogger';
import { signSessionToken, verifySessionToken } from '../../utils/jwt';
import {
  getAppBaseUrl,
  getRecoveryConfig,
  isSmtpConfigured,
  sendPasswordResetEmail,
} from '../../utils/mailer';
import {
  getOfficialRenewalPlanSpec,
  selectPrimaryMembershipForRenewal,
} from '../../utils/membershipRenewal';
import { formatDateOnly } from '../../utils/time';
import {
  hashPassword,
  verifyAgainstDummyHash,
  verifyPassword,
} from '../../utils/password';
import {
  ChangePasswordInput,
  ForgotPasswordInput,
  LoginInput,
  PEN_NUMBER_REGEX,
  RegisterInput,
  ResetPasswordInput,
  UpdateProfileInput,
} from './auth.schema';

const PASSWORD_RESET_TTL_MINUTES = 15;
const PASSWORD_RESET_TTL_MS = PASSWORD_RESET_TTL_MINUTES * 60 * 1000;

export const GENERIC_LOGIN_ERROR_MESSAGE = 'Invalid email or password';
export const GENERIC_FORGOT_PASSWORD_MESSAGE =
  'If an account exists with this email, a password reset link has been sent.';

/**
 * Derives a clean, URL/handle-safe lowercase username from a member's full name
 * (e.g., "Anil Kumar" -> "anil.kumar").
 */
export function deriveUsernameBaseFromFullName(fullName: string): string {
  const slug = fullName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.{2,}/g, '.')
    .slice(0, 56);

  if (slug.length >= 3) {
    return slug;
  }
  return slug ? `${slug}.member` : 'kcp.member';
}

function hashResetToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export const USER_PUBLIC_SELECT = {
  id: true,
  username: true,
  full_name: true,
  email: true,
  role: true,
  account_status: true,
  govtVerificationStatus: true,
  penNumber: true,
  govtDepartment: true,
  govtReviewNote: true,
  profile_photo_url: true,
  photo_data_url: true,
  gender: true,
  date_of_birth: true,
  parent_name: true,
  present_address: true,
  city_locality: true,
  pin_code: true,
  permanent_address: true,
  designation: true,
  office_address: true,
  track_purpose: true,
  is_registered_sportsperson: true,
  sport_discipline: true,
  association_details: true,
  must_change_password: true,
  created_at: true,
  updated_at: true,
} as const;

export function sanitizeUserRecord(
  user: any,
  options?: { includePhotoDataUrl?: boolean }
) {
  const base: Record<string, unknown> = {
    id: user.id,
    username: user.username,
    full_name: user.full_name,
    email: user.email ?? null,
    role: user.role,
    account_status: user.account_status,
    govtVerificationStatus: user.govtVerificationStatus ?? GovtVerificationStatus.NONE,
    penNumber: user.penNumber ?? null,
    govtDepartment: user.govtDepartment ?? null,
    govtReviewNote: user.govtReviewNote ?? null,
    profile_photo_url: user.profile_photo_url ?? null,
    gender: user.gender ?? null,
    date_of_birth: user.date_of_birth ?? null,
    parent_name: user.parent_name ?? null,
    present_address: user.present_address ?? null,
    city_locality: user.city_locality ?? null,
    pin_code: user.pin_code ?? null,
    permanent_address: user.permanent_address ?? null,
    designation: user.designation ?? null,
    office_address: user.office_address ?? null,
    track_purpose: user.track_purpose ?? null,
    is_registered_sportsperson: Boolean(user.is_registered_sportsperson),
    sport_discipline: user.sport_discipline ?? null,
    association_details: user.association_details ?? null,
    must_change_password: Boolean(user.must_change_password),
    created_at: user.created_at,
    updated_at: user.updated_at,
  };

  if (options?.includePhotoDataUrl || (typeof user.photo_data_url === 'string' && user.photo_data_url.length > 0)) {
    base.photo_data_url = user.photo_data_url ?? null;
  }

  return base;
}

export class AuthService {
  /**
   * Registers a new `PUBLIC` or `GOVT_PERSONNEL` user account.
   * Zero mobile numbers, OTPs, or Government ID numbers are collected.
   */
  static async register(input: RegisterInput) {
    if (input.role !== UserRole.PUBLIC && input.role !== UserRole.GOVT_PERSONNEL) {
      throw new AppError(
        "Self-registration is only permitted for 'PUBLIC' and 'GOVT_PERSONNEL' roles.",
        403,
        'FORBIDDEN_ROLE_REGISTRATION'
      );
    }

    let resolvedUsername: string;

    if (input.username) {
      const existingUsername = await prisma.user.findUnique({
        where: { username: input.username },
        select: { id: true },
      });

      if (existingUsername) {
        throw new AppError(
          `Username '${input.username}' is already registered.`,
          409,
          'USERNAME_ALREADY_EXISTS'
        );
      }
      resolvedUsername = input.username;
    } else {
      const baseUsername = deriveUsernameBaseFromFullName(input.full_name);
      let candidate = baseUsername;

      const baseExists = await prisma.user.findUnique({
        where: { username: candidate },
        select: { id: true },
      });

      if (baseExists) {
        let assigned: string | null = null;
        for (let suffix = 2; suffix <= 99; suffix++) {
          const nextCandidate = `${baseUsername.slice(0, 60)}${suffix}`;
          const taken = await prisma.user.findUnique({
            where: { username: nextCandidate },
            select: { id: true },
          });
          if (!taken) {
            assigned = nextCandidate;
            break;
          }
        }
        candidate =
          assigned ?? `${baseUsername.slice(0, 55)}.${crypto.randomBytes(3).toString('hex')}`;
      }

      resolvedUsername = candidate;
    }

    const normalizedEmail =
      typeof input.email === 'string' && input.email.trim().length > 0
        ? input.email.trim().toLowerCase()
        : null;

    if (normalizedEmail) {
      const existingEmail = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true },
      });

      if (existingEmail) {
        throw new AppError(
          `Email '${normalizedEmail}' is already associated with an existing account.`,
          409,
          'EMAIL_ALREADY_EXISTS'
        );
      }
    }

    const isGovtPersonnel = input.role === UserRole.GOVT_PERSONNEL;
    const trimmedPenNumber =
      typeof input.penNumber === 'string' ? input.penNumber.trim() : '';

    if (isGovtPersonnel && !PEN_NUMBER_REGEX.test(trimmedPenNumber)) {
      throw new AppError(
        'A valid 6-digit Kerala Govt PEN Number is required for Govt / Police accounts.',
        400,
        'INVALID_PEN_NUMBER'
      );
    }

    const passwordHash = await hashPassword(input.password);
    const now = new Date();

    const createdUser = await prisma.user.create({
      data: {
        username: resolvedUsername,
        password_hash: passwordHash,
        full_name: input.full_name,
        email: normalizedEmail,
        role: input.role,
        account_status: AccountStatus.ACTIVE,
        govtVerificationStatus: isGovtPersonnel
          ? GovtVerificationStatus.PENDING
          : GovtVerificationStatus.NONE,
        penNumber: isGovtPersonnel ? trimmedPenNumber : null,
        govtDepartment: isGovtPersonnel ? (input.govtDepartment ?? null) : null,
        govtSubmittedAt: isGovtPersonnel ? now : null,
        govtReviewedAt: null,
        govtReviewedById: null,
        govtReviewNote: null,
        profile_photo_url: input.profile_photo_url ?? null,
        gender: input.gender ?? null,
        date_of_birth: input.date_of_birth ?? null,
        parent_name: input.parent_name ?? null,
        present_address: input.present_address ?? null,
        city_locality: input.city_locality ?? null,
        pin_code: input.pin_code ?? null,
        permanent_address: input.permanent_address ?? null,
        designation: input.designation ?? null,
        office_address: input.office_address ?? null,
        track_purpose: input.track_purpose ?? null,
        is_registered_sportsperson: input.is_registered_sportsperson ?? false,
        sport_discipline: input.sport_discipline ?? null,
        association_details: input.association_details ?? null,
        token_version: 0,
        must_change_password: false,
      },
      select: USER_PUBLIC_SELECT,
    });

    const token = signSessionToken({
      id: createdUser.id,
      username: createdUser.username,
      role: createdUser.role,
      token_version: 0,
    });

    return { user: sanitizeUserRecord(createdUser), token };
  }

  /**
   * Authenticates a user by username, email, or full-name-derived username & password.
   * Uses a single uniform generic error ("Invalid email or password") on failed logins
   * to prevent account enumeration, while blocking BANNED and SUSPENDED accounts.
   */
  static async login(input: LoginInput, ipAddress: string) {
    const rawIdentifier = (input.identifier ?? input.username).trim().toLowerCase();
    // Allow users who type "@username" (matching the UI display) while leaving emails untouched
    const normalizedIdentifier =
      rawIdentifier.startsWith('@') && !rawIdentifier.slice(1).includes('@')
        ? rawIdentifier.slice(1)
        : rawIdentifier;

    const looksLikeEmail = normalizedIdentifier.includes('@');

    let user = looksLikeEmail
      ? await prisma.user.findUnique({
          where: { email: normalizedIdentifier },
        })
      : await prisma.user.findUnique({
          where: { username: normalizedIdentifier },
        });

    // Cross-lookup fallback if email lookup missed or if user entered full name (e.g., "Anil Kumar" -> "anil.kumar")
    if (!user && looksLikeEmail) {
      user = await prisma.user.findUnique({
        where: { username: normalizedIdentifier },
      });
    }

    if (!user && !looksLikeEmail) {
      const derivedFromName = deriveUsernameBaseFromFullName(normalizedIdentifier);
      if (derivedFromName !== normalizedIdentifier) {
        user = await prisma.user.findUnique({
          where: { username: derivedFromName },
        });
      }
    }

    if (!user) {
      await verifyAgainstDummyHash(input.password);
      throw new AppError(GENERIC_LOGIN_ERROR_MESSAGE, 401, 'INVALID_CREDENTIALS');
    }

    const isPasswordValid = await verifyPassword(input.password, user.password_hash);
    if (!isPasswordValid) {
      throw new AppError(GENERIC_LOGIN_ERROR_MESSAGE, 401, 'INVALID_CREDENTIALS');
    }

    if (user.account_status === AccountStatus.BANNED) {
      const reasonText = user.ban_reason
        ? ` Reason: ${user.ban_reason}`
        : ' Please contact the Kannur City Police Sports Administration Office for details.';
      throw new AppError(
        `Login blocked: Your account has been permanently BANNED.${reasonText}`,
        403,
        'ACCOUNT_BANNED'
      );
    }

    if (user.account_status === AccountStatus.SUSPENDED) {
      const reasonText = user.ban_reason
        ? ` Reason: ${user.ban_reason}`
        : ' Please contact the Kannur City Police Sports Administration Office for assistance.';
      throw new AppError(
        `Login blocked: Your account is currently SUSPENDED.${reasonText}`,
        403,
        'ACCOUNT_SUSPENDED'
      );
    }

    const token = signSessionToken({
      id: user.id,
      username: user.username,
      role: user.role,
      token_version: Number(user.token_version ?? 0),
    });

    // Record officer logins to the immutable local audit ledger
    if (user.role === UserRole.STAFF_ADMIN) {
      await recordAuditLog({
        officerId: user.id,
        actionCategory: 'OFFICER_AUTH',
        actionDescription: `Officer '${user.username}' (${user.role}) logged into the portal.`,
        targetRefId: user.id,
        details: {
          officer_username: user.username,
          officer_role: user.role,
          target_entity: 'USER',
          username: user.username,
          role: user.role,
          reason: 'Authenticated into Kannur City Police Sports Administration Portal.',
        },
        ipAddress,
      });
    }

    const sanitizedUser = sanitizeUserRecord(user);

    return { user: sanitizedUser, token };
  }

  /**
   * Server-side logout: increments `user.token_version` so any previously issued
   * JWTs (cookies or Bearer tokens) for this user are revoked immediately.
   */
  static async logout(rawToken: string | null): Promise<void> {
    if (!rawToken) return;

    try {
      const payload = verifySessionToken(rawToken);
      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        select: { id: true, token_version: true },
      });

      if (user) {
        const nextVersion = Number(user.token_version ?? 0) + 1;
        await prisma.user.update({
          where: { id: user.id },
          data: { token_version: nextVersion },
        });
      }
    } catch {
      // Ignore expired/invalid tokens on logout; controller still clears the cookie cleanly.
    }
  }

  /**
   * Logged-in user password replacement (`POST /api/auth/change-password`).
   * Verifies `current_password`, updates hash, clears `must_change_password`,
   * increments `token_version`, and issues a fresh session token.
   */
  static async changePassword(userId: string, input: ChangePasswordInput) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new AppError('Authenticated user record not found.', 404, 'USER_NOT_FOUND');
    }

    const isCurrentValid = await verifyPassword(input.current_password, user.password_hash);
    if (!isCurrentValid) {
      throw new AppError('Current password is incorrect.', 400, 'INVALID_CURRENT_PASSWORD');
    }

    if (input.current_password === input.new_password) {
      throw new AppError(
        'New password must be different from your current password.',
        400,
        'PASSWORD_UNCHANGED'
      );
    }

    const nextHash = await hashPassword(input.new_password);
    const nextTokenVersion = Number(user.token_version ?? 0) + 1;

    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: {
        password_hash: nextHash,
        must_change_password: false,
        token_version: nextTokenVersion,
      },
      select: USER_PUBLIC_SELECT,
    });

    // Invalidate any pending self-service password reset tokens
    const resetTokenDelegate = (prisma as any).passwordResetToken;
    if (resetTokenDelegate && typeof resetTokenDelegate.updateMany === 'function') {
      await resetTokenDelegate.updateMany({
        where: { user_id: user.id, used_at: null },
        data: { used_at: new Date() },
      });
    }

    const freshToken = signSessionToken({
      id: updatedUser.id,
      username: updatedUser.username,
      role: updatedUser.role,
      token_version: nextTokenVersion,
    });

    return {
      user: sanitizeUserRecord(updatedUser),
      token: freshToken,
    };
  }

  /**
   * Public recovery configuration (`GET /api/auth/recovery-config`).
   */
  static getRecoveryConfig() {
    return getRecoveryConfig(process.env);
  }

  /**
   * Pluggable SMTP Self-Service Forgot Password (`POST /api/auth/forgot-password`).
   * - If SMTP is unconfigured: returns HTTP 503 directing the member to the Sports Complex Desk.
   * - If SMTP is configured: always returns the same generic 200 message to prevent email enumeration.
   *   For existing ACTIVE users, invalidates prior unused tokens, stores ONLY the SHA-256 token hash
   *   with a 15-minute expiry, and sends the reset link directly via configured SMTP.
   */
  static async forgotPassword(input: ForgotPasswordInput) {
    if (!isSmtpConfigured(process.env)) {
      const config = getRecoveryConfig(process.env);
      throw new AppError(
        `Self-service email password recovery is currently unavailable. Please contact the Kannur City Police Sports Complex Office Desk (${config.desk_phone}, ${config.desk_hours}) for a verified desk password reset.`,
        503,
        'SMTP_NOT_CONFIGURED',
        config
      );
    }

    const cutoff24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    if (typeof (prisma.passwordResetToken as any).deleteMany === 'function') {
      await prisma.passwordResetToken
        .deleteMany({
          where: {
            expires_at: { lt: cutoff24h },
          },
        })
        .catch(() => {});
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        id: true,
        username: true,
        full_name: true,
        email: true,
        account_status: true,
      },
    });

    if (user && user.email && user.account_status === AccountStatus.ACTIVE) {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);

      // Invalidate any prior unused reset tokens for this user
      await prisma.passwordResetToken.updateMany({
        where: {
          user_id: user.id,
          used_at: null,
        },
        data: {
          used_at: now,
        },
      });

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashResetToken(rawToken);

      await prisma.passwordResetToken.create({
        data: {
          user_id: user.id,
          token_hash: tokenHash,
          expires_at: expiresAt,
        },
      });

      const resetUrl = `${getAppBaseUrl(process.env)}/reset-password?token=${encodeURIComponent(
        rawToken
      )}`;

      await sendPasswordResetEmail(
        {
          to: user.email,
          fullName: user.full_name,
          username: user.username,
          resetUrl,
          expiresInMinutes: PASSWORD_RESET_TTL_MINUTES,
        },
        process.env
      );
    }

    return {
      message: GENERIC_FORGOT_PASSWORD_MESSAGE,
    };
  }

  /**
   * Completes self-service password reset (`POST /api/auth/reset-password`).
   * Verifies single-use, unexpired SHA-256 hashed token, updates password, marks token used,
   * clears `must_change_password`, and increments `token_version` to revoke all existing sessions.
   */
  static async resetPassword(input: ResetPasswordInput) {
    const tokenHash = hashResetToken(input.token);

    const tokenRecord = await prisma.passwordResetToken.findUnique({
      where: { token_hash: tokenHash },
    });

    const now = new Date();
    if (
      !tokenRecord ||
      tokenRecord.used_at !== null ||
      new Date(tokenRecord.expires_at).getTime() <= now.getTime()
    ) {
      throw new AppError(
        'This password reset link is invalid or has expired. Please request a new reset link.',
        400,
        'INVALID_OR_EXPIRED_RESET_TOKEN'
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: tokenRecord.user_id },
      select: {
        id: true,
        account_status: true,
        token_version: true,
      },
    });

    if (!user || user.account_status !== AccountStatus.ACTIVE) {
      throw new AppError(
        'This password reset link is invalid or has expired. Please contact the Sports Complex Desk.',
        400,
        'INVALID_OR_EXPIRED_RESET_TOKEN'
      );
    }

    const nextHash = await hashPassword(input.new_password);

    await prisma.$transaction(async (tx) => {
      const claimTime = new Date();
      const claimed = await tx.passwordResetToken.updateMany({
        where: {
          id: tokenRecord.id,
          used_at: null,
          expires_at: { gt: claimTime },
        },
        data: { used_at: claimTime },
      });

      if (claimed.count !== 1) {
        throw new AppError(
          'This password reset link is invalid or has expired. Please request a new reset link.',
          400,
          'INVALID_OR_EXPIRED_RESET_TOKEN'
        );
      }

      await tx.passwordResetToken.updateMany({
        where: {
          user_id: user.id,
          used_at: null,
        },
        data: { used_at: claimTime },
      });

      const currentUser = await tx.user.findUnique({
        where: { id: user.id },
        select: { token_version: true },
      });
      const nextTokenVersion = Number(currentUser?.token_version ?? user.token_version ?? 0) + 1;

      await tx.user.update({
        where: { id: user.id },
        data: {
          password_hash: nextHash,
          must_change_password: false,
          token_version: nextTokenVersion,
        },
      });
    });

    return {
      message:
        'Your password has been reset successfully. Please sign in with your new password.',
    };
  }

  /**
   * Fetches the currently authenticated user's profile (strictly excluding `admin_receipt_no`).
   */
  static async getMe(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: USER_PUBLIC_SELECT,
    });

    if (!user) {
      throw new AppError('Authenticated user record not found.', 404, 'USER_NOT_FOUND');
    }

    return sanitizeUserRecord(user);
  }

  /**
   * Fetches the logged-in member's IST-aware membership renewal summary for `/api/auth/me`
   * without exposing `admin_receipt_no` or altering the strict `data.user` key allowlist.
   */
  static async getMembershipRenewalSummary(userId: string) {
    const membershipDelegate = (prisma as any).membership;
    if (!membershipDelegate || typeof membershipDelegate.findMany !== 'function') {
      return null;
    }

    const list: any[] = await membershipDelegate.findMany({
      where: { user_id: userId },
      include: { facility: true },
      orderBy: { created_at: 'desc' },
    });

    const primary = selectPrimaryMembershipForRenewal(list);
    if (!primary) return null;

    const spec = getOfficialRenewalPlanSpec(primary.facility?.code, primary.duration_months);
    return {
      membership_id: primary.id,
      pass_code: primary.pass_code,
      facility_code: primary.facility?.code ?? 'SYNTHETIC_TRACK',
      facility_name: primary.facility?.name ?? 'Synthetic Athletic Track',
      plan_label: spec.planLabel,
      duration_months: primary.duration_months,
      session_window: primary.session_window,
      status: primary.status,
      start_date: primary.start_date ? formatDateOnly(new Date(primary.start_date)) : null,
      valid_until: primary._renewal.valid_until,
      renewal_status: primary._renewal.renewal_status,
      days_remaining: primary._renewal.days_remaining,
      days_overdue: primary._renewal.days_overdue,
    };
  }

  /**
   * Returns `{ membership_id, pass_code }` if the logged-in member has an active/enrolled
   * membership whose official ID card has not yet been downloaded/saved (`id_card_saved_at === null`).
   * Used to enforce the mandatory post-membership "Save ID Card" gate without blocking non-members.
   */
  static async getPendingIdCardSave(
    userId: string
  ): Promise<{ membership_id: string; pass_code: string } | null> {
    const membershipDelegate = (prisma as any).membership;
    if (!membershipDelegate || typeof membershipDelegate.findMany !== 'function') {
      return null;
    }

    const list: any[] = await membershipDelegate.findMany({
      where: { user_id: userId },
      orderBy: { created_at: 'desc' },
    });

    const pending = list.find(
      (m) =>
        (m.status === MembershipStatus.ACTIVE || m.status === MembershipStatus.EXPIRED) &&
        (m.id_card_saved_at === null || m.id_card_saved_at === undefined)
    );

    if (!pending) return null;
    return {
      membership_id: pending.id,
      pass_code: pending.pass_code,
    };
  }

  /**
   * Updates the currently authenticated user's benign profile & onboarding fields
   * (Gender, Date of Birth, Residential Address, Employment/Track Profile, optional photo_data_url).
   * Strictly excludes role escalation, mobile/OTP, and Government ID numbers.
   */
  static async updateProfile(userId: string, input: UpdateProfileInput) {
    const existingUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });

    if (!existingUser) {
      throw new AppError('Authenticated user record not found.', 404, 'USER_NOT_FOUND');
    }

    const normalizedEmail =
      input.email === undefined
        ? undefined
        : typeof input.email === 'string' && input.email.trim().length > 0
          ? input.email.trim().toLowerCase()
          : null;

    const currentNormalizedEmail = existingUser.email?.trim().toLowerCase() ?? null;

    if (normalizedEmail && normalizedEmail !== currentNormalizedEmail) {
      const emailOwner = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true },
      });
      if (emailOwner && emailOwner.id !== userId) {
        throw new AppError(
          `Email '${normalizedEmail}' is already associated with an existing account.`,
          409,
          'EMAIL_ALREADY_EXISTS'
        );
      }
    }

    const updateData: Record<string, unknown> = {};
    const assignIfDefined = <K extends keyof UpdateProfileInput>(key: K) => {
      if (input[key] !== undefined) {
        updateData[key] = input[key];
      }
    };

    assignIfDefined('full_name');
    if (normalizedEmail !== undefined) {
      updateData.email = normalizedEmail;
    }
    assignIfDefined('photo_data_url');
    assignIfDefined('gender');
    assignIfDefined('date_of_birth');
    assignIfDefined('parent_name');
    assignIfDefined('present_address');
    assignIfDefined('city_locality');
    assignIfDefined('pin_code');
    assignIfDefined('permanent_address');
    assignIfDefined('designation');
    assignIfDefined('office_address');
    assignIfDefined('track_purpose');
    assignIfDefined('is_registered_sportsperson');
    assignIfDefined('sport_discipline');
    assignIfDefined('association_details');

    if (input.is_registered_sportsperson === false) {
      updateData.sport_discipline = null;
      updateData.association_details = null;
    }

    const updatedUser = await prisma.user.update({
      where: { id: userId },
      data: updateData,
      select: USER_PUBLIC_SELECT,
    });

    return sanitizeUserRecord(updatedUser, {
      includePhotoDataUrl: input.photo_data_url !== undefined,
    });
  }
}
