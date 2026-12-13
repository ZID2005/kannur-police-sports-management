import { AppError } from './AppError';

/**
 * Converts a 24-hour 'HH:MM' or 'HH:MM:SS' string (including end-of-day '24:00')
 * into a UTC Date object compatible with Prisma's `@db.Time(0)` PostgreSQL `TIME` column.
 */
export function parseTimeToDate(timeStr: string): Date {
  const trimmed = timeStr.trim();
  if (trimmed === '24:00' || trimmed === '24:00:00') {
    return new Date('1970-01-02T00:00:00.000Z');
  }
  const normalized = trimmed.length === 5 ? `${trimmed}:00` : trimmed;
  return new Date(`1970-01-01T${normalized}.000Z`);
}

/**
 * Returns true if a Prisma `@db.Time(0)` Date object represents end-of-day midnight (`24:00`),
 * covering both the in-memory representation (`1970-01-02T00:00:00.000Z`) and real PostgreSQL
 * `TIME '00:00:00'` (`1970-01-01T00:00:00.000Z`) whenever the paired start time is after `00:00`.
 */
export function isMidnightEndDate(endDate: Date, startDate?: Date): boolean {
  if (
    endDate.getUTCFullYear() === 1970 &&
    endDate.getUTCMonth() === 0 &&
    endDate.getUTCDate() > 1 &&
    endDate.getUTCHours() === 0 &&
    endDate.getUTCMinutes() === 0
  ) {
    return true;
  }

  if (
    endDate.getUTCFullYear() === 1970 &&
    endDate.getUTCMonth() === 0 &&
    endDate.getUTCDate() === 1 &&
    endDate.getUTCHours() === 0 &&
    endDate.getUTCMinutes() === 0 &&
    endDate.getUTCSeconds() === 0
  ) {
    if (!startDate) return true;
    return (
      startDate.getUTCHours() > 0 ||
      startDate.getUTCMinutes() > 0 ||
      startDate.getUTCSeconds() > 0
    );
  }

  return false;
}

/**
 * Formats a Prisma `@db.Time(0)` Date object back to 'HH:MM' string.
 * Preserves midnight end-of-day ('1970-01-02T00:00:00.000Z') as '24:00'.
 */
export function formatDateToTime(date: Date): string {
  if (
    date.getUTCFullYear() === 1970 &&
    date.getUTCMonth() === 0 &&
    date.getUTCDate() > 1 &&
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0
  ) {
    return '24:00';
  }
  return date.toISOString().slice(11, 16);
}

/**
 * Formats a Prisma `@db.Time(0)` end/closing Date object back to 'HH:MM',
 * consistently normalizing real PostgreSQL `TIME '00:00:00'` (`1970-01-01T00:00:00.000Z`)
 * to `'24:00'` whenever the paired start time is strictly after `00:00`.
 */
export function formatEndDateToTime(endDate: Date, startDate?: Date): string {
  if (isMidnightEndDate(endDate, startDate)) {
    return '24:00';
  }
  return formatDateToTime(endDate);
}

/**
 * Parses a 'YYYY-MM-DD' date string into a UTC midnight Date object
 * compatible with Prisma's `@db.Date` PostgreSQL `DATE` column.
 */
