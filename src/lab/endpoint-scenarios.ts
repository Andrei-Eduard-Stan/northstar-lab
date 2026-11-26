// Phase 4 scenarios: endpoint management. A configuration profile that
// regressed a server address (INC-007), a BitLocker suspension that makes a
// laptop non-compliant so Conditional Access blocks it (INC-008), a security
// baseline that disabled the Print Spooler on every workstation (INC-009) and
// an app that can't install because the disk is full (INC-010). Each plants a
// cause, raises a symptom-only ticket and judges the outcome from state and
// the audit trail.

import { HR_URL, OLD_HR_URL } from "./endpoint-baseline";
import {
  appliedSettings,
  appStatuses,
  change,
  checkInDevice,
  complianceOf,
  deviceFacts,
  deviceRecord,
  deviceState,
  HR_CLIENT_KEY,
  managedComputers,
  primaryDeviceOf,
  readValue,
  storeScriptRun,
} from "./endpoints";
import { appendSignIn, cloudAdminUpn, cloudGroupByName, cloudGroupsOf, cloudUserBySource, evaluateCloudSignIn, signInEntry } from "./entra";
import { appendEvent, findService, isOnline } from "./infra";
import { analystEntries, newTicket, plantAudit, workNoteReview, type ScenarioDefinition } from "./scenario-kit";
import type { AuditEntry, CheckResult, ComputerObject, ConfigProfile, ProfileSetting, ReviewItem, Ticket, UserObject, World } from "./types";
import { iso, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from "./util";

const time = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const when = (ms: number) => new Date(ms).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });
const PROTECTED = ["pshah", "dokafor"];

function testsAfterStart(world: World, ticket: Ticket, operation: string, match: (d: NonNullable<AuditEntry["data"]>) => boolean): AuditEntry[] {
  return analystEntries(world, ticket).filter((e) => e.operation === operation && e.outcome === "Success" && e.data !== undefined && match(e.data));
}

function profileNamed(world: World, name: string): ConfigProfile | undefined {
  return world.endpoints?.profiles.find((p) => p.name === name);
}

function replaceProfile(draft: World, profile: ConfigProfile): void {
  draft.endpoints.profiles = draft.endpoints.profiles.map((p) => (p.id === profile.id ? profile : p));
}

/** A person in the department whose primary device is managed (laptops first when asked), never a scenario regular. */
function pickUser(draft: World, department: string, options: { laptop?: boolean; exclude?: string[]; prefer?: (c: ComputerObject) => boolean } = {}): { user: UserObject; device: ComputerObject } | undefined {
  const exclude = [...PROTECTED, ...(options.exclude ?? [])];
  const people = Object.values(draft.users)
    .filter((u) => u.accountType === "person" && u.enabled && u.department === department && !exclude.includes(u.sam) && u.title !== "Chief Financial Officer" && !/^Head of/.test(u.title ?? ""))
    .sort((a, b) => a.sam.localeCompare(b.sam));
  const pairs = people
    .map((user) => ({ user, device: primaryDeviceOf(draft, user.id) }))
    .filter((x): x is { user: UserObject; device: ComputerObject } => Boolean(x.device && x.device.ipv4 && (!options.laptop || x.device.role === "Laptop")));
  return pairs.find((x) => options.prefer?.(x.device)) ?? pairs[0];
}

/** Keep a scenario device on the network and recently checked in. */
function bringOnline(draft: World, device: ComputerObject, nowMs: number, minutesAgo: number): number {
  draft.hosts[device.id] = { ...(draft.hosts[device.id] ?? {}), online: true };
  const rec = draft.endpoints.devices[device.id];
  const last = Math.max(Date.parse(rec.lastCheckIn), nowMs - minutesAgo * MS_PER_MINUTE);
  draft.endpoints.devices[device.id] = { ...rec, lastCheckIn: iso(Math.min(last, nowMs - 5 * MS_PER_MINUTE)) };
  return Date.parse(draft.endpoints.devices[device.id].lastCheckIn);
}

function deviceLink(device: ComputerObject) {
  return { label: `${device.cn} in Endpoints`, route: "/endpoints", select: device.id };
}

function ticketParts(world: World, ticket: Ticket): { user?: UserObject; device?: ComputerObject } {
  return { user: world.users[ticket.affectedIds[0]], device: world.computers[ticket.affectedIds[1]] };
}

function missing(labels: [string, string][], evidence: string): CheckResult[] {
  return labels.map(([id, label]) => ({ id, label, passed: false, evidence }));
}

function registrySetting(v: ConfigProfile["history"][number] | undefined, name: string): Extract<ProfileSetting, { kind: "registry" }> | undefined {
  return v?.settings.find((s): s is Extract<ProfileSetting, { kind: "registry" }> => s.kind === "registry" && s.name.toLowerCase() === name.toLowerCase());
}

// ===================================================== INC-007: HR Client
const HR_PROFILE = "Northstar HR Client settings";

