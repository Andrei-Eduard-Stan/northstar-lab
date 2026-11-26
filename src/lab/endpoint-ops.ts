// Intune administration: remote actions on managed devices (sync, restart,
// Defender, on-demand remediations), and changes to compliance policies,
// configuration profiles, app assignments and scripts. Every request is
// authorised against the acting persona's Intune roles, audited, and changes
// the shared world. Devices that are offline get the action queued; it runs
// when they next check in. Nothing here manages a real device.

import type { CloudCheck, CloudGate } from "./cloud-gate";
import {
  ALL_DEVICES,
  ALL_USERS,
  applyDeviceAction,
  checkInDevice,
  deviceByRef,
  isReadOnlyKey,
  normKey,
  restartOnDraft,
  settingKey,
  type CheckInSummary,
  type IntunePermission,
  intuneAuthorize,
} from "./endpoints";
import { isOnline, servicesOf } from "./infra";
import { cloudError, isWhatIf, LabError, type OpContext, type WhatIf } from "./lab-error";
import type { AttributeChange, Assignment, CompliancePolicy, ComputerObject, ConfigProfile, DeviceScript, ManagedApp, PendingDeviceAction, ProfileSetting, ProfileVersion, ScriptRunRecord, World } from "./types";
import { iso } from "./util";

/** What the engine provides to run Intune scripts on a device (through the console's interpreter, as SYSTEM). */
export interface DeviceHost {
  runScripts(computerId: string, trigger: ScriptRunRecord["trigger"], onlyScriptId?: string): ScriptRunRecord[];
  hasRunner(): boolean;
}

export interface DeviceActionResult {
  device: string;
  computerId: string;
  queued: boolean;
  message: string;
  summary?: CheckInSummary;
  runs?: ScriptRunRecord[];
}

const NOT_AUTHORISED = "The signed-in user isn't authorised to perform this operation in Microsoft Intune (role-based access control).";

function intune(perm: IntunePermission): CloudCheck {
  return (world, actor) => {
    const r = intuneAuthorize(world, actor.id, perm);
    return r.allowed ? { allowed: true } : { allowed: false, serviceCode: "Forbidden", message: NOT_AUTHORISED, hint: r.reason };
  };
}

export const SCRIPT_STATUS_LABEL: Record<ScriptRunRecord["status"], string> = {
  Success: "Succeeded",
  Failed: "Failed",
  WithoutIssues: "Without issues",
  IssueFixed: "Issue fixed",
  IssueRemains: "Issue remains",
  RemediationFailed: "Remediation failed",
  Error: "Error",
};

function describeCheckIn(s: CheckInSummary): string {
  const parts = [`${s.device} checked in`];
  if (s.appsInstalled.length) parts.push(`installed ${s.appsInstalled.join(", ")}`);
  if (s.appsFailed.length) parts.push(`failed to install ${s.appsFailed.join(", ")}`);
  if (s.staged) parts.push(`installed update 10.0.${s.staged} (restart required)`);
  parts.push(`compliance: ${s.compliance === "NonCompliant" ? "not compliant" : s.compliance === "InGracePeriod" ? "in grace period" : s.compliance.toLowerCase()}`);
  return `${parts.join("; ")}.`;
}

function settingText(s: ProfileSetting): string {
  if (s.kind === "registry") return `${s.type} ${String(s.value)}`;
  if (s.kind === "service") return s.startType;
  return "Deployed";
}

function settingLabel(s: ProfileSetting): string {
  if (s.kind === "registry") return `${s.key}\\${s.name}`;
  if (s.kind === "service") return `${s.service} startup type`;
  return `Printer ${s.printer}`;
}

export class EndpointOps {
  constructor(
    private readonly gate: CloudGate,
    private readonly host: DeviceHost,
  ) {}

  /** Can the acting persona do this in Intune? (For the UI; the operation still checks.) */
  can(perm: IntunePermission): { allowed: boolean; reason: string } {
    const world = this.gate.world();
    const upn = this.gate.actorUpn().toLowerCase();
    const actor = Object.values(world.entra.users).find((u) => !u.deletedAt && u.userPrincipalName.toLowerCase() === upn);
    if (!actor) return { allowed: false, reason: "The persona has no Microsoft Entra ID account." };
    if (!actor.accountEnabled) return { allowed: false, reason: "The persona's cloud account is disabled." };
    return intuneAuthorize(world, actor.id, perm);
  }

