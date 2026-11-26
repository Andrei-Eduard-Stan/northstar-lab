// Phase 4: endpoint management. Devices, check-ins, profiles, compliance,
// apps, scripts as SYSTEM, the registry provider, Intune roles, and the four
// endpoint tickets played through to resolution.

import { describe, expect, test } from "bun:test";
import { HR_URL } from "../src/lab/endpoint-baseline";
import {
  appStatuses,
  complianceOf,
  deviceState,
  intuneDeviceId,
  lastScriptRun,
  managedComputers,
  readValue,
  HR_CLIENT_KEY,
} from "../src/lab/endpoints";
import { isWhatIf, LabError } from "../src/lab/engine";
import { evaluateCloudSignIn } from "../src/lab/entra";
import { generateWorld } from "../src/lab/generate";
import { findService, isOnline } from "../src/lab/infra";
import type { PersonaId } from "../src/lab/permissions";
import { validateWorld } from "../src/lab/storage";
import type { ProfileSetting, World } from "../src/lab/types";
import { WORLD_SCHEMA } from "../src/lab/types";
import { MS_PER_HOUR } from "../src/lab/util";
import { makeLab, NOW, ps, SEED } from "./support";

const UI = { source: "Intune admin center" } as const;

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

function ticketDevice(world: World, id: string) {
  const t = world.tickets[id];
  return { user: world.users[t.affectedIds[0]], device: world.computers[t.affectedIds[1]] };
}

function caught(fn: () => unknown): LabError {
  try {
    fn();
  } catch (error) {
    if (error instanceof LabError) return error;
    throw error;
  }
  throw new Error("expected a LabError");
}

function profileByName(world: World, name: string) {
  const p = world.endpoints.profiles.find((x) => x.name === name);
  if (!p) throw new Error(`no profile ${name}`);
  return p;
}

function resolve(l: ReturnType<typeof lab>, id: string) {
  return l.engine.resolveTicket(id, "Fixed and verified.", { source: "Service desk" });
}

describe("endpoint baseline", () => {
  test("every assigned workstation and laptop is enrolled, deterministically, and the world stays small", () => {
    const a = generateWorld(SEED, NOW);
    const b = generateWorld(SEED, NOW);
    expect(JSON.stringify(a.endpoints)).toBe(JSON.stringify(b.endpoints));
    expect(a.schema).toBe(WORLD_SCHEMA);
    const devices = managedComputers(a);
    expect(devices.length).toBeGreaterThan(200);
    expect(devices.every((c) => (c.role === "Workstation" || c.role === "Laptop") && c.enabled)).toBe(true);
    expect(devices.some((c) => c.cn === "NS-ADM01")).toBe(true);
    expect(Object.keys(a.tickets).sort()).toEqual(["INC-001", "INC-002", "INC-003", "INC-004", "INC-005", "INC-006", "INC-007", "INC-008", "INC-009", "INC-010", "INC-011", "INC-012", "INC-013"]);
    expect(JSON.stringify(a).length).toBeLessThan(900_000);
    expect(a.entra.policies.some((p) => p.name.startsWith("CA007") && p.grant === "compliant")).toBe(true);
  });

  test("scenario users keep working: Priya signs in to Exchange from her compliant device", () => {
    const w = generateWorld(SEED, NOW);
    const e = evaluateCloudSignIn(w, { upn: "pshah@northstar.test", app: "exchange", location: "london", clientApp: "modern", device: "hybrid" });
    expect(e.signIn).toBe("Success");
  });

  test("a schema 3 lab upgrades in place: endpoints added, the four endpoint tickets planted, older tickets kept", () => {
    const w = generateWorld(SEED, NOW) as Partial<World> & World;
    const old = JSON.parse(JSON.stringify(w)) as Record<string, unknown>;
    delete old.endpoints;
    old.schema = 3;
    const tickets = old.tickets as Record<string, unknown>;
    for (const id of ["INC-007", "INC-008", "INC-009", "INC-010"]) delete tickets[id];
    (tickets["INC-001"] as { status: string }).status = "In progress";
    const upgraded = validateWorld(old);
    expect(upgraded?.schema).toBe(WORLD_SCHEMA);
    expect(Object.keys(upgraded?.endpoints.devices ?? {}).length).toBeGreaterThan(200);
    expect(upgraded?.tickets["INC-010"]).toBeTruthy();
    expect(upgraded?.tickets["INC-001"].status).toBe("In progress");
  });
});

