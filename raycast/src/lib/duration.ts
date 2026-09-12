/**
 * Pure time helpers. Nothing here starts a timer or does background work: the
 * helper daemon owns the deadline and the extension only formats what it
 * reports.
 */

const RELATIVE_PATTERN = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?$/i;
const CLOCK_PATTERN = /^(\d{1,2}):(\d{2})$/;
const MINUTES_ONLY_PATTERN = /^(\d+)$/;

export class DurationFormatError extends Error {
  constructor(input: string) {
    super(`Cannot read "${input}". Use 30m, 2h, 1h30m, or 17:30.`);
    this.name = "DurationFormatError";
  }
}

/**
 * Turns a duration or clock time into Unix epoch seconds.
 * Accepts `90` (minutes), `30m`, `2h`, `1h30m`, and `17:30`.
 * A clock time that already passed today means the same time tomorrow.
 */
export function parseDuration(input: string, now: Date = new Date()): number {
  const text = input.trim().toLowerCase();
  if (text.length === 0) {
    throw new DurationFormatError(input);
  }

  const clock = CLOCK_PATTERN.exec(text);
  if (clock) {
    const hours = Number(clock[1]);
    const minutes = Number(clock[2]);
    if (hours > 23 || minutes > 59) {
      throw new DurationFormatError(input);
    }

    const target = new Date(now);
    target.setHours(hours, minutes, 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return Math.floor(target.getTime() / 1000);
  }

  const minutesOnly = MINUTES_ONLY_PATTERN.exec(text);
  if (minutesOnly) {
    return addMinutes(now, Number(minutesOnly[1]), input);
  }

  const relative = RELATIVE_PATTERN.exec(text);
  if (relative && (relative[1] !== undefined || relative[2] !== undefined)) {
    const hours = Number(relative[1] ?? 0);
    const minutes = Number(relative[2] ?? 0);
    return addMinutes(now, hours * 60 + minutes, input);
  }

  throw new DurationFormatError(input);
}

function addMinutes(now: Date, minutes: number, input: string): number {
  if (minutes <= 0) {
    throw new DurationFormatError(input);
  }
  return Math.floor(now.getTime() / 1000) + minutes * 60;
}

/** Renders a deadline as a local clock time, for example "15:30". */
export function formatUntil(until: number): string {
  return new Date(until * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** Renders a preset length as a short label, for example "1 h 30 min". */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;

  if (hours === 0) {
    return `${remainder} min`;
  }
  if (remainder === 0) {
    return `${hours} h`;
  }
  return `${hours} h ${remainder} min`;
}

export const BLOCK_PRESETS_IN_MINUTES = [30, 60, 120, 240, 480];
