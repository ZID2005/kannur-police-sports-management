import { CourtPartition } from '@prisma/client';
import { z } from 'zod';

const time24hRegex = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

export const bookingActivityModeSchema = z.enum([
  'REGULAR',
  'ATHLETIC_MEET',
  'TRACK_CHECKIN',
  'TOURNAMENT_HIRE',
]);

export const reserveSlotSchema = z
  .object({
    facility_code: z
      .string({ required_error: 'facility_code is required.' })
      .trim()
      .min(2, 'facility_code must be at least 2 characters.')
      .max(64, 'facility_code cannot exceed 64 characters.')
      .regex(
        /^[A-Za-z0-9_-]+$/,
        'facility_code may only contain letters, numbers, underscores, and hyphens.'
      )
      .transform((val) => val.toUpperCase()),
    booking_date: z
      .string({ required_error: 'booking_date (YYYY-MM-DD) is required.' })
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "booking_date must be in 'YYYY-MM-DD' format."),
    activity_mode: bookingActivityModeSchema.optional().default('REGULAR'),
    start_time: z
      .string()
      .trim()
      .regex(time24hRegex, "start_time must be in 24-hour 'HH:MM' format.")
      .optional(),
    end_time: z
      .string()
      .trim()
      .regex(time24hRegex, "end_time must be in 24-hour 'HH:MM' format (up to '24:00').")
      .optional(),
    duration_hours: z.coerce
      .number()
      .int('duration_hours must be a whole number of hours.')
      .min(1, 'duration_hours must be at least 1 hour.')
      .max(12, 'duration_hours cannot exceed 12 hours.')
      .optional(),
    court_partition: z.nativeEnum(CourtPartition).optional().default(CourtPartition.FULL),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.activity_mode === 'REGULAR' && !data.start_time) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['start_time'],
        message: 'start_time (HH:MM) is required for regular slot bookings.',
      });
    }
  });

export const bookingIdParamSchema = z
  .object({
    id: z.string().uuid('Invalid booking UUID parameter'),
  })
  .strict();

export const cancelBookingSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, 'Cancellation reason cannot be empty if provided')
      .max(500, 'Cancellation reason cannot exceed 500 characters')
      .optional(),
  })
  .strict();

export type ReserveSlotInput = z.infer<typeof reserveSlotSchema>;
export type CancelBookingInput = z.infer<typeof cancelBookingSchema>;