  private device(world: World, ref: string): ComputerObject {
    const c = deviceByRef(world, ref);
    if (!c) throw cloudError("NotFound", "ResourceNotFound", `The managed device '${ref}' wasn't found. Only enrolled workstations and laptops are managed by Intune.`, ref);
    return c;
  }

  // ------------------------------------------------------------ remote actions
  private remoteAction(ref: string, ctx: OpContext, spec: { operation: string; perm: IntunePermission; action: PendingDeviceAction["action"]; scriptId?: string; label: string }, apply: (draft: World, c: ComputerObject, now: number, by: string) => { message: string; summary?: CheckInSummary }): DeviceActionResult | WhatIf {
    const c = this.device(this.gate.world(), ref);
    const result = this.gate.cloudMutate<DeviceActionResult>(
      { operation: spec.operation, target: c.cn, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf },
      intune(spec.perm),
      (draft, now, actor) => {
        const by = actor.userPrincipalName;
        if (!isOnline(draft, c.id)) {
          const rec = draft.endpoints.devices[c.id];
          const pending = (rec.pending ?? []).filter((p) => !(p.action === spec.action && p.scriptId === spec.scriptId));
          draft.endpoints.devices[c.id] = { ...rec, pending: [...pending, { action: spec.action, scriptId: spec.scriptId, at: iso(now), by }] };
          const message = `${c.cn} is offline. ${spec.label} is queued and runs when the device next checks in.`;
          return { result: { device: c.cn, computerId: c.id, queued: true, message }, message, data: { computerId: c.id, queued: true, ...(spec.scriptId ? { scriptId: spec.scriptId } : {}) } };
        }
        const done = apply(draft, c, now, by);
        return { result: { device: c.cn, computerId: c.id, queued: false, message: done.message, summary: done.summary }, message: done.message, data: { computerId: c.id, ...(spec.scriptId ? { scriptId: spec.scriptId } : {}), ...(done.summary ? { compliance: done.summary.compliance } : {}) } };
      },
    );
    return result;
  }

  /** Ask the device to check in now (profiles, apps, compliance, scripts). */
  sync(ref: string, ctx: OpContext): DeviceActionResult | WhatIf {
    const result = this.remoteAction(ref, ctx, { operation: "Sync-MgDeviceManagementManagedDevice", perm: "devices.remote", action: "sync", label: "The sync" }, (draft, c, now) => {
      const summary = checkInDevice(draft, c.id, now, "Sync");
      return { message: describeCheckIn(summary), summary };
    });
    if (!isWhatIf(result) && !result.queued) result.runs = this.host.runScripts(result.computerId, "Schedule");
    return result;
  }

  restart(ref: string, ctx: OpContext): DeviceActionResult | WhatIf {
    const result = this.remoteAction(ref, ctx, { operation: "Restart-MgDeviceManagementManagedDeviceNow", perm: "devices.remote", action: "restart", label: "The restart" }, (draft, c, now, by) => {
      const notes = restartOnDraft(draft, c.id, now, `Microsoft Intune (remote restart by ${by})`);
      const summary = checkInDevice(draft, c.id, now, "Restart");
      return { message: `${c.cn} restarted. ${notes.join(" ")} ${describeCheckIn(summary)}`.replace(/\s+/g, " ").trim(), summary };
    });
    if (!isWhatIf(result) && !result.queued) result.runs = this.host.runScripts(result.computerId, "Schedule");
    return result;
  }

  defender(ref: string, action: "quickScan" | "fullScan" | "signatures", ctx: OpContext): DeviceActionResult | WhatIf {
    const signatures = action === "signatures";
    return this.remoteAction(
      ref,
      ctx,
      {
        operation: signatures ? "Update-MgDeviceManagementManagedDeviceWindowsDefenderSignature" : "Invoke-MgScanDeviceManagementManagedDeviceWindowsDefender",
        perm: "devices.remote",
        action: signatures ? "signatureUpdate" : "defenderScan",
        label: signatures ? "The security intelligence update" : "The scan",
      },
      (draft, c, now, by) => ({ message: applyDeviceAction(draft, c.id, { action: signatures ? "signatureUpdate" : "defenderScan", at: iso(now), by, scriptId: action === "fullScan" ? "full" : undefined }, now) }),
    );
  }

