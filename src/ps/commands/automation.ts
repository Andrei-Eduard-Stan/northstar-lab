// Automation cmdlets: Task Scheduler (tasks that run C:\Lab scripts on lab
// time as the account that registered them), the JML assistant's HR events,
// and Set-ADComputer for device assignment.

import { checkJml, eventSubject, planJml } from "../../lab/jml";
import { REPORTS, reportAccess, type ReportCell } from "../../lab/reports";
import { TASK_RESULT_TEXT, triggerText } from "../../lab/tasks";
import type { ComputerObject, HrEvent, ScheduledTask, TaskTrigger, World } from "../../lab/types";
import type { CmdContext, CommandDef } from "../runtime";
import { isNull, PSObject, TimeSpanValue, toStr } from "../values";
import { cloudCall, PS } from "./cloud-common";
import { asArray, command, p } from "./helpers";

const TASKS = "ScheduledTasks";
const LAB = "Northstar.Lab";
const AD = "ActiveDirectory";

function world(ctx: CmdContext): World {
  return ctx.rt.engine.world;
}

// ------------------------------------------------------------------ tasks
function taskObject(t: ScheduledTask): PSObject {
  return PSObject.from(
    {
      TaskPath: "\\Northstar\\",
      TaskName: t.name,
      State: t.enabled ? "Ready" : "Disabled",
      Description: t.description,
      Author: `NORTHSTAR\\${t.author}`,
      Actions: [`pwsh.exe -NoProfile -File C:\\Lab\\${t.script}${t.arguments ? ` ${t.arguments}` : ""}`],
      Triggers: [triggerText(t.trigger)],
      Principal: `NORTHSTAR\\${t.author}`,
      URI: `\\Northstar\\${t.name}`,
    },
    ["Microsoft.Management.Infrastructure.CimInstance#Root/Microsoft/Windows/TaskScheduler/MSFT_ScheduledTask"],
    { display: ["TaskPath", "TaskName", "State"], view: "table", toStringValue: t.name },
  );
}

