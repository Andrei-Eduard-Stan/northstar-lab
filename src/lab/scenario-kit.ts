// Shared pieces for troubleshooting scenarios: the definition shape, how a
// ticket is raised, and how analyst activity and work notes are judged.

import type { AuditEntry, CheckResult, ReviewItem, Ticket, UserObject, World } from "./types";

export interface ScenarioDefinition {
  id: string;
  ticketId: string;
  title: string;
  skills: string[];
  hints: string[];
  setup(draft: World, nowMs: number): void;
  verify(world: World, ticket: Ticket, nowMs: number): CheckResult[];
  review(world: World, ticket: Ticket, nowMs: number): ReviewItem[];
}

export function analystEntries(world: World, ticket: Ticket): AuditEntry[] {
  const from = ticket.startedSeq ?? 0;
  return world.audit.filter((e) => e.seq > from && e.source !== "Lab Control" && e.source !== "Baseline");
}

/** Record a planted cause in the audit trail, as the original change would have been. */
export function plantAudit(draft: World, entry: Omit<AuditEntry, "seq">) {
  draft.auditSeq += 1;
  draft.audit.push({ ...entry, seq: draft.auditSeq });
}

export function firstPerson(draft: World, department: string, exclude: string[] = []): UserObject | undefined {
  return Object.values(draft.users)
    .filter((u) => u.accountType === "person" && u.enabled && u.department === department && !exclude.includes(u.sam))
    .sort((a, b) => a.sam.localeCompare(b.sam))[0];
}

export function newTicket(draft: World, base: Omit<Ticket, "status" | "updated" | "notes" | "hintsRevealed" | "startedSeq">): Ticket {
  return {
    ...base,
    status: "New",
    updated: base.created,
    notes: [{ at: base.created, author: "Service desk portal", kind: "system", text: `Logged via ${base.channel.toLowerCase()}.` }],
    hintsRevealed: 0,
    startedSeq: draft.auditSeq,
  };
}

export function workNoteReview(ticket: Ticket, hints: number): ReviewItem[] {
  const notes = ticket.notes.filter((n) => n.kind === "work");
  return [
    notes.length > 0
      ? { tone: "good", title: "Work notes recorded", detail: `${notes.length} work note${notes.length === 1 ? "" : "s"} on the ticket.` }
      : { tone: "attention", title: "No work note", detail: "A short note of cause and fix helps the next analyst and the audit trail." },
    { tone: "info", title: "Hints used", detail: `${ticket.hintsRevealed} of ${hints}.` },
  ];
}