export function parseDateOnly(dateStr: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new AppError(
      `Invalid date format '${dateStr}'. Expected 'YYYY-MM-DD'.`,
      400,
      'INVALID_DATE_FORMAT'
    );
  }
  const date = new Date(`${dateStr}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateStr) {
    throw new AppError(
      `Invalid calendar date '${dateStr}'.`,
      400,
      'INVALID_DATE_VALUE'
    );
  }
  return date;
}

/**
 * Formats a Prisma `@db.Date` Date object to 'YYYY-MM-DD'.
 */
export function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const IST_OFFSET_MS = 330 * 60 * 1000; // Asia/Kolkata fixed UTC+05:30 (no DST)

export type PastCutoffMode = 'START_TIME' | 'END_TIME';

/**
 * Returns the current calendar date ('YYYY-MM-DD') and elapsed minutes since 00:00 (0..1439)
 * strictly in Asia/Kolkata (IST, UTC+05:30), completely independent of server OS timezone.
 * Uses fixed +05:30 arithmetic (IST has no DST), ensuring deterministic behavior under
 * fake timers (`vi.useFakeTimers()` / `vi.setSystemTime()`).
 */
export function getCurrentIstDateAndMinutes(now: Date = new Date()): {
  todayIst: string;
  nowIstMinutes: number;
  hours: number;
  minutes: number;
} {
  const istShifted = new Date(now.getTime() + IST_OFFSET_MS);
  const year = istShifted.getUTCFullYear();
  const month = String(istShifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(istShifted.getUTCDate()).padStart(2, '0');
  const hours = istShifted.getUTCHours();
  const minutes = istShifted.getUTCMinutes();
  return {
    todayIst: `${year}-${month}-${day}`,
    nowIstMinutes: hours * 60 + minutes,
    hours,
    minutes,
  };
}

/**
 * Returns today's calendar date ('YYYY-MM-DD') strictly in Asia/Kolkata (IST),
 * preventing UTC off-by-one date drift between 00:00 and 05:30 IST.
 */
export function getTodayIstDateStr(now: Date = new Date()): string {
  return getCurrentIstDateAndMinutes(now).todayIst;
}

/**
 * Returns the 4-digit Indian Financial Year code in Asia/Kolkata (IST),
 * running April 1 through March 31:
 * - Apr 1, 2026 .. Mar 31, 2027 -> "2627"
 * - Apr 1, 2027 .. Mar 31, 2028 -> "2728"
 */
export function getIndianFinancialYearCodeIst(date: Date = new Date()): string {
  const { todayIst } = getCurrentIstDateAndMinutes(date);
  const year = Number(todayIst.slice(0, 4));
  const month = Number(todayIst.slice(5, 7)); // 1..12
  const fyStartYear = month >= 4 ? year : year - 1;
  const fyEndYear = fyStartYear + 1;
  return `${String(fyStartYear % 100).padStart(2, '0')}${String(fyEndYear % 100).padStart(2, '0')}`;
}

/**
 * Determines whether a booking date / time window has passed under strict IST rules:
 * - Any calendar date before `todayIst` (`dateStr < todayIst`) is ALWAYS past.
 * - Any calendar date after `todayIst` (`dateStr > todayIst`) is NEVER past.
 * - On `todayIst`:
 *   - `'START_TIME'` (hourly slots, 90-min slots, Athletic Meet, Tournament Hire):
 *     past once `startMinutes <= nowIstMinutes` (slot has started or passed).
 *   - `'END_TIME'` (shared Walking & Running Track check-in windows):
 *     allowed while upcoming or in progress; past once `endMinutes <= nowIstMinutes`.
 */
export function isSlotWindowPastIst(params: {
  dateStr: string;
  startTimeStr: string;
  endTimeStr?: string;
  mode?: PastCutoffMode;
  now?: Date;
}): {
  isPast: boolean;
  isPastDate: boolean;
  todayIst: string;
  nowIstMinutes: number;
} {
  const { todayIst, nowIstMinutes } = getCurrentIstDateAndMinutes(params.now);
  if (params.dateStr < todayIst) {
    return { isPast: true, isPastDate: true, todayIst, nowIstMinutes };
  }
  if (params.dateStr > todayIst) {
    return { isPast: false, isPastDate: false, todayIst, nowIstMinutes };
  }

  const mode = params.mode ?? 'START_TIME';
  if (mode === 'END_TIME') {
    const startMins = timeToMinutes(params.startTimeStr);
    const endMinutes = params.endTimeStr
      ? endTimeToMinutes(params.endTimeStr, startMins)
      : startMins;
    return {
      isPast: endMinutes <= nowIstMinutes,
      isPastDate: false,
      todayIst,
      nowIstMinutes,
    };
  }

  const startMinutes = timeToMinutes(params.startTimeStr);
  return {
    isPast: startMinutes <= nowIstMinutes,
    isPastDate: false,
    todayIst,
    nowIstMinutes,
  };
}

/**
 * Converts a 24-hour 'HH:MM' string (00:00 through 24:00) into minutes since 00:00.
 */
export function timeToMinutes(timeStr: string): number {
  const trimmed = timeStr.trim();
  if (trimmed === '24:00' || trimmed === '24:00:00') {
    return 1440;
  }
  const parts = trimmed.split(':');
  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  if (
    Number.isNaN(hours) ||
    Number.isNaN(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    throw new AppError(
      `Invalid time value '${timeStr}'. Expected 24-hour 'HH:MM' (up to '24:00').`,
      400,
      'INVALID_TIME_FORMAT'
    );
  }
  return hours * 60 + minutes;
}

/**
 * Converts a 24-hour end/closing 'HH:MM' string into minutes since 00:00,
 * interpreting both `'24:00'` and `'00:00'` as end-of-day midnight (`1440`)
 * whenever `startMins` is strictly greater than `0` (matching PostgreSQL
 * `CHECK (end > start OR (end = TIME '00:00:00' AND start > TIME '00:00:00'))`).
 * Rejects `00:00` -> `00:00` / `00:00` -> `24:00` by returning `0` so `endMins <= startMins`.
 */
export function endTimeToMinutes(endTimeStr: string, startMins?: number): number {
  const trimmed = endTimeStr.trim();
  const isMidnightToken =
    trimmed === '24:00' ||
    trimmed === '24:00:00' ||
    trimmed === '00:00' ||
    trimmed === '00:00:00';

  if (isMidnightToken) {
    if (startMins !== undefined && startMins <= 0) {
      return 0;
    }
    return 1440;
  }

  return timeToMinutes(trimmed);
}

/**
 * Normalizes an end/closing 'HH:MM' string so midnight (`'00:00'` or `'24:00'`)
 * is represented consistently as `'24:00'` whenever the paired start time is after `00:00`.
 */
export function normalizeEndTimeString(endTimeStr: string, startTimeStr?: string): string {
  const trimmed = endTimeStr.trim();
  const startMins = startTimeStr !== undefined ? timeToMinutes(startTimeStr) : undefined;
  if (endTimeToMinutes(trimmed, startMins) === 1440) {
    return '24:00';
  }
  return trimmed.length >= 5 ? trimmed.slice(0, 5) : trimmed;
}

/**
 * Converts minutes since 00:00 (0..1440) into a 24-hour 'HH:MM' string.
 */
export function minutesToTime(totalMinutes: number): string {
  if (totalMinutes === 1440) return '24:00';
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

/**
 * Combines a `@db.Date` Date object and a `@db.Time(0)` Date object into a single UTC Date.
 * Safely rolls '24:00' over to 00:00 on the next calendar day.
 */
export function combineDateAndTime(dateObj: Date, timeObj: Date): Date {
  const datePart = formatDateOnly(dateObj);
  const timePart = formatDateToTime(timeObj);
  if (timePart === '24:00') {
    const nextDay = new Date(`${datePart}T00:00:00.000Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    return nextDay;
  }
  return new Date(`${datePart}T${timePart}:00.000Z`);
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function resolveEndTimeMs(start: Date, end: Date): number {
  if (isMidnightEndDate(end, start)) {
    return ONE_DAY_MS;
  }
  return end.getTime();
}

