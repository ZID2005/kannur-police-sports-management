import nodemailer, { Transporter } from 'nodemailer';
import { env } from '../config/env';

export interface RecoveryConfig {
  smtp_enabled: boolean;
  desk_phone: string;
  desk_hours: string;
}

export interface SendPasswordResetEmailInput {
  to: string;
  fullName: string;
  username: string;
  resetUrl: string;
  expiresInMinutes: number;
}

let customTestTransport: Pick<Transporter, 'sendMail'> | null = null;

/**
 * Allows automated tests to inject a mock nodemailer transport without real SMTP traffic.
 */
export function setMailTransportForTest(transport: Pick<Transporter, 'sendMail'> | null): void {
  customTestTransport = transport;
}

/**
 * Returns true strictly when optional SMTP env vars are configured.
 * Zero external service or cost when unconfigured.
 */
export function isSmtpConfigured(rawEnv: NodeJS.ProcessEnv = process.env): boolean {
  const host = (rawEnv.SMTP_HOST ?? '').trim();
  const from = (rawEnv.SMTP_FROM ?? '').trim();
  if (!host || !from) {
    return false;
  }

  const user = (rawEnv.SMTP_USER ?? '').trim();
  const pass = (rawEnv.SMTP_PASS ?? '').trim();
  // If SMTP_USER is provided, SMTP_PASS must also be set for authenticated SMTP relays
  if (user && !pass) {
    return false;
  }

  return true;
}

/**
 * Returns public recovery configuration for the Sign In / Forgot Password UI.
 */
export function getRecoveryConfig(rawEnv: NodeJS.ProcessEnv = process.env): RecoveryConfig {
  const deskPhone =
    (rawEnv.DESK_HELPLINE_PHONE ?? '').trim() || env.DESK_HELPLINE_PHONE;
  const deskHours = (rawEnv.DESK_HOURS ?? '').trim() || env.DESK_HOURS;

  return {
    smtp_enabled: isSmtpConfigured(rawEnv),
    desk_phone: deskPhone,
    desk_hours: deskHours,
  };
}

/**
 * Resolves the base portal URL used to construct password reset links.
 */
export function getAppBaseUrl(rawEnv: NodeJS.ProcessEnv = process.env): string {
  return ((rawEnv.APP_BASE_URL ?? '').trim() || env.APP_BASE_URL).replace(/\/+$/, '');
}

function createSmtpTransport(rawEnv: NodeJS.ProcessEnv = process.env): Pick<Transporter, 'sendMail'> {
  if (customTestTransport) {
    return customTestTransport;
  }

  const host = (rawEnv.SMTP_HOST ?? '').trim();
  const port = rawEnv.SMTP_PORT ? Number.parseInt(rawEnv.SMTP_PORT, 10) : 587;
  const secure =
    rawEnv.SMTP_SECURE !== undefined
      ? rawEnv.SMTP_SECURE.trim().toLowerCase() === 'true'
      : port === 465;
  const user = (rawEnv.SMTP_USER ?? '').trim();
  const pass = (rawEnv.SMTP_PASS ?? '').trim();

  return nodemailer.createTransport({
    host,
    port: Number.isFinite(port) && port > 0 ? port : 587,
    secure,
    ...(user ? { auth: { user, pass } } : {}),
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Sends a password reset link directly FROM `SMTP_FROM` TO the member's registered email.
 */
export async function sendPasswordResetEmail(
  input: SendPasswordResetEmailInput,
  rawEnv: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const from = (rawEnv.SMTP_FROM ?? '').trim();
  if (!from || !isSmtpConfigured(rawEnv)) {
    throw new Error('SMTP mail delivery is not configured.');
  }

  const transport = createSmtpTransport(rawEnv);
  const safeName = escapeHtml(input.fullName);
  const safeUsername = escapeHtml(input.username);
  const safeUrl = escapeHtml(input.resetUrl);

  const subject = 'Kannur City Police Sports Portal — Password Reset Link';
  const text = [
    `Dear ${input.fullName},`,
    '',
    `A password reset was requested for your Kannur City Police Sports Facilities Management System account (@${input.username}).`,
    '',
    'Use the link below to set a new password:',
    input.resetUrl,
    '',
    `This link is single-use and will expire in ${input.expiresInMinutes} minutes.`,
    'If you did not request this reset, you can safely ignore this email—your existing password remains unchanged.',
    '',
    'Kannur City Police Sports Administration',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; color: #0F172A; line-height: 1.6;">
      <div style="background: #0F172A; color: #FFFFFF; padding: 20px 24px; border-radius: 12px 12px 0 0;">
        <h2 style="margin: 0; font-size: 18px;">Kannur City Police Sports Portal</h2>
        <p style="margin: 4px 0 0; font-size: 12px; color: #CBD5E1;">Password Recovery Notice</p>
      </div>
      <div style="border: 1px solid #E2E8F0; border-top: none; padding: 24px; border-radius: 0 0 12px 12px; background: #FFFFFF;">
        <p style="margin-top: 0;">Dear <strong>${safeName}</strong>,</p>
        <p>A password reset was requested for your portal account (<code>@${safeUsername}</code>).</p>
        <p style="margin: 24px 0;">
          <a href="${safeUrl}" style="display: inline-block; background: #165DF5; color: #FFFFFF; text-decoration: none; font-weight: 600; padding: 12px 22px; border-radius: 8px;">Reset Your Password</a>
        </p>
        <p style="font-size: 13px; color: #475569;">This link is single-use and expires in <strong>${input.expiresInMinutes} minutes</strong>.</p>
        <p style="font-size: 12px; color: #64748B; word-break: break-all;">If the button above does not work, copy and paste this URL into your browser:<br />${safeUrl}</p>
        <hr style="border: none; border-top: 1px solid #E2E8F0; margin: 20px 0;" />
        <p style="font-size: 12px; color: #64748B; margin-bottom: 0;">If you did not request a password reset, you can safely ignore this email.</p>
      </div>
    </div>
  `;

  await transport.sendMail({
    from,
    to: input.to,
    subject,
    text,
    html,
  });
}