const hrClientScenario: ScenarioDefinition = {
  id: "inc-007",
  ticketId: "INC-007",
  title: "HR Client can't reach its server",
  skills: ["Intune configuration profiles", "Profile versions", "Registry", "DNS", "Policy refresh"],
  hints: [
    "Run the HR Client check on the reporter's device (Endpoints > the device > Overview, or Test-LabHrClient). Which step fails? Compare the server address it uses with one that works.",
    "The HR Client reads its server from HKLM\\SOFTWARE\\Northstar\\HRClient. The Registry tab shows where each value comes from. Look at that profile's version history: what changed, when, and who changed it?",
    "Fix the profile, not the device: a local registry change is overwritten at the next check-in. Profiles need Policy and Profile Manager (Systems Administrator) or Intune Administrator (Infrastructure Administrator). Then sync the device and test again.",
  ],
  setup(draft, nowMs) {
    const profile = profileNamed(draft, HR_PROFILE);
    if (!profile) throw new Error(`The '${HR_PROFILE}' profile no longer exists. Reset the lab to restore it.`);
    const base = profile.history.filter((v) => v.version <= 2);
    const v2 = base[0];
    const changedAt = nowMs - 26 * MS_PER_HOUR;
    const by = cloudAdminUpn("sys-admin");
    const v3 = {
      version: 3,
      modified: iso(changedAt),
      by,
      note: "HR-1182: raise the connection timeout to 60 seconds for payroll exports.",
      settings: [
        { kind: "registry" as const, id: "hr-url", label: "HR server URL", key: HR_CLIENT_KEY, name: "ServerUrl", type: "String" as const, value: OLD_HR_URL },
        { kind: "registry" as const, id: "hr-timeout", label: "Connection timeout (seconds)", key: HR_CLIENT_KEY, name: "TimeoutSeconds", type: "DWord" as const, value: 60 },
      ],
    };
    replaceProfile(draft, { ...profile, history: [v3, ...base] });
    plantAudit(draft, {
      at: iso(changedAt),
      actor: by,
      persona: "Systems Administrator",
      source: "Intune admin center",
      operation: "Update-MgDeviceManagementDeviceConfiguration",
      target: HR_PROFILE,
      targetId: profile.id,
      outcome: "Success",
      message: `Saved version 3: ${v3.note}`,
      changes: [
        { attribute: "TimeoutSeconds", before: String(registrySetting(v2, "TimeoutSeconds")?.value ?? ""), after: "60" },
        { attribute: "ServerUrl", before: String(registrySetting(v2, "ServerUrl")?.value ?? ""), after: OLD_HR_URL },
      ],
    });

    const picked = pickUser(draft, "HR", { prefer: (c) => isOnline(draft, c.id) });
    if (!picked) throw new Error("No one in HR has a managed device. Reset the lab to restore them.");
    const { user, device } = picked;
    bringOnline(draft, device, nowMs, 90);
    const reason = `The remote name could not be resolved: '${new URL(OLD_HR_URL).hostname}'.`;
    appendEvent(draft, device.id, "hrclient.fail", [OLD_HR_URL, reason], iso(nowMs - 48 * MS_PER_MINUTE));
    appendEvent(draft, device.id, "hrclient.fail", [OLD_HR_URL, reason], iso(nowMs - 19 * MS_PER_MINUTE));
    const others = Object.values(draft.users)
      .filter((u) => u.department === "HR" && u.enabled && u.id !== user.id)
      .map((u) => primaryDeviceOf(draft, u.id))
      .filter((c): c is ComputerObject => Boolean(c && isOnline(draft, c.id) && Date.parse(draft.endpoints.devices[c.id].lastCheckIn) > changedAt))
      .slice(0, 2);
    for (const [i, c] of others.entries()) appendEvent(draft, c.id, "hrclient.fail", [OLD_HR_URL, reason], iso(nowMs - (70 + i * 9) * MS_PER_MINUTE));

    const created = iso(nowMs - 15 * MS_PER_MINUTE);
    draft.tickets["INC-007"] = newTicket(draft, {
      id: "INC-007",
      scenarioId: "inc-007",
      title: "HR Client says 'Cannot reach server'",
      description: `Since this morning the Northstar HR Client on my ${device.role === "Laptop" ? "laptop" : "PC"} says "Cannot reach server. Check your connection and try again." Two others in HR have the same. Email, Teams and the intranet all work. We need the HR Client for payroll approvals today.\n\n${user.givenName ?? user.cn}, ${user.title ?? "HR"}`,
      reporterId: user.id,
      affectedIds: [user.id, device.id],
      priority: "P2",
      impact: "Multiple users",
      urgency: "High",
      category: "Applications / Endpoint",
      channel: "Phone",
      created,
      links: [deviceLink(device), { label: "Configuration profiles", route: "/endpoints?tab=configuration" }],
    });
  },
  verify(world, ticket) {
    const { device } = ticketParts(world, ticket);
    const labels: [string, string][] = [
      ["profile", `The '${HR_PROFILE}' profile points at ${HR_URL}`],
      ["device", "The reporter's device has received the corrected profile"],
      ["tested", "An HR Client test on the reporter's device succeeded after work started"],
    ];
    const profile = profileNamed(world, HR_PROFILE);
    if (!profile || !device || !deviceRecord(world, device.id)) return missing(labels, "The profile or the reporter's device no longer exists. Restart the scenario from Lab Control.");
    const latest = profile.history[0];
    const latestUrl = registrySetting(latest, "ServerUrl")?.value;
    const applied = appliedSettings(world, device).settings.find((x) => x.profile.id === profile.id && x.setting.kind === "registry" && x.setting.name === "ServerUrl");
    const appliedUrl = applied?.setting.kind === "registry" ? applied.setting.value : undefined;
    const effective = readValue(world, device, HR_CLIENT_KEY, "ServerUrl");
    const lastCheckIn = Date.parse(deviceRecord(world, device.id)?.lastCheckIn ?? "");
    const tests = testsAfterStart(world, ticket, "Test-LabHrClient", (d) => d.computerId === device.id && d.ok === true);
    const last = tests.at(-1);
    return [
      {
        id: "profile",
        label: `The '${HR_PROFILE}' profile points at ${HR_URL}`,
        passed: latestUrl === HR_URL,
        evidence: `Version ${latest.version} (${latest.by}, ${when(Date.parse(latest.modified))}) sets ServerUrl to ${latestUrl ?? "nothing"}.`,
      },
      {
        id: "device",
        label: `${device.cn} has received the corrected profile`,
        passed: appliedUrl === HR_URL,
        evidence: `At its last check-in (${time(lastCheckIn)}) ${device.cn} applied version ${applied?.version ?? "none"}: ServerUrl ${appliedUrl ?? "not set"}.${effective && effective.value !== appliedUrl ? ` The value in use now is ${String(effective.value)} (${effective.source}).` : ""}${appliedUrl !== HR_URL && latestUrl === HR_URL ? " Sync the device (or wait up to 8 hours) so it picks up the change." : ""}`,
      },
      {
        id: "tested",
        label: `An HR Client test on ${device.cn} succeeded after work started`,
        passed: Boolean(last),
        evidence: last ? `Test at ${time(Date.parse(last.at))} (${last.source}): ${last.message}` : "No successful HR Client test on the device since work started (Endpoints > device > Overview > Test HR Client, or Test-LabHrClient).",
      },
    ];
  },
  review(world, ticket) {
    const items: ReviewItem[] = [
      {
        tone: "info",
        title: "Root cause",
        detail: `Version 3 of '${HR_PROFILE}' raised the timeout to 60 seconds as HR asked (HR-1182), but it was built from an old copy of the profile, so it also set ServerUrl back to ${OLD_HR_URL}. That server was decommissioned and its DNS name removed, so every device that checked in afterwards got an address it can't resolve.`,
      },
    ];
    const profile = profileNamed(world, HR_PROFILE);
    const latest = profile?.history[0];
    const timeout = registrySetting(latest, "TimeoutSeconds")?.value;
    if (latest && registrySetting(latest, "ServerUrl")?.value === HR_URL) {
      items.push(
        timeout === 60
          ? { tone: "good", title: "Kept the intended change", detail: "The new version fixes the address and keeps HR's 60-second timeout." }
          : { tone: "attention", title: `Timeout is ${String(timeout ?? "not set")}`, detail: "HR asked for 60 seconds (HR-1182). Rolling back to version 2 fixes the address but undoes their change." },
      );
    }
    const local = analystEntries(world, ticket).filter((e) => e.outcome === "Success" && ((e.operation === "Set-ItemProperty" && String(e.target).toLowerCase().includes("hrclient")) || (e.data?.scriptId === "rem-hrurl")));
    if (local.length) {
      items.push({ tone: "attention", title: "Changed the device directly", detail: "Setting ServerUrl on the device (by hand or with the 'Reset HR Client server URL' remediation) only lasts until the next check-in: the profile writes its own value again. Fix the profile so every device gets the right address." });
    }
    if (profile) {
      const stale = managedComputers(world).filter((c) => {
        const s = appliedSettings(world, c).settings.find((x) => x.profile.id === profile.id && x.setting.kind === "registry" && x.setting.name === "ServerUrl");
        return s?.setting.kind === "registry" && s.setting.value !== HR_URL;
      });
      const online = stale.filter((c) => isOnline(world, c.id)).length;
      items.push(
        stale.length === 0
          ? { tone: "good", title: "Every device has the right address", detail: "All managed devices have applied the corrected profile." }
          : { tone: "info", title: `${stale.length} device${stale.length === 1 ? "" : "s"} still have the old address`, detail: `${online} online device${online === 1 ? "" : "s"} pick up the fix at the next check-in (every 8 hours); offline devices when they reconnect. Lab Control can move the clock on.` },
      );
    }
    items.push({ tone: "info", title: "Prevention", detail: "Edit the live profile rather than re-importing an old export, and add a change note to every version so the history explains itself." });
    return [...items, ...workNoteReview(ticket, hrClientScenario.hints.length)];
  },
};

