// One state-tone map for every status, priority, outcome and access badge.
// green = success/healthy, amber = warning/pending, red = failed, blue =
// active/information, grey = inactive. Labels always carry the meaning.

import type { AccessLevel, AuditOutcome, TicketPriority, TicketStatus } from "@/lab/types";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral";

export const TONE_CLASSES: Record<Tone, string> = {
  success: "border-emerald-700/40 bg-emerald-50 text-emerald-900 dark:border-emerald-400/40 dark:bg-emerald-950 dark:text-emerald-100",
  warning: "border-amber-700/40 bg-amber-50 text-amber-900 dark:border-amber-400/40 dark:bg-amber-950 dark:text-amber-100",
  danger: "border-red-700/40 bg-red-50 text-red-900 dark:border-red-400/40 dark:bg-red-950 dark:text-red-100",
  info: "border-sky-700/40 bg-sky-50 text-sky-900 dark:border-sky-400/40 dark:bg-sky-950 dark:text-sky-100",
  neutral: "border-border bg-muted text-foreground",
};

export const TONE_DOT: Record<Tone, string> = {
  success: "bg-emerald-600 dark:bg-emerald-400",
  warning: "bg-amber-600 dark:bg-amber-400",
  danger: "bg-red-600 dark:bg-red-400",
  info: "bg-sky-600 dark:bg-sky-400",
  neutral: "bg-zinc-500 dark:bg-zinc-400",
};

export const TICKET_STATUS_TONE: Record<TicketStatus, Tone> = {
  New: "info",
  "In Progress": "warning",
  Resolved: "success",
};

export const PRIORITY_TONE: Record<TicketPriority, Tone> = {
  P1: "danger",
  P2: "warning",
  P3: "info",
  P4: "neutral",
};

export const OUTCOME_TONE: Record<AuditOutcome, Tone> = {
  Success: "success",
  Denied: "danger",
  Failed: "danger",
};

export const ACCESS_TONE: Record<AccessLevel, Tone> = {
  None: "neutral",
  Read: "info",
  Modify: "success",
  FullControl: "success",
};

export const HEALTH_TONE: Record<"Healthy" | "Degraded" | "Failed" | "Offline", Tone> = {
  Healthy: "success",
  Degraded: "warning",
  Failed: "danger",
  Offline: "neutral",
};

export const EVENT_LEVEL_TONE: Record<"Information" | "Warning" | "Error", Tone> = {
  Information: "info",
  Warning: "warning",
  Error: "danger",
};

export const ACCESS_LABEL: Record<AccessLevel, string> = {
  None: "No access",
  Read: "Read",
  Modify: "Modify",
  FullControl: "Full control",
};