function findTasks(ctx: CmdContext, names: string[] | undefined): ScheduledTask[] {
  const all = world(ctx).automation?.tasks ?? [];
  if (!names) return all;
  const out: ScheduledTask[] = [];
  for (const n of names) {
    const re = new RegExp(`^${n.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
    const hits = all.filter((t) => re.test(t.name) || t.id === n);
    if (!hits.length) ctx.writeError(ctx.error(`No MSFT_ScheduledTask objects found with property 'TaskName' equal to '${n}'.`, { category: "ObjectNotFound", errorId: "CmdletizationQuery_NotFound_TaskName,Get-ScheduledTask", target: n }));
    out.push(...hits);
  }
  return out;
}

const getScheduledTask = command({
  name: "Get-ScheduledTask",
  module: TASKS,
  kind: "Simulated",
  synopsis: "Lists the lab's scheduled tasks (on NS-ADM01, running C:\\Lab scripts on lab time).",
  params: [p.strs("TaskName", { position: 0 }), p.str("TaskPath")],
  end(ctx, params) {
    for (const t of findTasks(ctx, params.TaskName as string[] | undefined)) ctx.emit(taskObject(t));
  },
});

const getScheduledTaskInfo = command({
  name: "Get-ScheduledTaskInfo",
  module: TASKS,
  kind: "Simulated",
  synopsis: "Shows a task's last run time and result, and its next run time.",
  params: [p.strs("TaskName", { position: 0, mandatory: true, pipelineByName: true })],
  process(ctx, params) {
    for (const t of findTasks(ctx, params.TaskName as string[])) {
      const last = t.history[0];
      ctx.emit(
        PSObject.from(
          { TaskName: t.name, LastRunTime: last ? new Date(last.at) : null, LastTaskResult: last ? last.exitCode : 267011, LastResultText: TASK_RESULT_TEXT(last ? last.exitCode : 267011), NextRunTime: t.nextRunAt ? new Date(t.nextRunAt) : null, NumberOfMissedRuns: 0, LastOutput: last?.output ?? "", LastErrors: last?.errors ?? [] },
          ["Microsoft.Management.Infrastructure.CimInstance#Root/Microsoft/Windows/TaskScheduler/MSFT_TaskDynamicInfo"],
          { view: "list" },
        ),
      );
    }
  },
});

const newAction = command({
  name: "New-ScheduledTaskAction",
  module: TASKS,
  kind: "Simulated",
  synopsis: "Describes what a task runs. The lab runs C:\\Lab scripts: -Execute pwsh.exe -Argument '-File C:\\Lab\\Script.ps1'.",
  params: [p.str("Execute", { mandatory: true, position: 0 }), p.str("Argument", { position: 1 }), p.str("WorkingDirectory")],
  end(ctx, params) {
    ctx.emit(PSObject.from({ Execute: toStr(params.Execute), Arguments: toStr(params.Argument ?? ""), WorkingDirectory: toStr(params.WorkingDirectory ?? "C:\\Lab") }, ["Microsoft.Management.Infrastructure.CimInstance#Root/Microsoft/Windows/TaskScheduler/MSFT_TaskExecAction"], { display: ["Execute", "Arguments"], view: "table" }));
  },
});

function timeOf(ctx: CmdContext, value: unknown): { at: string; date?: string } {
  if (value instanceof Date) return { at: `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`, date: value.toISOString() };
  const text = toStr(value).trim();
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text);
  if (!m) return ctx.terminate(ctx.error(`Cannot convert value "${text}" to type "System.DateTime". Use a time such as 7am or 07:00.`, { category: "InvalidArgument", errorId: "ParameterArgumentTransformationError,New-ScheduledTaskTrigger" }));
  let h = Number(m[1]);
  if (m[3]?.toLowerCase() === "pm" && h < 12) h += 12;
  if (m[3]?.toLowerCase() === "am" && h === 12) h = 0;
  return { at: `${String(h).padStart(2, "0")}:${m[2] ?? "00"}` };
}

const newTrigger = command({
  name: "New-ScheduledTaskTrigger",
  module: TASKS,
  kind: "Simulated",
  synopsis: "Describes when a task runs: -Daily -At 7am, or -Once -At <time> (add -RepetitionInterval (New-TimeSpan -Hours 1) for hourly).",
  params: [p.sw("Daily"), p.sw("Once"), p.obj("At", { mandatory: true }), p.obj("RepetitionInterval"), p.int("DaysInterval")],
  end(ctx, params) {
    const { at, date } = timeOf(ctx, params.At);
    let trigger: TaskTrigger;
    const interval = params.RepetitionInterval instanceof TimeSpanValue ? params.RepetitionInterval.ms : null;
    if (params.Once && interval !== null && Math.round(interval / 3_600_000) === 1) trigger = { kind: "hourly", at: `00:${at.split(":")[1]}` };
    else if (params.Once) trigger = { kind: "once", at, date: date ?? new Date(ctx.rt.engine.now()).toISOString() };
    else if (params.Daily) trigger = { kind: "daily", at };
    else return ctx.terminate(ctx.error("Choose -Daily or -Once. The lab supports daily, one-time and hourly (-Once -RepetitionInterval 1 hour) triggers.", { category: "InvalidArgument", errorId: "TriggerNotSupported" }));
    ctx.emit(PSObject.from({ Kind: trigger.kind, At: trigger.at, Date: trigger.date ?? null, Text: triggerText(trigger) }, ["Microsoft.Management.Infrastructure.CimInstance#Root/Microsoft/Windows/TaskScheduler/MSFT_TaskTrigger"], { display: ["Text"], view: "table", toStringValue: triggerText(trigger) }));
  },
});

function scriptFromAction(ctx: CmdContext, action: unknown): { script: string; args?: string } {
  const a = asArray(action)[0];
  const args = a instanceof PSObject ? toStr(a.get("Arguments") ?? "") : toStr(a);
  const m = /-File\s+("([^"]+)"|'([^']+)'|(\S+))\s*(.*)$/i.exec(args);
  const path = m ? (m[2] ?? m[3] ?? m[4] ?? "") : "";
  const name = path.replace(/^C:\\Lab\\/i, "").replace(/^\.\\/, "");
  if (!name || /[\\/]/.test(name) || !/\.ps1$/i.test(name)) {
    return ctx.terminate(ctx.error("The lab runs scripts from C:\\Lab: use New-ScheduledTaskAction -Execute pwsh.exe -Argument '-File C:\\Lab\\YourScript.ps1'.", { category: "InvalidArgument", errorId: "ActionNotSupported,Register-ScheduledTask" }));
  }
  if (!ctx.rt.workspace.exists(name)) ctx.writeWarning(`C:\\Lab\\${name} doesn't exist yet. The task will fail until you create it.`);
  return { script: name, args: m?.[5]?.trim() || undefined };
}

const registerTask = command({
  name: "Register-ScheduledTask",
  module: TASKS,
  kind: "Simulated",
  synopsis: "Registers a task that runs a C:\\Lab script on lab time as your persona's account.",
  notes: "The task runs as the persona that registered it, with that account's rights. If the account is disabled or locked out, runs fail with a logon failure (0x8007052E).",
  examples: [
    {
      code: "$a = New-ScheduledTaskAction -Execute pwsh.exe -Argument '-File C:\\Lab\\Export-DeviceHealthReport.ps1'\n$t = New-ScheduledTaskTrigger -Daily -At 7am\nRegister-ScheduledTask -TaskName 'Morning health check' -Action $a -Trigger $t",
      remarks: "Runs the report every day at 07:00 lab time.",
    },
  ],
  params: [p.str("TaskName", { mandatory: true, position: 0 }), p.obj("Action", { mandatory: true }), p.obj("Trigger", { mandatory: true }), p.str("Description"), p.str("TaskPath"), p.str("User"), p.sw("Force")],
  supportsShouldProcess: true,
  end(ctx, params) {
    const { script, args } = scriptFromAction(ctx, params.Action);
    const trig = asArray(params.Trigger)[0];
    if (!(trig instanceof PSObject)) return ctx.terminate(ctx.error("Use a trigger from New-ScheduledTaskTrigger.", { category: "InvalidArgument", errorId: "InvalidTrigger" }));
    const trigger: TaskTrigger = { kind: toStr(trig.get("Kind")) as TaskTrigger["kind"], at: toStr(trig.get("At")), date: isNull(trig.get("Date")) ? undefined : toStr(trig.get("Date")) };
    if (params.User !== undefined) ctx.writeWarning("The lab runs tasks as your persona's account; -User is ignored.");
    if (!ctx.shouldProcess(toStr(params.TaskName), "Register-ScheduledTask")) return;
    const existing = (world(ctx).automation?.tasks ?? []).find((t) => t.name.toLowerCase() === toStr(params.TaskName).toLowerCase());
    if (existing && params.Force) cloudCall(ctx, "plain", () => ctx.rt.engine.unregisterTask(existing.id, PS));
    const task = cloudCall(ctx, "plain", () => ctx.rt.engine.registerTask({ name: toStr(params.TaskName), description: params.Description === undefined ? "" : toStr(params.Description), script, arguments: args, trigger }, PS));
    if (task && !("whatIf" in task)) ctx.emit(taskObject(task));
  },
});

function taskVerb(name: string, synopsis: string, apply: (ctx: CmdContext, t: ScheduledTask) => void, shouldProcess = false): CommandDef {
  return command({
    name,
    module: TASKS,
    kind: "Simulated",
    synopsis,
    params: [p.strs("TaskName", { position: 0, mandatory: true, pipelineByName: true }), p.str("TaskPath")],
    supportsShouldProcess: shouldProcess,
    process(ctx, params) {
      for (const t of findTasks(ctx, params.TaskName as string[])) {
        if (shouldProcess && !ctx.shouldProcess(t.name, name)) continue;
        apply(ctx, t);
      }
    },
  });
}

const startTask = taskVerb("Start-ScheduledTask", "Runs a task now, as its account. The result is in Get-ScheduledTaskInfo.", (ctx, t) => {
  const run = ctx.rt.engine.runTask(t.id, "Manual");
  ctx.writeVerbose(`${t.name}: exit code ${run.exitCode}`);
  if (run.exitCode !== 0) ctx.writeWarning(`${t.name} finished with ${TASK_RESULT_TEXT(run.exitCode)}${run.errors[0] ? `: ${run.errors[0]}` : ""}`);
});
const enableTask = taskVerb("Enable-ScheduledTask", "Enables a task.", (ctx, t) => {
  const r = cloudCall(ctx, "plain", () => ctx.rt.engine.updateTask(t.id, { enabled: true }, PS));
  if (r && !("whatIf" in r)) ctx.emit(taskObject(r));
});
const disableTask = taskVerb("Disable-ScheduledTask", "Disables a task.", (ctx, t) => {
  const r = cloudCall(ctx, "plain", () => ctx.rt.engine.updateTask(t.id, { enabled: false }, PS));
  if (r && !("whatIf" in r)) ctx.emit(taskObject(r));
});
const unregisterTask = taskVerb("Unregister-ScheduledTask", "Deletes a task.", (ctx, t) => void cloudCall(ctx, "plain", () => ctx.rt.engine.unregisterTask(t.id, PS)), true);

// -------------------------------------------------------------------- JML
function eventObject(w: World, e: HrEvent): PSObject {
  return PSObject.from(
    { Id: e.id, Kind: e.kind, Subject: eventSubject(w, e), Effective: new Date(e.effective), Status: e.status, Received: new Date(e.received), Note: e.note ?? "", LastRun: e.runs[0] ? new Date(e.runs[0].at) : null },
    ["NorthstarLab.Lab.HrEvent"],
    { display: ["Id", "Kind", "Subject", "Effective", "Status"], view: "table", toStringValue: e.id },
  );
}

function findEvent(ctx: CmdContext, id: string): HrEvent {
  const e = world(ctx).automation?.hrEvents.find((x) => x.id.toLowerCase() === id.toLowerCase());
  if (!e) return ctx.terminate(ctx.error(`No HR event '${id}'. Get-LabHrEvent lists them.`, { category: "ObjectNotFound", errorId: "HrEventNotFound", target: id }));
  return e;
}

const getHrEvent = command({
  name: "Get-LabHrEvent",
  module: LAB,
  kind: "Simulated",
  synopsis: "Lists joiner, mover and leaver events from the HR system, waiting for the JML assistant.",
  params: [p.str("Id", { position: 0 }), p.str("Status")],
  end(ctx, params) {
    const w = world(ctx);
    for (const e of w.automation?.hrEvents ?? []) {
      if (params.Id !== undefined && e.id.toLowerCase() !== toStr(params.Id).toLowerCase()) continue;
      if (params.Status !== undefined && e.status.toLowerCase() !== toStr(params.Status).toLowerCase()) continue;
      ctx.emit(eventObject(w, e));
    }
  },
});

const invokeJml = command({
  name: "Invoke-LabJml",
  module: LAB,
  kind: "Simulated",
  synopsis: "Runs the JML assistant for an HR event, step by step with your persona's rights. -WhatIf previews the plan and checks each step without changing anything.",
  examples: [
    { code: "Invoke-LabJml -Id JML-5203 -WhatIf", remarks: "Preview the leaver steps and whether you're allowed to do each one." },
    { code: "Invoke-LabJml -Id JML-5203 | Format-Table System, Action, Status, Message", remarks: "Run it." },
  ],
  params: [p.str("Id", { position: 0, mandatory: true, pipelineByName: true })],
  supportsShouldProcess: true,
  process(ctx, params) {
    const e = findEvent(ctx, toStr(params.Id));
    const whatIf = ctx.whatIf;
    const run = cloudCall(ctx, "plain", () => ctx.rt.engine.runJml(e.id, { whatIf }, PS));
    if (!run) return;
    for (const s of run.steps) ctx.emit(PSObject.from({ System: s.system, Action: s.action, Status: s.status, Message: s.message ?? "", Detail: s.detail }, ["NorthstarLab.Lab.JmlStep"], { display: ["System", "Action", "Status", "Message"], view: "table" }));
    if (!whatIf) ctx.writeHost(`${e.id}: ${run.outcome}`);
  },
});

const getJmlCheck = command({
  name: "Get-LabJmlCheck",
  module: LAB,
  kind: "Simulated",
  synopsis: "Checks the end state an HR event should leave (account, OU, groups, licence, devices, cloud sessions).",
  params: [p.str("Id", { position: 0, mandatory: true, pipelineByName: true })],
  process(ctx, params) {
    const e = findEvent(ctx, toStr(params.Id));
    for (const c of checkJml(world(ctx), e)) ctx.emit(PSObject.from({ Check: c.label, Passed: c.passed, Detail: c.detail }, ["NorthstarLab.Lab.JmlCheck"], { display: ["Check", "Passed", "Detail"], view: "table" }));
  },
});

const getJmlPlan = command({
  name: "Get-LabJmlPlan",
  module: LAB,
  kind: "Simulated",
  synopsis: "Shows the steps the JML assistant would take for an HR event (without checking rights; use Invoke-LabJml -WhatIf for that).",
  params: [p.str("Id", { position: 0, mandatory: true, pipelineByName: true })],
  process(ctx, params) {
    const e = findEvent(ctx, toStr(params.Id));
    for (const s of planJml(world(ctx), e)) ctx.emit(PSObject.from({ System: s.system, Action: s.action, Detail: s.detail }, ["NorthstarLab.Lab.JmlStep"], { display: ["System", "Action", "Detail"], view: "table" }));
  },
});

// ------------------------------------------------------------ Set-ADComputer
function findComputer(ctx: CmdContext, ref: unknown): ComputerObject {
  if (ref instanceof PSObject) {
    const id = toStr(ref.get("ObjectGUID") ?? ref.get("Name") ?? "");
    return findComputer(ctx, id);
  }
  const n = toStr(ref).trim().toLowerCase().replace(/\$$/, "");
  const c = Object.values(world(ctx).computers).find((x) => x.id === n || x.cn.toLowerCase() === n || x.sam.toLowerCase() === `${n}$` || x.dnsHostName.toLowerCase() === n);
  if (!c) return ctx.terminate(ctx.error(`Cannot find an object with identity: '${toStr(ref)}' under: '${world(ctx).domain.dn}'.`, { category: "ObjectNotFound", errorId: "ActiveDirectoryCmdlet:Microsoft.ActiveDirectory.Management.ADIdentityNotFoundException,Microsoft.ActiveDirectory.Management.Commands.SetADComputer", target: ref }));
  return c;
}

const setAdComputer = command({
  name: "Set-ADComputer",
  module: AD,
  kind: "Simulated",
  synopsis: "Changes a computer account's managedBy (device owner) and description.",
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.obj("ManagedBy"), p.obj("Description"), p.sw("PassThru")],
  supportsShouldProcess: true,
  process(ctx, params) {
    const c = findComputer(ctx, params.Identity);
    const changes: { managedById?: string | null; description?: string | null } = {};
    if (ctx.bound.has("ManagedBy")) {
      if (isNull(params.ManagedBy) || toStr(params.ManagedBy) === "") changes.managedById = null;
      else {
        const ref = params.ManagedBy instanceof PSObject ? toStr(params.ManagedBy.get("SamAccountName") ?? "") : toStr(params.ManagedBy);
        const u = Object.values(world(ctx).users).find((x) => x.sam.toLowerCase() === ref.toLowerCase() || x.id === ref || x.upn.toLowerCase() === ref.toLowerCase());
        if (!u) return ctx.terminate(ctx.error(`Cannot find an object with identity: '${ref}'.`, { category: "ObjectNotFound", errorId: "ManagedByNotFound", target: ref }));
        changes.managedById = u.id;
      }
    }
    if (ctx.bound.has("Description")) changes.description = isNull(params.Description) ? null : toStr(params.Description);
    if (!ctx.shouldProcess(c.cn, "Set")) return;
    const r = cloudCall(ctx, "plain", () => ctx.rt.engine.updateComputer(c.id, changes, PS));
    if (r && params.PassThru && !("whatIf" in r)) ctx.emit(PSObject.from({ Name: r.cn, ManagedBy: r.managedById ? (world(ctx).users[r.managedById]?.sam ?? r.managedById) : null, Description: r.description ?? null }, ["Microsoft.ActiveDirectory.Management.ADComputer"]));
  },
});

// ---------------------------------------------------------------- reports
function reportValue(v: ReportCell): unknown {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)) return new Date(v);
  return v;
}