// ===================================================== INC-008: BitLocker
const FIRMWARE_TOOL = "Dell Command | Update";
const CA007 = "CA007";

function suspendBitLocker(draft: World, device: ComputerObject, suspendedAt: number, lastCheckIn: number): void {
  const rec = draft.endpoints.devices[device.id];
  draft.endpoints.devices[device.id] = { ...rec, bitlocker: change(undefined, "On", "Suspended", suspendedAt), bitlockerRebootCount: 0, compliance: undefined, lastCheckIn: iso(suspendedAt - 30 * MS_PER_MINUTE) };
  appendEvent(draft, device.id, "bitlocker.suspend", ["C:", `Suspended by ${FIRMWARE_TOOL} before a BIOS update (1.21.0). Reboot count: 0, so protection stays suspended until it's resumed.`], iso(suspendedAt));
  appendEvent(draft, device.id, "sys.restart", [`${FIRMWARE_TOOL} (BIOS update)`], iso(suspendedAt + 2 * MS_PER_MINUTE));
  appendEvent(draft, device.id, "sys.boot", [], iso(suspendedAt + 5 * MS_PER_MINUTE));
  const firstCheck = suspendedAt + 40 * MS_PER_MINUTE;
  checkInDevice(draft, device.id, firstCheck, "Scheduled", { quiet: true });
  appendEvent(draft, device.id, "mdm.compliance", ["not compliant", "Require BitLocker: BitLocker protection is suspended."], iso(firstCheck));
  if (lastCheckIn > firstCheck) checkInDevice(draft, device.id, lastCheckIn, "Scheduled", { quiet: true });
}

