// Phase 5: the automation workbench. The JML assistant (joiner, mover,
// leaver) with persona rights, scheduled tasks on lab time, the IT Support
// Toolkit module, and the one-time upgrade of saved C:\Lab workspaces.

import { describe, expect, test } from "bun:test";
import { evaluateShareAccess } from "../src/lab/access";
import { userBySam } from "../src/lab/directory";
import { deviceRecord } from "../src/lab/endpoints";
import { isWhatIf } from "../src/lab/engine";
import { cloudUserBySource } from "../src/lab/entra";
import { generateWorld } from "../src/lab/generate";
import { checkJml } from "../src/lab/jml";
import { findService } from "../src/lab/infra";
import type { PersonaId } from "../src/lab/permissions";
import { createMemoryStorage } from "../src/lab/storage";
import type { ProfileSetting } from "../src/lab/types";
import { WORLD_SCHEMA } from "../src/lab/types";
import { MS_PER_HOUR } from "../src/lab/util";
import { WorkspaceStore } from "../src/lab/workspace";
import { makeLab, NOW, ps, SEED } from "./support";

const UI = { source: "JML assistant" } as const;

function lab(persona: PersonaId = "support") {
  const l = makeLab();
  l.engine.setPersona(persona);
  l.session.interp.refreshIdentity();
  return l;
}

function as(l: ReturnType<typeof lab>, persona: PersonaId) {
  l.engine.setPersona(persona);
  l.session.interp.refreshIdentity();
}

describe("automation baseline", () => {
  test("three HR events wait for the assistant and two tasks are scheduled, deterministically", () => {
    const a = generateWorld(SEED, NOW);
    const b = generateWorld(SEED, NOW);
    expect(JSON.stringify(a.automation)).toBe(JSON.stringify(b.automation));
    expect(a.schema).toBe(WORLD_SCHEMA);
    expect(a.automation.hrEvents.map((e) => `${e.id}:${e.kind}:${e.status}`)).toEqual(["JML-5201:joiner:Pending", "JML-5202:mover:Pending", "JML-5203:leaver:Pending"]);
    expect(a.automation.tasks.map((t) => `${t.name}:${t.enabled}`)).toEqual(["Daily device health report:true", "Stale account report:false"]);
    expect(JSON.stringify(a).length).toBeLessThan(900_000);
  });
});

describe("JML assistant", () => {
  test("a joiner: the preview changes nothing; the run creates, licenses and equips the account; sync brings the cloud account", () => {
    const l = lab("support");
    const users = Object.keys(l.engine.world.users).length;
    const preview = l.engine.runJml("JML-5201", { whatIf: true }, UI);
    expect(preview.outcome).toBe("Preview");
    expect(Object.keys(l.engine.world.users).length).toBe(users);
    expect(l.engine.world.automation.hrEvents[0].runs.length).toBe(0);

    const run = l.engine.runJml("JML-5201", { whatIf: false }, UI);
    expect(run.steps.filter((s) => s.status === "Failed")).toEqual([]);
    const event = l.engine.world.automation.hrEvents.find((e) => e.id === "JML-5201");
    expect(event?.status).toBe("Completed");
    const maya = event?.resultUserId ? l.engine.world.users[event.resultUserId] : undefined;
    expect(maya?.parentId).toBe("ou-staff-compliance");
    const laptop = Object.values(l.engine.world.computers).find((c) => c.managedById === maya?.id);
    expect(laptop && deviceRecord(l.engine.world, laptop.id)?.primaryUserId).toBe(maya?.id);
    expect(checkJml(l.engine.world, event as never).find((c) => c.label.startsWith("Cloud"))?.passed).toBe(false);

    as(l, "infra");
    l.engine.entra.runSync("Delta", { source: "Entra admin center" });
    const cloud = maya ? cloudUserBySource(l.engine.world.entra, maya.id) : undefined;
    expect(cloud?.accountEnabled).toBe(true);
    expect(checkJml(l.engine.world, event as never).every((c) => c.passed)).toBe(true);
  });

  test("the standard employee can't run it: every step is refused and nothing is created", () => {
    const l = lab("employee");
    const users = Object.keys(l.engine.world.users).length;
    const run = l.engine.runJml("JML-5201", { whatIf: false }, UI);
    expect(run.steps[0].status).toBe("Failed");
    expect(run.steps[0].message).toContain("Insufficient access rights");
    expect(run.steps.slice(1).every((s) => s.status === "Skipped" || s.action === "Cloud account" || s.status === "Failed")).toBe(true);
    expect(Object.keys(l.engine.world.users).length).toBe(users);
    expect(l.engine.world.automation.hrEvents[0].status).toBe("Needs attention");
  });

  test("a mover loses the old department's access and gains the new one", () => {
    const l = lab("support");
    const event = l.engine.world.automation.hrEvents.find((e) => e.id === "JML-5202");
    const id = event?.userId ?? "";
    expect(evaluateShareAccess(l.engine.world, id, "share-operations", NOW).level).not.toBe("None");
    l.engine.runJml("JML-5202", { whatIf: false }, UI);
    const after = l.engine.world;
    expect(after.users[id].department).toBe("Finance");
    expect(after.users[id].parentId).toBe("ou-staff-finance");
    expect(evaluateShareAccess(after, id, "share-operations", NOW).level).toBe("None");
    expect(evaluateShareAccess(after, id, "share-finance", NOW).level).toBe("Modify");
    expect(checkJml(after, after.automation.hrEvents.find((e) => e.id === "JML-5202") as never).every((c) => c.passed)).toBe(true);
  });

  test("a leaver is disabled, stripped of groups, moved, signed out of the cloud and their laptop retired", () => {
    const l = lab("support");
    const event = l.engine.world.automation.hrEvents.find((e) => e.id === "JML-5203");
    const id = event?.userId ?? "";
    const laptop = Object.values(l.engine.world.computers).find((c) => c.managedById === id);
    expect(laptop && deviceRecord(l.engine.world, laptop.id)).toBeTruthy();
    l.engine.runJml("JML-5203", { whatIf: false }, UI);
    const w = l.engine.world;
    expect(w.users[id].enabled).toBe(false);
    expect(w.users[id].parentId).toBe("ou-leavers");
    expect(laptop ? deviceRecord(w, laptop.id) : "missing").toBeUndefined();
    expect(laptop ? w.computers[laptop.id].managedById : "missing").toBeUndefined();
    expect(cloudUserBySource(w.entra, id)?.sessionsRevokedAt).toBeTruthy();
    expect(w.automation.hrEvents.find((e) => e.id === "JML-5203")?.status).toBe("Completed");
    expect(w.audit.some((e) => e.operation === "Invoke-LabJml" && e.target === "JML-5203")).toBe(true);
  });

  test("Invoke-LabJml -WhatIf previews in the console", () => {
    const l = lab("support");
    const r = ps(l.session, "Invoke-LabJml -Id JML-5203 -WhatIf | Select-Object -ExpandProperty Status | Sort-Object -Unique");
    expect(r.out).toEqual(["Would run"]);
    expect(l.engine.world.automation.hrEvents.find((e) => e.id === "JML-5203")?.status).toBe("Pending");
  });
});