describe("INC-007: HR Client profile regression", () => {
  test("a local fix is undone at the next check-in; fixing the profile and syncing resolves it", () => {
    const l = lab("support");
    const { device } = ticketDevice(l.engine.world, "INC-007");
    l.engine.startTicket("INC-007", UI);
    const before = l.engine.testHrClient(device.id, UI);
    expect(before.ok).toBe(false);
    expect(before.summary).toContain("doesn't resolve");

    // The service desk can't edit profiles: denied, nothing changes.
    const profile = profileByName(l.engine.world, "Northstar HR Client settings");
    const fixed: ProfileSetting[] = profile.history[0].settings.map((s) => (s.kind === "registry" && s.name === "ServerUrl" ? { ...s, value: HR_URL } : s));
    const denied = caught(() => l.engine.endpoints.saveProfile(profile.id, fixed, "Fix URL", UI));
    expect(denied.serviceCode).toBe("Forbidden");
    expect(profileByName(l.engine.world, "Northstar HR Client settings").history[0].version).toBe(3);

    // A local registry fix works... until the device checks in again.
    const local = ps(l.session, `Invoke-Command ${device.cn} { Set-ItemProperty HKLM:\\SOFTWARE\\Northstar\\HRClient -Name ServerUrl -Value '${HR_URL}' }`);
    expect(local.errors).toEqual([]);
    expect(l.engine.testHrClient(device.id, UI).ok).toBe(true);
    l.engine.endpoints.sync(device.id, UI);
    expect(readValue(l.engine.world, device, HR_CLIENT_KEY, "ServerUrl")?.value).not.toBe(HR_URL);
    expect(l.engine.testHrClient(device.id, UI).ok).toBe(false);

    // The Systems Administrator fixes the profile; the device syncs; the test passes.
    as(l, "sysadmin");
    const v = l.engine.endpoints.saveProfile(profile.id, fixed, "Restore the HR server URL lost in version 3", UI);
    expect(isWhatIf(v) ? 0 : v.version).toBe(4);
    l.engine.endpoints.sync(device.id, UI);
    expect(readValue(l.engine.world, device, HR_CLIENT_KEY, "ServerUrl")?.value).toBe(HR_URL);
    const after = ps(l.session, `Test-LabHrClient -ComputerName ${device.cn} | Select-Object -ExpandProperty Succeeded`);
    expect(after.out).toEqual(["True"]);
    const r = resolve(l, "INC-007");
    expect(r.checks.filter((c) => !c.passed)).toEqual([]);
    expect(r.resolved).toBe(true);
  });
});

describe("INC-008: BitLocker suspended, Conditional Access blocks the laptop", () => {
  test("the remediation resumes BitLocker; compliance changes only after a check-in; then sign-in works", () => {
    const l = lab("support");
    const { user, device } = ticketDevice(l.engine.world, "INC-008");
    l.engine.startTicket("INC-008", UI);
    const upn = Object.values(l.engine.world.entra.users).find((u) => u.onPremisesObjectId === user.id)?.userPrincipalName ?? "";
    const blocked = l.engine.entra.testSignIn({ upn, app: "exchange", location: "london", clientApp: "modern", device: "hybrid" }, UI);
    expect(blocked.errorCode).toBe(53000);

    const run = l.engine.endpoints.runRemediation(device.id, "rem-bitlocker", UI);
    expect(isWhatIf(run) ? "" : run.runs?.[0]?.status).toBe("IssueFixed");
    expect(deviceState(l.engine.world, device.id, l.engine.now()).bitlocker).toBe("On");
    expect(complianceOf(l.engine.world, device).state).toBe("NonCompliant");
    l.engine.endpoints.sync(device.id, UI);
    expect(complianceOf(l.engine.world, device).state).toBe("Compliant");
    expect(l.engine.entra.testSignIn({ upn, app: "exchange", location: "london", clientApp: "modern", device: "hybrid" }, UI).signIn).toBe("Success");
    const r = resolve(l, "INC-008");
    expect(r.checks.filter((c) => !c.passed)).toEqual([]);
  });

  test("a remediation for an offline device is queued and runs when it reconnects", () => {
    const l = lab("support");
    const second = managedComputers(l.engine.world).find((c) => l.engine.world.endpoints.devices[c.id].bitlocker?.value === "Suspended" && !isOnline(l.engine.world, c.id));
    expect(second).toBeTruthy();
    if (!second) return;
    const queued = l.engine.endpoints.runRemediation(second.id, "rem-bitlocker", UI);
    expect(isWhatIf(queued) ? false : queued.queued).toBe(true);
    expect(l.engine.world.endpoints.devices[second.id].pending?.[0]?.scriptId).toBe("rem-bitlocker");
    l.engine.injectInfraFault("online", second.id);
    l.engine.runDueJobs();
    expect(deviceState(l.engine.world, second.id, l.engine.now()).bitlocker).toBe("On");
    expect(l.engine.world.endpoints.devices[second.id].pending).toBeUndefined();
    expect(lastScriptRun(l.engine.world, second, l.engine.world.endpoints.scripts.find((s) => s.id === "rem-bitlocker") as never)?.status).toBe("IssueFixed");
  });
});