  /** Run a remediation on one device now (or when it next checks in). */
  runRemediation(ref: string, scriptId: string, ctx: OpContext): DeviceActionResult | WhatIf {
    const world = this.gate.world();
    const script = world.endpoints.scripts.find((s) => s.id === scriptId || s.name.toLowerCase() === scriptId.toLowerCase());
    if (!script) throw cloudError("NotFound", "ResourceNotFound", `No remediation with id or name '${scriptId}'.`, scriptId);
    if (script.kind !== "remediation") throw cloudError("InvalidArgument", "BadRequest", `'${script.name}' is a platform script. Only remediations can run on demand.`, scriptId);
    const c = this.device(world, ref);
    if (isOnline(world, c.id) && !this.host.hasRunner()) throw new LabError("Unavailable", "Device scripts can't run: the console's script engine isn't loaded.", c.cn);
    const result = this.remoteAction(ref, ctx, { operation: "Initialize-MgBetaDeviceManagementManagedDeviceOnDemandProactiveRemediation", perm: "devices.remediate", action: "remediation", scriptId: script.id, label: `'${script.name}'` }, () => ({ message: `Sent '${script.name}' to ${c.cn}.` }));
    if (!isWhatIf(result) && !result.queued) {
      const runs = this.host.runScripts(c.id, "OnDemand", script.id);
      result.runs = runs;
      if (runs[0]) result.message = `'${script.name}' on ${c.cn}: ${SCRIPT_STATUS_LABEL[runs[0].status]}.`;
    }
    return result;
  }

  // ------------------------------------------------------------ lifecycle
  /** Windows Autopilot: enrol a workstation or laptop with a primary user; it installs required apps and profiles during setup. */
  enrol(computerId: string, primaryUserId: string, ctx: OpContext): DeviceActionResult | WhatIf {
    const world = this.gate.world();
    const c = world.computers[computerId] ?? Object.values(world.computers).find((x) => x.cn.toLowerCase() === computerId.toLowerCase());
    if (!c) throw cloudError("NotFound", "ResourceNotFound", `No computer '${computerId}'.`, computerId);
    if (c.role !== "Workstation" && c.role !== "Laptop") throw cloudError("InvalidArgument", "BadRequest", `${c.cn} is a server; Intune manages workstations and laptops.`, c.cn);
    if (!c.enabled) throw cloudError("InvalidArgument", "BadRequest", `${c.cn}'s computer account is disabled.`, c.cn);
    if (world.endpoints.devices[c.id]) throw cloudError("AlreadyExists", "Conflict", `${c.cn} is already enrolled.`, c.cn);
    const user = world.users[primaryUserId];
    if (!user) throw cloudError("NotFound", "ResourceNotFound", `No user '${primaryUserId}' to set as primary user.`, primaryUserId);
    return this.gate.cloudMutate(
      { operation: "New-LabAutopilotEnrolment", target: c.cn, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf },
      intune("devices.lifecycle"),
      (draft, now) => {
        draft.hosts[c.id] = { ...(draft.hosts[c.id] ?? {}), online: true };
        draft.endpoints.devices[c.id] = { enrolledAt: iso(now), lastCheckIn: iso(now), primaryUserId: user.id };
        const summary = checkInDevice(draft, c.id, now, "Enrolment");
        const message = `${c.cn} enrolled with ${user.displayName ?? user.sam} as primary user; required apps and profiles were installed during setup. Compliance: ${summary.compliance === "Compliant" ? "compliant" : summary.compliance}.`;
        return { result: { device: c.cn, computerId: c.id, queued: false, message, summary }, message, data: { computerId: c.id, userId: user.id } };
      },
    );
  }

