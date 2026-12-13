const IST_TIME_ZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60 * 1000;

function parseDateInputSafe(value?: string | Date | null): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const dt = new Date(`${trimmed}T00:00:00+05:30`);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const dt = new Date(trimmed);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/**
 * Returns today's calendar date ('YYYY-MM-DD') strictly in Asia/Kolkata (IST, UTC+05:30).
 */
export function getTodayIstIso(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Shifts a 'YYYY-MM-DD' IST calendar date string by `deltaDays` days without browser-local DST drift.
 */
export function shiftIstIsoDate(isoDate: string, deltaDays: number): string {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(isoDate.trim())
    ? new Date(`${isoDate.trim()}T00:00:00.000Z`)
    : new Date(`${getTodayIstIso()}T00:00:00.000Z`);
  if (Number.isNaN(base.getTime())) {
    return getTodayIstIso();
  }
  base.setUTCDate(base.getUTCDate() + deltaDays);
  return base.toISOString().slice(0, 10);
}

/**
 * Formats a date string or Date strictly in Asia/Kolkata (IST).
 */
export function formatIstDate(
  value?: string | Date | null,
  options: Intl.DateTimeFormatOptions = {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  },
  fallback = '—'
): string {
  const dt = parseDateInputSafe(value);
  if (!dt) return fallback;
  return dt.toLocaleDateString('en-IN', {
    ...options,
    timeZone: IST_TIME_ZONE,
  });
}

/**
 * Formats a time string or Date strictly in Asia/Kolkata (IST).
 */
export function formatIstTime(
  value?: string | Date | null,
  options: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  },
  fallback = ''
): string {
  const dt = parseDateInputSafe(value);
  if (!dt) return fallback;
  return dt.toLocaleTimeString('en-IN', {
    ...options,
    timeZone: IST_TIME_ZONE,
  });
}

/**
 * Formats a date-and-time timestamp strictly in Asia/Kolkata (IST).
 */
export function formatIstDateTime(
  value?: string | Date | null,
  options: Intl.DateTimeFormatOptions = {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  },
  fallback = '—'
): string {
  const dt = parseDateInputSafe(value);
  if (!dt) return fallback;
  return dt.toLocaleString('en-IN', {
    ...options,
    timeZone: IST_TIME_ZONE,
  });
}

/**
 * Returns a 'YYYY-MM-DD' IST file stamp suitable for CSV/PDF export filenames.
 */
export function getIstFileDateStamp(now: Date = new Date()): string {
  return getTodayIstIso(now);
}
