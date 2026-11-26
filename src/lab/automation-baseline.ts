// Phase 5 baseline: HR events waiting for the JML assistant (a joiner, a mover
// and a leaver) and two scheduled tasks. Deterministic for a given world.

import { devicesOf } from "./jml";
import { nextRunAfter } from "./tasks";
import type { AutomationState, HrEvent, ScheduledTask, UserObject, World } from "./types";
import { iso, MS_PER_DAY, MS_PER_HOUR } from "./util";

export function emptyAutomation(): AutomationState {
  return { hrEvents: [], tasks: [], nextHrSeq: 5201 };
}

function people(world: World, department: string, exclude: Set<string>): UserObject[] {
  return Object.values(world.users)
    .filter((u) => u.accountType === "person" && u.enabled && u.department === department && !exclude.has(u.id) && !/^(Head of|Chief)/.test(u.title ?? ""))
    .sort((a, b) => a.sam.localeCompare(b.sam));
}

function byTitle(world: World, department: string, pattern: RegExp): UserObject | undefined {
  return Object.values(world.users)
    .filter((u) => u.enabled && u.department === department && pattern.test(u.title ?? ""))
    .sort((a, b) => a.sam.localeCompare(b.sam))[0];
}

function at(dayMs: number, h: number, m = 0): string {
  const d = new Date(dayMs);
  d.setHours(h, m, 0, 0);
  return iso(d.getTime());
}

export function addAutomation(world: World, nowMs: number): void {
  const a = emptyAutomation();
  world.automation = a;
  // Keep clear of the people the scenarios use.
  const exclude = new Set<string>();
  for (const sam of ["pshah", "dokafor"]) {
    const u = Object.values(world.users).find((x) => x.sam === sam);
    if (u) exclude.add(u.id);
  }
  for (const t of Object.values(world.tickets)) for (const id of [t.reporterId, ...t.affectedIds]) exclude.add(id);

  const events: HrEvent[] = [];
  const complianceManager = byTitle(world, "Compliance", /Compliance Manager/) ?? byTitle(world, "Compliance", /Head of Compliance/);
  const employeeNo = Math.max(1000, ...Object.values(world.users).map((u) => Number(/^NS(\d+)$/.exec(u.employeeId ?? "")?.[1] ?? 0))) + 1;
  events.push({
    id: "JML-5201",
    kind: "joiner",
    received: iso(nowMs - 2 * MS_PER_DAY - 3 * MS_PER_HOUR),
    effective: at(nowMs + MS_PER_DAY, 9),
    joiner: { givenName: "Maya", surname: "Chen", department: "Compliance", title: "Compliance Analyst", office: "London", managerId: complianceManager?.id ?? null, workerType: "Permanent", employeeId: `NS${employeeNo}` },
    note: "Starts tomorrow. Needs a laptop on day one.",
    status: "Pending",
    runs: [],
  });
  const mover = people(world, "Operations", exclude).at(-1);
  const financeLead = byTitle(world, "Finance", /Accounts Payable Lead/) ?? byTitle(world, "Finance", /Financial Controller|Finance Manager/);
  if (mover) {
    exclude.add(mover.id);
    events.push({
      id: "JML-5202",
      kind: "mover",
      received: iso(nowMs - MS_PER_DAY - 5 * MS_PER_HOUR),
      effective: at(nowMs, 9),
      userId: mover.id,
      move: { department: "Finance", title: "Accounts Assistant", managerId: financeLead?.id ?? null },
      note: `Internal move from ${mover.title ?? "Operations"}. Must not keep Operations access.`,
      status: "Pending",
      runs: [],
    });
  }
  const leaver = people(world, "Compliance", exclude)
    .filter((u) => devicesOf(world, u.id).length > 0)
    .at(-1);
  if (leaver) {
    events.push({
      id: "JML-5203",
      kind: "leaver",
      received: iso(nowMs - 3 * MS_PER_DAY),
      effective: at(nowMs, 17, 30),
      userId: leaver.id,
      note: "Last day today. Laptop to be returned to IT.",
      status: "Pending",
      runs: [],
    });
  }
  a.hrEvents = events;
  a.nextHrSeq = 5204;

  const health: ScheduledTask = {
    id: "task-health",
    name: "Daily device health report",
    description: "Runs Get-ITDeviceHealth on the laptops and writes DeviceHealth-<date>.csv to C:\\Lab.",
    script: "Export-DeviceHealthReport.ps1",
    trigger: { kind: "daily", at: "07:00" },
    runAs: "support",
    enabled: true,
    created: iso(nowMs - 30 * MS_PER_DAY),
    author: "sd-analyst",
    nextRunAt: null,
    history: [],
  };
  const lastRun = (nextRunAfter(health.trigger, nowMs) ?? nowMs) - MS_PER_DAY;
  if (lastRun < nowMs) {
    const stamp = new Date(lastRun).toISOString().slice(0, 10).replace(/-/g, "");
    health.history = [{ at: iso(lastRun), trigger: "Schedule", exitCode: 0, durationMs: 4200, output: `Checked 20 laptops: 17 healthy, 3 need attention.\nReport written to C:\\Lab\\DeviceHealth-${stamp}.csv`, errors: [] }];
  }
  health.nextRunAt = iso(nextRunAfter(health.trigger, nowMs) ?? nowMs + MS_PER_DAY);
  const stale: ScheduledTask = {
    id: "task-stale",
    name: "Stale account report",
    description: "Lists enabled accounts that haven't signed in for 90 days. Disabled until the report is reviewed.",
    script: "Find-StaleAccounts.ps1",
    trigger: { kind: "daily", at: "06:30" },
    runAs: "sysadmin",
    enabled: false,
    created: iso(nowMs - 12 * MS_PER_DAY),
    author: "sys-admin",
    nextRunAt: null,
    history: [],
  };
  a.tasks = [health, stale];
}