  /** Retire: remove company data and management; the device leaves Intune. */
  retire(ref: string, ctx: OpContext): DeviceActionResult | WhatIf {
    const c = this.device(this.gate.world(), ref);
    return this.gate.cloudMutate(
      { operation: "Invoke-MgRetireDeviceManagementManagedDevice", target: c.cn, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf },
      intune("devices.lifecycle"),
      (draft) => {
        const devices = { ...draft.endpoints.devices };
        delete devices[c.id];
        draft.endpoints.devices = devices;
        const message = `${c.cn} retired: company apps, profiles and data are removed and it's no longer managed. It can be re-enrolled for someone else.`;
        return { result: { device: c.cn, computerId: c.id, queued: false, message }, message, data: { computerId: c.id } };
      },
    );
  }

  // ------------------------------------------------------------ policies
  private profile(world: World, id: string): ConfigProfile {
    const p = world.endpoints.profiles.find((x) => x.id === id || x.name.toLowerCase() === id.toLowerCase());
    if (!p) throw cloudError("NotFound", "ResourceNotFound", `No configuration profile with id or name '${id}'.`, id);
    return p;
  }

  private validateSettings(world: World, settings: ProfileSetting[]): void {
    const seen = new Set<string>();
    const client = Object.values(world.computers).find((c) => c.role === "Workstation" && c.enabled);
    const services = client ? servicesOf(world, client.id).map((s) => s.name.toLowerCase()) : [];
    for (const s of settings) {
      const k = settingKey(s);
      if (seen.has(k)) throw cloudError("InvalidArgument", "BadRequest", `The profile sets ${settingLabel(s)} twice.`);
      seen.add(k);
      if (s.kind === "registry") {
        const key = normKey(s.key);
        if (!/^HKLM\\[^\\]/i.test(key)) throw cloudError("InvalidArgument", "BadRequest", `Registry settings must be under HKLM (got '${s.key}').`);
        if (isReadOnlyKey(key)) throw cloudError("InvalidArgument", "BadRequest", `${key} is managed by Windows and can't be set by a profile.`);
        if (!s.name.trim()) throw cloudError("InvalidArgument", "BadRequest", "A registry setting needs a value name.");
        if (s.type === "DWord" && (typeof s.value !== "number" || !Number.isInteger(s.value) || s.value < 0 || s.value > 4294967295)) throw cloudError("InvalidArgument", "BadRequest", `${s.name}: a DWORD is a whole number from 0 to 4294967295.`);
        if (s.type === "String" && String(s.value).length > 1024) throw cloudError("InvalidArgument", "BadRequest", `${s.name}: the value is too long.`);
      } else if (s.kind === "service") {
        if (!services.includes(s.service.toLowerCase())) throw cloudError("InvalidArgument", "BadRequest", `'${s.service}' isn't a service on Windows 11 devices in the lab. Use the service name (for example Spooler), not the display name.`);
      } else if (!/^\\\\[^\\]+\\[^\\]+$/.test(s.printer)) {
        throw cloudError("InvalidArgument", "BadRequest", `Printer connections look like \\\\server\\queue (got '${s.printer}').`);
      }
    }
  }

  /** Save a new version of a profile with these settings. */
  saveProfile(profileId: string, settings: ProfileSetting[], note: string, ctx: OpContext): ProfileVersion | WhatIf {
    const world = this.gate.world();
    const profile = this.profile(world, profileId);
    this.validateSettings(world, settings);
    const latest = profile.history[0];
    const before = new Map(latest.settings.map((s) => [settingKey(s), s]));
    const after = new Map(settings.map((s) => [settingKey(s), s]));
    const changes: AttributeChange[] = [];
    for (const [k, s] of after) {
      const old = before.get(k);
      if (!old) changes.push({ attribute: settingLabel(s), before: "(not configured)", after: settingText(s) });
      else if (settingText(old) !== settingText(s)) changes.push({ attribute: settingLabel(s), before: settingText(old), after: settingText(s) });
    }
    for (const [k, s] of before) if (!after.has(k)) changes.push({ attribute: settingLabel(s), before: settingText(s), after: "(not configured)" });
    if (!changes.length) throw new LabError("Constraint", "Nothing changed: the settings are the same as the current version.", profile.name);
    return this.gate.cloudMutate(
      { operation: "Update-MgDeviceManagementDeviceConfiguration", target: profile.name, targetId: profile.id, source: ctx.source, whatIf: ctx.whatIf },
      intune("policies.write"),
      (draft, now, actor) => {
        const version: ProfileVersion = { version: latest.version + 1, modified: iso(now), by: actor.userPrincipalName, note: note.trim() || undefined, settings: settings.map((s) => ({ ...s })) };
        draft.endpoints.profiles = draft.endpoints.profiles.map((p) => (p.id === profile.id ? { ...p, history: [version, ...p.history] } : p));
        return { result: version, message: `Saved version ${version.version} of '${profile.name}'${version.note ? `: ${version.note}` : "."} Devices apply it at their next check-in.`, changes };
      },
    );
  }

