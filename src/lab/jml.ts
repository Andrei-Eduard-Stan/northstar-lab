// The JML (joiners, movers, leavers) assistant: turns an HR event into a plan
// across Active Directory, Entra ID and Intune, runs it step by step with the
// acting persona's own rights (so a denied step is reported, not skipped
// silently), and checks the end state. Each step goes through the engine,
// which audits it. The engine provides the operations (JmlApi), so this
// module doesn't depend on the engine.

import { directGroups, groupBySam, userBySam } from "./directory";
import { cloudUserBySource, LICENCE_GROUP } from "./entra";
import { deviceRecord, managedComputers, primaryUser } from "./endpoints";
import type { ComputerObject, HrEvent, JmlRun, JmlStep, UserObject, World } from "./types";
import { iso } from "./util";

export interface JmlUserInput {
  name: string;
  sam: string;
  upn: string;
  givenName: string;
  surname: string;
  displayName: string;
  parentId: string;
  department: string;
  title: string;
  office: string;
  managerId: string | null;
  mail: string;
  employeeId: string;
  description: string;
  password: string;
}

/** Engine operations the assistant uses; each throws LabError when refused or invalid. */
export interface JmlApi {
  world(): World;
  now(): number;
  whoami(): { by: string; persona: string };
  createUser(input: JmlUserInput, whatIf: boolean): string | null;
  updateUser(id: string, changes: { department?: string; title?: string; managerId?: string | null; description?: string; office?: string }, whatIf: boolean): void;
  moveUser(id: string, containerId: string, whatIf: boolean): void;
  addToGroup(groupId: string, userId: string, whatIf: boolean): void;
  removeFromGroup(groupId: string, userId: string, whatIf: boolean): void;
  setEnabled(id: string, enabled: boolean, whatIf: boolean): void;
  resetPassword(id: string, password: string, whatIf: boolean): void;
  setComputerOwner(computerId: string, userId: string | null, description: string | null, whatIf: boolean): void;
  revokeSessions(cloudUserId: string, whatIf: boolean): void;
  enrolDevice(computerId: string, userId: string, whatIf: boolean): void;
  retireDevice(computerId: string, whatIf: boolean): void;
  newPassword(): string;
  errorText(error: unknown): string;
}

const STAFF = "ou-staff";
export const CONTRACTORS_OU = "ou-staff-contractors";
export const LEAVERS_OU = "ou-leavers";

export function departmentOu(world: World, department: string): string | undefined {
  return Object.values(world.containers).find((c) => c.parentId === STAFF && c.name.toLowerCase() === department.toLowerCase() && c.id !== CONTRACTORS_OU)?.id;
}

export function roleGroupSam(department: string): string {
  return `${department}-Staff`;
}

/** Groups tied to a department's role or resources (removed when someone moves out). */
function departmentGroups(world: World, userId: string, department: string): string[] {
  const prefix = `${department.toLowerCase()}-`;
  return directGroups(world, userId)
    .filter((g) => g.sam.toLowerCase().startsWith(prefix))
    .map((g) => g.id);
}

function samFor(world: World, given: string, surname: string): string {
  const base = `${given[0] ?? "x"}${surname}`.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 18);
  let sam = base;
  for (let n = 2; userBySam(world, sam); n += 1) sam = `${base}${n}`;
  return sam;
}

function mailFor(world: World, given: string, surname: string): string {
  const base = `${given}.${surname}`.toLowerCase().replace(/[^a-z0-9.]/g, "");
  const used = new Set(Object.values(world.users).map((u) => u.mail?.toLowerCase()));
  let mail = `${base}@${world.domain.dnsRoot}`;
  for (let n = 2; used.has(mail); n += 1) mail = `${base}${n}@${world.domain.dnsRoot}`;
  return mail;
}

/** An unassigned, enabled laptop waiting in the Computers container (or any unassigned laptop). */
export function spareLaptop(world: World): ComputerObject | undefined {
  const spare = Object.values(world.computers)
    .filter((c) => c.role === "Laptop" && c.enabled && !c.managedById && !deviceRecord(world, c.id))
    .sort((a, b) => a.cn.localeCompare(b.cn));
  return spare.find((c) => c.parentId === "cn-computers") ?? spare[0];
}

