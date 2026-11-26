// Display formatting for lab values (en-GB, the browser's time zone).

const dateTimeFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const relativeFormat = new Intl.RelativeTimeFormat("en-GB", { numeric: "auto" });

function toMs(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function formatDateTime(value: string | number | null | undefined, empty = "Never"): string {
  const ms = toMs(value);
  return ms === null ? empty : dateTimeFormat.format(ms);
}

export function formatDate(value: string | number | null | undefined, empty = "Never"): string {
  const ms = toMs(value);
  return ms === null ? empty : dateFormat.format(ms);
}

export function formatRelative(value: string | number | null | undefined, nowMs: number, empty = "Never"): string {
  const ms = toMs(value);
  if (ms === null) return empty;
  const diff = ms - nowMs;
  const abs = Math.abs(diff);
  if (abs < 60_000) return "just now";
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 365 * 86_400_000],
    ["month", 30 * 86_400_000],
    ["day", 86_400_000],
    ["hour", 3_600_000],
    ["minute", 60_000],
  ];
  for (const [unit, size] of units) {
    if (abs >= size) return relativeFormat.format(Math.round(diff / size), unit);
  }
  return "just now";
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
}

/** Quote a value the way you'd type it in PowerShell. */
export function psQuote(value: string): string {
  return /^[A-Za-z0-9._@-]+$/.test(value) ? value : `'${value.replace(/'/g, "''")}'`;
}