  private validateTargets(world: World, ids: string[]): void {
    for (const id of ids) {
      if (id === ALL_USERS || id === ALL_DEVICES) continue;
      if (!world.entra.groups[id]) throw cloudError("NotFound", "ResourceNotFound", `No group with id '${id}'.`, id);
    }
  }

  private nextAssignments(current: Assignment[], wanted: { groupId: string; intent: Assignment["intent"] }[], now: number): Assignment[] {
    const out: Assignment[] = [];
    for (const a of current) {
      if (a.removedAt) {
        out.push(a);
        continue;
      }
      const keep = wanted.find((w) => w.groupId === a.groupId && w.intent === a.intent);
      out.push(keep ? a : { ...a, removedAt: iso(now) });
    }
    for (const w of wanted) {
      if (!current.some((a) => !a.removedAt && a.groupId === w.groupId && a.intent === w.intent)) out.push({ groupId: w.groupId, intent: w.intent, assignedAt: iso(now) });
    }
    return out;
  }

  private groupName(world: World, id: string): string {
    return id === ALL_USERS ? "All users" : id === ALL_DEVICES ? "All devices" : (world.entra.groups[id]?.displayName ?? id);
  }

  private assignmentText(world: World, list: Assignment[]): string {
    const live = list.filter((a) => !a.removedAt);
    return live.length ? live.map((a) => `${a.intent === "exclude" ? "exclude " : a.intent === "include" ? "" : `${a.intent}: `}${this.groupName(world, a.groupId)}`).join(", ") : "(none)";
  }

  setProfileAssignments(profileId: string, targets: { groupId: string; intent: "include" | "exclude" }[], ctx: OpContext): ConfigProfile | WhatIf {
    const world = this.gate.world();
    const profile = this.profile(world, profileId);
    this.validateTargets(world, targets.map((t) => t.groupId));
    return this.gate.cloudMutate(
      { operation: "Update-MgDeviceManagementDeviceConfigurationAssignment", target: profile.name, targetId: profile.id, source: ctx.source, whatIf: ctx.whatIf },
      intune("policies.write"),
      (draft, now) => {
        const assignments = this.nextAssignments(profile.assignments, targets, now);
        const next = { ...profile, assignments };
        draft.endpoints.profiles = draft.endpoints.profiles.map((p) => (p.id === profile.id ? next : p));
        return { result: next, message: `'${profile.name}' is now assigned to ${this.assignmentText(draft, assignments)}.`, changes: [{ attribute: "Assignments", before: this.assignmentText(world, profile.assignments), after: this.assignmentText(draft, assignments) }] };
      },
    );
  }