export function devicesOf(world: World, userId: string): ComputerObject[] {
  const managed = managedComputers(world).filter((c) => primaryUser(world, c)?.id === userId);
  const owned = Object.values(world.computers).filter((c) => c.managedById === userId && !managed.includes(c));
  return [...managed, ...owned];
}

/** The next free HR employee number (accounts and joiner events not yet run). */
export function nextEmployeeId(world: World): string {
  const used = [...Object.values(world.users).map((u) => u.employeeId ?? ""), ...(world.automation?.hrEvents ?? []).map((e) => e.joiner?.employeeId ?? "")];
  return `NS${Math.max(1000, ...used.map((v) => Number(/^NS(\d+)$/.exec(v)?.[1] ?? 0))) + 1}`;
}

export function eventSubject(world: World, e: HrEvent): string {
  if (e.kind === "joiner" && e.joiner) return `${e.joiner.givenName} ${e.joiner.surname}`;
  const u = e.userId ? world.users[e.userId] : undefined;
  return u?.displayName ?? u?.cn ?? "unknown";
}

interface PlannedStep extends Omit<JmlStep, "status" | "message"> {
  run: (api: JmlApi, whatIf: boolean, ctx: { userId: string | null }) => void;
  /** Preview can't call the engine for this step (it depends on an earlier one). */
  dependsOnEarlier?: boolean;
  /** Not an error when refused: someone else (or a schedule) does it. */
  optional?: boolean;
}

function joinerPlan(world: World, e: HrEvent): PlannedStep[] {
  const j = e.joiner;
  if (!j) return [];
  const contractor = j.workerType !== "Permanent";
  const ou = contractor ? CONTRACTORS_OU : departmentOu(world, j.department);
  const ouName = ou ? (world.containers[ou]?.name ?? ou) : `${j.department} (missing)`;
  const sam = samFor(world, j.givenName, j.surname);
  const role = groupBySam(world, roleGroupSam(j.department));
  const licence = groupBySam(world, LICENCE_GROUP);
  const laptop = spareLaptop(world);
  const manager = j.managerId ? world.users[j.managerId] : undefined;
  const steps: PlannedStep[] = [
    {
      key: "create",
      system: "Active Directory",
      action: "Create the account",
      detail: `${j.givenName} ${j.surname} (${sam}) in OU=${ouName}, ${j.title}, reporting to ${manager?.displayName ?? "no manager"}, employee ID ${j.employeeId}; a temporary password the user must change.`,
      run: (api, whatIf, ctx) => {
        if (!ou) throw new Error(`There's no OU for the ${j.department} department.`);
        const w = api.world();
        const pw = api.newPassword();
        const id = api.createUser(
          {
            name: `${j.givenName} ${j.surname}`,
            sam,
            upn: `${sam}@${w.domain.dnsRoot}`,
            givenName: j.givenName,
            surname: j.surname,
            displayName: `${j.givenName} ${j.surname}`,
            parentId: ou,
            department: j.department,
            title: j.title,
            office: j.office,
            managerId: j.managerId,
            mail: mailFor(w, j.givenName, j.surname),
            employeeId: j.employeeId,
            description: `Joiner ${e.id}`,
            password: pw,
          },
          whatIf,
        );
        if (id) ctx.userId = id;
      },
    },
  ];
  if (role) steps.push({ key: "role", system: "Active Directory", action: `Add to ${role.sam}`, detail: `Role group for ${j.department}: shares, mail lists and app access follow from it.`, dependsOnEarlier: true, run: (api, whatIf, ctx) => api.addToGroup(role.id, ctx.userId ?? "", whatIf) });
  if (licence && !contractor) steps.push({ key: "licence", system: "Active Directory", action: `Add to ${licence.sam}`, detail: "Group-based licensing assigns Microsoft 365 E3 once the account syncs.", dependsOnEarlier: true, run: (api, whatIf, ctx) => api.addToGroup(licence.id, ctx.userId ?? "", whatIf) });
  if (contractor) steps.push({ key: "licence", system: "Active Directory", action: "No licence group", detail: "Contractors use their own organisation's Microsoft 365 (guest access), and OU=Contractors isn't synchronised.", run: () => undefined });
  steps.push({
    key: "sync",
    system: "Entra ID",
    action: "Cloud account",
    detail: contractor ? "Not synchronised (OU=Contractors is out of scope)." : "Created by the next Entra Connect sync (every 30 minutes), with the licence.",
    run: () => undefined,
  });
  if (laptop) {
    steps.push({
      key: "device",
      system: "Active Directory",
      action: `Assign ${laptop.cn}`,
      detail: `Set ${laptop.cn}'s managedBy to the new user and note the assignment.`,
      dependsOnEarlier: true,
      run: (api, whatIf, ctx) => api.setComputerOwner(laptop.id, ctx.userId, `Assigned to ${j.givenName} ${j.surname} (${e.id})`, whatIf),
    });
    steps.push({ key: "enrol", system: "Intune", action: `Enrol ${laptop.cn}`, detail: "Windows Autopilot: enrol it with the new user as primary user; required apps and profiles install during setup.", dependsOnEarlier: true, run: (api, whatIf, ctx) => api.enrolDevice(laptop.id, ctx.userId ?? "", whatIf) });
  } else {
    steps.push({ key: "device", system: "Intune", action: "Assign a device", detail: "No spare laptop is available: raise a hardware request.", run: () => undefined });
  }
  return steps;
}

