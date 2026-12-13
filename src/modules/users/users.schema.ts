import { z } from 'zod';
import { PEN_NUMBER_REGEX } from '../auth/auth.schema';

export const penResubmitSchema = z
  .object({
    penNumber: z
      .string({ required_error: 'A valid 6-digit Kerala Govt PEN Number is required.' })
      .trim()
      .regex(
        PEN_NUMBER_REGEX,
        'PEN Number must be a valid 6-digit Kerala Govt / SPARK Permanent Employee Number.'
      ),
    govtDepartment: z
      .string()
      .trim()
      .max(200, 'Police Station / Department cannot exceed 200 characters.')
      .transform((val) => (val.length === 0 ? null : val))
      .optional()
      .nullable(),
  })
  .strict();

export type PenResubmitInput = z.infer<typeof penResubmitSchema>;