  updateCompliancePolicy(policyId: string, patch: Partial<Pick<CompliancePolicy, "requireBitLocker" | "requireRealtime" | "requireFirewall" | "maxSignatureAgeDays" | "minOsBuild" | "graceDays">>, ctx: OpContext): CompliancePolicy | WhatIf {
    const world = this.gate.world();
    const policy = world.endpoints.compliancePolicies.find((p) => p.id === policyId || p.name.toLowerCase() === policyId.toLowerCase());
    if (!policy) throw cloudError("NotFound", "ResourceNotFound", `No compliance policy with id or name '${policyId}'.`, policyId);
    if (patch.graceDays !== undefined && (!Number.isInteger(patch.graceDays) || patch.graceDays < 0 || patch.graceDays > 120)) throw cloudError("InvalidArgument", "BadRequest", "The grace period is 0 to 120 days.");
    if (patch.maxSignatureAgeDays !== undefined && patch.maxSignatureAgeDays !== null && (!Number.isInteger(patch.maxSignatureAgeDays) || patch.maxSignatureAgeDays < 1 || patch.maxSignatureAgeDays > 30)) throw cloudError("InvalidArgument", "BadRequest", "Security intelligence age is 1 to 30 days.");
    if (patch.minOsBuild && !/^10\.0\.\d{5}\.\d+$/.test(patch.minOsBuild)) throw cloudError("InvalidArgument", "BadRequest", "Minimum OS version looks like 10.0.22631.4460.");
    const changes: AttributeChange[] = [];
    for (const [k, v] of Object.entries(patch) as [keyof typeof patch, unknown][]) {
      if (v === undefined || policy[k] === v) continue;
      changes.push({ attribute: k, before: String(policy[k] ?? "(not configured)"), after: String(v ?? "(not configured)") });
    }
    if (!changes.length) throw new LabError("Constraint", "Nothing changed.", policy.name);
    return this.gate.cloudMutate(
      { operation: "Update-MgDeviceManagementDeviceCompliancePolicy", target: policy.name, targetId: policy.id, source: ctx.source, whatIf: ctx.whatIf },
      intune("policies.write"),
      (draft, now) => {
        const next: CompliancePolicy = { ...policy, ...patch, modified: iso(now) };
        draft.endpoints.compliancePolicies = draft.endpoints.compliancePolicies.map((p) => (p.id === policy.id ? next : p));
        return { result: next, message: `Updated '${policy.name}'. Devices are re-evaluated at their next check-in.`, changes };
      },
    );
  }

  // ------------------------------------------------------------------ apps
  private app(world: World, id: string): ManagedApp {
    const a = world.endpoints.apps.find((x) => x.id === id || x.name.toLowerCase() === id.toLowerCase());
    if (!a) throw cloudError("NotFound", "ResourceNotFound", `No app with id or name '${id}'.`, id);
    return a;
  }

  /** Assign an app to a group as required, available or excluded (null removes the group's assignment). */
  setAppAssignment(appId: string, groupId: string, intent: "required" | "available" | "exclude" | null, ctx: OpContext): ManagedApp | WhatIf {
    const world = this.gate.world();
    const app = this.app(world, appId);
    this.validateTargets(world, [groupId]);
    const wanted = app.assignments.filter((a) => !a.removedAt && a.groupId !== groupId).map((a) => ({ groupId: a.groupId, intent: a.intent }));
    if (intent) wanted.push({ groupId, intent });
    return this.gate.cloudMutate(
      { operation: "Update-MgDeviceAppManagementMobileAppAssignment", target: app.name, targetId: app.id, source: ctx.source, whatIf: ctx.whatIf },
      intune("apps.write"),
      (draft, now) => {
        const assignments = this.nextAssignments(app.assignments, wanted, now);
        const next: ManagedApp = { ...app, assignments, modified: iso(now) };
        draft.endpoints.apps = draft.endpoints.apps.map((a) => (a.id === app.id ? next : a));
        return { result: next, message: `${app.name}: ${intent ? `${intent} for` : "removed the assignment for"} ${this.groupName(draft, groupId)}.`, changes: [{ attribute: "Assignments", before: this.assignmentText(world, app.assignments), after: this.assignmentText(draft, assignments) }] };
      },
    );
  }

  setAutoInstallDependency(appId: string, on: boolean, ctx: OpContext): ManagedApp | WhatIf {
    const world = this.gate.world();
    const app = this.app(world, appId);
    if (!app.dependsOn) throw new LabError("Constraint", `${app.name} has no dependency.`, app.name);
    return this.gate.cloudMutate(
      { operation: "Update-MgDeviceAppManagementMobileAppRelationship", target: app.name, targetId: app.id, source: ctx.source, whatIf: ctx.whatIf },
      intune("apps.write"),
      (draft, now) => {
        const next: ManagedApp = { ...app, autoInstallDependency: on, modified: iso(now) };
        draft.endpoints.apps = draft.endpoints.apps.map((a) => (a.id === app.id ? next : a));
        const dep = draft.endpoints.apps.find((a) => a.id === app.dependsOn);
        return { result: next, message: `${app.name}: ${on ? "installs" : "no longer installs"} ${dep?.name ?? "its dependency"} automatically.`, changes: [{ attribute: "Automatically install dependency", before: String(Boolean(app.autoInstallDependency)), after: String(on) }] };
      },
    );
  }