function moverPlan(world: World, e: HrEvent): PlannedStep[] {
  const u = e.userId ? world.users[e.userId] : undefined;
  const m = e.move;
  if (!u || !m) return [];
  const ou = departmentOu(world, m.department);
  const old = u.department ?? "";
  const remove = old && old !== m.department ? departmentGroups(world, u.id, old) : [];
  const role = groupBySam(world, roleGroupSam(m.department));
  const manager = m.managerId ? world.users[m.managerId] : undefined;
  const steps: PlannedStep[] = [];
  if (ou && u.parentId !== ou) steps.push({ key: "move", system: "Active Directory", action: `Move to OU=${world.containers[ou]?.name}`, detail: "Department OUs drive delegation and policies.", run: (api, whatIf) => api.moveUser(u.id, ou, whatIf) });
  steps.push({
    key: "attributes",
    system: "Active Directory",
    action: "Update department, title and manager",
    detail: `${old || "(none)"} → ${m.department}; ${u.title ?? "(none)"} → ${m.title}; manager ${manager?.displayName ?? "none"}.`,
    run: (api, whatIf) => api.updateUser(u.id, { department: m.department, title: m.title, managerId: m.managerId }, whatIf),
  });
  for (const gid of remove) {
    const g = world.groups[gid];
    steps.push({ key: `remove-${g.sam}`, system: "Active Directory", action: `Remove from ${g.sam}`, detail: `Access that belonged to the old role in ${old}.`, run: (api, whatIf) => api.removeFromGroup(gid, u.id, whatIf) });
  }
  if (role && !role.memberIds.includes(u.id)) steps.push({ key: "role", system: "Active Directory", action: `Add to ${role.sam}`, detail: `Role group for ${m.department}.`, run: (api, whatIf) => api.addToGroup(role.id, u.id, whatIf) });
  steps.push({ key: "sync", system: "Entra ID", action: "Cloud account", detail: "Department, title, manager and group changes reach Entra ID at the next sync.", run: () => undefined });
  return steps;
}

