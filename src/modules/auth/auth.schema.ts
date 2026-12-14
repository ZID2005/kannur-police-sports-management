import { Gender } from '@prisma/client';
import { z } from 'zod';
import { isValidMemberPhotoDataUrl } from '../../utils/idCardQr';
import { isStrongPassword, STRONG_PASSWORD_POLICY_MESSAGE } from '../../utils/password';

const optionalTrimmedString = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .transform((val) => (val.length === 0 ? null : val))
    .optional()
    .nullable();

const optionalDateOfBirth = z
  .string()
  .trim()
  .max(32)
  .transform((val) => (val.length === 0 ? null : val))
  .refine(
    (val) => val === null || /^\d{4}-\d{2}-\d{2}$/.test(val),
    "date_of_birth must be in 'YYYY-MM-DD' format."
  )
  .optional()
  .nullable();

const optionalPinCode = z
  .string()
  .trim()
  .max(12)
  .transform((val) => (val.length === 0 ? null : val))
  .refine((val) => val === null || /^\d{6}$/.test(val), 'pin_code must be a 6-digit Indian PIN code.')
  .optional()
  .nullable();

const optionalGender = z
  .preprocess(
    (val) => (val === '' ? null : typeof val === 'string' ? val.trim().toUpperCase() : val),
    z
      .nativeEnum(Gender, {
        errorMap: () => ({
          message: "gender must be 'MALE', 'FEMALE', or 'TRANSGENDER'.",
        }),
      })
      .nullable()
  )
  .optional();

export const PEN_NUMBER_REGEX = /^\d{6}$/;

export const strongPasswordSchema = z
  .string()
  .min(8, STRONG_PASSWORD_POLICY_MESSAGE)
  .max(128, 'Password cannot exceed 128 characters')
  .refine(isStrongPassword, STRONG_PASSWORD_POLICY_MESSAGE);

export const memberOnboardingFieldsSchema = {
  gender: optionalGender,
  date_of_birth: optionalDateOfBirth,
  parent_name: optionalTrimmedString(150),
  present_address: optionalTrimmedString(500),
  city_locality: optionalTrimmedString(120),
  pin_code: optionalPinCode,
  permanent_address: optionalTrimmedString(500),
  designation: optionalTrimmedString(150),
  office_address: optionalTrimmedString(500),
  track_purpose: optionalTrimmedString(255),
  is_registered_sportsperson: z.boolean().optional(),
  sport_discipline: optionalTrimmedString(120),
  association_details: optionalTrimmedString(200),
};

export const registerSchema = z
  .object({
    username: z.preprocess(
      (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
      z
        .string()
        .trim()
        .min(3, 'Username must be at least 3 characters')
        .max(64, 'Username cannot exceed 64 characters')
        .regex(
          /^[a-zA-Z0-9_.-]+$/,
          'Username may only contain letters, numbers, underscores, dots, and hyphens'
        )
        .transform((val) => val.toLowerCase())
        .optional()
    ),
    password: strongPasswordSchema,
    full_name: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters')
      .max(150, 'Full name cannot exceed 150 characters'),
    email: z
      .string()
      .trim()
      .email('Please provide a valid email address')
      .max(150, 'Email cannot exceed 150 characters')
      .transform((val) => val.toLowerCase())
      .optional()
      .nullable(),
    role: z
      .enum(['PUBLIC', 'GOVT_PERSONNEL'], {
        errorMap: () => ({
          message:
            "Self-registration is restricted to 'PUBLIC' or 'GOVT_PERSONNEL' roles only. Officer accounts must be provisioned by STAFF_ADMIN.",
        }),
      })
      .optional(),
    userCategory: z
      .enum(['PUBLIC', 'GOVT_PERSONNEL'], {
        errorMap: () => ({
          message:
            "Account category must be 'PUBLIC' or 'GOVT_PERSONNEL'.",
        }),
      })
      .optional(),
    penNumber: z.preprocess(
      (val) => (typeof val === 'string' ? val.trim() : val),
      z.string().max(16, 'PEN Number must be a 6-digit number.').optional().nullable()
    ),
    govtDepartment: optionalTrimmedString(200),
    profile_photo_url: z
      .string()
      .trim()
      .max(500, 'Profile photo URL cannot exceed 500 characters')
      .url('Invalid profile photo URL')
      .refine((v) => /^https?:\/\//i.test(v), 'Must be an HTTP or HTTPS URL.')
      .optional()
      .nullable(),
    ...memberOnboardingFieldsSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    const resolvedRole = data.role ?? data.userCategory ?? 'PUBLIC';
    if (resolvedRole === 'GOVT_PERSONNEL') {
      const pen = typeof data.penNumber === 'string' ? data.penNumber.trim() : '';
      if (!PEN_NUMBER_REGEX.test(pen)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['penNumber'],
          message:
            'A valid 6-digit Kerala Govt PEN Number is required for Govt / Police accounts.',
        });
      }
    }
  })
  .transform((data) => {
    const resolvedRole = data.role ?? data.userCategory ?? 'PUBLIC';
    return {
      ...data,
      role: resolvedRole,
      penNumber:
        resolvedRole === 'GOVT_PERSONNEL' && typeof data.penNumber === 'string'
          ? data.penNumber.trim()
          : null,
      govtDepartment:
        resolvedRole === 'GOVT_PERSONNEL' ? (data.govtDepartment ?? null) : null,
    };
  });