const bitlockerScenario: ScenarioDefinition = {
  id: "inc-008",
  ticketId: "INC-008",
  title: "Finance laptop blocked from Outlook and Teams",
  skills: ["Device compliance", "Conditional Access", "BitLocker", "Remediations", "Sign-in logs"],
  hints: [
    "Find the failed sign-ins in Identity > Sign-in logs. Which Conditional Access policy failed, and what does it require?",
    "Open the user's laptop in Endpoints and read its Compliance tab. Which setting fails? The device's System log shows when and why that changed.",
    "Resume BitLocker: run the 'Resume BitLocker protection' remediation on the device (Help Desk Operator can), or use Resume-BitLocker over Invoke-Command. Compliance is only re-evaluated when the device checks in, so sync it, then test the user's sign-in.",
  ],
  setup(draft, nowMs) {
    const isDell = (c: ComputerObject) => deviceFacts(c).manufacturer.startsWith("Dell");
    const picked = pickUser(draft, "Finance", { laptop: true, prefer: isDell });
    if (!picked) throw new Error("No one in Finance has a managed laptop. Reset the lab to restore them.");
    const { user, device } = picked;
    const last = bringOnline(draft, device, nowMs, 150);
    const suspendedAt = nowMs - 2 * MS_PER_DAY - 3 * MS_PER_HOUR;
    suspendBitLocker(draft, device, suspendedAt, last);
    draft.endpoints.devices[device.id] = { ...draft.endpoints.devices[device.id], lastCheckIn: iso(last) };

    // The same firmware update caught another laptop, which is switched off.
    const second = managedComputers(draft).find((c) => c.id !== device.id && c.role === "Laptop" && isDell(c) && !isOnline(draft, c.id) && c.enabled && primaryDeviceOf(draft, (c.managedById ?? "")) === c);
    if (second) {
      const rec = draft.endpoints.devices[second.id];
      const secondLast = Math.max(Date.parse(rec.lastCheckIn), suspendedAt + 3 * MS_PER_HOUR);
      suspendBitLocker(draft, second, suspendedAt + 25 * MS_PER_MINUTE, secondLast);
      draft.endpoints.devices[second.id] = { ...draft.endpoints.devices[second.id], lastCheckIn: iso(secondLast) };
    }

    const cloud = cloudUserBySource(draft.entra, user.id);
    if (cloud) {
      for (const [app, minutes] of [["exchange", 41], ["teams", 36], ["exchange", 22]] as const) {
        appendSignIn(draft, signInEntry(evaluateCloudSignIn(draft, { upn: cloud.userPrincipalName, app, location: "london", clientApp: "modern", device: "hybrid" }), iso(nowMs - minutes * MS_PER_MINUTE), 0));
      }
    }
    const created = iso(nowMs - 18 * MS_PER_MINUTE);
    draft.tickets["INC-008"] = newTicket(draft, {
      id: "INC-008",
      scenarioId: "inc-008",
      title: "Outlook and Teams: 'You can't get there from here'",
      description: `Since this morning Outlook and Teams on my laptop both say "You can't get there from here. This application contains sensitive information and can only be accessed from devices or client applications that meet Northstar Labs management compliance policy." The laptop had a BIOS update on ${new Date(suspendedAt).toLocaleDateString("en-GB", { weekday: "long" })} and restarted itself. I have month-end reconciliations due today.\n\n${user.givenName ?? user.cn}, ${user.title ?? "Finance"}`,
      reporterId: user.id,
      affectedIds: [user.id, device.id],
      priority: "P2",
      impact: "Single user",
      urgency: "High",
      category: "Accounts / Microsoft 365",
      channel: "Phone",
      created,
      links: [deviceLink(device), { label: "Sign-in logs", route: "/identity?tab=signins" }, { label: "Conditional Access", route: "/identity?tab=ca" }],
    });
  },
  verify(world, ticket, nowMs) {
    const { user, device } = ticketParts(world, ticket);
    const labels: [string, string][] = [
      ["bitlocker", "BitLocker protection is on for the laptop"],
      ["compliant", "Intune reports the laptop as compliant"],
      ["tested", "A sign-in to Outlook or Teams as the user succeeded after work started"],
    ];
    if (!user || !device || !deviceRecord(world, device.id)) return missing(labels, "The user or the laptop no longer exists. Restart the scenario from Lab Control.");
    const st = deviceState(world, device.id, nowMs);
    const comp = complianceOf(world, device);
    const cloud = cloudUserBySource(world.entra, user.id);
    const tests = cloud ? testsAfterStart(world, ticket, "Test-LabCloudSignIn", (d) => d.userId === cloud.id && (d.app === "exchange" || d.app === "teams") && d.access === true) : [];
    const last = tests.at(-1);
    return [
      { id: "bitlocker", label: `BitLocker protection is on for ${device.cn}`, passed: st.bitlocker === "On", evidence: `C: protection is ${st.bitlocker === "On" ? "on" : st.bitlocker === "Suspended" ? "suspended" : "off"}.` },
      {
        id: "compliant",
        label: `Intune reports ${device.cn} as compliant`,
        passed: comp.state === "Compliant",
        evidence: comp.state === "Compliant" ? `Compliant as of its check-in at ${time(Date.parse(comp.evaluatedAt ?? ""))}.` : `${comp.state === "NonCompliant" ? "Not compliant" : comp.state} as of its check-in at ${comp.evaluatedAt ? time(Date.parse(comp.evaluatedAt)) : "never"}: ${comp.reasons.join("; ")}${st.bitlocker === "On" ? " BitLocker is on now; the device needs to check in (sync) for Intune to see it." : ""}`,
      },
      {
        id: "tested",
        label: `A sign-in to Outlook or Teams as ${user.displayName ?? user.cn} succeeded after work started`,
        passed: Boolean(last),
        evidence: last ? `Sign-in test at ${time(Date.parse(last.at))} (${last.source}): ${last.message}` : "No successful sign-in test to Exchange Online or Teams as the user since work started (Identity > Test sign-in, or Test-LabCloudSignIn).",
      },
    ];
  },
  review(world, ticket) {
    const { user, device } = ticketParts(world, ticket);
    const items: ReviewItem[] = [
      {
        tone: "info",
        title: "Root cause",
        detail: `${FIRMWARE_TOOL} suspended BitLocker before a BIOS update with a reboot count of 0, which means "until resumed", so protection never came back. The compliance policy requires BitLocker, Intune marked the laptop not compliant at its next check-in, and ${CA007} (compliant device for Finance) blocked Microsoft 365 with AADSTS53000.`,
      },
    ];
    const ca = world.entra.policies.find((p) => p.name.startsWith(CA007));
    if (!ca || ca.state !== "enabled") items.push({ tone: "attention", title: `${CA007} is ${ca ? (ca.state === "disabled" ? "off" : "report-only") : "deleted"}`, detail: "Finance can now reach Microsoft 365 from devices that aren't compliant. Fix the device, not the policy." });
    const cloud = user ? cloudUserBySource(world.entra, user.id) : undefined;
    if (ca && cloud) {
      const groups = cloudGroupsOf(world.entra, cloud.id).map((g) => g.id);
      const finance = cloudGroupByName(world.entra, "Finance-Staff");
      if (ca.excludeGroupIds.some((g) => groups.includes(g)) || (finance && !groups.includes(finance.id))) items.push({ tone: "attention", title: "The user is outside the policy now", detail: `${user?.displayName ?? "The user"} is excluded from ${CA007} or no longer in Finance-Staff. That hides the problem instead of fixing it.` });
    }
    const policy = world.endpoints.compliancePolicies[0];
    if (policy && (!policy.requireBitLocker || policy.graceDays > 0)) items.push({ tone: "attention", title: "Compliance policy weakened", detail: `'${policy.name}' ${!policy.requireBitLocker ? "no longer requires BitLocker" : `now allows a ${policy.graceDays}-day grace period`}. That applies to every device; put it back.` });
    const entries = analystEntries(world, ticket).filter((e) => e.outcome === "Success");
    if (entries.some((e) => e.data?.scriptId === "rem-bitlocker")) items.push({ tone: "good", title: "Used the remediation", detail: "The 'Resume BitLocker protection' remediation runs as SYSTEM through Intune: no remote session or local admin rights needed, and it's recorded on the device." });
    else if (entries.some((e) => e.operation === "Resume-BitLocker")) items.push({ tone: "good", title: "Resumed BitLocker remotely", detail: "Resume-BitLocker over Invoke-Command works when the laptop is on the network. The remediation would also have worked off the corporate network." });
    const second = managedComputers(world).find((c) => c.id !== device?.id && deviceRecord(world, c.id)?.bitlocker?.value === "Suspended" && deviceRecord(world, c.id)?.bitlockerRebootCount === 0);
    if (second) {
      const queued = deviceRecord(world, second.id)?.pending?.some((p) => p.action === "remediation" && p.scriptId === "rem-bitlocker");
      items.push(
        queued
          ? { tone: "good", title: `Queued the fix for ${second.cn}`, detail: "The same BIOS update suspended BitLocker there too; the remediation runs when it next checks in." }
          : { tone: "info", title: `${second.cn} has the same problem`, detail: `The same BIOS update suspended BitLocker on ${second.cn}, which is offline. Its user will be blocked when it reconnects; queue the remediation now so it runs at the next check-in.` },
      );
    }
    items.push({ tone: "info", title: "Prevention", detail: `Ask the endpoint team to have ${FIRMWARE_TOOL} suspend BitLocker with a reboot count of 1, so protection resumes by itself after the update.` });
    return [...items, ...workNoteReview(ticket, bitlockerScenario.hints.length)];
  },
};

