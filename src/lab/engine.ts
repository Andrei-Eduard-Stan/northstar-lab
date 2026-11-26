// LabEngine: the single gateway for every state change. Each mutation is
// validated, authorised against the acting persona, applied to a copy-on-write
// draft, audited, committed, persisted and published to subscribers.

import { evaluateShareAccess, evaluateSignIn, type ShareAccessEvaluation, type SignInEvaluation } from "./access";
import {
  containerDnOf,
  directGroups,
  dnOf,
  getObject,
  groupByRid,
  groupBySam,
  indexOf,
  invalidateIndex,
  primaryGroupOf,
  RID,
  userBySam,
} from "./directory";
import { azureFlow, cloneAzure, inAzureAddressSpace, vmByPublicIp } from "./azure";
import { AzureOps } from "./azure-ops";
import type { CloudCheck, CloudGate, CloudMeta, CloudOutcome, OnPremMeta, OnPremOutcome } from "./cloud-gate";
import { applySyncRun, cloneTenant, cloudActor, cloudAdminUpn, invalidateLicenceUsage, OFFICE_EGRESS, PERSONA_CLOUD_ADMINS, syncServerProblem } from "./entra";
import { EntraOps } from "./entra-ops";
import { EndpointOps } from "./endpoint-ops";
import { generateTemporaryPassword } from "./entra-ops";
import { checkJml, executeJml, type JmlApi } from "./jml";
import { nextRunAfter, parseAt, type TaskScriptRunner } from "./tasks";
import {
  applyDeviceAction,
  cacheGbOf,
  change,
  checkInDevice,
  cloneEndpoints,
  deviceFacts,
  dueDevices,
  dueScripts,
  executeScript,
  hrClientCheck,
  isReadOnlyKey,
  nextSweep,
  normKey,
  printCheck,
  readValue,
  registryKeys,
  restartOnDraft,
  stateAt,
  storeScriptRun,
  type CheckInReason,
  type DeviceScriptRunner,
  type HealthCheck,
  type RegValueView,
} from "./endpoints";
import { DEFAULT_SEED, generateWorld, UPN_SUFFIX } from "./generate";
import {
  appendEvent,
  computerByName,
  diagnoseComputer,
  dnsRecords,
  endpointOf,
  findService,
  firewallRulesOf,
  fqdn,
  isIpv4,
  isOnline,
  locateDomainController,
  pdc,
  relativeName,
  serviceLogonProblem,
  servicesOf,
  START_TYPE_TEXT,
  testConnection,
  validAddressList,
  validPortList,
  zoneName,
  type ConnectionResult,
  type Diagnosis,
  type EffectiveRule,
  type Endpoint,
  type ServiceState,
} from "./infra";
import {
  authorize,
  canWorkTickets,
  personaAccount,
  personaById,
  PERSONAS,
  RIGHT_LABELS,
  type PersonaId,
  type Right,
} from "./permissions";
import { buildAttempt, evaluateExercise, exerciseById, exerciseHints, HINT_PENALTY, learnerActions } from "./learning";
import type { Evaluation, ExerciseDef, ExerciseMode, LabFiles } from "./learning-types";
import { scenarioById } from "./scenarios";
import type { LabStorage, Snapshot } from "./storage";
import { wasUpgraded } from "./upgrade";
import { isWhatIf, LabError, type OpContext, type PendingEvent, type WhatIf } from "./lab-error";
import type {
  AttributeChange,
  AuditEntry,
  AuditSource,
  AzActivity,
  CloudUser,
  SyncRun,
  CheckResult,
  ComputerObject,
  Container,
  DeviceRecord,
  DeviceScript,
  DirectoryObject,
  HrEvent,
  JmlRun,
  ScheduledTask,
  TaskRun,
  TaskTrigger,
  RegType,
  ScriptRunRecord,
  DnsRecord,
  FirewallRule,
  HostState,
  ServiceOverride,
  StartType,
  GroupCategory,
  GroupObject,
  GroupScope,
  Ticket,
  UserObject,
  World,
  LearningActive,
  LearningAttempt,
} from "./types";
import { ACTIVITY_CAP, AUDIT_CAP, TASK_HISTORY_CAP } from "./types";
import { iso, MS_PER_DAY, newGuid } from "./util";

export { isWhatIf, LabError } from "./lab-error";
export type { LabErrorCode, OpContext, PendingEvent, WhatIf } from "./lab-error";

export interface NewUserInput {
  name: string;
  sam?: string;
  upn?: string;
  givenName?: string;
  surname?: string;
  displayName?: string;
  parentId?: string;
  department?: string;
  title?: string;
  office?: string;
  company?: string;
  city?: string;
  managerId?: string | null;
  mail?: string;
  employeeId?: string;
  description?: string;
  phone?: string;
  enabled?: boolean;
  password?: string;
  changePasswordAtLogon?: boolean;
  passwordNeverExpires?: boolean;
  accountExpires?: string | null;
}

export interface UserChanges {
  sam?: string;
  upn?: string;
  givenName?: string | null;
  surname?: string | null;
  displayName?: string | null;
  department?: string | null;
  title?: string | null;
  office?: string | null;
  company?: string | null;
  city?: string | null;
  managerId?: string | null;
  mail?: string | null;
  employeeId?: string | null;
  description?: string | null;
  phone?: string | null;
  passwordNeverExpires?: boolean;
  cannotChangePassword?: boolean;
  changePasswordAtLogon?: boolean;
}

export interface NewGroupInput {
  name: string;
  sam?: string;
  parentId?: string;
  scope: GroupScope;
  category?: GroupCategory;
  description?: string;
  managedById?: string | null;
}

export type FaultKind = "lockout" | "expirePassword" | "disable" | "removeRoleGroup";
export type InfraFaultKind = "crashService" | "disableRule" | "breakDns" | "offline" | "online";

export interface SaveState {
  status: "saved" | "error" | "blocked" | "unavailable";
  message?: string;
  at?: number;
}

