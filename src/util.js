// Shared helpers: strict timestamp parsing (Dhaka, +06:00) and date math.

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Strict parse of a "YYYY-MM-DDTHH:MM:SS+06:00" timestamp. Returns null if malformed. */
export function parseTs(s) {
  if (typeof s !== 'string') return null;
  const m = TS_RE.exec(s);
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m.map(Number);
  // Reject impossible calendar values (Date would roll them over otherwise).
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
  if (new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return null; // e.g. 30 February
  // Epoch ms: the string carries +06:00, so subtract 6h to get UTC.
  const ms = Date.UTC(y, mo - 1, d, h, mi, se) - 6 * 3600 * 1000;
  return { ms, hour: h, dayNum: Math.floor(Date.UTC(y, mo - 1, d) / 86400000), str: s };
}

export function isValidTs(s) {
  return parseTs(s) !== null;
}

/** Dhaka calendar day number for a "YYYY-MM-DD" date string, or null. */
export function parseDateDayNum(s) {
  if (typeof s !== 'string') return null;
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const [, y, mo, d] = m.map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return null;
  return Math.floor(Date.UTC(y, mo - 1, d) / 86400000);
}

/** Whole minutes, rounded down, between two epoch-ms values (a is later). */
export function minutesBetween(laterMs, earlierMs) {
  return Math.floor((laterMs - earlierMs) / 60000);
}