function leaverPlan(world: World, e: HrEvent): PlannedStep[] {
  const u = e.userId ? world.users[e.userId] : undefined;
  if (!u) return [];
  const groups = directGroups(world, u.id).filter((g) => g.sam !== "Domain Users");
  const cloud = cloudUserBySource(world.entra, u.id);
  const devices = devicesOf(world, u.id);
  const date = new Date(Date.parse(e.effective)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const steps: PlannedStep[] = [
    { key: "disable", system: "Active Directory", action: "Disable the account", detail: "Sign-in stops on-premises now and in the cloud after the next sync.", run: (api, whatIf) => api.setEnabled(u.id, false, whatIf) },
    { key: "password", system: "Active Directory", action: "Reset the password", detail: "A random password nobody knows, so cached credentials stop working.", run: (api, whatIf) => api.resetPassword(u.id, api.newPassword(), whatIf) },
  ];
  for (const g of groups) steps.push({ key: `remove-${g.sam}`, system: "Active Directory", action: `Remove from ${g.sam}`, detail: g.sam === LICENCE_GROUP ? "Frees the Microsoft 365 licence after the next sync." : "Access granted through this group ends.", run: (api, whatIf) => api.removeFromGroup(g.id, u.id, whatIf) });
  steps.push({
    key: "move",
    system: "Active Directory",
    action: "Move to OU=Leavers",
    detail: `Description: "Left ${date} (${e.id})". The account is kept for 30 days for mail and file handover.`,
    run: (api, whatIf) => {
      api.updateUser(u.id, { description: `Left ${date} (${e.id}). Groups removed: ${groups.map((g) => g.sam).join(", ") || "none"}` }, whatIf);
      api.moveUser(u.id, LEAVERS_OU, whatIf);
    },
  });
  if (cloud) steps.push({ key: "revoke", system: "Entra ID", action: "Revoke sign-in sessions", detail: "Ends cloud sessions now rather than when the disabled account syncs.", run: (api, whatIf) => api.revokeSessions(cloud.id, whatIf) });
  for (const c of devices) {
    if (deviceRecord(world, c.id)) steps.push({ key: `retire-${c.cn}`, system: "Intune", action: `Retire ${c.cn}`, detail: "Removes company data and management; the laptop comes back to IT for reuse.", run: (api, whatIf) => api.retireDevice(c.id, whatIf) });
    steps.push({ key: `return-${c.cn}`, system: "Active Directory", action: `Release ${c.cn}`, detail: "Clear managedBy and note that it's awaiting return.", run: (api, whatIf) => api.setComputerOwner(c.id, null, `Returned to IT ${date} (${e.id}), previously ${u.displayName ?? u.cn}`, whatIf) });
  }
  return steps;
}

function plan(world: World, e: HrEvent): PlannedStep[] {
  return e.kind === "joiner" ? joinerPlan(world, e) : e.kind === "mover" ? moverPlan(world, e) : leaverPlan(world, e);
}

/** What the assistant would do, without running anything. */
export function planJml(world: World, e: HrEvent): JmlStep[] {
  return plan(world, e).map((s) => ({ key: s.key, system: s.system, action: s.action, detail: s.detail, status: "Would run" }));
}

/**
 * Run (or preview) the plan. In a preview each step is checked with -WhatIf
 * semantics: the engine validates and authorises without changing anything.
 * A failed account creation stops the steps that depend on it.
 */
export function executeJml(api: JmlApi, e: HrEvent, whatIf: boolean): { run: JmlRun; resultUserId: string | null } {
  const steps = plan(api.world(), e);
  const ctx: { userId: string | null } = { userId: e.resultUserId ?? null };
  const out: JmlStep[] = [];
  let blocked = false;
  for (const s of steps) {
    const base = { key: s.key, system: s.system, action: s.action, detail: s.detail };
    if (blocked && s.dependsOnEarlier) {
      out.push({ ...base, status: "Skipped", message: "Skipped: the account wasn't created." });
      continue;
    }
    if (whatIf && s.dependsOnEarlier && !ctx.userId) {
      out.push({ ...base, status: "Would run", message: "Runs after the account is created." });
      continue;
    }
    try {
      s.run(api, whatIf, ctx);
      out.push({ ...base, status: whatIf ? "Would run" : "Done" });
    } catch (error) {
      const message = api.errorText(error);
      out.push({ ...base, status: whatIf ? "Would fail" : s.optional ? "Skipped" : "Failed", message });
      if (s.key === "create") blocked = true;
    }
  }
  const who = api.whoami();
  const failed = out.some((s) => s.status === "Failed" || s.status === "Would fail");
  return {
    run: { at: iso(api.now()), by: who.by, persona: who.persona, whatIf, steps: out, outcome: whatIf ? "Preview" : failed ? "Needs attention" : "Completed" },
    resultUserId: ctx.userId,
  };
}

export interface JmlCheck {
  label: string;
  passed: boolean;
  detail: string;
}

/** The end state an HR event should leave, checked against the world. */
export function checkJml(world: World, e: HrEvent): JmlCheck[] {
  const checks: JmlCheck[] = [];
  const groupsOf = (u: UserObject) => directGroups(world, u.id).map((g) => g.sam);
  if (e.kind === "joiner" && e.joiner) {
    const u = e.resultUserId ? world.users[e.resultUserId] : undefined;
    const j = e.joiner;
    checks.push({ label: "Account exists and is enabled", passed: Boolean(u?.enabled), detail: u ? `${u.sam}${u.enabled ? "" : " (disabled)"}` : "Not created yet." });
    if (!u) return checks;
    const ou = j.workerType === "Permanent" ? departmentOu(world, j.department) : CONTRACTORS_OU;
    checks.push({ label: "In the right OU", passed: u.parentId === ou, detail: `OU=${world.containers[u.parentId]?.name ?? u.parentId}` });
    checks.push({ label: `In ${roleGroupSam(j.department)}`, passed: groupsOf(u).includes(roleGroupSam(j.department)), detail: groupsOf(u).join(", ") || "No groups" });
    if (j.workerType === "Permanent") checks.push({ label: `In ${LICENCE_GROUP}`, passed: groupsOf(u).includes(LICENCE_GROUP), detail: groupsOf(u).includes(LICENCE_GROUP) ? "Licensed through the group." : "No licence group." });
    const device = devicesOf(world, u.id)[0];
    checks.push({ label: "Has a managed device", passed: Boolean(device && deviceRecord(world, device.id)), detail: device ? `${device.cn}${deviceRecord(world, device.id) ? " (enrolled)" : " (not enrolled)"}` : "No device assigned." });
    const cloud = cloudUserBySource(world.entra, u.id);
    checks.push({ label: "Cloud account (after sync)", passed: j.workerType !== "Permanent" || Boolean(cloud), detail: cloud ? cloud.userPrincipalName : j.workerType === "Permanent" ? "Not synced yet: the next Entra Connect cycle creates it." : "Not synchronised (contractor)." });
    return checks;
  }
  const u = e.userId ? world.users[e.userId] : undefined;
  if (!u) return [{ label: "Account exists", passed: false, detail: "The account no longer exists." }];
  if (e.kind === "mover" && e.move) {
    const m = e.move;
    const ou = departmentOu(world, m.department);
    checks.push({ label: `In OU=${m.department}`, passed: u.parentId === ou, detail: `OU=${world.containers[u.parentId]?.name ?? u.parentId}` });
    checks.push({ label: "Department and title updated", passed: u.department === m.department && u.title === m.title, detail: `${u.department ?? "(none)"}, ${u.title ?? "(none)"}` });
    checks.push({ label: `In ${roleGroupSam(m.department)}`, passed: groupsOf(u).includes(roleGroupSam(m.department)), detail: groupsOf(u).join(", ") || "No groups" });
    const lingering = groupsOf(u).filter((g) => !g.toLowerCase().startsWith(`${m.department.toLowerCase()}-`) && /-(Staff|Share-RW|Share-RO|Payroll|Approvers)$/i.test(g) && g !== LICENCE_GROUP);
    checks.push({ label: "No access left from the old role", passed: lingering.length === 0, detail: lingering.length ? `Still in ${lingering.join(", ")}` : "None." });
    return checks;
  }
  checks.push({ label: "Account disabled", passed: !u.enabled, detail: u.enabled ? "Still enabled." : "Disabled." });
  checks.push({ label: "In OU=Leavers", passed: u.parentId === LEAVERS_OU, detail: `OU=${world.containers[u.parentId]?.name ?? u.parentId}` });
  const left = groupsOf(u).filter((g) => g !== "Domain Users");
  checks.push({ label: "Group memberships removed", passed: left.length === 0, detail: left.length ? left.join(", ") : "None left." });
  const cloud = cloudUserBySource(world.entra, u.id);
  const revoked = cloud?.sessionsRevokedAt ? Date.parse(cloud.sessionsRevokedAt) >= Date.parse(e.received) : false;
  if (cloud) checks.push({ label: "Cloud sessions revoked", passed: revoked, detail: revoked ? "Refresh tokens revoked." : "Sessions still valid until the disabled account syncs." });
  const devices = devicesOf(world, u.id);
  checks.push({ label: "Devices retired and released", passed: devices.length === 0, detail: devices.length ? devices.map((c) => c.cn).join(", ") : "None assigned." });
  return checks;
}