describe("INC-009: the baseline disabled the Print Spooler", () => {
  test("removing the setting leaves the spooler disabled (tattooing); setting Automatic fixes every device", () => {
    const l = lab("security");
    const { device } = ticketDevice(l.engine.world, "INC-009");
    l.engine.startTicket("INC-009", UI);
    expect(findService(l.engine.world, device.id, "Spooler")?.startType).toBe("Disabled");
    const baseline = profileByName(l.engine.world, "Windows security baseline (workstations)");
    const without = baseline.history[0].settings.filter((s) => s.kind !== "service");
    l.engine.endpoints.saveProfile(baseline.id, without, "Remove the spooler hardening", UI);
    l.engine.endpoints.sync(device.id, UI);
    expect(findService(l.engine.world, device.id, "Spooler")?.startType).toBe("Disabled");

    const auto: ProfileSetting[] = [...without, { kind: "service", id: "svc-spooler", label: "Print Spooler startup type", service: "Spooler", startType: "Automatic" }];
    l.engine.endpoints.saveProfile(baseline.id, auto, "Spooler back to Automatic on workstations", UI);
    l.engine.endpoints.sync(device.id, UI);
    const svc = findService(l.engine.world, device.id, "Spooler");
    expect(svc?.startType).toBe("Automatic");
    expect(svc?.status).toBe("Running");
    expect(l.engine.testPrint(device.id, undefined, UI).deviceReady).toBe(true);
    const r = resolve(l, "INC-009");
    expect(r.checks.filter((c) => !c.passed)).toEqual([]);
  });

  test("the daily spooler remediation fails while the baseline disables it", () => {
    const l = lab("support");
    l.engine.advanceClock(25 * MS_PER_HOUR);
    const remediation = l.engine.world.endpoints.scripts.find((s) => s.id === "rem-spooler");
    const online = managedComputers(l.engine.world).filter((c) => isOnline(l.engine.world, c.id));
    const failed = online.filter((c) => remediation && lastScriptRun(l.engine.world, c, remediation)?.status === "RemediationFailed");
    expect(failed.length).toBeGreaterThan(online.length / 2);
    const sample = remediation ? lastScriptRun(l.engine.world, failed[0], remediation) : null;
    expect(sample?.output).toContain("The service is disabled");
  });
});

describe("INC-010: an app install fails for lack of disk space", () => {
  test("clearing the Delivery Optimization cache and syncing installs the app", () => {
    const l = lab("support");
    const { device } = ticketDevice(l.engine.world, "INC-010");
    l.engine.startTicket("INC-010", UI);
    const expenses = () => appStatuses(l.engine.world, device).find((a) => a.app.id === "app-expenses");
    expect(expenses()?.error).toBe("0x80070070");
    const run = l.engine.endpoints.runRemediation(device.id, "rem-docache", UI);
    expect(isWhatIf(run) ? "" : run.runs?.[0]?.status).toBe("IssueFixed");
    expect(deviceState(l.engine.world, device.id, l.engine.now()).freeGb).toBeGreaterThan(5);
    l.engine.endpoints.sync(device.id, UI);
    expect(expenses()?.state).toBe("Installed");
    const r = resolve(l, "INC-010");
    expect(r.checks.filter((c) => !c.passed)).toEqual([]);
  });
});

describe("scripts run as SYSTEM", () => {
  test("a device script changes only its own device, and whoami says SYSTEM", () => {
    const l = lab("sysadmin");
    const { device } = ticketDevice(l.engine.world, "INC-010");
    const other = ticketDevice(l.engine.world, "INC-009").device;
    const created = l.engine.endpoints.saveScript(
      { name: "Probe", description: "", kind: "remediation", detection: "exit 1", script: `whoami\nStart-Service Spooler\nInvoke-Command ${other.cn} { hostname }\nNew-ADUser -Name Evil`, schedule: "once" },
      UI,
    );
    const id = isWhatIf(created) ? "" : created.id;
    as(l, "infra");
    const run = l.engine.endpoints.runRemediation(device.id, id, UI);
    const out = isWhatIf(run) ? "" : (run.runs?.[0]?.output ?? "");
    expect(out).toContain("nt authority\\system");
    expect(out).toContain("no rights to open remote sessions");
    expect(out).toContain("can only change that device");
    expect(Object.values(l.engine.world.users).some((u) => u.cn === "Evil")).toBe(false);
  });
});

