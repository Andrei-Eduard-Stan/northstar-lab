// Helpers for exercise checks: outcomes, the learner's audited actions, CSV
// files they produced, and lookups that tolerate a changed lab.

import { userBySam } from "../directory";
import type { CheckOutcome, LabFiles } from "../learning-types";
import type { AuditEntry, AuditSource, UserObject, World } from "../types";

export const pass = (evidence: string): CheckOutcome => ({ passed: true, evidence });
export const fail = (evidence: string): CheckOutcome => ({ passed: false, evidence });
export const outcome = (passed: boolean, yes: string, no: string): CheckOutcome => (passed ? pass(yes) : fail(no));

/** Successful audited actions matching an operation (and optionally a source or target id). */
export function did(actions: AuditEntry[], operation: string | RegExp, options: { source?: AuditSource | AuditSource[]; targetId?: string; target?: RegExp } = {}): AuditEntry[] {
  const sources = options.source === undefined ? null : Array.isArray(options.source) ? options.source : [options.source];
  return actions.filter(
    (a) =>
      a.outcome === "Success" &&
      (typeof operation === "string" ? a.operation === operation : operation.test(a.operation)) &&
      (!sources || sources.includes(a.source)) &&
      (!options.targetId || a.targetId === options.targetId) &&
      (!options.target || options.target.test(a.target)),
  );
}

export const ids = (ctx: Record<string, string>, key: string): string[] => (ctx[key] ? ctx[key].split(",").filter(Boolean) : []);

export function userById(world: World, id: string): UserObject | undefined {
  const u = world.users[id];
  return u && u.kind === "user" ? u : undefined;
}

export function requireUser(draft: World, sam: string): UserObject {
  const u = userBySam(draft, sam);
  if (!u) throw new Error(`The account ${sam} no longer exists in this lab. Reset the lab (Lab Control) to restore it.`);
  return u;
}

/** People in a department, in a stable order (the same lab always picks the same people). */
export function peopleIn(world: World, department: string, filter: (u: UserObject) => boolean = () => true): UserObject[] {
  return Object.values(world.users)
    .filter((u) => u.kind === "user" && u.accountType === "person" && u.department === department && filter(u))
    .sort((a, b) => a.sam.localeCompare(b.sam));
}

/** Parse CSV text (quoted fields, commas, doubled quotes) into a header and rows. */
export function parseCsv(text: string): { header: string[]; rows: Record<string, string>[] } {
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === ",") {
      record.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i += 1;
      record.push(field);
      if (record.some((f) => f !== "")) records.push(record);
      record = [];
      field = "";
    } else field += c;
  }
  record.push(field);
  if (record.some((f) => f !== "")) records.push(record);
  // Export-Csv in Windows PowerShell 5.1 writes a #TYPE line first.
  if (records[0]?.[0]?.startsWith("#TYPE")) records.shift();
  const header = (records.shift() ?? []).map((h) => h.trim());
  return { header, rows: records.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()]))) };
}

/** A file in C:\Lab, matched without regard to case. */
export function findFile(files: LabFiles, name: string): { name: string; content: string } | null {
  const real = files.list().find((n) => n.toLowerCase() === name.toLowerCase());
  const content = real ? files.read(real) : null;
  return real && content !== null ? { name: real, content } : null;
}

/** The file was created or saved after the exercise started (compared with the snapshot taken then). */
export function writtenSince(files: LabFiles, name: string, snapshot: Record<string, string>): boolean {
  const m = files.modified(name);
  return m !== null && snapshot[name.toLowerCase()] !== m;
}

/** Compare two sets of names: what's missing from the produced list and what shouldn't be there. */
export function setDiff(expected: string[], actual: string[]): { missing: string[]; extra: string[] } {
  const e = new Set(expected.map((x) => x.toLowerCase()));
  const a = new Set(actual.map((x) => x.toLowerCase()));
  return { missing: expected.filter((x) => !a.has(x.toLowerCase())), extra: actual.filter((x) => !e.has(x.toLowerCase())) };
}

export const list = (items: string[], max = 6) => (items.length <= max ? items.join(", ") : `${items.slice(0, max).join(", ")} and ${items.length - max} more`);