/** "Last sign-in" -> LastSignIn: report columns as PowerShell property names. */
function propertyName(column: string): string {
  return column
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("");
}

const getLabReport = command({
  name: "Get-LabReport",
  module: LAB,
  kind: "Simulated",
  synopsis: "Lists the built-in reports, or runs one and returns its rows as objects (pipe to Export-Csv).",
  notes: "Reports read the lab as it is now with your persona's rights: device reports need an Intune role, sign-in failures need sign-in log access, and licence and privileged-access reports need an Entra admin role. The Reports page shows the same data.",
  examples: [
    { code: "Get-LabReport", remarks: "Lists the reports and whether your persona can run them." },
    { code: "Get-LabReport -Name stale-accounts | Export-Csv .\\stale.csv", remarks: "Saves the stale accounts report in C:\\Lab." },
    { code: "Get-LabReport -Name device-compliance | Group-Object Department | Sort-Object Count -Descending", remarks: "Non-compliant devices by department." },
  ],
  params: [p.str("Name", { position: 0 }), p.str("Area"), p.sw("Summary")],
  end(ctx, params) {
    const w = world(ctx);
    const persona = ctx.rt.engine.personaId;
    if (params.Name === undefined) {
      for (const r of REPORTS) {
        if (params.Area !== undefined && r.area.toLowerCase() !== toStr(params.Area).toLowerCase()) continue;
        const access = reportAccess(w, persona, r);
        ctx.emit(PSObject.from({ Name: r.id, Title: r.title, Area: r.area, CanRun: access.allowed, Reason: access.allowed ? "" : access.reason }, ["NorthstarLab.Lab.ReportInfo"], { display: ["Name", "Title", "Area", "CanRun"], view: "table", toStringValue: r.id }));
      }
      return;
    }
    const name = toStr(params.Name).toLowerCase();
    const def = REPORTS.find((r) => r.id === name || r.title.toLowerCase() === name);
    if (!def) return ctx.terminate(ctx.error(`No report '${toStr(params.Name)}'. Get-LabReport lists them: ${REPORTS.map((r) => r.id).join(", ")}.`, { category: "ObjectNotFound", errorId: "ReportNotFound", target: toStr(params.Name) }));
    const access = reportAccess(w, persona, def);
    if (!access.allowed) return ctx.terminate(ctx.error(`Access denied running '${def.title}'. ${access.reason}`, { category: "PermissionDenied", errorId: "ReportAccessDenied", target: def.id }));
    const report = def.build(w, ctx.rt.engine.now());
    if (params.Summary) {
      const summary: Record<string, unknown> = { Report: report.title, Rows: report.rows.length };
      for (const f of report.figures) summary[f.label] = f.value;
      ctx.emit(PSObject.from(summary, ["NorthstarLab.Lab.ReportSummary"], { view: "list" }));
      return;
    }
    for (const row of report.rows) {
      const obj: Record<string, unknown> = {};
      for (const c of report.columns) obj[propertyName(c)] = reportValue(row[c] ?? null);
      const columns = Object.keys(obj);
      ctx.emit(PSObject.from(obj, [`NorthstarLab.Lab.Report.${def.id}`], { display: columns, view: columns.length <= 5 ? "table" : "list" }));
    }
  },
});

export const AUTOMATION_COMMANDS: CommandDef[] = [getLabReport, getScheduledTask, getScheduledTaskInfo, newAction, newTrigger, registerTask, startTask, enableTask, disableTask, unregisterTask, getHrEvent, invokeJml, getJmlCheck, getJmlPlan, setAdComputer];

