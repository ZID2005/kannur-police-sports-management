import { z } from 'zod';

function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const date = new Date(`${dateStr}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === dateStr;
}

export const facilityCodeParamSchema = z
  .object({
    code: z
      .string({ required_error: 'Facility code parameter is required.' })
      .trim()
      .min(2, 'Facility code must be at least 2 characters.')
      .max(64, 'Facility code cannot exceed 64 characters.')
      .regex(
        /^[A-Za-z0-9_-]+$/,
        'Facility code may only contain letters, numbers, underscores, and hyphens.'
      )
      .transform((val) => val.toUpperCase()),
  })
  .strict();

export const facilitySlotsQuerySchema = z
  .object({
    date: z
      .string({ required_error: "Query parameter 'date' (YYYY-MM-DD) is required." })
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Query parameter 'date' must be in 'YYYY-MM-DD' format."),
  })
  .strict();

export const facilityAvailabilitySummaryQuerySchema = z
  .object({
    start_date: z
      .string()
      .trim()
      .regex(
        /^\d{4}-\d{2}-\d{2}$/,
        "Query parameter 'start_date' must be in 'YYYY-MM-DD' format."
      )
      .refine(isValidCalendarDate, "Query parameter 'start_date' must be a valid calendar date.")
      .optional(),
    days: z.preprocess(
      (val) => {
        if (val === undefined) return 7;
        if (typeof val === 'string' && val.trim() === '') return Number.NaN;
        return Number(val);
      },
      z
        .number({
          invalid_type_error: "Query parameter 'days' must be an integer between 1 and 14.",
        })
        .int("Query parameter 'days' must be a whole number.")
        .min(1, "Query parameter 'days' must be at least 1.")
        .max(14, "Query parameter 'days' cannot exceed 14.")
    ),
  })
  .strict();

export type FacilityCodeParam = z.infer<typeof facilityCodeParamSchema>;
export type FacilitySlotsQuery = z.infer<typeof facilitySlotsQuerySchema>;
export type FacilityAvailabilitySummaryQuery = z.infer<
  typeof facilityAvailabilitySummaryQuerySchema
>;
