/**
 * Zero-dependency client-side RFC 5545 (.ics) calendar export utility.
 * Formats Kannur City Police Sports Complex bookings with Asia/Kolkata (IST) VTIMEZONE.
 */

export const DEFAULT_SPORTS_COMPLEX_LOCATION = 'Kannur City Police Sports Complex';

export interface CalendarBookingInput {
  bookingReference: string;
  venueName: string;
  courtModeLabel: string;
  courtPartition?: string;
  /** Preferred ISO date string in 'YYYY-MM-DD' format */
  bookingDateIso?: string;
  /** Preferred 24-hour start time string in 'HH:MM' format */
  startTime?: string;
  /** Preferred 24-hour end time string in 'HH:MM' format */
  endTime?: string;
  /** Fallback human-readable date label (e.g. 'Sun, 22 Nov 2026') */
  dateLabel?: string;
  /** Fallback human-readable slot label (e.g. '06:00 PM – 07:00 PM') */
  timeSlotLabel?: string;
  receiptNo?: string | null;
  status?: string;
  location?: string;
  /** Optional deterministic timestamp for unit testing */
  dtStamp?: Date;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

/**
 * Escapes RFC 5545 TEXT property values (Section 3.3.11).
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * Folds an RFC 5545 content line at 75 octets with CRLF + single space (Section 3.1).
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) {
    return line;
  }

  const segments: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    const limit = segments.length === 0 ? 75 : 74; // Continuation lines start with 1-byte space
    if (currentBytes + chBytes > limit && current.length > 0) {
      segments.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    segments.push(current);
  }
  return segments.join('\r\n ');
}

function parse12hTo24h(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) {
    const m24 = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m24) return null;
    const hh = Number.parseInt(m24[1], 10);
    const mm = Number.parseInt(m24[2], 10);
    if (hh === 24 && mm === 0) return '24:00';
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
  let hh = Number.parseInt(m[1], 10);
  const mm = Number.parseInt(m[2], 10);
  const meridian = m[3].toUpperCase();
  if (hh < 1 || hh > 12 || mm < 0 || mm > 59) return null;
  if (meridian === 'AM') {
    hh = hh === 12 ? 0 : hh;
  } else {
    hh = hh === 12 ? 12 : hh + 12;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function resolveDateIso(input: CalendarBookingInput): string {
  if (input.bookingDateIso && /^\d{4}-\d{2}-\d{2}$/.test(input.bookingDateIso.slice(0, 10))) {
    return input.bookingDateIso.slice(0, 10);
  }

  if (input.dateLabel) {
    // Handles labels like "Sun, 22 Nov 2026" or "22 Nov 2026"
    const match = input.dateLabel.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*,?\s+(\d{4})/);
    if (match) {
      const day = String(Number.parseInt(match[1], 10)).padStart(2, '0');
      const month = MONTH_MAP[match[2].toLowerCase()];
      const year = match[3];
      if (month) {
        return `${year}-${month}-${day}`;
      }
    }
    const parsed = new Date(input.dateLabel);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
  }

  const now = input.dtStamp ?? new Date();
  return now.toISOString().slice(0, 10);
}

function resolveTimeRange(input: CalendarBookingInput): { start: string; end: string } {
  const directStart = input.startTime ? parse12hTo24h(input.startTime) : null;
  const directEnd = input.endTime ? parse12hTo24h(input.endTime) : null;
  if (directStart && directEnd) {
    return { start: directStart, end: directEnd };
  }

  if (input.timeSlotLabel) {
    const parts = input.timeSlotLabel.split(/[–—-]/).map((s) => s.trim());
    if (parts.length >= 2) {
      const parsedStart = parse12hTo24h(parts[0]);
      const parsedEnd = parse12hTo24h(parts[1]);
      if (parsedStart && parsedEnd) {
        return { start: parsedStart, end: parsedEnd };
      }
    }
  }

  return { start: directStart ?? '06:00', end: directEnd ?? '07:00' };
}

function formatUtcStamp(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const dt = new Date(`${isoDate}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function formatLocalIcsDateTime(isoDate: string, hhmm: string): string {
  const compactDate = isoDate.replace(/-/g, '');
  const compactTime = hhmm.replace(/:/g, '').slice(0, 4).padEnd(4, '0');
  return `${compactDate}T${compactTime}00`;
}

function mapBookingStatusToIcsStatus(status?: string): 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED' {
  if (status === 'CANCELLED' || status === 'REFUNDED') return 'CANCELLED';
  if (status === 'PENDING_PAYMENT') return 'TENTATIVE';
  return 'CONFIRMED';
}

export function buildCalendarFilename(bookingReference: string): string {
  const safeRef = bookingReference.trim().replace(/[^A-Za-z0-9_-]+/g, '-') || 'kcp-booking';
  return `${safeRef}.ics`;
}

/**
 * Generates a complete RFC 5545 `.ics` calendar string for a facility slot booking
 * in Asia/Kolkata (IST, UTC+05:30).
 */
export function buildBookingIcsContent(input: CalendarBookingInput): string {
  const rawStartDateIso = resolveDateIso(input);
  const { start: rawStart, end: rawEnd } = resolveTimeRange(input);

  const startDateIso = rawStart === '24:00' ? addDaysToIsoDate(rawStartDateIso, 1) : rawStartDateIso;
  const start = rawStart === '24:00' ? '00:00' : rawStart;

  const isMidnightEnd = rawEnd === '24:00';
  const end = isMidnightEnd ? '00:00' : rawEnd;

  const startMins = Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5));
  const endMins = Number(end.slice(0, 2)) * 60 + Number(end.slice(3, 5));
  const rollsToNextDay = isMidnightEnd || endMins <= startMins;
  const endDateIso = rollsToNextDay ? addDaysToIsoDate(startDateIso, 1) : startDateIso;

  const dtStamp = formatUtcStamp(input.dtStamp ?? new Date());
  const dtStart = formatLocalIcsDateTime(startDateIso, start);
  const dtEnd = formatLocalIcsDateTime(endDateIso, end);

  const safeRefForUid =
    input.bookingReference.trim().replace(/[^A-Za-z0-9._-]+/g, '-') || `booking-${dtStamp}`;
  const uid = `${safeRefForUid}@sports.kannurpolice.kerala.gov.in`;
  const location = input.location?.trim() || DEFAULT_SPORTS_COMPLEX_LOCATION;

  const summary = `${input.venueName} — ${input.courtModeLabel} (${input.bookingReference})`;
  const timeDisplay = rollsToNextDay ? `${start} - ${end} (+1 day)` : `${start} - ${end}`;
  const descriptionLines = [
    `Venue: ${input.venueName}`,
    `Court / Mode: ${input.courtModeLabel}`,
    `Booking Reference ID: ${input.bookingReference}`,
    ...(input.receiptNo ? [`Receipt Number: ${input.receiptNo}`] : []),
    `Time (IST): ${timeDisplay} (Asia/Kolkata)`,
    `Location: ${location}`,
    'Please arrive 10 minutes before your scheduled slot with appropriate sports footwear.',
  ];
  const description = descriptionLines.join('\n');

  const rawLines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Kannur City Police//Sports Facilities Portal//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Kolkata',
    'X-LIC-LOCATION:Asia/Kolkata',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0530',
    'TZOFFSETTO:+0530',
    'TZNAME:IST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;TZID=Asia/Kolkata:${dtStart}`,
    `DTEND;TZID=Asia/Kolkata:${dtEnd}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    `LOCATION:${escapeIcsText(location)}`,
    `STATUS:${mapBookingStatusToIcsStatus(input.status)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];

  return `${rawLines.map(foldIcsLine).join('\r\n')}\r\n`;
}

/**
 * Triggers a client-side download of the generated `.ics` calendar file.
 */
export function downloadBookingIcs(input: CalendarBookingInput): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }

  const icsContent = buildBookingIcsContent(input);
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const objectUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = buildCalendarFilename(input.bookingReference);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(objectUrl);
  return true;
}