describe("scheduled tasks", () => {
  test("the daily report runs at 07:00 lab time as its account and writes a CSV to C:\\Lab", () => {
    const l = lab("support");
    const before = l.engine.world.automation.tasks[0].history.length;
    l.engine.advanceClock(16 * MS_PER_HOUR);
    const task = l.engine.world.automation.tasks[0];
    expect(task.history.length).toBe(before + 1);
    expect(task.history[0].exitCode).toBe(0);
    expect(task.history[0].output).toContain("Report written to C:\\Lab\\DeviceHealth-");
    expect(l.workspace.list().some((f) => /^DeviceHealth-\d{8}\.csv$/.test(f.name))).toBe(true);
    expect(Date.parse(task.nextRunAt ?? "")).toBeGreaterThan(l.engine.now());
    expect(l.engine.world.audit.at(-1)?.source).toBe("Scheduled task");
  });

  test("a task whose account is disabled fails with a logon failure", () => {
    const l = lab("sysadmin");
    const analyst = userBySam(l.engine.world, "sd-analyst");
    l.engine.injectFault("disable", analyst?.id ?? "");
    const run = l.engine.runTask("task-health", "Manual");
    expect(run.exitCode).toBe(0x8007052e);
    expect(run.errors[0]).toContain("Logon failure");
  });

  test("Register-ScheduledTask creates a task for the persona; the employee can't", () => {
    const l = lab("sysadmin");
    const r = ps(l.session, "$a = New-ScheduledTaskAction -Execute pwsh.exe -Argument '-File C:\\Lab\\Find-StaleAccounts.ps1 -Days 60'; $t = New-ScheduledTaskTrigger -Daily -At 6pm; Register-ScheduledTask -TaskName 'Evening stale accounts' -Action $a -Trigger $t | Select-Object -ExpandProperty State");
    expect(r.errors).toEqual([]);
    expect(r.out).toEqual(["Ready"]);
    const task = l.engine.world.automation.tasks.find((t) => t.name === "Evening stale accounts");
    expect(task?.runAs).toBe("sysadmin");
    expect(task?.arguments).toBe("-Days 60");
    expect(task?.trigger).toEqual({ kind: "daily", at: "18:00" });
    expect(ps(l.session, "Start-ScheduledTask 'Evening stale accounts'; (Get-ScheduledTaskInfo 'Evening stale accounts').LastTaskResult").out).toEqual(["0"]);
    as(l, "employee");
    expect(ps(l.session, "Disable-ScheduledTask 'Evening stale accounts'").errors.join(" ")).toContain("Access is denied");
  });
});