  // --------------------------------------------------------------- scripts
  saveScript(input: { id?: string; name: string; description: string; kind: DeviceScript["kind"]; script: string; detection?: string; schedule: DeviceScript["schedule"] }, ctx: OpContext): DeviceScript | WhatIf {
    const world = this.gate.world();
    const existing = input.id ? world.endpoints.scripts.find((s) => s.id === input.id) : undefined;
    if (input.id && !existing) throw cloudError("NotFound", "ResourceNotFound", `No script with id '${input.id}'.`, input.id);
    const name = input.name.trim();
    if (!name) throw cloudError("InvalidArgument", "BadRequest", "The script needs a name.");
    if (world.endpoints.scripts.some((s) => s.id !== existing?.id && s.name.toLowerCase() === name.toLowerCase())) throw cloudError("AlreadyExists", "BadRequest", `A script named '${name}' already exists.`);
    if (!input.script.trim()) throw cloudError("InvalidArgument", "BadRequest", input.kind === "remediation" ? "The remediation script is empty." : "The script is empty.");
    if (input.kind === "remediation" && !input.detection?.trim()) throw cloudError("InvalidArgument", "BadRequest", "A remediation needs a detection script (exit 1 when the issue is found).");
    if (input.script.length > 20_000 || (input.detection?.length ?? 0) > 20_000) throw cloudError("InvalidArgument", "BadRequest", "Scripts are limited to 20,000 characters in the lab.");
    return this.gate.cloudMutate(
      { operation: existing ? "Update-MgBetaDeviceManagementDeviceHealthScript" : "New-MgBetaDeviceManagementDeviceHealthScript", target: name, targetId: existing?.id, source: ctx.source, whatIf: ctx.whatIf },
      intune("scripts.write"),
      (draft, now, actor) => {
        const changed = existing && (existing.script !== input.script || existing.detection !== input.detection);
        const script: DeviceScript = existing
          ? { ...existing, name, description: input.description, script: input.script, detection: input.kind === "remediation" ? input.detection : undefined, schedule: input.schedule, kind: input.kind, version: existing.version + (changed ? 1 : 0), modified: iso(now) }
          : {
              id: `scr-${now.toString(36)}`,
              name,
              description: input.description,
              kind: input.kind,
              script: input.script,
              detection: input.kind === "remediation" ? input.detection : undefined,
              schedule: input.schedule,
              version: 1,
              created: iso(now),
              modified: iso(now),
              author: actor.userPrincipalName,
              assignments: [],
            };
        draft.endpoints.scripts = existing ? draft.endpoints.scripts.map((s) => (s.id === script.id ? script : s)) : [...draft.endpoints.scripts, script];
        return {
          result: script,
          message: existing ? `Saved '${name}'${changed ? ` (version ${script.version}: devices run it again at their next check-in)` : ""}.` : `Created ${input.kind === "remediation" ? "remediation" : "script"} '${name}'. Assign it to groups, or run it on a device on demand.`,
          data: { scriptId: script.id },
        };
      },
    );
  }

  setScriptAssignments(scriptId: string, groupIds: string[], ctx: OpContext): DeviceScript | WhatIf {
    const world = this.gate.world();
    const script = world.endpoints.scripts.find((s) => s.id === scriptId || s.name.toLowerCase() === scriptId.toLowerCase());
    if (!script) throw cloudError("NotFound", "ResourceNotFound", `No script with id or name '${scriptId}'.`, scriptId);
    this.validateTargets(world, groupIds);
    return this.gate.cloudMutate(
      { operation: "Set-MgBetaDeviceManagementDeviceHealthScriptAssignment", target: script.name, targetId: script.id, source: ctx.source, whatIf: ctx.whatIf },
      intune("scripts.write"),
      (draft, now) => {
        const assignments = this.nextAssignments(script.assignments, groupIds.map((groupId) => ({ groupId, intent: "include" as const })), now);
        const next = { ...script, assignments };
        draft.endpoints.scripts = draft.endpoints.scripts.map((s) => (s.id === script.id ? next : s));
        return { result: next, message: `'${script.name}' is now assigned to ${this.assignmentText(draft, assignments)}.`, changes: [{ attribute: "Assignments", before: this.assignmentText(world, script.assignments), after: this.assignmentText(draft, assignments) }] };
      },
    );
  }
}
