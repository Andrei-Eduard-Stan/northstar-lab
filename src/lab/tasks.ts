// Scheduled tasks: C:\Lab scripts that run on lab time as the persona that
// registered them, like Windows Task Scheduler tasks running under a service
// account. The console provides the runner (the lab never imports it).

import type { ScheduledTask, TaskTrigger } from "./types";
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from "./util";

export interface TaskScriptRunner {
  (task: ScheduledTask): { exitCode: number; output: string; errors: string[] };
}

export function parseAt(at: string): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(at.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? { h, m: min } : null;
}

/** The first time the trigger fires strictly after `afterMs` (lab time, local clock), or null. */
export function nextRunAfter(trigger: TaskTrigger, afterMs: number): number | null {
  const at = parseAt(trigger.at);
  if (!at) return null;
  if (trigger.kind === "once") {
    if (!trigger.date) return null;
    const d = new Date(Date.parse(trigger.date));
    d.setHours(at.h, at.m, 0, 0);
    return d.getTime() > afterMs ? d.getTime() : null;
  }
  if (trigger.kind === "hourly") {
    const d = new Date(afterMs);
    d.setMinutes(at.m, 0, 0);
    let t = d.getTime();
    while (t <= afterMs) t += MS_PER_HOUR;
    return t;
  }
  const d = new Date(afterMs);
  d.setHours(at.h, at.m, 0, 0);
  let t = d.getTime();
  while (t <= afterMs) t += MS_PER_DAY;
  return t;
}

export function triggerText(t: TaskTrigger): string {
  if (t.kind === "hourly") return `Every hour at :${t.at.split(":")[1] ?? "00"}`;
  if (t.kind === "once") return `Once, ${t.date ? new Date(Date.parse(t.date)).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "?"} at ${t.at}`;
  return `Daily at ${t.at}`;
}

export const TASK_RESULT_TEXT = (code: number): string => (code === 0 ? "The operation completed successfully. (0x0)" : code === 267011 ? "The task has not yet run. (0x41303)" : `Failed (0x${code.toString(16)})`);

/** A task that has been due for more than a day is run once, not once per missed day. */
export const CATCH_UP_LIMIT_MS = MS_PER_DAY + MS_PER_MINUTE;
