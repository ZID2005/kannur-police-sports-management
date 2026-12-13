import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { FacilityCode, SessionWindow } from '@prisma/client';
import { env } from '../config/env';
import { AppError } from './AppError';
import { getAppBaseUrl } from './mailer';

export const MEMBER_ID_CARD_QR_PURPOSE = 'MEMBER_ID_CARD_QR' as const;
export const COMPACT_QR_TOKEN_VERSION = 'kcp1' as const;
export const COMPACT_QR_SIGNATURE_LENGTH = 16;

const QR_JWT_ISSUER = 'kcp-sports-onprem';
const QR_JWT_AUDIENCE = 'kcp-gate-verify';

const COMPACT_PASS_CODE_REGEX = /^[A-Za-z0-9-]+$/;
const COMPACT_SIG_REGEX = /^[A-Za-z0-9_-]{16}$/;

export interface MemberIdCardQrClaims {
  purpose: typeof MEMBER_ID_CARD_QR_PURPOSE;
  membershipId: string;
  userId: string;
  passCode: string;
  iat?: number;
}

export type VerifiedMemberIdCardQrToken =
  | {
      format: 'COMPACT_HMAC';
      purpose: typeof MEMBER_ID_CARD_QR_PURPOSE;
      passCode: string;
      signature: string;
      membershipId?: string;
      userId?: string;
    }
  | {
      format: 'LEGACY_JWT';
      purpose: typeof MEMBER_ID_CARD_QR_PURPOSE;
      membershipId: string;
      userId: string;
      passCode: string;
      iat?: number;
    };

function getSigningSecret(): string {
  return (process.env.JWT_SECRET ?? env.JWT_SECRET).trim() || env.JWT_SECRET;
}

/**
 * Computes the 16-character base64url HMAC-SHA256 digest binding
 * `MEMBER_ID_CARD_QR:<passCode>:<membershipId>:<userId>` to `JWT_SECRET`.
 */
export function computeCompactIdCardQrSignature(params: {
  membershipId: string;
  userId: string;
  passCode: string;
}): string {
  const payload = `${MEMBER_ID_CARD_QR_PURPOSE}:${params.passCode}:${params.membershipId}:${params.userId}`;
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url')
    .slice(0, COMPACT_QR_SIGNATURE_LENGTH);
}

/**
 * Constant-time HMAC comparison for a compact `kcp1.<passCode>.<sig>` token against a live DB record.
 */
export function isCompactIdCardQrSignatureValid(params: {
  membershipId: string;
  userId: string;
  passCode: string;
  signature: string;
}): boolean {
  if (!COMPACT_SIG_REGEX.test(params.signature)) {
    return false;
  }
  const expected = computeCompactIdCardQrSignature({
    membershipId: params.membershipId,
    userId: params.userId,
    passCode: params.passCode,
  });
  const actualBuf = Buffer.from(params.signature, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Signs a compact cryptographically authenticated QR token for an official Member ID Card:
 *   `kcp1.<passCode>.<16-char base64url HMAC-SHA256>`
 * Keeps the verification URL ~70–90 chars so the printed/3D QR code stays a chunky,
 * high-scannability Version 4–6 matrix while remaining permanently valid across renewals
 * (live validity and renewal status are always queried from the database on scan).
 */
export function signMemberIdCardQrToken(params: {
  membershipId: string;
  userId: string;
  passCode: string;
}): string {
  const passCode = params.passCode.trim();
  const sig = computeCompactIdCardQrSignature({
    membershipId: params.membershipId,
    userId: params.userId,
    passCode,
  });
  return `${COMPACT_QR_TOKEN_VERSION}.${passCode}.${sig}`;
}

/**
 * Verifies a Member ID Card QR token supporting BOTH:
 * 1. Compact HMAC-SHA256 tokens (`kcp1.<passCode>.<16-char base64url sig>`) — validates strict
 *    format (and constant-time HMAC immediately when `liveRecord` is provided, or via
 *    `isCompactIdCardQrSignatureValid` after fetching the live DB row by `passCode`).
 * 2. Legacy HS256 JWT tokens with `purpose === 'MEMBER_ID_CARD_QR'` for full backward compatibility.
 *
 * Rejects tampered, malformed, or wrong-purpose tokens (including regular login JWTs)
 * with HTTP 400 `INVALID_QR_TOKEN`.
 */
export function verifyMemberIdCardQrToken(
  rawToken: string,
  liveRecord?: { membershipId: string; userId: string; passCode: string }
): VerifiedMemberIdCardQrToken {
  const token = String(rawToken ?? '').trim();
  if (!token) {
    throw new AppError(
      'Invalid or missing Member ID Card QR token.',
      400,
      'INVALID_QR_TOKEN'
    );
  }

  // 1. Compact `kcp1.<passCode>.<16-char base64url HMAC>` token
  if (token.startsWith(`${COMPACT_QR_TOKEN_VERSION}.`)) {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new AppError(
        'Invalid or tampered Member ID Card QR token. Please re-scan an official Kannur City Police Sports ID Card or look up by Pass Code.',
        400,
        'INVALID_QR_TOKEN'
      );
    }

    const [, passCode, signature] = parts;
    if (!COMPACT_PASS_CODE_REGEX.test(passCode) || !COMPACT_SIG_REGEX.test(signature)) {
      throw new AppError(
        'Invalid or tampered Member ID Card QR token. Please re-scan an official Kannur City Police Sports ID Card or look up by Pass Code.',
        400,
        'INVALID_QR_TOKEN'
      );
    }

    if (liveRecord) {
      const ok =
        liveRecord.passCode === passCode &&
        isCompactIdCardQrSignatureValid({
          membershipId: liveRecord.membershipId,
          userId: liveRecord.userId,
          passCode: liveRecord.passCode,
          signature,
        });
      if (!ok) {
        throw new AppError(
          'Invalid or tampered Member ID Card QR token. Please re-scan an official Kannur City Police Sports ID Card or look up by Pass Code.',
          400,
          'INVALID_QR_TOKEN'
        );
      }
      return {
        format: 'COMPACT_HMAC',
        purpose: MEMBER_ID_CARD_QR_PURPOSE,
        passCode,
        signature,
        membershipId: liveRecord.membershipId,
        userId: liveRecord.userId,
      };
    }

    return {
      format: 'COMPACT_HMAC',
      purpose: MEMBER_ID_CARD_QR_PURPOSE,
      passCode,
      signature,
    };
  }

  // 2. Legacy HS256 JWT token backward compatibility
  const secret = getSigningSecret();
  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      issuer: QR_JWT_ISSUER,
      audience: QR_JWT_AUDIENCE,
    }) as Partial<MemberIdCardQrClaims>;

    if (
      !decoded ||
      decoded.purpose !== MEMBER_ID_CARD_QR_PURPOSE ||
      typeof decoded.membershipId !== 'string' ||
      !decoded.membershipId.trim() ||
      typeof decoded.userId !== 'string' ||
      !decoded.userId.trim() ||
      typeof decoded.passCode !== 'string' ||
      !decoded.passCode.trim()
    ) {
      throw new Error('Invalid QR payload claims');
    }

    return {
      format: 'LEGACY_JWT',
      purpose: MEMBER_ID_CARD_QR_PURPOSE,
      membershipId: decoded.membershipId,
      userId: decoded.userId,
      passCode: decoded.passCode,
      iat: decoded.iat,
    };
  } catch {
    throw new AppError(
      'Invalid or tampered Member ID Card QR token. Please re-scan an official Kannur City Police Sports ID Card or look up by Pass Code.',
      400,
      'INVALID_QR_TOKEN'
    );
  }
}