const ILLEGAL_SAM = /["/\\[\]:;|=,+*?<>@]/;

const USER_ATTRIBUTE_LABELS: Record<keyof UserChanges, string> = {
  sam: "SamAccountName",
  upn: "UserPrincipalName",
  givenName: "GivenName",
  surname: "Surname",
  displayName: "DisplayName",
  department: "Department",
  title: "Title",
  office: "Office",
  company: "Company",
  city: "City",
  managerId: "Manager",
  mail: "EmailAddress",
  employeeId: "EmployeeID",
  description: "Description",
  phone: "OfficePhone",
  passwordNeverExpires: "PasswordNeverExpires",
  cannotChangePassword: "CannotChangePassword",
  changePasswordAtLogon: "ChangePasswordAtLogon",
};

function cloneForWrite(world: World): World {
  return {
    ...world,
    containers: { ...world.containers },
    users: { ...world.users },
    groups: { ...world.groups },
    computers: { ...world.computers },
    shares: { ...world.shares },
    tickets: { ...world.tickets },
    audit: world.audit.slice(),
    hosts: { ...world.hosts },
    dnsRecords: world.dnsRecords.slice(),
    events: world.events.slice(),
    entra: cloneTenant(world.entra),
    azure: cloneAzure(world.azure),
    endpoints: cloneEndpoints(world.endpoints),
  };
}

export type EndpointFaultKind = "bitlocker" | "realtime" | "disk" | "registry";

function stateAtFree(world: World, c: ComputerObject, atMs: number): number {
  return stateAt(world.endpoints.devices[c.id]?.freeGb, deviceFacts(c).baseFreeGb, atMs);
}

function resourceGroupOf(resourceId: string): string {
  return /\/resourceGroups\/([^/]+)/i.exec(resourceId)?.[1] ?? "";
}

function appendActivity(draft: World, entry: Omit<AzActivity, "seq">): void {
  const az = draft.azure;
  az.activitySeq += 1;
  az.activity = [...az.activity, { ...entry, seq: az.activitySeq }];
  if (az.activity.length > ACTIVITY_CAP) az.activity = az.activity.slice(az.activity.length - ACTIVITY_CAP);
}

const MEMBER_EVENTS: Record<GroupScope, [string, string]> = {
  Global: ["sec.4728", "sec.4729"],
  DomainLocal: ["sec.4732", "sec.4733"],
  Universal: ["sec.4756", "sec.4757"],
};

/** Windows Security events a successful directory change writes on the PDC emulator. */
function directoryEvents(op: string, before: World, after: World, targetId: string | undefined, actor: string, data: AuditEntry["data"]): PendingEvent[] {
  const dc = pdc(after);
  if (!dc) return [];
  const nb = after.domain.netbios;
  const subject = `${nb}\\${actor}`;
  const one = (key: string, sam: string | undefined): PendingEvent[] => (sam ? [{ computerId: dc.id, key, params: [subject, `${nb}\\${sam}`] }] : []);
  const userSam = (w: World, id: string | undefined) => (id ? w.users[id]?.sam : undefined);
  switch (op) {
    case "New-ADUser":
      return one("sec.4720", userSam(after, typeof data?.objectId === "string" ? data.objectId : undefined));
    case "Enable-ADAccount":
      return one("sec.4722", userSam(after, targetId));
    case "Disable-ADAccount":
      return one("sec.4725", userSam(after, targetId));
    case "Remove-ADUser":
      return one("sec.4726", userSam(before, targetId));
    case "Set-ADAccountPassword":
      return one("sec.4724", userSam(after, targetId));
    case "Unlock-ADAccount":
      return one("sec.4767", userSam(after, targetId));
    case "Set-ADUser":
      return one("sec.4738", userSam(after, targetId));
    case "Add-ADGroupMember":
    case "Remove-ADGroupMember": {
      const g0 = targetId ? before.groups[targetId] : undefined;
      const g1 = targetId ? after.groups[targetId] : undefined;
      if (!g0 || !g1 || g1.category !== "Security") return [];
      const add = op === "Add-ADGroupMember";
      const changed = add ? g1.memberIds.filter((id) => !g0.memberIds.includes(id)) : g0.memberIds.filter((id) => !g1.memberIds.includes(id));
      const key = MEMBER_EVENTS[g1.scope][add ? 0 : 1];
      return changed.map((id) => {
        const member = after.users[id] ?? after.groups[id] ?? after.computers[id] ?? before.users[id] ?? before.groups[id] ?? before.computers[id];
        return { computerId: dc.id, key, params: [subject, `${nb}\\${member?.sam ?? id}`, `Group: ${nb}\\${g1.sam}.`] };
      });
    }
    default:
      return [];
  }
}

function appendAudit(draft: World, entry: Omit<AuditEntry, "seq">): AuditEntry {
  draft.auditSeq += 1;
  const full: AuditEntry = { seq: draft.auditSeq, ...entry };
  draft.audit.push(full);
  if (draft.audit.length > AUDIT_CAP) {
    const excess = draft.audit.length - AUDIT_CAP;
    draft.audit = draft.audit.slice(excess);
    draft.auditTrimmed += excess;
  }
  return full;
}

export function passwordProblem(world: World, candidate: string, user: { sam: string; displayName?: string; cn: string }): string | null {
  const policy = world.policy;
  if (candidate.length < policy.minLength) {
    return `The password is ${candidate.length} characters; the domain requires at least ${policy.minLength}.`;
  }
  if (policy.complexity) {
    const classes = [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(candidate)).length;
    if (classes < 3) return "The password needs characters from at least three of: upper case, lower case, digits, symbols.";
    const lowered = candidate.toLowerCase();
    if (user.sam.length >= 3 && lowered.includes(user.sam.toLowerCase())) return "The password must not contain the account name.";
    const parts = `${user.displayName ?? user.cn}`.split(/[\s,.\-_#]+/).filter((p) => p.length >= 3);
    if (parts.some((p) => lowered.includes(p.toLowerCase()))) return "The password must not contain parts of the user's full name.";
  }
  return null;
}

const PASSWORD_POLICY_MESSAGE =
  "The password does not meet the length, complexity, or history requirement of the domain.";

function display(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "True" : "False";
  return String(value);
}

export class LabEngine {
  private current: World;
  private listeners = new Set<() => void>();
  private batchDepth = 0;
  private dirty = false;
  private rev = 0;
  personaId: PersonaId;
  readonly clock: () => number;
  readonly storage?: LabStorage;
  saveState: SaveState = { status: "saved" };
  /** Set when saved data exists but couldn't be loaded; saving stays off until the user replaces it. */
  loadIssue: string | null = null;
  private version = 0;
  /** Entra ID and Entra Connect operations. */
  readonly entra: EntraOps;
  /** Azure Resource Manager operations. */
  readonly azure: AzureOps;
  /** Intune operations (managed devices, policies, apps, scripts). */
  readonly endpoints: EndpointOps;
  /** Runs Intune scripts on a device (the console's interpreter, injected: the lab never imports the console). */
  private scriptRunner: DeviceScriptRunner | null = null;
  /** Set while an Intune script runs as SYSTEM on this computer. */
  private systemComputerId: string | null = null;
  /** Runs scheduled tasks' C:\\Lab scripts (the console's interpreter, injected). */
  private taskRunner: TaskScriptRunner | null = null;
  /** While a scheduled task runs, its changes are audited as coming from the task. */
  private sourceOverride: AuditSource | null = null;

  constructor(options: { world?: World; storage?: LabStorage; clock?: () => number; personaId?: PersonaId; seed?: number }) {
    this.clock = options.clock ?? (() => Date.now());
    this.storage = options.storage;
    const gate = this.cloudGate();
    this.entra = new EntraOps(gate);
    this.azure = new AzureOps(gate);
    this.endpoints = new EndpointOps(gate, {
      runScripts: (id, trigger, only) => this.runDeviceScripts([id], trigger, only),
      hasRunner: () => this.scriptRunner !== null,
    });
    this.personaId = options.personaId ?? "support";
    if (options.world) {
      this.current = options.world;
    } else if (this.storage) {
      const loaded = this.storage.loadWorld();
      if (loaded.status === "ok") {
        this.current = loaded.value;
        this.rev = loaded.rev;
        if (wasUpgraded(loaded.value)) this.persist();
      } else {
        this.current = generateWorld(options.seed ?? DEFAULT_SEED, this.clock());
        if (loaded.status === "empty") this.persist();
        else if (loaded.status === "invalid") {
          this.loadIssue = loaded.error;
          this.saveState = { status: "blocked", message: "Saved lab couldn't be loaded; changes are kept in memory only." };
        } else {
          this.saveState = { status: "unavailable", message: loaded.error };
        }
      }
    } else {
      this.current = generateWorld(options.seed ?? DEFAULT_SEED, this.clock());
    }
  }

  // ------------------------------------------------------------------ basics
  get world(): World {
    return this.current;
  }

  get changeVersion(): number {
    return this.version;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): World => this.current;

  now(): number {
    return this.clock() + this.current.clockOffsetMs;
  }

  actor(): UserObject | undefined {
    return personaAccount(this.current, this.personaId);
  }

  setPersona(id: PersonaId) {
    if (!PERSONAS.some((p) => p.id === id)) throw new LabError("InvalidArgument", `Unknown persona '${id}'.`);
    this.personaId = id;
    this.notify();
  }

  batch<T>(fn: () => T): T {
    this.batchDepth += 1;
    try {
      return fn();
    } finally {
      this.batchDepth -= 1;
      if (this.batchDepth === 0 && this.dirty) {
        this.dirty = false;
        this.persist();
        this.notify();
      }
    }
  }

  private notify() {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }

  private persist() {
    if (!this.storage) return;
    if (this.loadIssue) return;
    const nextRev = Math.max(this.rev, this.storage.readRev() ?? 0) + 1;
    const result = this.storage.saveWorld(this.current, nextRev);
    if (result.ok) {
      this.rev = nextRev;
      this.saveState = { status: "saved", at: Date.now() };
    } else {
      this.saveState = { status: "error", message: result.error, at: Date.now() };
    }
  }

  /** Pick up changes another tab saved, before applying a new change on top. */
  syncFromStorage(): boolean {
    if (!this.storage || this.loadIssue || this.batchDepth > 1) return false;
    const stored = this.storage.readRev();
    if (stored === null || stored === this.rev) return false;
    const loaded = this.storage.loadWorld();
    if (loaded.status !== "ok") return false;
    this.current = loaded.value;
    this.rev = loaded.rev;
    this.notify();
    return true;
  }

  private commit(next: World) {
    invalidateIndex(next);
    invalidateLicenceUsage(next.entra);
    this.current = next;
    if (this.batchDepth > 0) this.dirty = true;
    else {
      this.persist();
      this.notify();
    }
  }

  private recordOnly(entry: Omit<AuditEntry, "seq">, events: PendingEvent[] = []) {
    const draft = { ...this.current, audit: this.current.audit.slice(), events: this.current.events.slice() };
    appendAudit(draft, entry);
    for (const e of events) appendEvent(draft, e.computerId, e.key, e.params, entry.at);
    this.commit(draft);
  }

  private actorInfo(): { actor: UserObject; persona: string } {
    const actor = this.actor();
    if (!actor) {
      throw new LabError(
        "AccessDenied",
        `The ${personaById(this.personaId).label} persona account (${personaById(this.personaId).sam}) no longer exists. Reset the lab or choose another persona.`,
      );
    }
    return { actor, persona: personaById(this.personaId).label };
  }

  /**
   * The mutation pipeline. `checks` lists the rights the change needs;
   * `apply` validates and changes the draft (throwing LabError leaves the
   * world untouched); the outcome is audited either way.
   */
  private mutate<T>(
    meta: { operation: string; target: string; targetId?: string; source: AuditSource; whatIf?: boolean; scope?: "directory" | "infra" | "ticket" },
    checks: (world: World) => { right: Right; containerId: string; object?: DirectoryObject }[],
    apply: (draft: World, now: number) => { result: T; message: string; changes?: AttributeChange[]; data?: AuditEntry["data"]; events?: PendingEvent[] },
  ): T | WhatIf {
    if (this.batchDepth <= 1) this.syncFromStorage();
    if (this.systemComputerId) return this.systemMutate(meta, apply);
    const { actor, persona } = this.actorInfo();
    const world = this.current;
    const now = this.now();
    const base = { at: iso(now), actor: actor.sam, persona, source: this.sourceOverride ?? meta.source, operation: meta.operation, target: meta.target, targetId: meta.targetId };

    // The persona is already signed in (cached logon), so only its account state matters here.
    const signIn = evaluateSignIn(world, actor.id, now, { requireLogonServer: false });
    if (signIn.result !== "Success") {
      const message = `Sign-in failed for ${world.domain.netbios}\\${actor.sam}: ${signIn.reason}`;
      if (!meta.whatIf) this.recordOnly({ ...base, outcome: "Denied", message });
      throw new LabError("AccessDenied", message, meta.target);
    }
    if ((meta.scope ?? "directory") === "directory") {
      const ldap = locateDomainController(world, this.adminEndpoint(world), "ldap");
      if (!ldap.dc) {
        const message = `The server is not operational. ${ldap.reason}`;
        if (!meta.whatIf) this.recordOnly({ ...base, outcome: "Failed", message });
        throw new LabError("Unavailable", message, meta.target);
      }
    }
    for (const check of checks(world)) {
      const auth = authorize(world, actor.id, check.right, { containerId: check.containerId, object: check.object });
      if (!auth.allowed) {
        const where = check.object ? dnOf(world, check.object.id) : containerDnOf(world, check.containerId);
        const message = `Insufficient access rights to perform the operation. ${world.domain.netbios}\\${actor.sam} (${persona}) needs '${RIGHT_LABELS[check.right]}' on ${where}. ${auth.reason}`;
        if (!meta.whatIf) this.recordOnly({ ...base, outcome: "Denied", message });
        throw new LabError("AccessDenied", message, meta.target, auth.reason);
      }
    }
    const draft = cloneForWrite(world);
    let outcome: ReturnType<typeof apply>;
    try {
      outcome = apply(draft, now);
    } catch (error) {
      if (error instanceof LabError && !meta.whatIf) {
        this.recordOnly({ ...base, outcome: "Failed", message: error.message }, error.events);
      }
      throw error;
    }
    if (meta.whatIf) return { whatIf: true, operation: meta.operation, target: meta.target };
    appendAudit(draft, { ...base, outcome: "Success", message: outcome.message, changes: outcome.changes, data: outcome.data });
    for (const e of [...directoryEvents(meta.operation, world, draft, meta.targetId, actor.sam, outcome.data), ...(outcome.events ?? [])]) {
      appendEvent(draft, e.computerId, e.key, e.params, base.at);
    }
    this.commit(draft);
    return outcome.result;
  }

  // ----------------------------------------------------------- SYSTEM context
  setScriptRunner(runner: DeviceScriptRunner | null): void {
    this.scriptRunner = runner;
  }

  /** The computer an Intune script is running on as SYSTEM, or null. */
  systemContext(): string | null {
    return this.systemComputerId;
  }

  withSystemContext<T>(computerId: string, fn: () => T): T {
    const saved = this.systemComputerId;
    this.systemComputerId = computerId;
    try {
      return fn();
    } finally {
      this.systemComputerId = saved;
    }
  }

  private systemName(): string {
    return this.current.computers[this.systemComputerId ?? ""]?.cn ?? "the device";
  }

  /**
   * Changes made by an Intune script running as SYSTEM: allowed only on the
   * device it runs on, never on other computers or the directory. Like the
   * real Intune management extension, they leave device events, not entries
   * in the administrators' audit log.
   */
  private systemMutate<T>(
    meta: { operation: string; target: string; targetId?: string; whatIf?: boolean; scope?: "directory" | "infra" | "ticket" },
    apply: (draft: World, now: number) => { result: T; message: string; events?: PendingEvent[] },
  ): T | WhatIf {
    if (meta.scope !== "infra" || meta.targetId !== this.systemComputerId) {
      throw new LabError("AccessDenied", `Access is denied. A script running as SYSTEM on ${this.systemName()} can only change that device, not ${meta.scope === "infra" ? "other computers" : "Active Directory or tickets"}.`, meta.target);
    }
    const draft = cloneForWrite(this.current);
    const now = this.now();
    let outcome: ReturnType<typeof apply>;
    try {
      outcome = apply(draft, now);
    } catch (error) {
      if (error instanceof LabError && error.events?.length) {
        const d2 = cloneForWrite(this.current);
        for (const e of error.events) appendEvent(d2, e.computerId, e.key, e.params, iso(now));
        this.commit(d2);
      }
      throw error;
    }
    if (meta.whatIf) return { whatIf: true, operation: meta.operation, target: meta.target };
    for (const e of outcome.events ?? []) appendEvent(draft, e.computerId, e.key, e.params, iso(now));
    this.commit(draft);
    return outcome.result;
  }

  private denyCloudInSystemContext(target: string): void {
    if (this.systemComputerId) throw new LabError("AccessDenied", `This script runs as SYSTEM on ${this.systemName()}, which has no Microsoft Entra ID account to sign in with.`, target);
  }

  // ------------------------------------------------------------ cloud pipeline
  private cloudGate(): CloudGate {
    return {
      world: () => this.current,
      now: () => this.now(),
      personaId: () => this.personaId,
      actorUpn: () => this.cloudActorName(),
      cloudMutate: (meta, check, apply) => this.cloudMutate(meta, check, apply),
      onPremMutate: <T>(meta: OnPremMeta, checks: Parameters<CloudGate["onPremMutate"]>[1], apply: (draft: World, now: number) => OnPremOutcome<T>) => this.mutate<T>(meta, checks, apply),
      cloudRecord: (meta, outcome, message, data, extra, activity) => this.cloudRecord(meta, outcome, message, data, extra, activity),
      labAction: (operation, target, fn) => this.labAction(operation, target, fn),
    };
  }

  /** The acting persona's cloud sign-in name (even if the account is gone). */
  cloudActorName(world: World = this.current): string {
    const actor = cloudActor(world, this.personaId);
    if (actor) return actor.userPrincipalName;
    const def = PERSONA_CLOUD_ADMINS.find((d) => d.persona === this.personaId);
    return def ? cloudAdminUpn(def.sam) : `${personaById(this.personaId).sam}@${UPN_SUFFIX}`;
  }

  private cloudRecord(
    meta: CloudMeta,
    outcome: AuditEntry["outcome"],
    message: string,
    data?: AuditEntry["data"],
    extra?: (draft: World, now: number) => void,
    activity?: { status: "Succeeded" | "Failed"; errorCode?: string },
  ) {
    this.denyCloudInSystemContext(meta.target);
    const now = this.now();
    const draft = cloneForWrite(this.current);
    const at = iso(now);
    const actor = this.cloudActorName(draft);
    appendAudit(draft, { at, actor, persona: personaById(this.personaId).label, source: this.sourceOverride ?? meta.source, operation: meta.operation, target: meta.target, targetId: meta.targetId, outcome, message, data });
    if (meta.arm && activity) appendActivity(draft, { at, caller: actor, operation: meta.arm.operation, status: activity.status, resourceId: meta.arm.resourceId, resourceGroup: resourceGroupOf(meta.arm.resourceId), errorCode: activity.errorCode });
    extra?.(draft, now);
    this.commit(draft);
  }

  /** The cloud mutation pipeline: the persona's cloud account, its Entra roles or Azure RBAC, then the change. */
  private cloudMutate<T>(meta: CloudMeta, check: CloudCheck, apply: (draft: World, now: number, actor: CloudUser) => CloudOutcome<T>): T | WhatIf {
    this.denyCloudInSystemContext(meta.target);
    if (this.batchDepth <= 1) this.syncFromStorage();
    const world = this.current;
    const persona = personaById(this.personaId).label;
    const actor = cloudActor(world, this.personaId);
    const fail = (outcome: AuditEntry["outcome"], message: string, serviceCode?: string) => {
      if (!meta.whatIf) this.cloudRecord(meta, outcome, message, serviceCode ? { serviceCode } : undefined, undefined, { status: "Failed", errorCode: serviceCode });
    };
    if (!actor) {
      const message = `The ${persona} cloud account (${this.cloudActorName(world)}) doesn't exist in ${world.entra.initialDomain}, so it can't sign in. Restore it or reset the lab.`;
      fail("Denied", message, "InvalidAuthenticationToken");
      throw new LabError("AccessDenied", message, meta.target);
    }
    if (!actor.accountEnabled) {
      const message = `AADSTS50057: The user account is disabled. (${actor.userPrincipalName})`;
      fail("Denied", message, "InvalidAuthenticationToken");
      throw new LabError("AccessDenied", message, meta.target);
    }
    const verdict = check(world, actor);
    if (!verdict.allowed) {
      fail("Denied", verdict.message, verdict.serviceCode);
      const error = new LabError("AccessDenied", verdict.message, meta.target, verdict.hint);
      error.serviceCode = verdict.serviceCode;
      throw error;
    }
    const draft = cloneForWrite(world);
    const now = this.now();
    let outcome: CloudOutcome<T>;
    try {
      outcome = apply(draft, now, actor);
    } catch (error) {
      if (error instanceof LabError) fail("Failed", error.message, error.serviceCode);
      throw error;
    }
    if (meta.whatIf) return { whatIf: true, operation: meta.operation, target: meta.target };
    const at = iso(now);
    appendAudit(draft, { at, actor: actor.userPrincipalName, persona, source: this.sourceOverride ?? meta.source, operation: meta.operation, target: meta.target, targetId: meta.targetId, outcome: "Success", message: outcome.message, changes: outcome.changes, data: outcome.data });
    for (const e of outcome.events ?? []) appendEvent(draft, e.computerId, e.key, e.params, at);
    if (meta.arm) appendActivity(draft, { at, caller: actor.userPrincipalName, operation: meta.arm.operation, status: "Succeeded", resourceId: meta.arm.resourceId, resourceGroup: resourceGroupOf(meta.arm.resourceId) });
    this.commit(draft);
    return outcome.result;
  }

  /**
   * Background jobs that run on lab time: the Entra Connect scheduler. Called
   * before console commands, on a timer in the UI and after the clock moves.
   * Runs at most one cycle (a server that was down catches up with one run).
   */
  runDueJobs(): SyncRun | null {
    if (this.batchDepth <= 1) this.syncFromStorage();
    if (this.systemComputerId) return null;
    const run = this.runSyncCycle();
    this.runDeviceSweep();
    this.runTaskSweep();
    return run;
  }

  private runSyncCycle(): SyncRun | null {
    const world = this.current;
    const sync = world.entra?.sync;
    if (!sync?.serverId || !sync.schedulerEnabled) return null;
    const now = this.now();
    if (Date.parse(sync.nextRunAt) > now) return null;
    if (syncServerProblem(world)) return null;
    const draft = cloneForWrite(world);
    const run = applySyncRun(draft, now, "Delta", "Scheduler");
    if (run.status !== "success" || run.adds + run.updates + run.deletes > 0) {
      appendAudit(draft, {
        at: iso(now),
        actor: `${world.domain.netbios}\\${sync.connectorSam}`,
        source: "Entra Connect",
        operation: "Scheduled sync cycle",
        target: world.computers[sync.serverId]?.cn ?? "NS-SYNC01",
        targetId: sync.serverId,
        outcome: run.status === "success" || run.status === "completed-export-errors" ? "Success" : "Failed",
        message: run.message,
        data: { runId: run.id, kind: run.kind, status: run.status, adds: run.adds, updates: run.updates, deletes: run.deletes, errors: run.errors },
      });
    }
    this.commit(draft);
    return run;
  }

  /**
   * Managed devices check in every 8 hours of lab time while online: queued
   * remote actions first, then profiles, apps, updates and compliance, then
   * due scripts (as SYSTEM, through the injected runner). Returns how many
   * devices checked in.
   */
  runDeviceSweep(): number {
    const world = this.current;
    if (!world.endpoints?.devices || this.systemComputerId) return 0;
    const now = this.now();
    const due = dueDevices(world, now);
    if (!due.length) return 0;
    this.batch(() => {
      const draft = cloneForWrite(world);
      const queued = new Map<string, string[]>();
      for (const id of due) {
        const pending = draft.endpoints.devices[id].pending ?? [];
        let reason: CheckInReason = "Scheduled";
        for (const p of pending) {
          if (p.action === "remediation") continue;
          applyDeviceAction(draft, id, p, now);
          if (p.action === "restart") reason = "Restart";
          else if (reason === "Scheduled") reason = "Sync";
        }
        const scripts = pending.filter((p) => p.action === "remediation" && p.scriptId).map((p) => p.scriptId as string);
        if (scripts.length) queued.set(id, scripts);
        draft.endpoints.devices[id] = { ...draft.endpoints.devices[id], pending: undefined };
        checkInDevice(draft, id, now, reason);
      }
      draft.endpoints.nextSweepAt = iso(nextSweep(draft, now));
      this.commit(draft);
      for (const [id, scripts] of queued) for (const scriptId of scripts) this.runDeviceScripts([id], "OnDemand", scriptId);
      this.runDeviceScripts(due, "Schedule");
    });
    return due.length;
  }

  /** Run due (or one named) scripts on devices as SYSTEM, then store the results in one change. */
  private runDeviceScripts(ids: string[], trigger: ScriptRunRecord["trigger"], onlyScriptId?: string): ScriptRunRecord[] {
    const runner = this.scriptRunner;
    if (!runner) return [];
    const out: ScriptRunRecord[] = [];
    this.batch(() => {
      const results: { id: string; script: DeviceScript; record: ScriptRunRecord }[] = [];
      for (const id of ids) {
        const world = this.current;
        const c = world.computers[id];
        if (!c || !world.endpoints?.devices[id] || !isOnline(world, id)) continue;
        const now = this.now();
        const scripts = onlyScriptId ? world.endpoints.scripts.filter((s) => s.id === onlyScriptId) : dueScripts(world, c, now);
        for (const script of scripts) {
          const record = this.withSystemContext(id, () => executeScript(script, c.cn, now, runner, trigger));
          results.push({ id, script, record });
          out.push(record);
        }
      }
      if (!results.length) return;
      const draft = cloneForWrite(this.current);
      for (const r of results) storeScriptRun(draft, r.id, r.script, r.record);
      this.commit(draft);
    });
    return out;
  }

  private requireObject(world: World, id: string): DirectoryObject {
    const obj = getObject(world, id);
    if (!obj) throw new LabError("NotFound", `Cannot find an object with identity: '${id}' under: '${world.domain.dn}'.`, id);
    return obj;
  }

  private requireUser(world: World, id: string): UserObject {
    const user = world.users[id];
    if (!user) throw new LabError("NotFound", `Cannot find an object with identity: '${id}' under: '${world.domain.dn}'.`, id);
    return user;
  }

  private requireContainer(world: World, id: string): Container {
    const container = world.containers[id];
    if (!container) throw new LabError("NotFound", `Directory object not found: container '${id}'.`, id);
    return container;
  }

  private assertUniqueSam(world: World, sam: string, exceptId?: string, maxLength = 20) {
    if (!sam || sam.length > maxLength) throw new LabError("InvalidArgument", `SamAccountName must be 1-${maxLength} characters.`, sam);
    if (ILLEGAL_SAM.test(sam) || /\.$/.test(sam)) {
      throw new LabError("InvalidArgument", `SamAccountName '${sam}' contains characters that aren't allowed.`, sam);
    }
    const existing = indexOf(world).bySam.get(sam.toLowerCase());
    if (existing && existing !== exceptId) throw new LabError("AlreadyExists", "The specified account already exists.", sam);
  }

  private assertUniqueUpn(world: World, upn: string, exceptId?: string) {
    if (!/^[^@\s]+@[^@\s]+$/.test(upn)) throw new LabError("InvalidArgument", `'${upn}' is not a valid user principal name.`, upn);
    const clash = Object.values(world.users).find((u) => u.upn.toLowerCase() === upn.toLowerCase() && u.id !== exceptId);
    if (clash) throw new LabError("AlreadyExists", `The user principal name ${upn} is already used by ${clash.sam}.`, upn);
  }

  private assertUniqueCn(world: World, parentId: string, cn: string, exceptId?: string) {
    const clash = [...Object.values(world.users), ...Object.values(world.groups), ...Object.values(world.computers)].find(
      (o) => o.parentId === parentId && o.cn.toLowerCase() === cn.toLowerCase() && o.id !== exceptId,
    );
    if (clash) {
      throw new LabError(
        "AlreadyExists",
        "An attempt was made to add an object to the directory with a name that is already in use.",
        `CN=${cn},${containerDnOf(world, parentId)}`,
      );
    }
  }

  private userRight(obj: DirectoryObject, right: "modify" | "enable" | "delete"): Right {
    if (obj.kind === "user") return right === "modify" ? "user.modify" : right === "enable" ? "user.enable" : "user.delete";
    if (obj.kind === "group") return right === "delete" ? "group.delete" : "group.membership";
    return right === "modify" ? "computer.modify" : right === "enable" ? "computer.enable" : "computer.delete";
  }

  // --------------------------------------------------------------- users
  createUser(input: NewUserInput, ctx: OpContext): UserObject | WhatIf {
    const world = this.current;
    const parentId = input.parentId ?? "cn-users";
    const name = input.name?.trim() ?? "";
    const target = `CN=${name},${containerDnOf(world, parentId)}`;
    return this.mutate(
      { operation: "New-ADUser", target, source: ctx.source, whatIf: ctx.whatIf },
      () => [{ right: "user.create", containerId: parentId }],
      (draft, now) => {
        if (!name) throw new LabError("InvalidArgument", "Cannot validate argument on parameter 'Name'. The argument is null or empty.");
        if (name.length > 64) throw new LabError("InvalidArgument", "Name must be 64 characters or fewer.");
        this.requireContainer(draft, parentId);
        this.assertUniqueCn(draft, parentId, name);
        const rid = draft.nextRid;
        const sam = input.sam?.trim() || `$${String(rid).padStart(6, "0").slice(-6)}-${newGuid().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
        this.assertUniqueSam(draft, sam);
        const upn = input.upn?.trim();
        if (upn) this.assertUniqueUpn(draft, upn);
        let managerId: string | undefined;
        if (input.managerId) managerId = this.requireUser(draft, input.managerId).id;
        const candidate = { sam, cn: name, displayName: input.displayName };
        if (input.password !== undefined) {
          const problem = passwordProblem(draft, input.password, candidate);
          if (problem) throw new LabError("PasswordPolicy", `${PASSWORD_POLICY_MESSAGE} ${problem}`, target);
        }
        if (input.enabled && input.password === undefined) {
          throw new LabError(
            "PasswordPolicy",
            `Unable to update the password. The value provided for the new password does not meet the length, complexity, or history requirements of the domain. (No -AccountPassword was supplied for an enabled account.)`,
            target,
          );
        }
        const id = newGuid();
        draft.nextRid = rid + 1;
        const user: UserObject = {
          id,
          kind: "user",
          sid: `${draft.domain.sidPrefix}-${rid}`,
          rid,
          sam,
          upn: upn ?? "",
          cn: name,
          givenName: input.givenName || undefined,
          surname: input.surname || undefined,
          displayName: input.displayName || undefined,
          parentId,
          department: input.department || undefined,
          title: input.title || undefined,
          office: input.office || undefined,
          company: input.company || undefined,
          city: input.city || undefined,
          managerId,
          employeeId: input.employeeId || undefined,
          mail: input.mail || undefined,
          description: input.description || undefined,
          phone: input.phone || undefined,
          enabled: Boolean(input.enabled),
          pwdLastSet: input.password !== undefined && !input.changePasswordAtLogon ? iso(now) : null,
          passwordNeverExpires: Boolean(input.passwordNeverExpires),
          cannotChangePassword: false,
          accountExpires: input.accountExpires ?? null,
          lockoutTime: null,
          badPwdCount: 0,
          lastBadPassword: null,
          lastLogon: null,
          logonCount: 0,
          adminCount: false,
          accountType: "person",
          noPassword: input.password === undefined ? true : undefined,
          created: iso(now),
          modified: iso(now),
        };
        draft.users[id] = user;
        return {
          result: user,
          message: `Created user ${sam}${user.enabled ? " (enabled)" : " (disabled)"} in ${containerDnOf(draft, parentId)}.`,
          data: { objectId: id },
        };
      },
    );
  }

  updateUser(id: string, changes: UserChanges, ctx: OpContext): UserObject | WhatIf {
    const world = this.current;
    const user = this.requireUser(world, id);
    return this.mutate(
      { operation: "Set-ADUser", target: user.sam, targetId: id, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [{ right: "user.modify", containerId: user.parentId, object: w.users[id] }],
      (draft, now) => {
        const before = this.requireUser(draft, id);
        const next: UserObject = { ...before };
        const diff: AttributeChange[] = [];
        const note = (key: keyof UserChanges, from: unknown, to: unknown) => {
          if (display(from) !== display(to)) diff.push({ attribute: USER_ATTRIBUTE_LABELS[key], before: display(from), after: display(to) });
        };
        const text = (key: "givenName" | "surname" | "displayName" | "department" | "title" | "office" | "company" | "city" | "mail" | "employeeId" | "description" | "phone") => {
          if (!(key in changes)) return;
          const value = changes[key];
          const clean = value === null || value === undefined || value === "" ? undefined : String(value);
          if (clean && clean.length > 256) throw new LabError("InvalidArgument", `${USER_ATTRIBUTE_LABELS[key]} must be 256 characters or fewer.`);
          note(key, before[key], clean);
          next[key] = clean;
        };
        for (const key of ["givenName", "surname", "displayName", "department", "title", "office", "company", "city", "mail", "employeeId", "description", "phone"] as const) text(key);
        if (changes.sam !== undefined && changes.sam !== before.sam) {
          this.assertUniqueSam(draft, changes.sam, id);
          note("sam", before.sam, changes.sam);
          next.sam = changes.sam;
        }
        if (changes.upn !== undefined && changes.upn !== before.upn) {
          if (changes.upn) this.assertUniqueUpn(draft, changes.upn, id);
          note("upn", before.upn, changes.upn);
          next.upn = changes.upn;
        }
        if ("managerId" in changes) {
          const managerId = changes.managerId ? this.requireUser(draft, changes.managerId).id : undefined;
          if (managerId === id) throw new LabError("InvalidArgument", "A user can't be their own manager.");
          note("managerId", before.managerId ? draft.users[before.managerId]?.sam : "", managerId ? draft.users[managerId]?.sam : "");
          next.managerId = managerId;
        }
        if (changes.passwordNeverExpires !== undefined) {
          note("passwordNeverExpires", before.passwordNeverExpires, changes.passwordNeverExpires);
          next.passwordNeverExpires = changes.passwordNeverExpires;
        }
        if (changes.cannotChangePassword !== undefined) {
          note("cannotChangePassword", before.cannotChangePassword, changes.cannotChangePassword);
          next.cannotChangePassword = changes.cannotChangePassword;
        }
        if (changes.changePasswordAtLogon !== undefined) {
          const wasPending = before.pwdLastSet === null;
          if (changes.changePasswordAtLogon && before.passwordNeverExpires) {
            throw new LabError("Constraint", "Can't require a password change at next logon while PasswordNeverExpires is set.");
          }
          if (changes.changePasswordAtLogon !== wasPending) {
            note("changePasswordAtLogon", wasPending, changes.changePasswordAtLogon);
            next.pwdLastSet = changes.changePasswordAtLogon ? null : iso(now);
          }
        }
        if (diff.length === 0) return { result: before, message: "No attributes changed." };
        next.modified = iso(now);
        draft.users[id] = next;
        return { result: next, message: `Updated ${diff.map((d) => d.attribute).join(", ")}.`, changes: diff };
      },
    );
  }

  setAccountEnabled(id: string, enabled: boolean, ctx: OpContext): DirectoryObject | WhatIf {
    const obj = this.requireObject(this.current, id);
    if (obj.kind === "group") throw new LabError("InvalidArgument", "Groups don't have an enabled state.", obj.sam);
    return this.mutate(
      { operation: enabled ? "Enable-ADAccount" : "Disable-ADAccount", target: obj.sam, targetId: id, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [{ right: this.userRight(obj, "enable"), containerId: obj.parentId, object: getObject(w, id) }],
      (draft, now) => {
        const current = this.requireObject(draft, id);
        if (current.kind === "group") throw new LabError("InvalidArgument", "Groups don't have an enabled state.");
        if (enabled && current.kind === "user" && current.noPassword) {
          throw new LabError("PasswordPolicy", `${PASSWORD_POLICY_MESSAGE} (The account has no password yet; reset it first.)`, current.sam);
        }
        if (current.enabled === enabled) return { result: current, message: `Already ${enabled ? "enabled" : "disabled"}.` };
        const next = { ...current, enabled, modified: iso(now) };
        if (next.kind === "user") draft.users[id] = next;
        else draft.computers[id] = next;
        return {
          result: next,
          message: `${enabled ? "Enabled" : "Disabled"} ${current.sam}.`,
          changes: [{ attribute: "Enabled", before: display(!enabled), after: display(enabled) }],
        };
      },
    );
  }

  unlockAccount(id: string, ctx: OpContext): UserObject | WhatIf {
    const user = this.requireUser(this.current, id);
    return this.mutate(
      { operation: "Unlock-ADAccount", target: user.sam, targetId: id, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [{ right: "user.unlock", containerId: user.parentId, object: w.users[id] }],
      (draft, now) => {
        const current = this.requireUser(draft, id);
        const next: UserObject = { ...current, lockoutTime: null, badPwdCount: 0, modified: iso(now) };
        draft.users[id] = next;
        return {
          result: next,
          message: current.lockoutTime ? `Unlocked ${current.sam}.` : `${current.sam} was not locked out; bad password count cleared.`,
          changes: current.lockoutTime ? [{ attribute: "LockedOut", before: "True", after: "False" }] : undefined,
        };
      },
    );
  }

  /** The password is validated against policy and discarded; it is never stored or audited. */
  resetPassword(id: string, password: string, options: { mustChange?: boolean; unlock?: boolean }, ctx: OpContext): UserObject | WhatIf {
    const user = this.requireUser(this.current, id);
    return this.mutate(
      { operation: "Set-ADAccountPassword", target: user.sam, targetId: id, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [{ right: "user.resetPassword", containerId: user.parentId, object: w.users[id] }],
      (draft, now) => {
        const current = this.requireUser(draft, id);
        const problem = passwordProblem(draft, password, current);
        if (problem) throw new LabError("PasswordPolicy", `${PASSWORD_POLICY_MESSAGE} ${problem}`, current.sam);
        const next: UserObject = {
          ...current,
          pwdLastSet: options.mustChange ? null : iso(now),
          noPassword: undefined,
          badPwdCount: options.unlock ? 0 : current.badPwdCount,
          lockoutTime: options.unlock ? null : current.lockoutTime,
          modified: iso(now),
        };
        draft.users[id] = next;
        const changes: AttributeChange[] = [{ attribute: "PasswordLastSet", before: current.pwdLastSet ?? "(must change)", after: next.pwdLastSet ?? "(must change)" }];
        if (options.unlock && current.lockoutTime) changes.push({ attribute: "LockedOut", before: "True", after: "False" });
        return { result: next, message: `Password reset for ${current.sam}${options.mustChange ? "; change required at next logon" : ""}.`, changes };
      },
    );
  }

  setAccountExpiration(id: string, expires: string | null, ctx: OpContext): UserObject | WhatIf {
    const user = this.requireUser(this.current, id);
    return this.mutate(
      { operation: expires ? "Set-ADAccountExpiration" : "Clear-ADAccountExpiration", target: user.sam, targetId: id, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [{ right: "user.modify", containerId: user.parentId, object: w.users[id] }],
      (draft, now) => {
        const current = this.requireUser(draft, id);
        if (expires && Number.isNaN(Date.parse(expires))) throw new LabError("InvalidArgument", `'${expires}' is not a valid date.`);
        const value = expires ? new Date(expires).toISOString() : null;
        const next = { ...current, accountExpires: value, modified: iso(now) };
        draft.users[id] = next;
        return {
          result: next,
          message: value ? `Account expires ${value.slice(0, 10)}.` : "Account expiry cleared.",
          changes: [{ attribute: "AccountExpirationDate", before: current.accountExpires ?? "Never", after: value ?? "Never" }],
        };
      },
    );
  }

  deleteObject(id: string, ctx: OpContext): DirectoryObject | WhatIf {
    const world = this.current;
    const obj = this.requireObject(world, id);
    const op = obj.kind === "user" ? "Remove-ADUser" : obj.kind === "group" ? "Remove-ADGroup" : "Remove-ADComputer";
    return this.mutate(
      { operation: op, target: obj.sam, targetId: id, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [{ right: this.userRight(obj, "delete"), containerId: obj.parentId, object: getObject(w, id) }],
      (draft, now) => {
        const current = this.requireObject(draft, id);
        if ((current.kind === "user" && current.accountType === "builtin") || (current.kind === "group" && current.builtin)) {
          throw new LabError("Constraint", "Access is denied. Built-in critical system objects can't be deleted.", current.sam);
        }
        if (current.kind === "computer" && current.role === "DomainController") {
          throw new LabError("Constraint", "Domain controllers can't be deleted from the directory; demote them first.", current.sam);
        }
        const persona = PERSONAS.find((p) => p.sam.toLowerCase() === current.sam.toLowerCase());
        if (persona) {
          throw new LabError("Constraint", `${current.sam} backs the '${persona.label}' lab persona and can't be deleted.`, current.sam);
        }
        for (const group of Object.values(draft.groups)) {
          if (group.memberIds.includes(id)) draft.groups[group.id] = { ...group, memberIds: group.memberIds.filter((m) => m !== id) };
          if (group.managedById === id) draft.groups[group.id] = { ...draft.groups[group.id], managedById: undefined };
        }
        for (const user of Object.values(draft.users)) {
          if (user.managerId === id) draft.users[user.id] = { ...user, managerId: undefined };
        }
        for (const computer of Object.values(draft.computers)) {
          if (computer.managedById === id) draft.computers[computer.id] = { ...computer, managedById: undefined };
        }
        if (current.kind === "user") delete draft.users[id];
        else if (current.kind === "group") delete draft.groups[id];
        else delete draft.computers[id];
        return { result: current, message: `Deleted ${current.kind} ${current.sam} (${dnOf(this.current, id)}).`, data: { at: iso(now) } };
      },
    );
  }

  moveObject(id: string, targetContainerId: string, ctx: OpContext): DirectoryObject | WhatIf {
    const world = this.current;
    const obj = this.requireObject(world, id);
    const target = this.requireContainer(world, targetContainerId);
    const createRight: Right = obj.kind === "user" ? "user.create" : obj.kind === "group" ? "group.create" : "computer.modify";
    return this.mutate(
      { operation: "Move-ADObject", target: obj.sam, targetId: id, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [
        { right: this.userRight(obj, "modify"), containerId: obj.parentId, object: getObject(w, id) },
        { right: createRight, containerId: target.id },
      ],
      (draft, now) => {
        const current = this.requireObject(draft, id);
        if (target.kind === "domain") throw new LabError("InvalidArgument", "Move objects into an OU or container, not the domain root.");
        if (current.parentId === target.id) return { result: current, message: "Already in that container." };
        if ((current.kind === "user" && current.accountType === "builtin") || (current.kind === "group" && current.builtin)) {
          throw new LabError("Constraint", "Built-in objects can't be moved.", current.sam);
        }
        this.assertUniqueCn(draft, target.id, current.cn, id);
        const next = { ...current, parentId: target.id, modified: iso(now) } as DirectoryObject;
        if (next.kind === "user") draft.users[id] = next;
        else if (next.kind === "group") draft.groups[id] = next;
        else draft.computers[id] = next;
        return {
          result: next,
          message: `Moved ${current.sam} to ${containerDnOf(draft, target.id)}.`,
          changes: [{ attribute: "Parent", before: containerDnOf(draft, current.parentId), after: containerDnOf(draft, target.id) }],
        };
      },
    );
  }

  // -------------------------------------------------------------- groups
  createGroup(input: NewGroupInput, ctx: OpContext): GroupObject | WhatIf {
    const parentId = input.parentId ?? "cn-users";
    const name = input.name?.trim() ?? "";
    const target = `CN=${name},${containerDnOf(this.current, parentId)}`;
    return this.mutate(
      { operation: "New-ADGroup", target, source: ctx.source, whatIf: ctx.whatIf },
      () => [{ right: "group.create", containerId: parentId }],
      (draft, now) => {
        if (!name) throw new LabError("InvalidArgument", "Cannot validate argument on parameter 'Name'. The argument is null or empty.");
        if (!["Global", "DomainLocal", "Universal"].includes(input.scope)) {
          throw new LabError("InvalidArgument", `'${input.scope}' is not a valid group scope. Use Global, DomainLocal or Universal.`);
        }
        const category = input.category ?? "Security";
        if (!["Security", "Distribution"].includes(category)) {
          throw new LabError("InvalidArgument", `'${category}' is not a valid group category. Use Security or Distribution.`);
        }
        this.requireContainer(draft, parentId);
        this.assertUniqueCn(draft, parentId, name);
        const sam = input.sam?.trim() || name;
        this.assertUniqueSam(draft, sam, undefined, 64);
        const rid = draft.nextRid;
        draft.nextRid = rid + 1;
        const id = newGuid();
        const group: GroupObject = {
          id,
          kind: "group",
          sid: `${draft.domain.sidPrefix}-${rid}`,
          rid,
          sam,
          cn: name,
          parentId,
          scope: input.scope,
          category,
          description: input.description || undefined,
          managedById: input.managedById ? this.requireUser(draft, input.managedById).id : undefined,
          memberIds: [],
          adminCount: false,
          created: iso(now),
          modified: iso(now),
        };
        draft.groups[id] = group;
        return { result: group, message: `Created ${input.scope} ${category.toLowerCase()} group ${sam}.`, data: { objectId: id } };
      },
    );
  }

  private assertNestingAllowed(draft: World, group: GroupObject, member: DirectoryObject) {
    if (member.id === group.id) throw new LabError("Constraint", "A group can't be a member of itself.", group.sam);
    if (member.kind !== "group") return;
    const ok =
      group.scope === "Global"
        ? member.scope === "Global"
        : group.scope === "Universal"
          ? member.scope === "Global" || member.scope === "Universal"
          : true;
    if (!ok) {
      throw new LabError(
        "Constraint",
        `A ${group.scope} group can't contain a ${member.scope} group. ${group.scope === "Global" ? "Global groups contain users, computers and other Global groups." : "Universal groups contain users, computers, Global and Universal groups."}`,
        group.sam,
      );
    }
    if (member.sid.startsWith("S-1-5-32-")) throw new LabError("Constraint", "Built-in local groups can't be nested in domain groups.", member.sam);
    void draft;
  }

  addGroupMembers(groupId: string, memberIds: string[], ctx: OpContext): GroupObject | WhatIf {
    const world = this.current;
    const group = world.groups[groupId];
    if (!group) throw new LabError("NotFound", `Cannot find an object with identity: '${groupId}' under: '${world.domain.dn}'.`, groupId);
    const names = memberIds.map((id) => getObject(world, id)?.sam ?? id);
    return this.mutate(
      { operation: "Add-ADGroupMember", target: `${group.sam} <- ${names.join(", ")}`, targetId: groupId, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [{ right: "group.membership", containerId: group.parentId, object: w.groups[groupId] }],
      (draft, now) => {
        const current = draft.groups[groupId];
        if (!current) throw new LabError("NotFound", `Cannot find group '${groupId}'.`);
        const added: string[] = [];
        for (const memberId of memberIds) {
          const member = this.requireObject(draft, memberId);
          this.assertNestingAllowed(draft, current, member);
          if (primaryGroupOf(draft, member)?.id === groupId) {
            throw new LabError("Constraint", "The specified account name is already a member of the group.", member.sam);
          }
          if (!current.memberIds.includes(memberId) && !added.includes(memberId)) added.push(memberId);
        }
        if (added.length === 0) return { result: current, message: "No change: already a member." };
        const next = { ...current, memberIds: [...current.memberIds, ...added], modified: iso(now) };
        draft.groups[groupId] = next;
        const addedNames = added.map((id) => getObject(draft, id)?.sam ?? id);
        return {
          result: next,
          message: `Added ${addedNames.join(", ")} to ${current.sam}.`,
          changes: addedNames.map((n) => ({ attribute: "Member", before: "", after: n })),
          data: { groupId, memberIds: added.join(",") },
        };
      },
    );
  }

  removeGroupMembers(groupId: string, memberIds: string[], ctx: OpContext): GroupObject | WhatIf {
    const world = this.current;
    const group = world.groups[groupId];
    if (!group) throw new LabError("NotFound", `Cannot find an object with identity: '${groupId}' under: '${world.domain.dn}'.`, groupId);
    const names = memberIds.map((id) => getObject(world, id)?.sam ?? id);
    return this.mutate(
      { operation: "Remove-ADGroupMember", target: `${group.sam} -> ${names.join(", ")}`, targetId: groupId, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [{ right: "group.membership", containerId: group.parentId, object: w.groups[groupId] }],
      (draft, now) => {
        const current = draft.groups[groupId];
        if (!current) throw new LabError("NotFound", `Cannot find group '${groupId}'.`);
        for (const memberId of memberIds) {
          const member = this.requireObject(draft, memberId);
          if (primaryGroupOf(draft, member)?.id === groupId) {
            throw new LabError("Constraint", "The user cannot be removed from a group because the group is currently the user's primary group.", member.sam);
          }
          if (!current.memberIds.includes(memberId)) {
            throw new LabError("Constraint", `The specified account name is not a member of the group. (${member.sam} is not a direct member of ${current.sam}.)`, member.sam);
          }
        }
        const next = { ...current, memberIds: current.memberIds.filter((m) => !memberIds.includes(m)), modified: iso(now) };
        draft.groups[groupId] = next;
        return {
          result: next,
          message: `Removed ${names.join(", ")} from ${current.sam}.`,
          changes: names.map((n) => ({ attribute: "Member", before: n, after: "" })),
          data: { groupId, memberIds: memberIds.join(",") },
        };
      },
    );
  }

  createOrganizationalUnit(name: string, parentId: string, protect: boolean, description: string | undefined, ctx: OpContext): Container | WhatIf {
    const target = `OU=${name},${containerDnOf(this.current, parentId)}`;
    return this.mutate(
      { operation: "New-ADOrganizationalUnit", target, source: ctx.source, whatIf: ctx.whatIf },
      () => [{ right: "ou.create", containerId: parentId }],
      (draft, now) => {
        const clean = name.trim();
        if (!clean) throw new LabError("InvalidArgument", "Cannot validate argument on parameter 'Name'. The argument is null or empty.");
        this.requireContainer(draft, parentId);
        const clash = Object.values(draft.containers).find((c) => c.parentId === parentId && c.name.toLowerCase() === clean.toLowerCase());
        if (clash) throw new LabError("AlreadyExists", "An attempt was made to add an object to the directory with a name that is already in use.", target);
        const id = newGuid();
        const ou: Container = { id, guid: id, kind: "ou", name: clean, parentId, description, protectedFromDeletion: protect, created: iso(now), modified: iso(now) };
        draft.containers[id] = ou;
        return { result: ou, message: `Created ${target}.` };
      },
    );
  }

  // ------------------------------------------------------------ evaluations
  testSignIn(userId: string, ctx: OpContext): SignInEvaluation {
    const world = this.current;
    const result = evaluateSignIn(world, userId, this.now());
    const actor = this.actor();
    this.recordOnly({
      at: iso(this.now()),
      actor: actor?.sam ?? "unknown",
      persona: personaById(this.personaId).label,
      source: ctx.source,
      operation: "Test-LabSignIn",
      target: result.sam,
      targetId: userId,
      outcome: "Success",
      message: `${result.result}: ${result.reason}`,
      data: { userId, result: result.result, status: result.status },
    });
    return result;
  }

  testShareAccess(userId: string, shareId: string, ctx: OpContext): ShareAccessEvaluation {
    const world = this.current;
    const result = evaluateShareAccess(world, userId, shareId, this.now());
    const actor = this.actor();
    this.recordOnly({
      at: iso(this.now()),
      actor: actor?.sam ?? "unknown",
      persona: personaById(this.personaId).label,
      source: ctx.source,
      operation: "Test-LabShareAccess",
      target: `${world.users[userId]?.sam ?? userId} @ ${result.unc}`,
      targetId: userId,
      outcome: "Success",
      message: result.summary,
      data: { userId, shareId, level: result.level },
    });
    return result;
  }

  // ---------------------------------------------------------------- tickets
  private assertCanWorkTickets(ticketId: string, operation: string, ctx: OpContext): UserObject {
    const { actor } = this.actorInfo();
    if (!this.current.tickets[ticketId]) throw new LabError("NotFound", `Ticket ${ticketId} doesn't exist.`, ticketId);
    if (!canWorkTickets(this.current, actor.id)) {
      const message = `${this.current.domain.netbios}\\${actor.sam} isn't in a service desk group, so it can't work tickets.`;
      this.recordOnly({ at: iso(this.now()), actor: actor.sam, persona: personaById(this.personaId).label, source: ctx.source, operation, target: ticketId, outcome: "Denied", message });
      throw new LabError("AccessDenied", message, ticketId);
    }
    return actor;
  }

  private ticketMutation<T>(
    ticketId: string,
    operation: string,
    ctx: OpContext,
    apply: (ticket: Ticket, draft: World, now: number, actor: UserObject) => { result: T; message: string; data?: AuditEntry["data"] },
  ): T {
    const actor = this.assertCanWorkTickets(ticketId, operation, ctx);
    const out = this.mutate({ operation, target: ticketId, source: ctx.source, scope: "ticket" }, () => [], (draft, now) => apply(draft.tickets[ticketId], draft, now, actor));
    return out as T;
  }

  startTicket(ticketId: string, ctx: OpContext): Ticket {
    return this.ticketMutation(ticketId, "Start-LabTicket", ctx, (ticket, draft, now, actor) => {
      if (ticket.status === "Resolved") throw new LabError("Constraint", "The ticket is resolved. Restart the scenario to work it again.", ticket.id);
      const next: Ticket = {
        ...ticket,
        status: "In Progress",
        assigneeId: actor.id,
        updated: iso(now),
        notes: [...ticket.notes, { at: iso(now), author: actor.sam, kind: "system", text: `Assigned to ${actor.displayName ?? actor.sam}; status In Progress.` }],
      };
      draft.tickets[ticket.id] = next;
      return { result: next, message: `${ticket.id} assigned to ${actor.sam}.` };
    });
  }

  addTicketNote(ticketId: string, text: string, ctx: OpContext): Ticket {
    const clean = text.trim();
    if (!clean) throw new LabError("InvalidArgument", "A work note needs some text.");
    if (clean.length > 2000) throw new LabError("InvalidArgument", "Work notes are limited to 2,000 characters.");
    return this.ticketMutation(ticketId, "Add-LabTicketNote", ctx, (ticket, draft, now, actor) => {
      const next: Ticket = { ...ticket, updated: iso(now), notes: [...ticket.notes, { at: iso(now), author: actor.sam, kind: "work", text: clean }] };
      draft.tickets[ticket.id] = next;
      return { result: next, message: `Work note added to ${ticket.id}.` };
    });
  }

  revealHint(ticketId: string, ctx: OpContext): Ticket {
    return this.ticketMutation(ticketId, "Show-LabTicketHint", ctx, (ticket, draft, now) => {
      const max = scenarioById(ticket.scenarioId)?.hints.length ?? 0;
      if (ticket.hintsRevealed >= max) throw new LabError("Constraint", "All hints are already shown.", ticket.id);
      const next = { ...ticket, hintsRevealed: ticket.hintsRevealed + 1, updated: iso(now) };
      draft.tickets[ticket.id] = next;
      return { result: next, message: `Hint ${next.hintsRevealed} shown.` };
    });
  }

  /** Checks the scenario's completion conditions; resolves only if all pass. */
  resolveTicket(ticketId: string, summary: string, ctx: OpContext): { resolved: boolean; checks: CheckResult[]; ticket: Ticket } {
    const ticket = this.current.tickets[ticketId];
    if (!ticket) throw new LabError("NotFound", `Ticket ${ticketId} doesn't exist.`, ticketId);
    const scenario = scenarioById(ticket.scenarioId);
    const clean = summary.trim();
    if (!clean) throw new LabError("InvalidArgument", "Describe the resolution before resolving the ticket.");
    if (ticket.status === "Resolved") throw new LabError("Constraint", "The ticket is already resolved.", ticketId);
    const actor = this.assertCanWorkTickets(ticketId, "Resolve-LabTicket", ctx);
    const checks = scenario ? scenario.verify(this.current, ticket, this.now()) : [];
    const passed = checks.every((c) => c.passed);
    if (!passed) {
      const now = this.now();
      const draft = cloneForWrite(this.current);
      draft.tickets[ticketId] = { ...ticket, lastVerification: { at: iso(now), checks }, updated: iso(now) };
      appendAudit(draft, {
        at: iso(now),
        actor: actor.sam,
        persona: personaById(this.personaId).label,
        source: ctx.source,
        operation: "Resolve-LabTicket",
        target: ticketId,
        outcome: "Failed",
        message: `Verification failed: ${checks.filter((c) => !c.passed).length} of ${checks.length} checks not met.`,
      });
      this.commit(draft);
      return { resolved: false, checks, ticket: draft.tickets[ticketId] };
    }
    const next = this.ticketMutation(ticketId, "Resolve-LabTicket", ctx, (current, draft, now, actor) => {
      const withNote: Ticket = {
        ...current,
        status: "Resolved",
        updated: iso(now),
        lastVerification: { at: iso(now), checks },
        notes: [...current.notes, { at: iso(now), author: actor.sam, kind: "system", text: `Resolved: ${clean}` }],
      };
      const review = scenario ? scenario.review(draft, withNote, now) : [];
      const resolved: Ticket = { ...withNote, resolution: { summary: clean, at: iso(now), by: actor.sam, checks, review } };
      draft.tickets[current.id] = resolved;
      return { result: resolved, message: `${current.id} resolved after verification (${checks.length} checks passed).` };
    });
    return { resolved: true, checks, ticket: next };
  }

  /** Re-plant the scenario's root cause and reopen its ticket (a lab action). */
  restartScenario(ticketId: string): Ticket {
    const ticket = this.current.tickets[ticketId];
    const scenario = scenarioById(ticket?.scenarioId);
    if (!ticket || !scenario) throw new LabError("NotFound", `Ticket ${ticketId} has no scenario to restart.`, ticketId);
    const now = this.now();
    const draft = cloneForWrite(this.current);
    try {
      scenario.setup(draft, now);
    } catch (error) {
      throw new LabError("Constraint", error instanceof Error ? error.message : String(error), ticketId);
    }
    appendAudit(draft, {
      at: iso(now),
      actor: "lab-operator",
      source: "Lab Control",
      operation: "Restart-LabScenario",
      target: ticketId,
      outcome: "Success",
      message: `Scenario ${scenario.id} re-applied; ticket reopened.`,
    });
    draft.tickets[ticketId] = { ...draft.tickets[ticketId], startedSeq: draft.auditSeq };
    this.commit(draft);
    return draft.tickets[ticketId];
  }

  // -------------------------------------------------------------- learning
  /** Start an exercise: plant its starting state and remember where the audit log stood. */
  startExercise(exerciseId: string, mode: ExerciseMode, files: LabFiles): LearningActive {
    const def = exerciseById(exerciseId);
    if (!def) throw new LabError("NotFound", `There's no exercise called ${exerciseId}.`, exerciseId);
    const running = this.current.learning?.active;
    if (running) throw new LabError("Constraint", `"${exerciseById(running.exerciseId)?.title ?? running.exerciseId}" is still in progress. Submit or abandon it first.`, exerciseId);
    const now = this.now();
    const draft = cloneForWrite(this.current);
    const context: Record<string, string> = {};
    try {
      if (def.scenarioId) {
        const scenario = scenarioById(def.scenarioId);
        if (!scenario) throw new Error(`Scenario ${def.scenarioId} is missing.`);
        scenario.setup(draft, now);
        invalidateIndex(draft);
      }
      def.setup?.(draft, now, context);
    } catch (error) {
      throw new LabError("Constraint", error instanceof Error ? error.message : String(error), exerciseId);
    }
    appendAudit(draft, { at: iso(now), actor: "lab-operator", source: "Lab Control", operation: "Start-LabExercise", target: def.title, outcome: "Success", message: `${mode === "guided" ? "Guided" : "Assessment"} exercise ${def.id} started; its starting state was applied.` });
    const snapshot = Object.fromEntries(files.list().map((n) => [n.toLowerCase(), files.modified(n) ?? ""]));
    const active: LearningActive = { exerciseId, mode, startedAt: iso(now), startSeq: draft.auditSeq, hintsUsed: 0, context, files: snapshot };
    draft.learning = { active, attempts: this.current.learning?.attempts ?? [] };
    // Work as the persona the exercise is written for (its rights are part of the task).
    if (PERSONAS.some((p) => p.id === def.persona)) this.personaId = def.persona;
    this.commit(draft);
    return active;
  }

  private requireExercise(): { active: LearningActive; def: ExerciseDef } {
    const active = this.current.learning?.active;
    const def = exerciseById(active?.exerciseId);
    if (!active || !def) throw new LabError("NotFound", "No exercise is in progress. Start one on the Learn page or with Start-LabExercise.");
    return { active, def };
  }

  /** Reveal the next hint (costs points in Assessment mode). */
  revealExerciseHint(): { hint: string; number: number; total: number } {
    const { active, def } = this.requireExercise();
    const hints = exerciseHints(def);
    if (active.hintsUsed >= hints.length) throw new LabError("Constraint", hints.length ? "You've seen every hint for this exercise." : "This exercise has no hints.");
    const number = active.hintsUsed + 1;
    this.labAction("Get-LabExerciseHint", def.title, (draft) => {
      draft.learning = { attempts: draft.learning?.attempts ?? [], active: { ...active, hintsUsed: number } };
      return `Hint ${number} of ${hints.length} for ${def.id}${active.mode === "assessment" ? ` (-${HINT_PENALTY} points)` : ""}.`;
    });
    return { hint: hints[number - 1], number, total: hints.length };
  }

  /** Check progress without finishing (slow checks only when asked). */
  checkExercise(files: LabFiles, includeSlow = false): Evaluation {
    const { active } = this.requireExercise();
    return evaluateExercise(this, active, files, { includeSlow });
  }

  /** Submit: every criterion is evaluated against the lab, and the attempt is recorded. */
  submitExercise(files: LabFiles): LearningAttempt {
    const { active, def } = this.requireExercise();
    const evaluation = evaluateExercise(this, active, files, { includeSlow: true });
    const finishedAt = iso(this.now());
    const attempt = buildAttempt(active, evaluation, learnerActions(this.current, active), evaluation.passed ? "passed" : "failed", finishedAt);
    this.labAction("Submit-LabExercise", def.title, (draft) => {
      draft.learning = { active: null, attempts: [attempt, ...(draft.learning?.attempts ?? [])].slice(0, 50) };
      return `${def.id}: ${attempt.outcome}, score ${attempt.score}.`;
    });
    return attempt;
  }

  /** Abandon: recorded as abandoned, and the lab is left as it is. */
  abandonExercise(files: LabFiles): LearningAttempt {
    const { active, def } = this.requireExercise();
    const evaluation = evaluateExercise(this, active, files, { includeSlow: false });
    const attempt = buildAttempt(active, evaluation, learnerActions(this.current, active), "abandoned", iso(this.now()));
    this.labAction("Stop-LabExercise", def.title, (draft) => {
      draft.learning = { active: null, attempts: [attempt, ...(draft.learning?.attempts ?? [])].slice(0, 50) };
      return `${def.id} abandoned.`;
    });
    return attempt;
  }

  // ----------------------------------------------------------- lab control
  private labAction(operation: string, target: string, mutateDraft: (draft: World, now: number) => string): string {
    const now = this.now();
    const draft = cloneForWrite(this.current);
    const message = mutateDraft(draft, now);
    appendAudit(draft, { at: iso(this.clock() + draft.clockOffsetMs), actor: "lab-operator", source: "Lab Control", operation, target, outcome: "Success", message });
    this.commit(draft);
    return message;
  }

  resetLab(seed = this.current.seed ?? DEFAULT_SEED): void {
    this.loadIssue = null;
    if (this.saveState.status === "blocked") this.saveState = { status: "saved" };
    this.current = generateWorld(seed, this.clock());
    this.persist();
    this.notify();
  }

  replaceWorld(world: World, reason: string): void {
    const now = this.clock() + world.clockOffsetMs;
    const draft = cloneForWrite(world);
    appendAudit(draft, { at: iso(now), actor: "lab-operator", source: "Lab Control", operation: "Restore-LabSnapshot", target: world.domain.dnsRoot, outcome: "Success", message: reason });
    this.loadIssue = null;
    if (this.saveState.status === "blocked") this.saveState = { status: "saved" };
    this.commit(draft);
  }

  advanceClock(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > 400 * MS_PER_DAY) throw new LabError("InvalidArgument", "Advance the clock by 0 to 400 days.");
    this.labAction("Set-LabClock", "lab clock", (draft) => {
      draft.clockOffsetMs += ms;
      const hours = ms / 3_600_000;
      return `Lab clock advanced by ${hours >= 1 ? `${Math.round(hours)} hour${Math.round(hours) === 1 ? "" : "s"}` : `${Math.round(ms / 60_000)} minutes`}.`;
    });
    this.runDueJobs();
  }

  resetClock(): void {
    this.labAction("Set-LabClock", "lab clock", (draft) => {
      draft.clockOffsetMs = 0;
      return "Lab clock returned to real time.";
    });
  }

  injectFault(kind: FaultKind, userId: string): string {
    const user = this.requireUser(this.current, userId);
    return this.labAction("Invoke-LabFault", user.sam, (draft, now) => {
      const current = draft.users[userId];
      if (kind === "lockout") {
        draft.users[userId] = { ...current, badPwdCount: draft.policy.lockoutThreshold, lockoutTime: iso(now), lastBadPassword: iso(now) };
        const dc = pdc(draft);
        const device = Object.values(draft.computers).find((c) => c.managedById === userId);
        if (dc) appendEvent(draft, dc.id, "sec.4740", ["NT AUTHORITY\\SYSTEM", `${draft.domain.netbios}\\${user.sam}`, `Caller computer: ${device?.cn ?? "unknown"}.`], iso(now));
        return `${draft.policy.lockoutThreshold} failed sign-ins simulated for ${user.sam}; account locked out.`;
      }
      if (kind === "expirePassword") {
        draft.users[userId] = { ...current, pwdLastSet: iso(now - (draft.policy.maxAgeDays + 1) * MS_PER_DAY), passwordNeverExpires: false };
        return `Password for ${user.sam} aged past the ${draft.policy.maxAgeDays}-day maximum.`;
      }
      if (kind === "disable") {
        draft.users[userId] = { ...current, enabled: false };
        return `${user.sam} disabled.`;
      }
      const roleGroup = directGroups(draft, userId).find((g) => g.parentId === "ou-groups-role");
      if (!roleGroup) throw new LabError("Constraint", `${user.sam} has no role group to remove.`);
      draft.groups[roleGroup.id] = { ...roleGroup, memberIds: roleGroup.memberIds.filter((m) => m !== userId) };
      return `${user.sam} silently removed from ${roleGroup.sam}.`;
    });
  }

  // ------------------------------------------------------- infrastructure
  /** Where the consoles run: the admin workstation NS-ADM01. */
  adminEndpoint(world: World = this.current): Endpoint {
    const adm = computerByName(world, "NS-ADM01");
    return (adm && endpointOf(world, adm.id)) ?? { ip: "10.10.5.10", label: "NS-ADM01" };
  }

  private requireComputer(world: World, id: string): ComputerObject {
    const c = world.computers[id];
    if (!c) throw new LabError("NotFound", `Cannot find a computer with identity '${id}'.`, id);
    return c;
  }

  private requireReachable(world: World, c: ComputerObject) {
    if (!isOnline(world, c.id)) throw new LabError("Unavailable", `The RPC server is unavailable: ${c.cn} isn't responding on the network.`, c.cn);
  }

  private hostDraft(draft: World, id: string): HostState {
    const host: HostState = { ...(draft.hosts[id] ?? {}) };
    draft.hosts[id] = host;
    return host;
  }

  private setServiceOverride(draft: World, computerId: string, name: string, patch: ServiceOverride) {
    const host = this.hostDraft(draft, computerId);
    const key = name.toLowerCase();
    host.services = { ...(host.services ?? {}), [key]: { ...(host.services?.[key] ?? {}), ...patch } };
  }

  private actorName(): string {
    return `${this.current.domain.netbios}\\${this.actor()?.sam ?? "unknown"}`;
  }

  /** Start, stop or restart a service (Stop needs force when running services depend on it). */
  controlService(computerId: string, name: string, action: "start" | "stop" | "restart", ctx: OpContext & { force?: boolean }): ServiceState | WhatIf {
    const world = this.current;
    const c = this.requireComputer(world, computerId);
    const known = findService(world, computerId, name);
    const operation = action === "start" ? "Start-Service" : action === "stop" ? "Stop-Service" : "Restart-Service";
    return this.mutate(
      { operation, target: `${c.cn}: ${known?.name ?? name}`, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "service.control", containerId: c.parentId }],
      (draft, now) => {
        this.requireReachable(draft, c);
        const target = findService(draft, computerId, name);
        if (!target) throw new LabError("NotFound", `Cannot find any service with service name '${name}'.`, name);
        const events: PendingEvent[] = [];
        const done: string[] = [];
        const byName = (n: string) => servicesOf(draft, computerId).find((s) => s.name.toLowerCase() === n.toLowerCase());
        const stopOne = (s: ServiceState) => {
          if (byName(s.name)?.status !== "Running") return;
          this.setServiceOverride(draft, computerId, s.name, { status: "Stopped" });
          events.push({ computerId, key: "svc.state", params: [s.displayName, "stopped"] });
          done.push(`${s.name} stopped`);
        };
        const stop = (s: ServiceState): ServiceState[] => {
          if (s.noStop) throw new LabError("Constraint", `Service '${s.displayName} (${s.name})' cannot be stopped due to the following error: Cannot stop ${s.name} service on computer '${c.cn}'.`, s.name);
          const running = s.dependents.map(byName).filter((d): d is ServiceState => d?.status === "Running");
          if (running.length > 0 && !ctx.force) {
            throw new LabError("Constraint", `Cannot stop service '${s.displayName} (${s.name})' because it has dependent services (${running.map((d) => d.name).join(", ")}). It can only be stopped if the Force flag is set.`, s.name);
          }
          for (const d of running) stopOne(d);
          stopOne(s);
          return running;
        };
        const start = (s: ServiceState) => {
          const fresh = byName(s.name) ?? s;
          if (fresh.status === "Running") return;
          if (fresh.startType === "Disabled") {
            throw new LabError("Constraint", `Service '${fresh.displayName} (${fresh.name})' cannot be started due to the following error: Cannot start service ${fresh.name} on computer '${c.cn}'. The service is disabled.`, fresh.name);
          }
          for (const dep of fresh.dependsOn ?? []) {
            const d = byName(dep);
            if (d) start(d);
          }
          if (fresh.logOnAs) {
            const problem = serviceLogonProblem(draft, fresh.logOnAs, now);
            if (problem) {
              const error = new LabError("Constraint", `Service '${fresh.displayName} (${fresh.name})' cannot be started due to the following error: Cannot start service ${fresh.name} on computer '${c.cn}'. The service did not start due to a logon failure: ${problem}.`, fresh.name);
              error.events = [{ computerId, key: "svc.logonfail", params: [fresh.displayName] }];
              throw error;
            }
          }
          this.setServiceOverride(draft, computerId, fresh.name, { status: "Running" });
          events.push({ computerId, key: "svc.state", params: [fresh.displayName, "running"] });
          done.push(`${fresh.name} started`);
        };
        if (action === "stop") stop(target);
        else if (action === "start") start(target);
        else {
          const dependents = target.status === "Running" ? stop(target) : [];
          start(target);
          for (const d of dependents) start(d);
        }
        const after = findService(draft, computerId, target.name) as ServiceState;
        return {
          result: after,
          message: done.length ? `${c.cn}: ${done.join(", ")}.` : `${c.cn}: ${target.name} was already ${after.status.toLowerCase()}.`,
          data: { computerId, service: target.name, status: after.status },
          events,
        };
      },
    );
  }

  setServiceStartType(computerId: string, name: string, startType: StartType, ctx: OpContext): ServiceState | WhatIf {
    const c = this.requireComputer(this.current, computerId);
    return this.mutate(
      { operation: "Set-Service", target: `${c.cn}: ${name}`, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "service.control", containerId: c.parentId }],
      (draft) => {
        this.requireReachable(draft, c);
        const svc = findService(draft, computerId, name);
        if (!svc) throw new LabError("NotFound", `Cannot find any service with service name '${name}'.`, name);
        if (svc.startType === startType) return { result: svc, message: `${c.cn}: ${svc.name} is already ${startType}.`, data: { computerId, service: svc.name, startType }, events: [] };
        this.setServiceOverride(draft, computerId, svc.name, { startType });
        return {
          result: findService(draft, computerId, svc.name) as ServiceState,
          message: `${c.cn}: ${svc.name} startup type set to ${startType}.`,
          changes: [{ attribute: "StartType", before: svc.startType, after: startType }],
          data: { computerId, service: svc.name, startType },
          events: [{ computerId, key: "svc.starttype", params: [svc.displayName, START_TYPE_TEXT[svc.startType], START_TYPE_TEXT[startType]] }],
        };
      },
    );
  }

  private findRule(world: World, computerId: string, rule: string): EffectiveRule {
    const r = rule.toLowerCase();
    const found = firewallRulesOf(world, computerId).find((x) => x.id.toLowerCase() === r || x.displayName.toLowerCase() === r);
    if (!found) throw new LabError("NotFound", `No MSFT_NetFirewallRule objects found with property 'Name' or 'DisplayName' equal to '${rule}'.`, rule);
    return found;
  }

  setFirewallRule(computerId: string, ruleRef: string, changes: { enabled?: boolean; action?: "Allow" | "Block"; remoteAddress?: string }, ctx: OpContext): EffectiveRule | WhatIf {
    const c = this.requireComputer(this.current, computerId);
    const known = firewallRulesOf(this.current, computerId).find((x) => x.id.toLowerCase() === ruleRef.toLowerCase() || x.displayName.toLowerCase() === ruleRef.toLowerCase());
    return this.mutate(
      { operation: "Set-NetFirewallRule", target: `${c.cn}: ${known?.displayName ?? ruleRef}`, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "firewall.manage", containerId: c.parentId }],
      (draft) => {
        this.requireReachable(draft, c);
        const rule = this.findRule(draft, computerId, ruleRef);
        const remote = changes.remoteAddress?.trim();
        if (remote !== undefined && !validAddressList(remote)) throw new LabError("InvalidArgument", `The address '${remote}' isn't valid. Use Any, LocalSubnet, an address, a range (a-b) or a CIDR block, separated by commas.`);
        const diff: AttributeChange[] = [];
        if (changes.enabled !== undefined && changes.enabled !== rule.enabled) diff.push({ attribute: "Enabled", before: rule.enabled ? "True" : "False", after: changes.enabled ? "True" : "False" });
        if (changes.action !== undefined && changes.action !== rule.action) diff.push({ attribute: "Action", before: rule.action, after: changes.action });
        if (remote !== undefined && remote !== rule.remoteAddress) diff.push({ attribute: "RemoteAddress", before: rule.remoteAddress, after: remote });
        if (diff.length === 0) return { result: rule, message: `${c.cn}: '${rule.displayName}' unchanged.`, data: { computerId, rule: rule.id } };
        const patch = { ...(changes.enabled !== undefined ? { enabled: changes.enabled } : {}), ...(changes.action ? { action: changes.action } : {}), ...(remote !== undefined ? { remoteAddress: remote } : {}) };
        const host = this.hostDraft(draft, computerId);
        if (rule.builtIn) host.rules = { ...(host.rules ?? {}), [rule.id]: { ...(host.rules?.[rule.id] ?? {}), ...patch } };
        else host.customRules = (host.customRules ?? []).map((r) => (r.id === rule.id ? { ...r, ...patch } : r));
        const text = diff.map((d) => `${d.attribute} = ${d.attribute === "Enabled" ? (d.after === "True" ? "Yes" : "No") : d.after}`).join(", ");
        return {
          result: this.findRule(draft, computerId, rule.id),
          message: `${c.cn}: '${rule.displayName}' ${text}.`,
          changes: diff,
          data: { computerId, rule: rule.id },
          events: [{ computerId, key: "fw.modify", params: [rule.displayName, text, this.actorName()] }],
        };
      },
    );
  }

  createFirewallRule(
    computerId: string,
    input: { displayName: string; name?: string; protocol: FirewallRule["protocol"]; localPorts: string; remoteAddress: string; action: "Allow" | "Block"; enabled?: boolean; group?: string },
    ctx: OpContext,
  ): EffectiveRule | WhatIf {
    const c = this.requireComputer(this.current, computerId);
    const display = input.displayName.trim();
    return this.mutate(
      { operation: "New-NetFirewallRule", target: `${c.cn}: ${display}`, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "firewall.manage", containerId: c.parentId }],
      (draft) => {
        this.requireReachable(draft, c);
        if (!display) throw new LabError("InvalidArgument", "Cannot validate argument on parameter 'DisplayName'. The argument is null or empty.");
        if (display.length > 120) throw new LabError("InvalidArgument", "Rule names are limited to 120 characters.");
        const ports = input.protocol === "ICMPv4" || input.protocol === "Any" ? "Any" : input.localPorts.trim() || "Any";
        if (!validPortList(ports)) throw new LabError("InvalidArgument", `The port '${input.localPorts}' isn't valid. Use Any, a port, a range (a-b), or a comma-separated list.`);
        const remote = input.remoteAddress.trim() || "Any";
        if (!validAddressList(remote)) throw new LabError("InvalidArgument", `The address '${remote}' isn't valid. Use Any, LocalSubnet, an address, a range (a-b) or a CIDR block.`);
        const id = input.name?.trim() || `{${newGuid()}}`;
        if (firewallRulesOf(draft, computerId).some((r) => r.id.toLowerCase() === id.toLowerCase())) throw new LabError("AlreadyExists", `Cannot create a file when that file already exists: a rule named '${id}' exists on ${c.cn}.`, id);
        const rule: FirewallRule = { id, displayName: display, group: input.group?.trim() ?? "", direction: "Inbound", protocol: input.protocol, localPorts: ports, remoteAddress: remote, action: input.action, enabled: input.enabled ?? true, custom: true };
        const host = this.hostDraft(draft, computerId);
        host.customRules = [...(host.customRules ?? []), rule];
        return {
          result: this.findRule(draft, computerId, id),
          message: `${c.cn}: new rule '${display}' (${rule.action} ${rule.protocol} ${ports} from ${remote}).`,
          data: { computerId, rule: id },
          events: [{ computerId, key: "fw.add", params: [display, this.actorName()] }],
        };
      },
    );
  }

  removeFirewallRule(computerId: string, ruleRef: string, ctx: OpContext): EffectiveRule | WhatIf {
    const c = this.requireComputer(this.current, computerId);
    return this.mutate(
      { operation: "Remove-NetFirewallRule", target: `${c.cn}: ${ruleRef}`, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "firewall.manage", containerId: c.parentId }],
      (draft) => {
        this.requireReachable(draft, c);
        const rule = this.findRule(draft, computerId, ruleRef);
        const host = this.hostDraft(draft, computerId);
        if (rule.builtIn) host.rules = { ...(host.rules ?? {}), [rule.id]: { ...(host.rules?.[rule.id] ?? {}), removed: true } };
        else host.customRules = (host.customRules ?? []).filter((r) => r.id !== rule.id);
        return { result: rule, message: `${c.cn}: deleted rule '${rule.displayName}'.`, data: { computerId, rule: rule.id }, events: [{ computerId, key: "fw.delete", params: [rule.displayName, this.actorName()] }] };
      },
    );
  }

  setFirewallProfile(computerId: string, enabled: boolean, ctx: OpContext): boolean | WhatIf {
    const c = this.requireComputer(this.current, computerId);
    return this.mutate(
      { operation: "Set-NetFirewallProfile", target: `${c.cn}: Domain profile`, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "firewall.manage", containerId: c.parentId }],
      (draft) => {
        this.requireReachable(draft, c);
        const host = this.hostDraft(draft, computerId);
        const before = host.firewallEnabled ?? true;
        if (enabled) delete host.firewallEnabled;
        else host.firewallEnabled = false;
        return {
          result: enabled,
          message: `${c.cn}: Windows Defender Firewall turned ${enabled ? "on" : "off"}.`,
          changes: before === enabled ? [] : [{ attribute: "Enabled", before: before ? "True" : "False", after: enabled ? "True" : "False" }],
          data: { computerId, enabled },
          events: before === enabled ? [] : [{ computerId, key: "fw.profile", params: [enabled ? "Yes" : "No", this.actorName()] }],
        };
      },
    );
  }

  /** The DNS server an operation talks to: the named one, else the first domain controller running DNS. */
  dnsServerFor(world: World, name?: string): ComputerObject {
    if (name) {
      const c = computerByName(world, name);
      if (!c) throw new LabError("NotFound", `Failed to get information for server ${name}: the server can't be found.`, name);
      if (!findService(world, c.id, "DNS")) throw new LabError("Unavailable", `Failed to get information for server ${c.cn}: it doesn't run the DNS Server service. Use -ComputerName NS-DC01.`, c.cn);
      if (!isOnline(world, c.id)) throw new LabError("Unavailable", `Failed to get information for server ${c.cn}: the RPC server is unavailable.`, c.cn);
      if (findService(world, c.id, "DNS")?.status !== "Running") throw new LabError("Unavailable", `Failed to get information for server ${c.cn}: the DNS Server service isn't running.`, c.cn);
      return c;
    }
    const dc = Object.values(world.computers)
      .filter((c) => c.role === "DomainController" && isOnline(world, c.id) && findService(world, c.id, "DNS")?.status === "Running")
      .sort((a, b) => a.cn.localeCompare(b.cn))[0];
    if (!dc) throw new LabError("Unavailable", "No DNS server is available: the DNS Server service isn't running on any reachable domain controller.");
    return dc;
  }

  private normaliseRecord(world: World, input: { name: string; type: string; data: string; ttl?: number }) {
    const zone = zoneName(world);
    const rel = relativeName(world, input.name.trim() || "@");
    if (rel === null || !/^(@|[a-z0-9_](?:[a-z0-9_.-]{0,61}[a-z0-9_])?)$/.test(rel)) {
      throw new LabError("InvalidArgument", `'${input.name}' isn't a valid name in zone ${zone}. Use letters, digits, hyphens and dots.`);
    }
    const type = input.type.toUpperCase();
    let data = input.data.trim().replace(/\.$/, "").toLowerCase();
    if (type === "A") {
      if (!isIpv4(data)) throw new LabError("InvalidArgument", `'${input.data}' isn't a valid IPv4 address.`);
    } else if (type === "CNAME") {
      if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(data)) throw new LabError("InvalidArgument", `'${input.data}' isn't a valid host name.`);
      if (!data.includes(".")) data = `${data}.${zone}`;
      if (data === fqdn(world, rel)) throw new LabError("InvalidArgument", "A CNAME record can't point to itself.");
    } else {
      throw new LabError("NotSupported", `Only A and CNAME records can be created in the lab (got ${type}).`);
    }
    const ttl = input.ttl ?? 3600;
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 604800) throw new LabError("InvalidArgument", "TimeToLive must be between 1 second and 7 days.");
    return { rel, type: type as "A" | "CNAME", data, ttl };
  }

  addDnsRecord(input: { name: string; type: string; data: string; ttl?: number; server?: string }, ctx: OpContext): DnsRecord | WhatIf {
    const world = this.current;
    return this.mutate(
      { operation: "Add-DnsServerResourceRecord", target: `${input.type.toUpperCase()} ${input.name} -> ${input.data}`, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "dns.manage", containerId: "domain" }],
      (draft) => {
        const server = this.dnsServerFor(draft, input.server);
        const r = this.normaliseRecord(draft, input);
        const zone = zoneName(world);
        const here = dnsRecords(draft).filter((x) => x.name === r.rel);
        const fail = (why: string) => new LabError("Constraint", `Failed to create resource record ${r.rel} in zone ${zone} on server ${server.cn}. ${why}`, r.rel);
        if (here.some((x) => x.type === r.type && x.data === r.data)) throw fail("The record already exists.");
        if (r.type === "CNAME" && here.length > 0) throw fail("A CNAME record can't share its name with other records.");
        if (r.type === "A" && here.some((x) => x.type === "CNAME")) throw fail("A CNAME record already uses this name.");
        const record: DnsRecord = { id: `rr-${newGuid().slice(0, 8)}`, zone, name: r.rel, type: r.type, data: r.data, ttl: r.ttl, dynamic: false, created: iso(this.now()) };
        draft.dnsRecords.push(record);
        return {
          result: record,
          message: `Created ${r.type} record ${fqdn(draft, r.rel)} -> ${r.data} on ${server.cn}.`,
          data: { record: record.id, name: r.rel, type: r.type, value: r.data },
          events: [{ computerId: server.id, key: "dns.add", params: [r.type, fqdn(draft, r.rel), r.data, zone, this.actorName()] }],
        };
      },
    );
  }

  removeDnsRecord(recordId: string, ctx: OpContext, server?: string): DnsRecord | WhatIf {
    const world = this.current;
    const existing = dnsRecords(world).find((r) => r.id === recordId);
    return this.mutate(
      { operation: "Remove-DnsServerResourceRecord", target: existing ? `${existing.type} ${existing.name} -> ${existing.data}` : recordId, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "dns.manage", containerId: "domain" }],
      (draft) => {
        const dns = this.dnsServerFor(draft, server);
        const record = dnsRecords(draft).find((r) => r.id === recordId);
        if (!record) throw new LabError("NotFound", "That DNS record no longer exists.", recordId);
        if (record.id.startsWith("dyn-")) throw new LabError("Constraint", `${fqdn(draft, record.name)} is registered by the computer itself (dynamic) and would come straight back. Delete or move the computer instead.`, record.name);
        draft.dnsRecords = draft.dnsRecords.filter((r) => r.id !== recordId);
        return {
          result: record,
          message: `Deleted ${record.type} record ${fqdn(draft, record.name)} -> ${record.data} on ${dns.cn}.`,
          data: { record: record.id, name: record.name, type: record.type, value: record.data },
          events: [{ computerId: dns.id, key: "dns.delete", params: [record.type, fqdn(draft, record.name), record.data, record.zone, this.actorName()] }],
        };
      },
    );
  }

  updateDnsRecord(recordId: string, changes: { data: string; ttl?: number }, ctx: OpContext): DnsRecord | WhatIf {
    const existing = dnsRecords(this.current).find((r) => r.id === recordId);
    return this.mutate(
      { operation: "Set-DnsServerResourceRecord", target: existing ? `${existing.type} ${existing.name}` : recordId, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "dns.manage", containerId: "domain" }],
      (draft) => {
        const dns = this.dnsServerFor(draft);
        const record = draft.dnsRecords.find((r) => r.id === recordId);
        if (!record) throw new LabError("NotFound", recordId.startsWith("dyn-") ? "Dynamic client records can't be edited; the computer registers its own address." : "That DNS record no longer exists.", recordId);
        if (record.type !== "A" && record.type !== "CNAME") throw new LabError("NotSupported", `Only A and CNAME records can be edited in the lab.`);
        const r = this.normaliseRecord(draft, { name: record.name, type: record.type, data: changes.data, ttl: changes.ttl ?? record.ttl });
        const next: DnsRecord = { ...record, data: r.data, ttl: r.ttl, dynamic: false };
        draft.dnsRecords = draft.dnsRecords.map((x) => (x.id === recordId ? next : x));
        const name = fqdn(draft, record.name);
        return {
          result: next,
          message: `Updated ${record.type} record ${name}: ${record.data} -> ${r.data}.`,
          changes: [{ attribute: "RecordData", before: record.data, after: r.data }, ...(r.ttl !== record.ttl ? [{ attribute: "TimeToLive", before: String(record.ttl), after: String(r.ttl) }] : [])],
          data: { record: record.id, name: record.name, type: record.type, value: r.data },
          events: [
            { computerId: dns.id, key: "dns.delete", params: [record.type, name, record.data, record.zone, this.actorName()] },
            { computerId: dns.id, key: "dns.add", params: [record.type, name, r.data, record.zone, this.actorName()] },
          ],
        };
      },
    );
  }

  /** Test-NetConnection from a computer (default: the admin workstation). Audited, so scenarios can see the evidence. */
  testNetConnection(sourceComputerId: string | null, target: string, port: number | null, ctx: OpContext & { operation?: "Test-NetConnection" | "Test-Connection" }): ConnectionResult {
    const world = this.current;
    const source = sourceComputerId ? endpointOf(world, sourceComputerId) : this.adminEndpoint(world);
    if (!source) throw new LabError("NotFound", "The source computer has no network address.");
    if (sourceComputerId && !isOnline(world, sourceComputerId)) throw new LabError("Unavailable", `${source.label} is off the network, so it can't run a test.`);
    const result = this.azureReach(world, source, sourceComputerId, target, port) ?? testConnection(world, source, target, port);
    const what = port === null ? "ping" : `TCP ${port}`;
    this.recordOnly({
      at: iso(this.now()),
      actor: this.actor()?.sam ?? "unknown",
      persona: personaById(this.personaId).label,
      source: ctx.source,
      operation: ctx.operation ?? "Test-NetConnection",
      target: `${source.label} -> ${target}${port === null ? "" : `:${port}`}`,
      targetId: result.targetId,
      outcome: "Success",
      message: port === null ? `Ping ${result.pingSucceeded ? "succeeded" : "failed"} (${result.remoteAddress ?? "unresolved"}).` : `${what} ${result.tcpSucceeded ? "succeeded" : "failed"} (${result.remoteAddress ?? "unresolved"}).`,
      data: { from: source.computerId ?? null, target, targetId: result.targetId ?? null, port, tcp: result.tcpSucceeded, ping: result.pingSucceeded, remoteAddress: result.remoteAddress },
    });
    return result;
  }

  /** On-premises tests to Azure addresses: through the office internet egress, or no route at all to private VNet addresses. */
  private azureReach(world: World, source: Endpoint, sourceComputerId: string | null, target: string, port: number | null): ConnectionResult | null {
    const ip = target.trim();
    if (!isIpv4(ip) || !world.azure) return null;
    const base = { target, sourceAddress: source.ip, port };
    if (inAzureAddressSpace(world.azure, ip)) {
      return { ...base, remoteAddress: ip, pingSucceeded: false, tcpSucceeded: port === null ? null : false, stage: "no-host", detail: `${ip} is a private address in an Azure virtual network, and there's no VPN or ExpressRoute between the offices and Azure. Use the VM's public IP address, or test from Azure.` };
    }
    const vm = vmByPublicIp(world.azure, ip);
    if (!vm) return null;
    const site = (sourceComputerId ? world.computers[sourceComputerId]?.location : undefined) ?? "London";
    const egress = OFFICE_EGRESS[site] ?? OFFICE_EGRESS.London;
    if (port === null) {
      return { ...base, remoteAddress: ip, targetId: vm.id, pingSucceeded: false, tcpSucceeded: null, stage: "firewall", detail: `${vm.name} doesn't answer ping from the internet: the network security group has no rule allowing ICMP from ${egress}.` };
    }
    const flow = azureFlow(world, { kind: "office", ip: egress, label: `${site} office` }, vm, port);
    const stage = flow.allowed ? "ok" : flow.stage === "not-listening" ? "not-listening" : flow.stage === "stopped" ? "offline" : flow.stage === "no-route" ? "no-host" : "firewall";
    return { ...base, remoteAddress: ip, targetId: vm.id, pingSucceeded: false, tcpSucceeded: flow.allowed, stage, detail: `From ${site} office internet egress ${egress}: ${flow.detail}` };
  }

  diagnose(computerId: string, ctx: OpContext): Diagnosis {
    const c = this.requireComputer(this.current, computerId);
    const result = diagnoseComputer(this.current, computerId, this.now());
    const problems = result.findings.filter((f) => f.severity !== "ok").length;
    this.recordOnly({
      at: iso(this.now()),
      actor: this.actor()?.sam ?? "unknown",
      persona: personaById(this.personaId).label,
      source: ctx.source,
      operation: "Test-LabDevice",
      target: c.cn,
      targetId: c.id,
      outcome: "Success",
      message: `${c.cn}: ${result.status}${problems ? ` (${problems} finding${problems === 1 ? "" : "s"})` : ""}.`,
      data: { computerId, status: result.status },
    });
    return result;
  }

  /** Lab Control faults for infrastructure: audited as lab-operator, with the events Windows would write. */
  injectInfraFault(kind: InfraFaultKind, computerId: string, detail?: string): string {
    const c = this.requireComputer(this.current, computerId);
    return this.labAction("Invoke-LabFault", c.cn, (draft, now) => {
      const at = iso(now);
      if (kind === "crashService") {
        const svc = findService(draft, computerId, detail ?? "");
        if (!svc) throw new LabError("NotFound", `${c.cn} has no service '${detail ?? ""}'.`);
        if (svc.status !== "Running") throw new LabError("Constraint", `${svc.displayName} isn't running on ${c.cn}.`);
        for (const dep of svc.dependents) {
          const d = findService(draft, computerId, dep);
          if (d?.status !== "Running") continue;
          this.setServiceOverride(draft, computerId, d.name, { status: "Stopped" });
          appendEvent(draft, computerId, "svc.state", [d.displayName, "stopped"], at);
        }
        this.setServiceOverride(draft, computerId, svc.name, { status: "Stopped" });
        appendEvent(draft, computerId, "svc.crash", [svc.displayName], at);
        return `${svc.displayName} on ${c.cn} terminated unexpectedly.`;
      }
      if (kind === "disableRule") {
        const rule = this.findRule(draft, computerId, detail ?? "");
        const host = this.hostDraft(draft, computerId);
        if (rule.builtIn) host.rules = { ...(host.rules ?? {}), [rule.id]: { ...(host.rules?.[rule.id] ?? {}), enabled: false } };
        else host.customRules = (host.customRules ?? []).map((r) => (r.id === rule.id ? { ...r, enabled: false } : r));
        appendEvent(draft, computerId, "fw.modify", [rule.displayName, "Enabled = No", "NT AUTHORITY\\SYSTEM (Group Policy)"], at);
        return `Group Policy disabled '${rule.displayName}' on ${c.cn}.`;
      }
      if (kind === "breakDns") {
        if (!c.ipv4) throw new LabError("Constraint", `${c.cn} has no address.`);
        const parts = c.ipv4.split(".");
        const wrong = `${parts[0]}.${parts[1]}.${(Number(parts[2]) + 10) % 256}.${parts[3]}`;
        const name = c.cn.toLowerCase();
        draft.dnsRecords = draft.dnsRecords.filter((r) => !(r.name === name && r.type === "A"));
        draft.dnsRecords.push({ id: `rr-${newGuid().slice(0, 8)}`, zone: zoneName(draft), name, type: "A", data: wrong, ttl: 3600, dynamic: false, created: at });
        return `${c.dnsHostName} now has a static A record pointing at ${wrong}.`;
      }
      const host = this.hostDraft(draft, computerId);
      host.online = kind === "online";
      return `${c.cn} is ${kind === "online" ? "back on" : "off"} the network.`;
    });
  }

  // ------------------------------------------------- managed device (on the device)
  /** Who a change on a device is made by: the persona's account, or SYSTEM for an Intune script. */
  private deviceActor(): string {
    return this.systemComputerId ? "NT AUTHORITY\\SYSTEM" : this.actorName();
  }

  private requireManaged(draft: World, c: ComputerObject): DeviceRecord {
    const rec = draft.endpoints?.devices[c.id];
    if (!rec) throw new LabError("NotSupported", `The lab simulates this on managed Windows 11 devices (enrolled workstations and laptops). ${c.cn} isn't one.`, c.cn);
    return rec;
  }

  /**
   * A change on a computer made locally: over Invoke-Command as the persona
   * (needs 'Connect remotely' on the computer's OU, as a local administrator
   * would), or by an Intune script running as SYSTEM on that device.
   */
  private deviceOp<T>(
    computerId: string,
    meta: { operation: string; target: string; source: AuditSource; whatIf?: boolean },
    apply: (draft: World, now: number, by: string, c: ComputerObject) => { result: T; message: string; changes?: AttributeChange[]; data?: AuditEntry["data"]; events?: PendingEvent[] },
  ): T | WhatIf {
    const c = this.requireComputer(this.current, computerId);
    return this.mutate(
      { ...meta, target: `${c.cn}: ${meta.target}`, targetId: c.id, scope: "infra" },
      () => [{ right: "computer.remote", containerId: c.parentId }],
      (draft, now) => {
        this.requireReachable(draft, c);
        return apply(draft, now, this.deviceActor(), c);
      },
    );
  }

  setRegistryValue(computerId: string, input: { key: string; name: string; type: RegType; value: string | number; operation?: string }, ctx: OpContext): RegValueView | WhatIf {
    return this.deviceOp(computerId, { operation: input.operation ?? "Set-ItemProperty", target: `${normKey(input.key)}\\${input.name}`, source: ctx.source, whatIf: ctx.whatIf }, (draft, now, by, c) => {
      const rec = this.requireManaged(draft, c);
      const key = normKey(input.key);
      if (!/^HKLM\\/i.test(key)) throw new LabError("NotSupported", `The lab simulates HKEY_LOCAL_MACHINE only (got '${input.key}').`, input.key);
      if (isReadOnlyKey(key)) throw new LabError("AccessDenied", `Requested registry access is not allowed. (${key} is managed by Windows in the lab.)`, key);
      const existingKey = registryKeys(draft, c).find((k) => k.toLowerCase() === key.toLowerCase());
      if (!existingKey) throw new LabError("NotFound", `Cannot find path 'HKLM:\\${key.slice(5)}' because it does not exist.`, key);
      const before = readValue(draft, c, existingKey, input.name);
      const entries = { ...(rec.registry?.[existingKey] ?? {}) };
      const name = Object.keys(entries).find((n) => n.toLowerCase() === input.name.toLowerCase()) ?? before?.name ?? input.name;
      entries[name] = { type: input.type, value: input.value, setAt: iso(now), by };
      draft.endpoints.devices[c.id] = { ...rec, registry: { ...(rec.registry ?? {}), [existingKey]: entries } };
      const after = readValue(draft, c, existingKey, name) as RegValueView;
      return {
        result: after,
        message: `${c.cn}: ${existingKey}\\${name} = ${String(input.value)} (${input.type}).`,
        changes: [{ attribute: `${existingKey}\\${name}`, before: before ? String(before.value) : "", after: String(input.value) }],
        data: { computerId: c.id, key: existingKey, name, value: String(input.value) },
        events: [{ computerId: c.id, key: "reg.change", params: [existingKey, name, String(input.value), by] }],
      };
    });
  }

  removeRegistryValue(computerId: string, key: string, name: string, ctx: OpContext): string | WhatIf {
    return this.deviceOp(computerId, { operation: "Remove-ItemProperty", target: `${normKey(key)}\\${name}`, source: ctx.source, whatIf: ctx.whatIf }, (draft, now, by, c) => {
      const rec = this.requireManaged(draft, c);
      const k = normKey(key);
      if (isReadOnlyKey(k)) throw new LabError("AccessDenied", `Requested registry access is not allowed. (${k} is managed by Windows in the lab.)`, k);
      const before = readValue(draft, c, k, name);
      if (!before) throw new LabError("NotFound", `Property ${name} does not exist at path HKEY_LOCAL_MACHINE\\${k.slice(5)}.`, name);
      const entries = { ...(rec.registry?.[before.key] ?? {}) };
      entries[before.name] = { type: before.type, value: "", setAt: iso(now), by, deleted: true };
      draft.endpoints.devices[c.id] = { ...rec, registry: { ...(rec.registry ?? {}), [before.key]: entries } };
      return {
        result: before.name,
        message: `${c.cn}: removed ${before.key}\\${before.name}.${before.source.startsWith("Profile") ? " A profile sets this value, so it comes back at the next check-in." : ""}`,
        changes: [{ attribute: `${before.key}\\${before.name}`, before: String(before.value), after: "" }],
        data: { computerId: c.id, key: before.key, name: before.name },
        events: [{ computerId: c.id, key: "reg.change", params: [before.key, before.name, "(deleted)", by] }],
      };
    });
  }

  newRegistryKey(computerId: string, key: string, ctx: OpContext): string | WhatIf {
    return this.deviceOp(computerId, { operation: "New-Item", target: normKey(key), source: ctx.source, whatIf: ctx.whatIf }, (draft, _now, _by, c) => {
      const rec = this.requireManaged(draft, c);
      const k = normKey(key);
      if (!/^HKLM\\[^\\]/i.test(k)) throw new LabError("NotSupported", `The lab simulates HKEY_LOCAL_MACHINE only (got '${key}').`, key);
      if (isReadOnlyKey(k)) throw new LabError("AccessDenied", `Requested registry access is not allowed. (${k} is managed by Windows in the lab.)`, k);
      if (registryKeys(draft, c).some((x) => x.toLowerCase() === k.toLowerCase())) throw new LabError("AlreadyExists", `A key at this path already exists.`, k);
      draft.endpoints.devices[c.id] = { ...rec, registry: { ...(rec.registry ?? {}), [k]: {} } };
      return { result: k, message: `${c.cn}: created ${k}.`, data: { computerId: c.id, key: k } };
    });
  }

  bitLocker(computerId: string, action: "resume" | "suspend", rebootCount: number, ctx: OpContext): "On" | "Suspended" | WhatIf {
    return this.deviceOp(computerId, { operation: action === "resume" ? "Resume-BitLocker" : "Suspend-BitLocker", target: "C:", source: ctx.source, whatIf: ctx.whatIf }, (draft, now, by, c) => {
      const rec = this.requireManaged(draft, c);
      const current = stateAt(rec.bitlocker, "On", now);
      if (action === "resume") {
        if (current === "On") return { result: "On" as const, message: `${c.cn}: BitLocker protection on C: is already on.`, data: { computerId: c.id, bitlocker: "On" } };
        draft.endpoints.devices[c.id] = { ...rec, bitlocker: change(rec.bitlocker, "On", "On", now), bitlockerRebootCount: undefined };
        return { result: "On" as const, message: `${c.cn}: resumed BitLocker protection on C:.`, changes: [{ attribute: "ProtectionStatus", before: "Off", after: "On" }], data: { computerId: c.id, bitlocker: "On" }, events: [{ computerId: c.id, key: "bitlocker.resume", params: ["C:"] }] };
      }
      if (!Number.isInteger(rebootCount) || rebootCount < 0 || rebootCount > 15) throw new LabError("InvalidArgument", "RebootCount is 0 to 15 (0 suspends until Resume-BitLocker).");
      draft.endpoints.devices[c.id] = { ...rec, bitlocker: change(rec.bitlocker, "On", "Suspended", now), bitlockerRebootCount: rebootCount };
      return {
        result: "Suspended" as const,
        message: `${c.cn}: suspended BitLocker protection on C: ${rebootCount === 0 ? "until it's resumed" : `for ${rebootCount} restart${rebootCount === 1 ? "" : "s"}`}.`,
        changes: [{ attribute: "ProtectionStatus", before: current === "On" ? "On" : "Off", after: "Off" }],
        data: { computerId: c.id, bitlocker: "Suspended" },
        events: [{ computerId: c.id, key: "bitlocker.suspend", params: ["C:", `Suspended by ${by}. Reboot count: ${rebootCount}.`] }],
      };
    });
  }

  defenderLocal(computerId: string, action: "quickScan" | "fullScan" | "signatures" | "realtimeOn" | "realtimeOff", ctx: OpContext): string | WhatIf {
    const operation = action === "signatures" ? "Update-MpSignature" : action.startsWith("realtime") ? "Set-MpPreference" : "Start-MpScan";
    return this.deviceOp(computerId, { operation, target: "Microsoft Defender Antivirus", source: ctx.source, whatIf: ctx.whatIf }, (draft, now, by, c) => {
      const rec = this.requireManaged(draft, c);
      if (action === "realtimeOn" || action === "realtimeOff") {
        const on = action === "realtimeOn";
        const before = stateAt(rec.realtime, true, now);
        if (before === on) return { result: `${c.cn}: real-time protection is already ${on ? "on" : "off"}.`, message: `${c.cn}: real-time protection is already ${on ? "on" : "off"}.`, data: { computerId: c.id, realtime: on } };
        draft.endpoints.devices[c.id] = { ...rec, realtime: change(rec.realtime, true, on, now) };
        const message = `${c.cn}: real-time protection turned ${on ? "on" : "off"}.`;
        return { result: message, message, changes: [{ attribute: "DisableRealtimeMonitoring", before: String(!before), after: String(!on) }], data: { computerId: c.id, realtime: on }, events: [{ computerId: c.id, key: on ? "defender.rtpon" : "defender.rtp", params: [by] }] };
      }
      const message = applyDeviceAction(draft, c.id, { action: action === "signatures" ? "signatureUpdate" : "defenderScan", at: iso(now), by, scriptId: action === "fullScan" ? "full" : undefined }, now);
      return { result: message, message, data: { computerId: c.id, realtime: stateAt(rec.realtime, true, now) } };
    });
  }

  printer(computerId: string, action: "add" | "remove", name: string, ctx: OpContext): string | WhatIf {
    return this.deviceOp(computerId, { operation: action === "add" ? "Add-Printer" : "Remove-Printer", target: name, source: ctx.source, whatIf: ctx.whatIf }, (draft, _now, by, c) => {
      const rec = this.requireManaged(draft, c);
      if (!/^\\\\[^\\]+\\[^\\]+$/.test(name)) throw new LabError("InvalidArgument", `Printer connections look like \\\\server\\queue (got '${name}').`, name);
      const lower = name.toLowerCase();
      const added = (rec.printers?.added ?? []).filter((p) => p.toLowerCase() !== lower);
      const removed = (rec.printers?.removed ?? []).filter((p) => p.toLowerCase() !== lower);
      if (action === "add") added.push(name);
      else removed.push(name);
      draft.endpoints.devices[c.id] = { ...rec, printers: { added, removed } };
      return { result: name, message: `${c.cn}: ${action === "add" ? "added" : "removed"} ${name}.`, data: { computerId: c.id, printer: name }, events: [{ computerId: c.id, key: "print.queue", params: [name, `${action === "add" ? "added" : "removed"} by ${by}`] }] };
    });
  }

  restartComputer(computerId: string, ctx: OpContext): string[] | WhatIf {
    return this.deviceOp(computerId, { operation: "Restart-Computer", target: "restart", source: ctx.source, whatIf: ctx.whatIf }, (draft, now, by, c) => {
      const notes = restartOnDraft(draft, c.id, now, by);
      if (draft.endpoints?.devices[c.id]) checkInDevice(draft, c.id, now, "Restart");
      return { result: notes, message: `${c.cn} restarted.${notes.length ? ` ${notes.join(" ")}` : ""}`, data: { computerId: c.id } };
    });
  }

  clearDeliveryOptimizationCache(computerId: string, ctx: OpContext): number | WhatIf {
    return this.deviceOp(computerId, { operation: "Delete-DeliveryOptimizationCache", target: "Delivery Optimization cache", source: ctx.source, whatIf: ctx.whatIf }, (draft, now, _by, c) => {
      const rec = this.requireManaged(draft, c);
      const cache = cacheGbOf(draft, c);
      const free = stateAtFree(draft, c, now);
      draft.endpoints.devices[c.id] = { ...rec, doCacheGb: 0, freeGb: change(rec.freeGb, deviceFacts(c).baseFreeGb, Math.round((free + cache) * 10) / 10, now) };
      return { result: cache, message: `${c.cn}: cleared ${cache.toFixed(1)} GB from the Delivery Optimization cache.`, data: { computerId: c.id, freedGb: cache }, events: [{ computerId: c.id, key: "disk.cleanup", params: [cache.toFixed(1)] }] };
    });
  }

  /** Does the HR Client on a device reach its server? Audited as a test. */
  testHrClient(computerId: string, ctx: OpContext): HealthCheck & { url: string | null } {
    const c = this.requireComputer(this.current, computerId);
    if (!this.current.endpoints?.devices[c.id]) throw new LabError("NotSupported", `${c.cn} isn't a managed device with the HR Client.`, c.cn);
    if (!isOnline(this.current, c.id)) throw new LabError("Unavailable", `${c.cn} is off the network, so the test can't run there.`, c.cn);
    const result = hrClientCheck(this.current, c);
    const url = result.url ?? "(none)";
    this.recordOnly(
      { at: iso(this.now()), actor: this.actor()?.sam ?? "unknown", persona: personaById(this.personaId).label, source: ctx.source, operation: "Test-LabHrClient", target: c.cn, targetId: c.id, outcome: "Success", message: result.summary, data: { computerId: c.id, ok: result.ok, url } },
      [{ computerId: c.id, key: result.ok ? "hrclient.ok" : "hrclient.fail", params: result.ok ? [url] : [url, result.steps.find((s) => !s.ok)?.detail ?? "failed"] }],
    );
    return result;
  }

  /** Can a device print? Audited as a test. */
  testPrint(computerId: string, printer: string | undefined, ctx: OpContext): HealthCheck & { deviceReady: boolean } {
    const c = this.requireComputer(this.current, computerId);
    if (!isOnline(this.current, c.id)) throw new LabError("Unavailable", `${c.cn} is off the network, so the test can't run there.`, c.cn);
    const result = printCheck(this.current, c, printer);
    const deviceReady = result.steps.slice(0, 2).every((s) => s.ok);
    this.recordOnly(
      { at: iso(this.now()), actor: this.actor()?.sam ?? "unknown", persona: personaById(this.personaId).label, source: ctx.source, operation: "Test-LabPrint", target: c.cn, targetId: c.id, outcome: "Success", message: result.summary, data: { computerId: c.id, ok: result.ok, deviceReady, printer: result.steps[0]?.detail ?? "" } },
      result.ok ? [] : [{ computerId: c.id, key: "print.fail", params: [result.steps[0]?.detail ?? "the printer", result.steps.find((s) => !s.ok)?.detail ?? ""] }],
    );
    return { ...result, deviceReady };
  }

  /** Lab Control faults on managed devices: audited as lab-operator, with the events Windows would write. */
  injectEndpointFault(kind: EndpointFaultKind, computerId: string): string {
    const c = this.requireComputer(this.current, computerId);
    return this.labAction("Invoke-LabFault", c.cn, (draft, now) => {
      const rec = this.requireManaged(draft, c);
      const at = iso(now);
      if (kind === "bitlocker") {
        draft.endpoints.devices[c.id] = { ...rec, bitlocker: change(rec.bitlocker, "On", "Suspended", now), bitlockerRebootCount: 0 };
        appendEvent(draft, c.id, "bitlocker.suspend", ["C:", "Suspended by a firmware update tool. Reboot count: 0, so protection stays suspended until it's resumed."], at);
        return `BitLocker suspended on ${c.cn} (reboot count 0). Intune sees it at the next check-in.`;
      }
      if (kind === "realtime") {
        draft.endpoints.devices[c.id] = { ...rec, realtime: change(rec.realtime, true, false, now) };
        appendEvent(draft, c.id, "defender.rtp", [`${draft.domain.netbios}\\local administrator`], at);
        return `Microsoft Defender real-time protection turned off on ${c.cn}.`;
      }
      if (kind === "disk") {
        draft.endpoints.devices[c.id] = { ...rec, freeGb: change(rec.freeGb, deviceFacts(c).baseFreeGb, 0.7, now), doCacheGb: Math.max(cacheGbOf(draft, c), 6.8) };
        appendEvent(draft, c.id, "disk.low", ["C:"], at);
        return `${c.cn}'s C: drive filled up (0.7 GB free; the Delivery Optimization cache holds most of it).`;
      }
      const key = "HKLM\\SOFTWARE\\Northstar\\HRClient";
      draft.endpoints.devices[c.id] = { ...rec, registry: { ...(rec.registry ?? {}), [key]: { ...(rec.registry?.[key] ?? {}), ServerUrl: { type: "String", value: "https://hr-test.northstar.test", setAt: at, by: "a local administrator" } } } };
      appendEvent(draft, c.id, "reg.change", [key, "ServerUrl", "https://hr-test.northstar.test", "a local administrator"], at);
      return `${c.cn}: ServerUrl changed locally to https://hr-test.northstar.test (the profile puts it back at the next check-in).`;
    });
  }

  // --------------------------------------------------- computers (directory)
  /** Set-ADComputer: managedBy and description (device assignment). */
  updateComputer(id: string, changes: { managedById?: string | null; description?: string | null }, ctx: OpContext): ComputerObject | WhatIf {
    const c = this.requireComputer(this.current, id);
    return this.mutate(
      { operation: "Set-ADComputer", target: c.sam, targetId: c.id, source: ctx.source, whatIf: ctx.whatIf },
      (w) => [{ right: "computer.modify", containerId: c.parentId, object: getObject(w, c.id) }],
      (draft) => {
        const current = this.requireComputer(draft, id);
        const next: ComputerObject = { ...current };
        const out: AttributeChange[] = [];
        if (changes.managedById !== undefined) {
          const owner = changes.managedById ? this.requireUser(draft, changes.managedById) : null;
          out.push({ attribute: "ManagedBy", before: current.managedById ? (draft.users[current.managedById]?.sam ?? current.managedById) : "", after: owner?.sam ?? "" });
          next.managedById = owner?.id;
        }
        if (changes.description !== undefined) {
          out.push({ attribute: "Description", before: current.description ?? "", after: changes.description ?? "" });
          next.description = changes.description ?? undefined;
        }
        draft.computers[id] = next;
        return { result: next, message: `${c.cn}: ${out.map((x) => `${x.attribute} = ${x.after || "(cleared)"}`).join("; ") || "no changes"}.`, changes: out, data: { computerId: c.id } };
      },
    );
  }

  // -------------------------------------------------------------- automation
  /** Run fn as another persona (scheduled tasks run as the account that registered them). */
  withPersona<T>(id: PersonaId, fn: () => T): T {
    const saved = this.personaId;
    this.personaId = id;
    try {
      return fn();
    } finally {
      this.personaId = saved;
    }
  }

  private withSource<T>(source: AuditSource, fn: () => T): T {
    const saved = this.sourceOverride;
    this.sourceOverride = source;
    try {
      return fn();
    } finally {
      this.sourceOverride = saved;
    }
  }

  private requireEvent(id: string): HrEvent {
    const e = this.current.automation?.hrEvents.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!e) throw new LabError("NotFound", `No HR event '${id}'.`, id);
    return e;
  }

  /**
   * The JML assistant: run (or preview) an HR event's plan as the acting
   * persona. Each step is a normal audited engine operation, so the persona's
   * rights apply step by step.
   */
  runJml(eventId: string, options: { whatIf: boolean }, ctx: OpContext): JmlRun {
    const event = this.requireEvent(eventId);
    if (event.status === "Completed" && !options.whatIf) throw new LabError("Constraint", `${event.id} is already completed.`, event.id);
    const source: AuditSource = ctx.source === "PowerShell" ? "PowerShell" : "JML assistant";
    const c: OpContext = { source, whatIf: options.whatIf };
    const api: JmlApi = {
      world: () => this.current,
      now: () => this.now(),
      whoami: () => ({ by: this.actor()?.sam ?? "unknown", persona: personaById(this.personaId).label }),
      createUser: (input, whatIf) => {
        const r = this.createUser({ ...input, enabled: true, changePasswordAtLogon: true }, { ...c, whatIf });
        return isWhatIf(r) ? null : r.id;
      },
      updateUser: (id, changes, whatIf) => void this.updateUser(id, changes, { ...c, whatIf }),
      moveUser: (id, containerId, whatIf) => void this.moveObject(id, containerId, { ...c, whatIf }),
      addToGroup: (groupId, userId, whatIf) => void this.addGroupMembers(groupId, [userId], { ...c, whatIf }),
      removeFromGroup: (groupId, userId, whatIf) => void this.removeGroupMembers(groupId, [userId], { ...c, whatIf }),
      setEnabled: (id, enabled, whatIf) => void this.setAccountEnabled(id, enabled, { ...c, whatIf }),
      resetPassword: (id, password, whatIf) => void this.resetPassword(id, password, { mustChange: true }, { ...c, whatIf }),
      setComputerOwner: (computerId, userId, description, whatIf) => void this.updateComputer(computerId, { managedById: userId, description }, { ...c, whatIf }),
      revokeSessions: (cloudUserId, whatIf) => void this.entra.revokeSessions(cloudUserId, { ...c, whatIf }),
      enrolDevice: (computerId, userId, whatIf) => void this.endpoints.enrol(computerId, userId, { ...c, whatIf }),
      retireDevice: (computerId, whatIf) => void this.endpoints.retire(computerId, { ...c, whatIf }),
      newPassword: () => generateTemporaryPassword(),
      errorText: (error) => (error instanceof Error ? error.message : String(error)),
    };
    let result: ReturnType<typeof executeJml> | null = null;
    this.batch(() => {
      result = executeJml(api, event, options.whatIf);
      if (options.whatIf) return;
      const done = result as ReturnType<typeof executeJml>;
      const draft = cloneForWrite(this.current);
      const latest = draft.automation.hrEvents.find((x) => x.id === event.id) as HrEvent;
      const updated: HrEvent = { ...latest, resultUserId: done.resultUserId ?? latest.resultUserId, runs: [done.run, ...latest.runs].slice(0, 5) };
      const checks = checkJml(draft, updated);
      updated.status = done.run.outcome === "Completed" && checks.every((x) => x.passed || x.label.startsWith("Cloud")) ? "Completed" : "Needs attention";
      draft.automation = { ...draft.automation, hrEvents: draft.automation.hrEvents.map((x) => (x.id === event.id ? updated : x)) };
      const failed = done.run.steps.filter((x) => x.status === "Failed").length;
      appendAudit(draft, {
        at: iso(this.now()),
        actor: this.actor()?.sam ?? "unknown",
        persona: personaById(this.personaId).label,
        source,
        operation: "Invoke-LabJml",
        target: event.id,
        outcome: failed ? "Failed" : "Success",
        message: `${event.id} (${event.kind}): ${done.run.steps.filter((x) => x.status === "Done").length} steps done${failed ? `, ${failed} failed` : ""}; ${updated.status === "Completed" ? "completed" : "needs attention"}.`,
        data: { eventId: event.id, kind: event.kind, status: updated.status },
      });
      this.commit(draft);
    });
    return (result as unknown as ReturnType<typeof executeJml>).run;
  }

  /** A new HR event (Lab Control or tests): joiner, mover or leaver. */
  addHrEvent(input: Omit<HrEvent, "id" | "status" | "runs" | "received">): HrEvent {
    let created: HrEvent | null = null;
    this.labAction("New-LabHrEvent", input.kind, (draft, now) => {
      const seq = draft.automation.nextHrSeq;
      created = { ...input, id: `JML-${seq}`, received: iso(now), status: "Pending", runs: [] };
      draft.automation = { ...draft.automation, nextHrSeq: seq + 1, hrEvents: [...draft.automation.hrEvents, created] };
      return `HR event ${created.id} (${input.kind}) received.`;
    });
    return created as unknown as HrEvent;
  }

  setTaskRunner(runner: TaskScriptRunner | null): void {
    this.taskRunner = runner;
  }

  private requireTask(id: string): ScheduledTask {
    const t = this.current.automation?.tasks.find((x) => x.id === id || x.name.toLowerCase() === id.toLowerCase());
    if (!t) throw new LabError("NotFound", `The system cannot find the file specified: no scheduled task '${id}'.`, id);
    return t;
  }

  private validTrigger(trigger: TaskTrigger): void {
    if (!parseAt(trigger.at)) throw new LabError("InvalidArgument", `'${trigger.at}' isn't a time. Use HH:mm, for example 07:00.`);
    if (trigger.kind === "once" && !trigger.date) throw new LabError("InvalidArgument", "A one-time trigger needs a date.");
  }

  /** Register a task that runs a C:\\Lab script as the acting persona. */
  registerTask(input: { name: string; description?: string; script: string; arguments?: string; trigger: TaskTrigger; enabled?: boolean }, ctx: OpContext): ScheduledTask | WhatIf {
    const name = input.name.trim();
    if (!name) throw new LabError("InvalidArgument", "The task needs a name.");
    if (!/\.(ps1|py)$/i.test(input.script)) throw new LabError("InvalidArgument", "Scheduled tasks run .ps1 or .py scripts from C:\\Lab.");
    this.validTrigger(input.trigger);
    return this.mutate(
      { operation: "Register-ScheduledTask", target: name, source: ctx.source, whatIf: ctx.whatIf, scope: "ticket" },
      () => [],
      (draft, now) => {
        if (this.personaId === "employee") throw new LabError("AccessDenied", "Access is denied. Registering a scheduled task on NS-ADM01 needs local administrator rights.");
        if (draft.automation.tasks.some((t) => t.name.toLowerCase() === name.toLowerCase())) throw new LabError("AlreadyExists", `Cannot create a file when that file already exists: a task named '${name}' exists.`, name);
        const enabled = input.enabled !== false;
        const task: ScheduledTask = {
          id: `task-${now.toString(36)}`,
          name,
          description: input.description ?? "",
          script: input.script.replace(/^\.?\\?/, "").replace(/^C:\\Lab\\/i, ""),
          arguments: input.arguments,
          trigger: input.trigger,
          runAs: this.personaId,
          enabled,
          created: iso(now),
          author: this.actor()?.sam ?? "unknown",
          nextRunAt: enabled ? (nextRunAfter(input.trigger, now) === null ? null : iso(nextRunAfter(input.trigger, now) as number)) : null,
          history: [],
        };
        draft.automation = { ...draft.automation, tasks: [...draft.automation.tasks, task] };
        return { result: task, message: `Registered '${name}': runs ${task.script} as ${task.author}${task.nextRunAt ? `, next ${task.nextRunAt}` : ""}.`, data: { taskId: task.id } };
      },
    );
  }

  updateTask(id: string, changes: { enabled?: boolean; trigger?: TaskTrigger; script?: string; description?: string }, ctx: OpContext): ScheduledTask | WhatIf {
    const task = this.requireTask(id);
    if (changes.trigger) this.validTrigger(changes.trigger);
    const operation = changes.enabled === true && Object.keys(changes).length === 1 ? "Enable-ScheduledTask" : changes.enabled === false && Object.keys(changes).length === 1 ? "Disable-ScheduledTask" : "Set-ScheduledTask";
    return this.mutate(
      { operation, target: task.name, source: ctx.source, whatIf: ctx.whatIf, scope: "ticket" },
      () => [],
      (draft, now) => {
        if (this.personaId === "employee") throw new LabError("AccessDenied", "Access is denied. Changing scheduled tasks on NS-ADM01 needs local administrator rights.");
        const current = draft.automation.tasks.find((t) => t.id === task.id) as ScheduledTask;
        const next: ScheduledTask = { ...current, ...changes };
        next.nextRunAt = next.enabled ? (nextRunAfter(next.trigger, now) === null ? null : iso(nextRunAfter(next.trigger, now) as number)) : null;
        draft.automation = { ...draft.automation, tasks: draft.automation.tasks.map((t) => (t.id === task.id ? next : t)) };
        return { result: next, message: `'${task.name}' ${operation === "Enable-ScheduledTask" ? "enabled" : operation === "Disable-ScheduledTask" ? "disabled" : "updated"}.`, data: { taskId: task.id } };
      },
    );
  }

  unregisterTask(id: string, ctx: OpContext): ScheduledTask | WhatIf {
    const task = this.requireTask(id);
    return this.mutate(
      { operation: "Unregister-ScheduledTask", target: task.name, source: ctx.source, whatIf: ctx.whatIf, scope: "ticket" },
      () => [],
      (draft) => {
        if (this.personaId === "employee") throw new LabError("AccessDenied", "Access is denied. Deleting scheduled tasks on NS-ADM01 needs local administrator rights.");
        draft.automation = { ...draft.automation, tasks: draft.automation.tasks.filter((t) => t.id !== task.id) };
        return { result: task, message: `Deleted '${task.name}'.`, data: { taskId: task.id } };
      },
    );
  }

  /** Run a task now (Start-ScheduledTask) or on schedule; records the result in its history. */
  runTask(id: string, trigger: TaskRun["trigger"] = "Manual"): TaskRun {
    const task = this.requireTask(id);
    const now = this.now();
    const started = Date.now();
    let run: TaskRun;
    const account = personaAccount(this.current, task.runAs as PersonaId);
    const signIn = account ? evaluateSignIn(this.current, account.id, now, { requireLogonServer: false }) : null;
    if (!account || signIn?.result !== "Success") {
      run = { at: iso(now), trigger, exitCode: 0x8007052e, durationMs: 0, output: "", errors: [`Logon failure: the task's account (${this.current.domain.netbios}\\${account?.sam ?? task.author}) can't sign in. ${signIn?.reason ?? "The account doesn't exist."}`] };
    } else if (!this.taskRunner) {
      run = { at: iso(now), trigger, exitCode: 1, durationMs: 0, output: "", errors: ["The task couldn't run: the console's script engine isn't loaded."] };
    } else {
      const runner = this.taskRunner;
      const result = this.batch(() => this.withPersona(task.runAs as PersonaId, () => this.withSource("Scheduled task", () => runner(task))));
      run = { at: iso(now), trigger, exitCode: result.exitCode, durationMs: Date.now() - started, output: result.output.length > 2000 ? `${result.output.slice(0, 2000)}…` : result.output, errors: result.errors.slice(0, 10) };
    }
    const draft = cloneForWrite(this.current);
    const latest = draft.automation.tasks.find((t) => t.id === task.id);
    if (latest) {
      const next: ScheduledTask = { ...latest, history: [run, ...latest.history].slice(0, TASK_HISTORY_CAP) };
      if (trigger === "Schedule" || next.nextRunAt === null || Date.parse(next.nextRunAt) <= now) next.nextRunAt = next.enabled ? (nextRunAfter(next.trigger, now) === null ? null : iso(nextRunAfter(next.trigger, now) as number)) : null;
      draft.automation = { ...draft.automation, tasks: draft.automation.tasks.map((t) => (t.id === task.id ? next : t)) };
    }
    appendAudit(draft, {
      at: iso(now),
      actor: account?.sam ?? task.author,
      persona: personaById(task.runAs as PersonaId)?.label ?? task.runAs,
      source: "Scheduled task",
      operation: trigger === "Manual" ? "Start-ScheduledTask" : "Scheduled task run",
      target: task.name,
      outcome: run.exitCode === 0 ? "Success" : "Failed",
      message: `${task.script} finished with exit code ${run.exitCode}${run.errors.length ? `: ${run.errors[0]}` : "."}`,
      data: { taskId: task.id, exitCode: run.exitCode },
    });
    this.commit(draft);
    return run;
  }

  /** Scheduled tasks due on lab time run once each (a missed run catches up once, not once per missed day). */
  runTaskSweep(): number {
    if (this.systemComputerId || !this.current.automation) return 0;
    const now = this.now();
    const due = this.current.automation.tasks.filter((t) => t.enabled && t.nextRunAt && Date.parse(t.nextRunAt) <= now);
    for (const t of due) this.runTask(t.id, "Schedule");
    return due.length;
  }

  // ------------------------------------------------------------- snapshots
  listSnapshots(): { items: Snapshot[]; error?: string } {
    if (!this.storage) return { items: [] };
    const loaded = this.storage.loadSnapshots();
    if (loaded.status === "ok") return { items: loaded.value };
    if (loaded.status === "empty") return { items: [] };
    return { items: [], error: loaded.error };
  }

  saveSnapshot(name: string): Snapshot {
    if (!this.storage) throw new LabError("NotSupported", "Snapshots need browser storage.");
    const clean = name.trim();
    if (!clean) throw new LabError("InvalidArgument", "Name the snapshot.");
    const loaded = this.storage.loadSnapshots();
    if (loaded.status === "invalid" || loaded.status === "unavailable") throw new LabError("Constraint", loaded.error);
    const items = loaded.status === "ok" ? loaded.value : [];
    const world = this.current;
    const bytes = JSON.stringify(world).length;
    const snapshot: Snapshot = {
      id: newGuid(),
      name: clean.slice(0, 80),
      createdAt: new Date(this.clock()).toISOString(),
      labTime: iso(this.now()),
      seed: world.seed,
      counts: {
        users: Object.keys(world.users).length,
        groups: Object.keys(world.groups).length,
        computers: Object.keys(world.computers).length,
        audit: world.audit.length,
      },
      bytes,
      world,
    };
    const result = this.storage.saveSnapshots([...items, snapshot]);
    if (!result.ok) throw new LabError("Constraint", `The snapshot couldn't be saved: ${result.error}`);
    return snapshot;
  }

  restoreSnapshot(id: string): Snapshot {
    const { items, error } = this.listSnapshots();
    if (error) throw new LabError("Constraint", error);
    const snapshot = items.find((s) => s.id === id);
    if (!snapshot) throw new LabError("NotFound", "That snapshot no longer exists.");
    this.replaceWorld(snapshot.world, `Restored snapshot '${snapshot.name}' (saved ${snapshot.createdAt.slice(0, 16).replace("T", " ")}).`);
    return snapshot;
  }

  deleteSnapshot(id: string): void {
    if (!this.storage) return;
    const { items, error } = this.listSnapshots();
    if (error) throw new LabError("Constraint", error);
    const result = this.storage.saveSnapshots(items.filter((s) => s.id !== id));
    if (!result.ok) throw new LabError("Constraint", result.error);
  }

  // --------------------------------------------------------------- helpers
  personaRole(): string {
    return personaById(this.personaId).label;
  }

  defaultUpn(sam: string): string {
    return `${sam}@${UPN_SUFFIX}`;
  }

  domainUsersId(): string | undefined {
    return groupByRid(this.current, RID.domainUsers)?.id;
  }

  findUserBySam(sam: string): UserObject | undefined {
    return userBySam(this.current, sam);
  }

  findGroupBySam(sam: string): GroupObject | undefined {
    return groupBySam(this.current, sam);
  }
}