describe("IT Support Toolkit", () => {
  test("health, logs and network checks return objects and log what they did", () => {
    const l = lab("support");
    const w = l.engine.world;
    const bitlocker = w.computers[w.tickets["INC-008"].affectedIds[1]].cn;
    const hr = w.computers[w.tickets["INC-007"].affectedIds[1]].cn;
    ps(l.session, "Import-Module .\\ITToolkit.psm1 -Force");
    const health = ps(l.session, `Get-ITDeviceHealth -ComputerName ${bitlocker}, NS-LT-9999 | ForEach-Object { '{0}={1}' -f $_.ComputerName, $_.Status }`);
    expect(health.out).toEqual([`${bitlocker}=Attention`, "NS-LT-9999=Unreachable"]);
    expect(ps(l.session, `@(Get-ITAppLogs -ComputerName ${hr} -Provider 'Northstar HR Client' -Level Error).Count -gt 0`).out).toEqual(["True"]);
    expect(ps(l.session, `Test-ITNetwork -ComputerName ${hr} -Target hr-old.northstar.test | Select-Object -ExpandProperty Succeeded`).out).toEqual(["False"]);
    expect(l.workspace.read("ITToolkit.log")).toContain("Get-ITDeviceHealth NS-LT-9999 - ");
  });

  test("Set-ITRegistry changes only approved paths, supports -WhatIf and verifies the change", () => {
    const l = lab("support");
    const w = l.engine.world;
    const hr = w.computers[w.tickets["INC-007"].affectedIds[1]].cn;
    ps(l.session, "Import-Module .\\ITToolkit.psm1 -Force");
    const preview = ps(l.session, `Set-ITRegistry -ComputerName ${hr} -Path HKLM:\\SOFTWARE\\Northstar\\HRClient -Name TimeoutSeconds -Value 45 -Type DWord -WhatIf`);
    expect(preview.host.join(" ")).toContain("What if:");
    expect(ps(l.session, `Invoke-Command ${hr} { Get-ItemPropertyValue HKLM:\\SOFTWARE\\Northstar\\HRClient -Name TimeoutSeconds }`).out).toEqual(["60"]);
    const done = ps(l.session, `Set-ITRegistry -ComputerName ${hr} -Path HKLM:\\SOFTWARE\\Northstar\\HRClient -Name TimeoutSeconds -Value 45 -Type DWord | Select-Object -ExpandProperty Verified`);
    expect(done.out).toEqual(["True"]);
    const refused = ps(l.session, `Set-ITRegistry -ComputerName ${hr} -Path 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge' -Name HomepageLocation -Value x`);
    expect(refused.errors.join(" ")).toContain("approved list");
  });

  test("Test-ITPrinter -Repair won't fight a profile, but starts a crashed spooler", () => {
    const l = lab("security");
    const w = l.engine.world;
    const device = w.computers[w.tickets["INC-009"].affectedIds[1]];
    as(l, "support");
    ps(l.session, "Import-Module .\\ITToolkit.psm1 -Force");
    const blocked = ps(l.session, `Test-ITPrinter -ComputerName ${device.cn} -Repair | Select-Object -ExpandProperty Actions`);
    expect(blocked.out.join(" ")).toContain("disabled, probably by a configuration profile");
    as(l, "security");
    const baseline = l.engine.world.endpoints.profiles.find((p) => p.name.startsWith("Windows security baseline"));
    const settings: ProfileSetting[] = (baseline?.history[0].settings ?? []).map((s) => (s.kind === "service" ? { ...s, startType: "Automatic" } : s));
    l.engine.endpoints.saveProfile(baseline?.id ?? "", settings, "Undo SEC-2231 on workstations", { source: "Intune admin center" });
    l.engine.endpoints.sync(device.id, { source: "Intune admin center" });
    l.engine.injectInfraFault("crashService", device.id, "Spooler");
    as(l, "support");
    const repaired = ps(l.session, `Test-ITPrinter -ComputerName ${device.cn} -Repair | Select-Object DeviceReady, Actions | Format-List`);
    expect(repaired.text).toContain("Started the Print Spooler");
    expect(findService(l.engine.world, device.id, "Spooler")?.status).toBe("Running");
  });
});

describe("C:\\Lab upgrade", () => {
  test("a saved Phase 1 workspace gets the full toolkit (if untouched) and the report script, once", () => {
    const storage = createMemoryStorage();
    storage.saveWorkspace(
      [
        { name: "Get-LockedOutUsers.ps1", content: "# mine", modified: new Date(NOW).toISOString() },
        { name: "Notes.txt", content: "keep me", modified: new Date(NOW).toISOString() },
      ],
      1,
    );
    const ws = new WorkspaceStore(storage, () => NOW);
    expect(ws.read("Notes.txt")).toBe("keep me");
    expect(ws.read("Get-LockedOutUsers.ps1")).toBe("# mine");
    expect(ws.exists("Export-DeviceHealthReport.ps1")).toBe(true);
    ws.remove("Export-DeviceHealthReport.ps1");
    const again = new WorkspaceStore(storage, () => NOW);
    expect(again.exists("Export-DeviceHealthReport.ps1")).toBe(false);
  });

  test("the WhatIf result type is recognised", () => {
    expect(isWhatIf({ whatIf: true, operation: "x", target: "y" })).toBe(true);
  });
});
