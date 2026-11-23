export interface ParsedCron {
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly daysOfMonth: readonly number[];
  readonly months: readonly number[];
  readonly daysOfWeek: readonly number[];
  readonly domWildcard: boolean;
  readonly dowWildcard: boolean;
}

const WEEKDAY_MAP: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getTimezoneFormatter(timezone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timezone, fmt);
  }
  return fmt;
}

interface LocalDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
}

export function getLocalDateParts(date: Date, timezone: string): LocalDateParts {
  const parts = getTimezoneFormatter(timezone).formatToParts(date);
  let year = 1970;
  let month = 1;
  let day = 1;
  let weekday = 0;
  let hour = 0;
  let minute = 0;

  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'weekday':
        weekday = WEEKDAY_MAP[part.value] ?? 0;
        break;
      case 'hour':
        hour = Number(part.value) % 24;
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      default:
        break;
    }
  }

  return { year, month, day, weekday, hour, minute };
}

function parseField(raw: string, min: number, max: number, normalizeSevenToZero = false): number[] {
  const result = new Set<number>();
  const segments = raw.split(',');

  for (const segment of segments) {
    const [rangePart, stepPart] = segment.split('/');
    if (!rangePart) {
      throw new Error(`Invalid cron segment: ${segment}`);
    }
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step: ${segment}`);
    }

    let start: number;
    let end: number;

    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const [sStr, eStr] = rangePart.split('-');
      start = Number(sStr);
      end = Number(eStr);
    } else {
      start = Number(rangePart);
      end = start;
    }

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      throw new Error(`Cron field out of range [${min}, ${max}]: ${segment}`);
    }

    for (let v = start; v <= end; v += step) {
      result.add(normalizeSevenToZero && v === 7 ? 0 : v);
    }
  }

  return [...result].sort((a, b) => a - b);
}

export function parseCronExpression(cron: string): ParsedCron {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Expected 5-field cron expression, got: "${cron}"`);
  }

  const [minField, hourField, domField, monthField, dowField] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];

  return {
    minutes: parseField(minField, 0, 59),
    hours: parseField(hourField, 0, 23),
    daysOfMonth: parseField(domField, 1, 31),
    months: parseField(monthField, 1, 12),
    daysOfWeek: parseField(dowField, 0, 7, true),
    domWildcard: domField === '*',
    dowWildcard: dowField === '*',
  };
}

const MAX_CRON_HORIZON_MS = 2 * 366 * 24 * 60 * 60_000;

/**
 * Computes the next matching Date strictly after `afterDate` in `timezone`,
 * bounded by a hard 2-year horizon so impossible date combinations return `null` safely.
 */
export function computeNextCronFireAt(
  cron: string,
  timezone: string,
  afterDate: Date,
): Date | null {
  const parsed = parseCronExpression(cron);
  const minuteSet = new Set(parsed.minutes);
  const hourSet = new Set(parsed.hours);
  const domSet = new Set(parsed.daysOfMonth);
  const monthSet = new Set(parsed.months);
  const dowSet = new Set(parsed.daysOfWeek);

  const startMs = Math.floor(afterDate.getTime() / 60_000) * 60_000 + 60_000;
  const maxMs = afterDate.getTime() + MAX_CRON_HORIZON_MS;

  let cursorMs = startMs;

  while (cursorMs <= maxMs) {
    const candidate = new Date(cursorMs);
    const parts = getLocalDateParts(candidate, timezone);

    const monthOk = monthSet.has(parts.month);
    const domOk = domSet.has(parts.day);
    const dowOk = dowSet.has(parts.weekday);
    const dayOk =
      parsed.domWildcard && parsed.dowWildcard
        ? true
        : parsed.domWildcard
          ? dowOk
          : parsed.dowWildcard
            ? domOk
            : domOk || dowOk;

    if (!monthOk || !dayOk) {
      // Jump safely toward end of local day (never skipping DST day boundaries)
      const jumpHours = parts.hour < 20 ? 20 - parts.hour : 1;
      cursorMs += jumpHours * 3_600_000 - parts.minute * 60_000;
      continue;
    }

    if (!hourSet.has(parts.hour)) {
      cursorMs += (60 - parts.minute) * 60_000;
      continue;
    }

    if (!minuteSet.has(parts.minute)) {
      cursorMs += 60_000;
      continue;
    }

    return candidate;
  }

  return null;
}