/**
 * Checks whether two `[start, end)` time intervals overlap.
 * Safely handles both in-memory (`1970-01-02T00:00:00.000Z`) and real PostgreSQL
 * `TIME '00:00:00'` (`1970-01-01T00:00:00.000Z`) end-of-day midnight values.
 */
export function doTimeRangesOverlap(
  startA: Date,
  endA: Date,
  startB: Date,
  endB: Date
): boolean {
  const endAMs = resolveEndTimeMs(startA, endA);
  const endBMs = resolveEndTimeMs(startB, endB);
  return startA.getTime() < endBMs && endAMs > startB.getTime();
}

export const DAY_OF_WEEK_LABELS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const IST_WEEKDAY_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Resolves the day of week (0 = Sunday .. 6 = Saturday) for a 'YYYY-MM-DD'
 * calendar date evaluated strictly in Asia/Kolkata (IST) without UTC/local drift.
 */
export function getIstDayOfWeek(dateStr: string): number {
  const parsed = parseDateOnly(dateStr);
  // Validate with explicit IST noon timestamp and fall back to exact calendar UTC day
  const istNoon = new Date(`${dateStr}T12:00:00+05:30`);
  if (!Number.isNaN(istNoon.getTime())) {
    const shortName = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
    }).format(istNoon);
    if (shortName in IST_WEEKDAY_TO_INDEX) {
      return IST_WEEKDAY_TO_INDEX[shortName];
    }
  }
  return parsed.getUTCDay();
}

/**
 * Returns true if the given 'YYYY-MM-DD' date falls on Saturday (6) or Sunday (0) in IST.
 */
export function isIstWeekend(dateStr: string): boolean {
  const dow = getIstDayOfWeek(dateStr);
  return dow === 0 || dow === 6;
}

/**
 * Calculates a member's completed age in whole years evaluated strictly against
 * today's Asia/Kolkata (IST) calendar date. Returns null if DOB is missing or invalid.
 */
export function calculateAgeYearsIst(
  dobStr?: string | null,
  now: Date = new Date()
): number | null {
  if (!dobStr || !/^\d{4}-\d{2}-\d{2}$/.test(dobStr.trim())) {
    return null;
  }
  const [dobYear, dobMonth, dobDay] = dobStr.trim().split('-').map(Number);
  if (
    !Number.isFinite(dobYear) ||
    !Number.isFinite(dobMonth) ||
    !Number.isFinite(dobDay) ||
    dobMonth < 1 ||
    dobMonth > 12 ||
    dobDay < 1 ||
    dobDay > 31
  ) {
    return null;
  }
  const todayIst = getTodayIstDateStr(now);
  const [todayYear, todayMonth, todayDay] = todayIst.split('-').map(Number);
  let age = todayYear - dobYear;
  if (todayMonth < dobMonth || (todayMonth === dobMonth && todayDay < dobDay)) {
    age -= 1;
  }
  return age >= 0 && age <= 130 ? age : null;
}