// ===================================================== INC-009: Print Spooler
const BASELINE = "Windows security baseline (workstations)";
const SPOOLER_REMEDIATION = "rem-spooler";

function spoolerSetting(v: ConfigProfile["history"][number] | undefined): Extract<ProfileSetting, { kind: "service" }> | undefined {
  return v?.settings.find((s): s is Extract<ProfileSetting, { kind: "service" }> => s.kind === "service" && s.service.toLowerCase() === "spooler");
}

const spoolerScenario: ScenarioDefinition = {
  id: "inc-009",
  ticketId: "INC-009",
  title: "Operations can't print: the Print Spooler is disabled",
  skills: ["Security baselines", "Services", "Policy tattooing", "Remediations", "Change history"],
  hints: [
    "Check the Print Spooler on the reporter's device (Endpoints > device > Services, or Invoke-Command { Get-Service Spooler }). What is its start type, and did a restart help?",
    "Something set that start type. The device's Configuration tab and System log show which profile; the profile's version history shows when and why. The 'Restart stopped Print Spooler' remediation results are a clue too.",
    "Profiles need Endpoint Security Manager (Security Administrator) or Policy and Profile Manager (Systems Administrator). Removing a service setting doesn't undo it: Windows keeps the start type the profile wrote. Set the Print Spooler to Automatic explicitly, then sync the device and run a print test.",
  ],
  setup(draft, nowMs) {
    const profile = profileNamed(draft, BASELINE);
    const remediation = draft.endpoints.scripts.find((s) => s.id === SPOOLER_REMEDIATION);
    if (!profile || !remediation) throw new Error(`The '${BASELINE}' profile no longer exists. Reset the lab to restore it.`);
    const base = profile.history.filter((v) => v.version <= 1);
    const changedAt = nowMs - 30 * MS_PER_HOUR;
    const by = cloudAdminUpn("sec-admin");
    const v2 = {
      version: 2,
      modified: iso(changedAt),
      by,
      note: "SEC-2231 (PrintNightmare hardening): disable the Print Spooler where it isn't needed.",
      settings: [...base[0].settings, { kind: "service" as const, id: "svc-spooler", label: "Print Spooler startup type", service: "Spooler", startType: "Disabled" as const }],
    };
    replaceProfile(draft, { ...profile, history: [v2, ...base] });
    plantAudit(draft, {
      at: iso(changedAt),
      actor: by,
      persona: "Security Administrator",
      source: "Intune admin center",
      operation: "Update-MgDeviceManagementDeviceConfiguration",
      target: BASELINE,
      targetId: profile.id,
      outcome: "Success",
      message: `Saved version 2: ${v2.note}`,
      changes: [{ attribute: "Print Spooler startup type", before: "(not configured)", after: "Disabled" }],
    });

    const picked = pickUser(draft, "Operations", { prefer: (c) => isOnline(draft, c.id) });
    if (!picked) throw new Error("No one in Operations has a managed device. Reset the lab to restore them.");
    const { user, device } = picked;
    bringOnline(draft, device, nowMs, 200);
    // Every device that checked in since the change applied it; the daily remediation then failed on each.
    for (const c of managedComputers(draft)) {
      const last = Date.parse(draft.endpoints.devices[c.id].lastCheckIn);
      if (last < changedAt) continue;
      checkInDevice(draft, c.id, last, "Scheduled", { quiet: true });
      if (c.id === device.id) {
        const firstCheck = Math.max(changedAt + 2 * MS_PER_HOUR, last - 8 * MS_PER_HOUR);
        appendEvent(draft, c.id, "mdm.policy", [BASELINE, "Spooler start type", "Disabled"], iso(firstCheck));
        appendEvent(draft, c.id, "svc.starttype", ["Print Spooler", "auto start", "disabled"], iso(firstCheck));
        appendEvent(draft, c.id, "svc.state", ["Print Spooler", "stopped"], iso(firstCheck));
      }
      storeScriptRun(draft, c.id, remediation, {
        at: iso(last),
        version: remediation.version,
        status: "RemediationFailed",
        detectionOutput: "Print Spooler is Stopped (start type Disabled)",
        output: `Started the Print Spooler\nService 'Print Spooler (Spooler)' cannot be started due to the following error: Cannot start service Spooler on computer '${c.cn}'. The service is disabled.`,
        trigger: "Schedule",
      }, { quiet: c.id !== device.id });
    }
    appendEvent(draft, device.id, "sys.restart", [`${draft.domain.netbios}\\${user.sam}`], iso(nowMs - 55 * MS_PER_MINUTE));
    appendEvent(draft, device.id, "sys.boot", [], iso(nowMs - 53 * MS_PER_MINUTE));
    appendEvent(draft, device.id, "print.fail", ["\\\\NS-PRT01\\London-Floor1-MFP", "The local print spooler service is not running."], iso(nowMs - 26 * MS_PER_MINUTE));
    const created = iso(nowMs - 22 * MS_PER_MINUTE);
    draft.tickets["INC-009"] = newTicket(draft, {
      id: "INC-009",
      scenarioId: "inc-009",
      title: "Can't print: 'The local print spooler service is not running'",
      description: `Nobody in Operations has been able to print since yesterday afternoon. Printing from any app does nothing, and adding the printer again says "The local print spooler service is not running. Please restart the spooler or restart the machine." I restarted my PC and it didn't help.\n\n${user.givenName ?? user.cn}, ${user.title ?? "Operations"}`,
      reporterId: user.id,
      affectedIds: [user.id, device.id],
      priority: "P3",
      impact: "Department",
      urgency: "Medium",
      category: "Printing",
      channel: "Self-service portal",
      created,
      links: [deviceLink(device), { label: "Configuration profiles", route: "/endpoints?tab=configuration" }, { label: "Scripts and remediations", route: "/endpoints?tab=scripts" }],
    });
  },
  verify(world, ticket) {
    const { device } = ticketParts(world, ticket);
    const labels: [string, string][] = [
      ["baseline", "The workstation security baseline no longer disables the Print Spooler"],
      ["device", "The Print Spooler on the reporter's device is Automatic and running"],
      ["tested", "A print test on the reporter's device found it ready to print after work started"],
    ];
    const profile = profileNamed(world, BASELINE);
    if (!profile || !device) return missing(labels, "The baseline or the reporter's device no longer exists. Restart the scenario from Lab Control.");
    const latest = profile.history[0];
    const setting = spoolerSetting(latest);
    const svc = findService(world, device.id, "Spooler");
    const applied = appliedSettings(world, device).settings.find((x) => x.setting.kind === "service" && x.setting.service.toLowerCase() === "spooler");
    const enforcedDisabled = applied?.setting.kind === "service" && applied.setting.startType === "Disabled";
    const tests = testsAfterStart(world, ticket, "Test-LabPrint", (d) => d.computerId === device.id && d.deviceReady === true);
    const last = tests.at(-1);
    return [
      {
        id: "baseline",
        label: "The workstation security baseline no longer disables the Print Spooler",
        passed: setting?.startType !== "Disabled",
        evidence: `Version ${latest.version} (${latest.by}) ${setting ? `sets the Print Spooler to ${setting.startType}` : "doesn't configure the Print Spooler"}.`,
      },
      {
        id: "device",
        label: `The Print Spooler on ${device.cn} is Automatic and running`,
        passed: svc?.startType === "Automatic" && svc.status === "Running" && !enforcedDisabled,
        evidence: svc ? `Start type ${svc.startType}, ${svc.status.toLowerCase()}.${enforcedDisabled ? " The profile version it last applied still disables it, so the next check-in would undo a local fix." : ""}` : "The device has no Print Spooler.",
      },
      {
        id: "tested",
        label: `A print test on ${device.cn} found it ready to print after work started`,
        passed: Boolean(last),
        evidence: last ? `Print test at ${time(Date.parse(last.at))} (${last.source}): ${last.message}` : "No print test on the device since work started found the printer mapped and the spooler running (Endpoints > device > Printers > Test printing, or Test-LabPrint).",
      },
    ];
  },
  review(world, ticket) {
    const { device } = ticketParts(world, ticket);
    const items: ReviewItem[] = [
      {
        tone: "info",
        title: "Root cause",
        detail: `Version 2 of '${BASELINE}' (SEC-2231, PrintNightmare hardening) set the Print Spooler to Disabled. The hardening was meant for servers that don't print, but this baseline is assigned to all workstations and laptops, so every device that checked in stopped printing. The daily 'Restart stopped Print Spooler' remediation then failed everywhere, because it starts the service without changing a Disabled start type.`,
      },
    ];
    const profile = profileNamed(world, BASELINE);
    const setting = spoolerSetting(profile?.history[0]);
    const disabled = managedComputers(world).filter((c) => findService(world, c.id, "Spooler")?.startType === "Disabled");
    if (setting?.startType === "Automatic") items.push({ tone: "good", title: "Set the Print Spooler back to Automatic", detail: "Configuring Automatic explicitly undoes the change on every device at its next check-in." });
    else if (!setting) {
      items.push({
        tone: disabled.length ? "attention" : "info",
        title: "Removed the setting",
        detail: `Removing a setting doesn't undo it: Windows keeps the Disabled start type the profile wrote (this is called tattooing).${disabled.length ? ` ${disabled.length} device${disabled.length === 1 ? " still has" : "s still have"} the Print Spooler disabled. Set it to Automatic in the profile so they recover.` : ""}`,
      });
    }
    if (setting?.startType !== "Disabled" && disabled.length && setting?.startType === "Automatic") {
      items.push({ tone: "info", title: `${disabled.length} device${disabled.length === 1 ? "" : "s"} still to recover`, detail: "They apply the corrected baseline at their next check-in (every 8 hours) or when they reconnect." });
    }
    const local = analystEntries(world, ticket).filter((e) => e.outcome === "Success" && (e.operation === "Set-Service" || e.operation === "Start-Service") && e.targetId === device?.id);
    if (local.length && setting?.startType === "Disabled") items.push({ tone: "attention", title: "Fixed one device by hand", detail: "Starting the spooler on the device works until its next check-in, when the baseline disables it again. Fix the baseline." });
    items.push({ tone: "info", title: "Better remediation", detail: "The spooler remediation only runs Start-Service. Setting the start type first (Set-Service -StartupType Automatic) would have shown the conflict with the baseline straight away." });
    items.push({ tone: "info", title: "Prevention", detail: "Keep server hardening in a profile assigned to servers. Test baseline changes on a pilot group before assigning them to all devices." });
    return [...items, ...workNoteReview(ticket, spoolerScenario.hints.length)];
  },
};

