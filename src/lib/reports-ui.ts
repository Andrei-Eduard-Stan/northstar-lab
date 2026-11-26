// Helpers for the Reports page (kept out of component files).

export const REPORT_ROW_LIMIT = 200;

/** Report-<id>-<yyyymmdd>.csv, dated on lab time. */
export function reportFileName(id: string, nowMs: number): string {
  return `Report-${id}-${new Date(nowMs).toISOString().slice(0, 10).replace(/-/g, "")}.csv`;
}