describe("registry provider and device cmdlets", () => {
  test("reads, writes and protects HKLM on the device the command runs on", () => {
    const l = lab("support");
    const { device } = ticketDevice(l.engine.world, "INC-007");
    // NS-ADM01 is a privileged access workstation: no user-targeted profiles reach it.
    expect(ps(l.session, "Test-Path HKLM:\\SOFTWARE\\Northstar\\HRClient").out).toEqual(["False"]);
    expect(ps(l.session, "Test-Path HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\System").out).toEqual(["True"]);
    expect(ps(l.session, `Invoke-Command ${device.cn} { (Get-ItemProperty HKLM:\\SOFTWARE\\Northstar\\HRClient).TimeoutSeconds }`).out).toEqual(["60"]);
    expect(ps(l.session, `Invoke-Command ${device.cn} { Get-ChildItem HKLM:\\SOFTWARE\\Northstar -Name }`).out).toContain("HRClient");
    const denied = ps(l.session, "Set-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' -Name ProductName -Value X");
    expect(denied.errors.join(" ")).toContain("Requested registry access is not allowed");
    const created = ps(l.session, "New-Item HKLM:\\SOFTWARE\\Northstar\\Toolkit; New-ItemProperty HKLM:\\SOFTWARE\\Northstar\\Toolkit -Name Level -Value 2 -PropertyType DWord | Out-Null; Get-ItemPropertyValue HKLM:\\SOFTWARE\\Northstar\\Toolkit -Name Level");
    expect(created.errors).toEqual([]);
    expect(created.out.at(-1)).toBe("2");
  });

  test("BitLocker, Defender, disk and printers report the device's state", () => {
    const l = lab("support");
    const { device } = ticketDevice(l.engine.world, "INC-008");
    expect(ps(l.session, `Invoke-Command ${device.cn} { (Get-BitLockerVolume -MountPoint C:).ProtectionStatus }`).out).toEqual(["Off"]);
    const disk = ticketDevice(l.engine.world, "INC-010").device;
    expect(ps(l.session, `Invoke-Command ${disk.cn} { [math]::Round((Get-Volume -DriveLetter C).SizeRemaining / 1GB, 1) }`).out).toEqual(["0.9"]);
    const spooler = ticketDevice(l.engine.world, "INC-009").device;
    expect(ps(l.session, `Invoke-Command ${spooler.cn} { Get-Printer }`).errors.join(" ")).toContain("spooler service is not reachable");
    expect(ps(l.session, "(Get-MpComputerStatus).RealTimeProtectionEnabled").out).toEqual(["True"]);
  });
});

describe("Intune roles and Graph", () => {
  test("a read-only role lists devices but can't sync one, and nothing changes", () => {
    const l = lab("azure");
    const device = ticketDevice(l.engine.world, "INC-008").device;
    const before = l.engine.world.endpoints.devices[device.id].lastCheckIn;
    const error = caught(() => l.engine.endpoints.sync(device.id, UI));
    expect(error.serviceCode).toBe("Forbidden");
    expect(l.engine.world.endpoints.devices[device.id].lastCheckIn).toBe(before);
    expect(l.engine.world.audit.at(-1)?.outcome).toBe("Denied");
  });

  test("Get-MgDeviceManagementManagedDevice filters by compliance state", () => {
    const l = lab("support");
    const device = ticketDevice(l.engine.world, "INC-008").device;
    ps(l.session, "Connect-MgGraph -Scopes DeviceManagementManagedDevices.Read.All | Out-Null");
    const r = ps(l.session, "Get-MgDeviceManagementManagedDevice -Filter \"complianceState eq 'noncompliant'\" | Select-Object -ExpandProperty DeviceName");
    expect(r.errors).toEqual([]);
    expect(r.out).toContain(device.cn);
    const byId = ps(l.session, `(Get-MgDeviceManagementManagedDevice -ManagedDeviceId ${intuneDeviceId(device)}).DeviceName`);
    expect(byId.out).toEqual([device.cn]);
  });
});