// ===================================================== INC-010: app install
const EXPENSES = "app-expenses";

const diskScenario: ScenarioDefinition = {
  id: "inc-010",
  ticketId: "INC-010",
  title: "Northstar Expenses won't install",
  skills: ["App deployment", "Install error codes", "Disk space", "Remediations", "Device sync"],
  hints: [
    "Open the reporter's laptop in Endpoints and look at the Apps tab. What error code did the install fail with, and what does it mean?",
    "Check free space on C: (Overview, or Invoke-Command { Get-Volume -DriveLetter C }). What is using it? Delivery Optimization keeps a cache of downloaded update and app content.",
    "Free space with the 'Clear Delivery Optimization cache' remediation (Help Desk Operator can run it), or Delete-DeliveryOptimizationCache over Invoke-Command. Failed installs are retried after 24 hours or when you sync the device.",
  ],
  setup(draft, nowMs) {
    const app = draft.endpoints.apps.find((a) => a.id === EXPENSES);
    if (!app) throw new Error("The Northstar Expenses app no longer exists. Reset the lab to restore it.");
    const exclude = Object.values(draft.tickets)
      .filter((t) => t.id === "INC-009")
      .flatMap((t) => t.affectedIds.map((id) => draft.users[id]?.sam).filter((x): x is string => Boolean(x)));
    const picked = pickUser(draft, "Compliance", { laptop: true, exclude, prefer: (c) => isOnline(draft, c.id) }) ?? pickUser(draft, "Operations", { laptop: true, exclude });
    if (!picked) throw new Error("No one in Compliance has a managed laptop. Reset the lab to restore them.");
    const { user, device } = picked;
    const last = bringOnline(draft, device, nowMs, 300);
    const rec = draft.endpoints.devices[device.id];
    const facts = deviceFacts(device);
    const filledAt = nowMs - 12 * MS_PER_DAY;
    const firstFail = Date.parse(app.assignments[0]?.assignedAt ?? iso(nowMs - 10 * MS_PER_DAY)) + 3 * MS_PER_HOUR;
    const apps = { ...(rec.apps ?? {}) };
    apps[EXPENSES] = { state: "Failed", at: iso(last), error: "0x80070070", detail: "There is not enough space on the disk (0.9 GB free, 2.2 GB needed)." };
    draft.endpoints.devices[device.id] = { ...rec, freeGb: change(undefined, facts.baseFreeGb, 0.9, filledAt), doCacheGb: 7.4, apps };
    appendEvent(draft, device.id, "disk.low", ["C:"], iso(filledAt + 2 * MS_PER_HOUR));
    appendEvent(draft, device.id, "ime.appfail", [app.name, "0x80070070", "There is not enough space on the disk (0.9 GB free, 2.2 GB needed)."], iso(Math.min(firstFail, last)));
    const created = iso(nowMs - 30 * MS_PER_MINUTE);
    draft.tickets["INC-010"] = newTicket(draft, {
      id: "INC-010",
      scenarioId: "inc-010",
      title: "Northstar Expenses won't install on my laptop",
      description: `Company Portal shows Northstar Expenses as "Install failed" on my laptop, and trying again from Company Portal fails too. Everyone else in my team has had it since last week. I need it to submit expenses before Friday's cut-off.\n\n${user.givenName ?? user.cn}, ${user.title ?? "Compliance"}`,
      reporterId: user.id,
      affectedIds: [user.id, device.id],
      priority: "P4",
      impact: "Single user",
      urgency: "Medium",
      category: "Applications / Endpoint",
      channel: "Self-service portal",
      created,
      links: [deviceLink(device), { label: "Apps", route: "/endpoints?tab=apps" }],
    });
  },
  verify(world, ticket, nowMs) {
    const { device } = ticketParts(world, ticket);
    const app = world.endpoints.apps.find((a) => a.id === EXPENSES);
    const labels: [string, string][] = [
      ["space", "The laptop has enough free space for Northstar Expenses"],
      ["installed", "Northstar Expenses is installed on the laptop"],
    ];
    if (!device || !app || !deviceRecord(world, device.id)) return missing(labels, "The laptop or the app no longer exists. Restart the scenario from Lab Control.");
    const need = app.sizeGb + 1;
    const st = deviceState(world, device.id, nowMs);
    const status = appStatuses(world, device).find((a) => a.app.id === EXPENSES);
    return [
      { id: "space", label: `${device.cn} has at least ${need.toFixed(1)} GB free`, passed: st.freeGb >= need || status?.state === "Installed", evidence: `${st.freeGb.toFixed(1)} GB free on C:.` },
      {
        id: "installed",
        label: `Northstar Expenses is installed on ${device.cn}`,
        passed: status?.state === "Installed",
        evidence: !status ? "The app isn't assigned to the device any more." : status.state === "Installed" ? `Installed${status.at ? ` at ${time(Date.parse(status.at))}` : ""}.` : `${status.state}${status.error ? ` (${status.error}: ${status.detail})` : ""}. ${status.state === "Failed" ? "Intune retries a failed install after 24 hours, or when you sync the device." : ""}`,
      },
    ];
  },
  review(world, ticket) {
    const { device } = ticketParts(world, ticket);
    const items: ReviewItem[] = [
      {
        tone: "info",
        title: "Root cause",
        detail: "C: had 0.9 GB free and the install needs 2.2 GB (the app plus working space), so it failed with 0x80070070 (ERROR_DISK_FULL). Most of the disk was the Delivery Optimization cache: 7.4 GB of old update and app downloads.",
      },
    ];
    const app = world.endpoints.apps.find((a) => a.id === EXPENSES);
    if (app && !app.assignments.some((a) => !a.removedAt && a.intent === "required" && a.groupId === "all-users")) items.push({ tone: "attention", title: "The app's assignment changed", detail: "Northstar Expenses is no longer required for all users. The assignment was fine; the device was the problem." });
    const entries = analystEntries(world, ticket).filter((e) => e.outcome === "Success");
    if (entries.some((e) => e.data?.scriptId === "rem-docache")) items.push({ tone: "good", title: "Used the remediation", detail: "The 'Clear Delivery Optimization cache' remediation runs as SYSTEM and is recorded on the device." });
    else if (entries.some((e) => e.operation === "Delete-DeliveryOptimizationCache")) items.push({ tone: "good", title: "Cleared the cache remotely", detail: "Delete-DeliveryOptimizationCache over Invoke-Command freed the space." });
    if (entries.some((e) => e.operation === "Sync-MgDeviceManagementManagedDevice" && e.targetId === device?.id)) items.push({ tone: "good", title: "Synced the device", detail: "A sync retried the install straight away instead of waiting for the 24-hour retry." });
    const others = managedComputers(world).filter((c) => c.id !== device?.id && appStatuses(world, c).some((a) => a.state === "Failed" && a.error === "0x80070070"));
    if (others.length) items.push({ tone: "info", title: `${others.length} other device${others.length === 1 ? "" : "s"} failed the same way`, detail: `${others.map((c) => c.cn).join(", ")}: same error code. Worth fixing before their users call.` });
    items.push({ tone: "info", title: "Prevention", detail: "A Delivery Optimization profile with a maximum cache size (DOMaxCacheSize) stops the cache filling the disk." });
    return [...items, ...workNoteReview(ticket, diskScenario.hints.length)];
  },
};

export const ENDPOINT_SCENARIO_DEFINITIONS: ScenarioDefinition[] = [hrClientScenario, bitlockerScenario, spoolerScenario, diskScenario];
