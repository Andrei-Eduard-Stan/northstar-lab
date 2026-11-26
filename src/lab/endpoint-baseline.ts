// Builds the Phase 4 endpoint layer: Intune roles, a compliance policy,
// configuration profiles, apps, scripts and remediations, every assigned
// workstation and laptop enrolled as a managed device with an initial
// check-in, and a Conditional Access policy that requires compliant devices
// for Finance. Deterministic for a given world, new or upgraded.

import { cloudAdminUpn, cloudGroupByName, cloudUserByUpn, PERSONA_CLOUD_ADMINS } from "./entra";
import { ALL_DEVICES, ALL_USERS, change, checkInDevice, deviceFacts, enrolledAtOf, isEnrollable, primaryUser } from "./endpoints";
import { appendEvent, isOnline, nameHash } from "./infra";
import type { Assignment, CaPolicy, CompliancePolicy, ConfigProfile, DeviceRecord, DeviceScript, EndpointState, ManagedApp, World } from "./types";
import { createRng, guidFrom, iso, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from "./util";

export function emptyEndpoints(): EndpointState {
  return {
    devices: {},
    compliancePolicies: [],
    profiles: [],
    apps: [],
    scripts: [],
    roleAssignments: [],
    updates: [],
    updateRing: { name: "Windows quality updates: Broad", qualityDeferralDays: 7, deadlineDays: 3, modified: new Date(0).toISOString() },
    events: {},
    outputs: [],
    nextSweepAt: new Date(0).toISOString(),
  };
}

export const SCRIPT_TEXT = {
  inventory: "# Lists the installed software Intune detected\nGet-CimInstance -ClassName Win32_Product | Select-Object Name, Version | Sort-Object Name",
  spoolerDetect: "$s = Get-Service -Name Spooler\nif ($s.Status -ne 'Running') {\n    Write-Output \"Print Spooler is $($s.Status) (start type $($s.StartType))\"\n    exit 1\n}\nWrite-Output 'Print Spooler is running'\nexit 0",
  spoolerFix: "Start-Service -Name Spooler\nWrite-Output 'Started the Print Spooler'",
  bitlockerDetect: "$v = Get-BitLockerVolume -MountPoint 'C:'\nif ($v.ProtectionStatus -ne 'On') {\n    Write-Output \"BitLocker protection is $($v.ProtectionStatus)\"\n    exit 1\n}\nWrite-Output 'BitLocker protection is on'\nexit 0",
  bitlockerFix: "Resume-BitLocker -MountPoint 'C:' | Out-Null\nWrite-Output 'Resumed BitLocker protection on C:'",
  hrDetect: "$url = (Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Northstar\\HRClient' -Name ServerUrl -ErrorAction SilentlyContinue).ServerUrl\nif ($url -ne 'https://hr.northstar.test') {\n    Write-Output \"ServerUrl is '$url'\"\n    exit 1\n}\nexit 0",
  hrFix: "Set-ItemProperty -Path 'HKLM:\\SOFTWARE\\Northstar\\HRClient' -Name ServerUrl -Value 'https://hr.northstar.test'\nWrite-Output 'ServerUrl reset'",
  diskDetect: "$free = (Get-Volume -DriveLetter C).SizeRemaining / 1GB\nif ($free -lt 5) {\n    Write-Output ('Only {0:N1} GB free on C:' -f $free)\n    exit 1\n}\nWrite-Output ('{0:N1} GB free on C:' -f $free)\nexit 0",
  diskFix: "Delete-DeliveryOptimizationCache -Force\nWrite-Output 'Cleared the Delivery Optimization cache'",
};

export const HR_URL = "https://hr.northstar.test";
export const OLD_HR_URL = "https://hr-old.northstar.test";

export function addEndpoints(world: World, nowMs: number): void {
  const rng = createRng((world.seed ^ 0xe7d94a) >>> 0);
  const t = world.entra;
  const daysAgo = (d: number) => iso(nowMs - d * MS_PER_DAY);
  const gid = (name: string) => cloudGroupByName(t, name)?.id;
  const assign = (groupId: string | undefined, intent: Assignment["intent"], age: number): Assignment[] => (groupId ? [{ groupId, intent, assignedAt: daysAgo(age) }] : []);
  const e: EndpointState = emptyEndpoints();
  world.endpoints = e;

  // Intune RBAC: the infrastructure admin is an Intune Administrator (directory role); the rest hold Intune roles.
  const persona = (p: string) => {
    const def = PERSONA_CLOUD_ADMINS.find((d) => d.persona === p);
    return def ? cloudUserByUpn(t, cloudAdminUpn(def.sam)) : undefined;
  };
  const infra = persona("infra");
  if (infra && !t.roleAssignments.some((a) => a.principalId === infra.id && a.role === "Intune Administrator")) {
    t.roleAssignments = [...t.roleAssignments, { id: guidFrom(rng), role: "Intune Administrator", principalId: infra.id, created: daysAgo(300) }];
  }
  for (const [p, role] of [
    ["support", "Help Desk Operator"],
    ["sysadmin", "Policy and Profile Manager"],
    ["sysadmin", "Application Manager"],
    ["security", "Endpoint Security Manager"],
    ["azure", "Read Only Operator"],
  ] as const) {
    const u = persona(p);
    if (u) e.roleAssignments.push({ id: guidFrom(rng), role, principalId: u.id });
  }

  const compliance: CompliancePolicy = {
    id: guidFrom(rng),
    name: "Windows 11 compliance baseline",
    modified: daysAgo(150),
    requireBitLocker: true,
    requireRealtime: true,
    requireFirewall: true,
    maxSignatureAgeDays: 7,
    minOsBuild: "10.0.22621.3000",
    graceDays: 0,
    assignments: assign(ALL_USERS, "include", 300),
  };
  e.compliancePolicies = [compliance];

  const profile = (name: string, description: string, type: ConfigProfile["type"], assignments: Assignment[], versions: ConfigProfile["history"]): ConfigProfile => ({
    id: guidFrom(rng),
    name,
    description,
    type,
    created: versions[versions.length - 1].modified,
    assignments,
    history: versions,
  });
  const sec = cloudAdminUpn("sec-admin");
  const sys = cloudAdminUpn("sys-admin");
  e.profiles = [
    profile("Windows security baseline (workstations)", "Hardening for Windows 11 workstations and laptops.", "Security baseline", assign(ALL_DEVICES, "include", 300), [
      {
        version: 1,
        modified: daysAgo(120),
        by: sec,
        settings: [
          { kind: "registry", id: "smartscreen", label: "Configure Windows Defender SmartScreen", key: "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\System", name: "EnableSmartScreen", type: "DWord", value: 1 },
          { kind: "registry", id: "pointandprint", label: "Limit print driver installation to administrators", key: "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\Printers\\PointAndPrint", name: "RestrictDriverInstallationToAdministrators", type: "DWord", value: 1 },
          { kind: "registry", id: "autoreboot", label: "No auto-restart with logged on users", key: "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate\\AU", name: "NoAutoRebootWithLoggedOnUsers", type: "DWord", value: 1 },
        ],
      },
    ]),
    profile("Northstar HR Client settings", "Server address and timeout for the Northstar HR Client.", "Custom (OMA-URI)", assign(ALL_USERS, "include", 380), [
      {
        version: 2,
        modified: daysAgo(60),
        by: sys,
        settings: [
          { kind: "registry", id: "hr-url", label: "HR server URL", key: "HKLM\\SOFTWARE\\Northstar\\HRClient", name: "ServerUrl", type: "String", value: HR_URL },
          { kind: "registry", id: "hr-timeout", label: "Connection timeout (seconds)", key: "HKLM\\SOFTWARE\\Northstar\\HRClient", name: "TimeoutSeconds", type: "DWord", value: 30 },
        ],
      },
      {
        version: 1,
        modified: daysAgo(380),
        by: sys,
        settings: [
          { kind: "registry", id: "hr-url", label: "HR server URL", key: "HKLM\\SOFTWARE\\Northstar\\HRClient", name: "ServerUrl", type: "String", value: OLD_HR_URL },
          { kind: "registry", id: "hr-timeout", label: "Connection timeout (seconds)", key: "HKLM\\SOFTWARE\\Northstar\\HRClient", name: "TimeoutSeconds", type: "DWord", value: 30 },
        ],
      },
    ]),
    profile("Microsoft Edge settings", "Home page and start-up behaviour for Microsoft Edge.", "Settings catalog", assign(ALL_USERS, "include", 200), [
      {
        version: 1,
        modified: daysAgo(200),
        by: sys,
        settings: [
          { kind: "registry", id: "edge-home", label: "Home page", key: "HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge", name: "HomepageLocation", type: "String", value: "https://intranet.northstar.test" },
          { kind: "registry", id: "edge-startup", label: "Action on start-up (open a list of URLs)", key: "HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge", name: "RestoreOnStartup", type: "DWord", value: 4 },
        ],
      },
    ]),
    profile("Microsoft Edge pilot (IT)", "New intranet home page for the IT pilot.", "Settings catalog", assign(gid("IT-Staff"), "include", 20), [
      {
        version: 1,
        modified: daysAgo(20),
        by: cloudAdminUpn("az-admin"),
        settings: [{ kind: "registry", id: "edge-home-pilot", label: "Home page", key: "HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge", name: "HomepageLocation", type: "String", value: "https://intranet-next.northstar.test" }],
      },
    ]),
    profile("Printers: all staff", "Deploys the London first-floor printer.", "Printer", assign(ALL_USERS, "include", 250), [
      { version: 1, modified: daysAgo(250), by: sys, settings: [{ kind: "printer", id: "prn-f1", label: "London floor 1 MFP", printer: "\\\\NS-PRT01\\London-Floor1-MFP" }] },
    ]),
    profile("Printers: Finance", "Deploys the Finance floor printer.", "Printer", assign(gid("Finance-Staff"), "include", 250), [
      { version: 1, modified: daysAgo(250), by: sys, settings: [{ kind: "printer", id: "prn-f2", label: "London floor 2 MFP (Finance)", printer: "\\\\NS-PRT01\\London-Floor2-MFP" }] },
    ]),
  ];

  const app = (id: string, name: string, publisher: string, version: string, type: ManagedApp["type"], sizeGb: number, detectionKey: string, assignments: Assignment[], dependsOn?: string): ManagedApp => ({
    id,
    name,
    publisher,
    version,
    type,
    sizeGb,
    detectionKey,
    assignments,
    dependsOn,
    autoInstallDependency: dependsOn ? false : undefined,
    modified: assignments.length ? assignments[0].assignedAt : daysAgo(300),
  });
  e.apps = [
    app("app-m365", "Microsoft 365 Apps for enterprise", "Microsoft Corporation", "16.0.18129.20158", "Microsoft 365 Apps", 3.5, "O365ProPlusRetail - en-gb", assign(ALL_USERS, "required", 400)),
    app("app-companyportal", "Company Portal", "Microsoft Corporation", "11.2.1002.0", "Microsoft Store", 0.1, "Microsoft.CompanyPortal", assign(ALL_DEVICES, "required", 400)),
    app("app-dotnet8", ".NET Desktop Runtime 8.0 (x64)", "Microsoft Corporation", "8.0.11", "Win32", 0.25, "{E2A1C1B4-8F1B-4E3A-9C3B-NET80DESKTOP}", assign(ALL_USERS, "required", 380)),
    app("app-hrclient", "Northstar HR Client", "Northstar Labs", "4.2.1", "Win32", 0.4, "NorthstarHRClient", assign(ALL_USERS, "required", 380), "app-dotnet8"),
    app("app-ledger", "Finance Ledger", "Northstar Labs", "2.8.0", "Win32", 1.5, "NorthstarFinanceLedger", assign(gid("Finance-Staff"), "required", 300)),
    app("app-expenses", "Northstar Expenses", "Northstar Labs", "3.1.0", "Win32", 1.2, "NorthstarExpenses", assign(ALL_USERS, "required", 10)),
    app("app-7zip", "7-Zip", "Igor Pavlov", "24.08", "Win32", 0.01, "7-Zip", assign(ALL_USERS, "available", 300)),
    app("app-acrobat", "Adobe Acrobat Reader", "Adobe", "24.004.20220", "Win32", 0.6, "AcroRead", assign(ALL_USERS, "available", 300)),
  ];

  const script = (id: string, name: string, description: string, kind: DeviceScript["kind"], body: string, detection: string | undefined, schedule: DeviceScript["schedule"], assignments: Assignment[], age: number, author: string): DeviceScript => ({
    id,
    name,
    description,
    kind,
    script: body,
    detection,
    schedule,
    version: 1,
    created: daysAgo(age),
    modified: daysAgo(age),
    author,
    assignments,
  });
  e.scripts = [
    script("scr-inventory", "Collect installed software inventory", "Lists installed software for the service desk.", "platform", SCRIPT_TEXT.inventory, undefined, "once", assign(ALL_DEVICES, "include", 90), 90, cloudAdminUpn("infra-admin")),
    script("rem-spooler", "Restart stopped Print Spooler", "Starts the Print Spooler if it has stopped.", "remediation", SCRIPT_TEXT.spoolerFix, SCRIPT_TEXT.spoolerDetect, "daily", assign(ALL_DEVICES, "include", 90), 90, cloudAdminUpn("infra-admin")),
    script("rem-bitlocker", "Resume BitLocker protection", "Resumes suspended BitLocker protection on C:. Not assigned: run on demand.", "remediation", SCRIPT_TEXT.bitlockerFix, SCRIPT_TEXT.bitlockerDetect, "once", [], 60, sec),
    script("rem-docache", "Clear Delivery Optimization cache", "Frees disk space by deleting cached update and app content. Not assigned: run on demand.", "remediation", SCRIPT_TEXT.diskFix, SCRIPT_TEXT.diskDetect, "once", [], 120, cloudAdminUpn("infra-admin")),
    script("rem-hrurl", "Reset HR Client server URL", "Sets the HR Client's ServerUrl locally. Not assigned: run on demand.", "remediation", SCRIPT_TEXT.hrFix, SCRIPT_TEXT.hrDetect, "once", [], 40, sys),
  ];

  // Conditional Access now uses Intune compliance for Finance.
  const finance = gid("Finance-Staff");
  const breakGlass = gid("CA-Exclusion-BreakGlass");
  if (finance && !t.policies.some((p) => p.name.startsWith("CA007"))) {
    const policy: CaPolicy = {
      id: guidFrom(rng),
      name: "CA007: Require a compliant device for Finance (Microsoft 365)",
      state: "enabled",
      includeUsers: "all",
      includeGroupIds: [finance],
      excludeGroupIds: breakGlass ? [breakGlass] : [],
      includeApps: ["exchange", "teams", "sharepoint"],
      clientApps: "any",
      locations: null,
      grant: "compliant",
      modified: daysAgo(90),
    };
    t.policies = [...t.policies, policy];
  }

  // Windows Update: this month's cumulative update for 24H2 (deferred by the ring for a few more days).
  // 23H2 Enterprise reached the end of servicing on 10 November 2026, so it gets no more updates.
  e.updates = [{ release: "26100", build: "26100.7462", kb: "KB5072033", releasedAt: daysAgo(2) }];
  e.updateRing = { name: "Windows quality updates: Broad", qualityDeferralDays: 7, deadlineDays: 3, modified: daysAgo(200) };

  // Enrol every assigned workstation and laptop, then replay two check-ins (quietly: no event flood).
  const protectedUsers = new Set(["pshah", "dokafor"]);
  const execOrFinance = (dept?: string) => dept === "Finance" || dept === "Executive";
  const computers = Object.values(world.computers)
    .filter((c) => isEnrollable(c) && c.managedById)
    .sort((a, b) => a.cn.localeCompare(b.cn));
  let lowDisk = 0;
  let realtimeOff = 0;
  for (const c of computers) {
    const h = nameHash(c.cn);
    const user = primaryUser(world, c);
    const leaver = user ? !user.enabled : false;
    // A leaver's device was handed back and switched off; scenario users' devices are kept on the network.
    if (leaver) world.hosts[c.id] = { ...(world.hosts[c.id] ?? {}), online: false };
    if (user && (protectedUsers.has(user.sam) || execOrFinance(user.department)) && !isOnline(world, c.id) && c.ipv4) world.hosts[c.id] = { ...(world.hosts[c.id] ?? {}), online: true };
    const online = isOnline(world, c.id);
    const offlineDays = h % 13 === 0 ? 9 + (h % 10) : 1 + (h % 6);
    const enrolled = enrolledAtOf(world, c);
    const lastLogon = c.lastLogon ? Date.parse(c.lastLogon) : nowMs - 100 * MS_PER_DAY;
    let last = online ? nowMs - (h % (8 * 60)) * MS_PER_MINUTE - MS_PER_MINUTE : nowMs - offlineDays * MS_PER_DAY - (h % 600) * MS_PER_MINUTE;
    if (leaver) last = Math.min(lastLogon, nowMs - 95 * MS_PER_DAY);
    last = Math.max(last, enrolled + MS_PER_HOUR);
    const record: DeviceRecord = { lastCheckIn: iso(enrolled) };
    const facts = deviceFacts(c);
    const ordinary = user && user.enabled && !execOrFinance(user.department) && !protectedUsers.has(user.sam) && online;
    if (ordinary && lowDisk < 2 && h % 17 === 3) {
      record.freeGb = change(undefined, facts.baseFreeGb, 0.6 + (h % 4) / 10, nowMs - 40 * MS_PER_DAY);
      lowDisk += 1;
    } else if (ordinary && realtimeOff < 1 && h % 29 === 7) {
      record.realtime = change(undefined, true, false, nowMs - 3 * MS_PER_DAY);
      realtimeOff += 1;
    }
    e.devices[c.id] = record;
    // An earlier check-in (before recent changes), then the latest one.
    const first = Math.max(enrolled + 30 * MS_PER_MINUTE, Math.min(nowMs - 45 * MS_PER_DAY, last - MS_PER_DAY));
    if (first < last) checkInDevice(world, c.id, first, "Enrolment", { quiet: true });
    const summary = checkInDevice(world, c.id, last, "Scheduled", { quiet: true });
    for (const failed of summary.appsFailed) {
      const app = e.apps.find((a) => a.name === failed);
      const rec = e.devices[c.id].apps?.[app?.id ?? ""];
      if (app && rec?.error) appendEvent(world, c.id, "ime.appfail", [app.name, rec.error, rec.detail ?? ""], iso(last));
    }
    // Baseline scripts ran cleanly: the inventory once, the spooler check at the latest check-in.
    const ran: Record<string, [number, number]> = {};
    for (const s of e.scripts) {
      if (!s.assignments.length) continue;
      const at = s.schedule === "once" ? Math.max(Date.parse(s.assignments[0].assignedAt), enrolled) + 10 * MS_PER_MINUTE : last;
      if (at <= last) ran[s.id] = [s.version, Math.floor(at / MS_PER_MINUTE)];
    }
    e.devices[c.id] = { ...e.devices[c.id], ran };
  }
  // Two IT staff devices received both Edge home page profiles: a conflict, logged once.
  for (const c of computers.filter((x) => primaryUser(world, x)?.department === "IT").slice(0, 2)) {
    const rec = e.devices[c.id];
    if (rec && isOnline(world, c.id)) appendEvent(world, c.id, "mdm.conflict", ["HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge|HomepageLocation", "Microsoft Edge settings and Microsoft Edge pilot (IT)"], rec.lastCheckIn);
  }
  e.nextSweepAt = iso(nowMs + MS_PER_HOUR);
}