/**
 * Builds the privacy-safe Admin Gate Verification URL embedded inside the Member ID Card QR code.
 * Citizens scanning this URL with a generic phone camera are sent to the Admin-gated page (401/403
 * unless signed in as STAFF_ADMIN), ensuring zero PII is ever leaked publicly.
 */
export function buildMemberIdCardVerificationUrl(
  qrToken: string,
  rawEnv: NodeJS.ProcessEnv = process.env
): string {
  const baseUrl = getAppBaseUrl(rawEnv);
  return `${baseUrl}/admin/verify-pass?token=${encodeURIComponent(qrToken)}`;
}

// Concise alias exports matching documentation / callers
export const signIdCardQrToken = signMemberIdCardQrToken;
export const verifyIdCardQrToken = verifyMemberIdCardQrToken;
export const buildIdCardVerificationUrl = buildMemberIdCardVerificationUrl;

/**
 * Formats a concise human-readable session slot string for the Member ID Card and Gate Verification screen.
 */
export function formatMembershipSessionSlot(
  sessionWindow: SessionWindow | string,
  facilityCode?: string | null
): string {
  if (facilityCode === FacilityCode.BADMINTON_COURT) {
    switch (sessionWindow) {
      case SessionWindow.MORNING:
        return 'Morning Batch (05:00 AM – 11:00 AM)';
      case SessionWindow.EVENING:
        return 'Evening Batch (05:30 PM – 10:00 PM)';
      default:
        return 'Allotted Indoor Batch';
    }
  }

  switch (sessionWindow) {
    case SessionWindow.MORNING:
      return 'Morning (05:30 AM – 09:00 AM)';
    case SessionWindow.EVENING:
      return 'Evening (06:00 PM – 09:00 PM)';
    case SessionWindow.BOTH:
      return 'Morning & Evening (Full Day)';
    default:
      return String(sessionWindow);
  }
}

export const MAX_PHOTO_DATA_URL_BYTES = 75 * 1024; // 75 KB ceiling (safely under 100KB Express JSON limit)
export const PHOTO_DATA_URL_REGEX =
  /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/**
 * Strictly validates an optional on-premise compressed member photo Data URL.
 * Accepts ONLY `data:image/(jpeg|png|webp);base64,...` within 75KB (or null/empty to clear).
 */
export function isValidMemberPhotoDataUrl(value: string): {
  valid: boolean;
  reason?: string;
} {
  const compact = value.replace(/\s+/g, '');
  if (!PHOTO_DATA_URL_REGEX.test(compact)) {
    return {
      valid: false,
      reason:
        'photo_data_url must be a valid base64 data URL of type image/jpeg, image/png, or image/webp.',
    };
  }

  const byteLen = Buffer.byteLength(compact, 'utf8');
  if (byteLen > MAX_PHOTO_DATA_URL_BYTES) {
    return {
      valid: false,
      reason: `photo_data_url exceeds the maximum allowed size of 75KB (${Math.ceil(byteLen / 1024)}KB provided).`,
    };
  }

  const base64Part = compact.slice(compact.indexOf(',') + 1);
  if (base64Part.length < 16) {
    return {
      valid: false,
      reason: 'photo_data_url image payload is empty or malformed.',
    };
  }

  return { valid: true };
}