const optionalPhotoDataUrl = z
  .preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
    z
      .string()
      .transform((val) => val.replace(/\s+/g, ''))
      .superRefine((val, ctx) => {
        const result = isValidMemberPhotoDataUrl(val);
        if (!result.valid) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: result.reason || 'Invalid member photo data URL.',
          });
        }
      })
      .nullable()
  )
  .optional();

export const updateProfileSchema = z
  .object({
    full_name: z
      .string()
      .trim()
      .min(2, 'Full name must be at least 2 characters')
      .max(150, 'Full name cannot exceed 150 characters')
      .optional(),
    email: z
      .preprocess(
        (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
        z
          .string()
          .trim()
          .email('Please provide a valid email address')
          .max(150, 'Email cannot exceed 150 characters')
          .transform((val) => val.toLowerCase())
          .nullable()
      )
      .optional(),
    photo_data_url: optionalPhotoDataUrl,
    ...memberOnboardingFieldsSchema,
  })
  .strict();

export const loginSchema = z
  .object({
    identifier: z
      .string()
      .trim()
      .min(1, 'Email or username is required')
      .max(150, 'Email or username cannot exceed 150 characters')
      .transform((val) => val.toLowerCase())
      .optional(),
    username: z
      .string()
      .trim()
      .min(1, 'Email or username is required')
      .max(150, 'Email or username cannot exceed 150 characters')
      .transform((val) => val.toLowerCase())
      .optional(),
    email: z
      .string()
      .trim()
      .min(1, 'Email or username is required')
      .max(150, 'Email or username cannot exceed 150 characters')
      .transform((val) => val.toLowerCase())
      .optional(),
    password: z
      .string()
      .min(1, 'Password is required')
      .max(128, 'Password cannot exceed 128 characters'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.identifier && !data.username && !data.email) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['identifier'],
        message: 'Email or username is required',
      });
    }
  })
  .transform((data) => {
    const resolved = (data.identifier ?? data.username ?? data.email) as string;
    return {
      identifier: resolved,
      username: resolved,
      password: data.password,
    };
  });

export const changePasswordSchema = z
  .object({
    current_password: z
      .string()
      .min(1, 'Current password is required')
      .max(128, 'Password cannot exceed 128 characters'),
    new_password: strongPasswordSchema,
  })
  .strict();

export const forgotPasswordSchema = z
  .object({
    email: z
      .string({ required_error: 'Email address is required.' })
      .trim()
      .email('Please provide a valid email address.')
      .max(150)
      .transform((val) => val.toLowerCase()),
  })
  .strict();

export const resetPasswordSchema = z
  .object({
    token: z
      .string({ required_error: 'Reset token is required.' })
      .trim()
      .min(16, 'Password reset token is invalid or missing.')
      .max(256, 'Password reset token is invalid.'),
    new_password: strongPasswordSchema,
  })
  .strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
