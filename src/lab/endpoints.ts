// Simulated Intune-style endpoint management. Every assigned workstation and
// laptop is a managed device that checks in every 8 hours of lab time (or on
// demand). A check-in applies configuration profiles (registry values,
// service start types, printers), installs required apps, evaluates
// compliance and runs assigned scripts. Between check-ins a device keeps the
// state it last received, so a policy change reaches devices only as they
// check in, exactly as in Intune. Nothing here manages a real device.

import { cloudGroupsOf, cloudUserBySource, directoryRolesOf, stableGuid } from "./entra";
import { appendEvent, endpointOf, findService, firewallEnabled, isOnline, nameHash, serviceRunning, servicesOf, testConnection } from "./infra";
import type {
  Assignment,
  CompliancePolicy,
  ComputerObject,
  ConfigProfile,
  DeviceRecord,
  DeviceScript,
  EndpointState,
  HostState,
  ManagedApp,
  PendingDeviceAction,
  ProfileSetting,
  ProfileVersion,
  RegEntry,
  RegType,
  ScriptRunRecord,
  StartType,
  StateChange,
  UserObject,
  World,
} from "./types";
import { iso, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from "./util";

export const CHECKIN_MS = 8 * MS_PER_HOUR;
/** Intune's built-in virtual groups. */
export const ALL_USERS = "all-users";
export const ALL_DEVICES = "all-devices";
export const PRINT_SERVER = "NS-PRT01";
export const PRINT_QUEUES = ["London-Floor1-MFP", "London-Floor2-MFP", "Manchester-MFP", "Edinburgh-MFP"];
export const HR_CLIENT_KEY = "HKLM\\SOFTWARE\\Northstar\\HRClient";

export type CheckInReason = "Scheduled" | "Sync" | "Restart" | "Enrolment";

// --------------------------------------------------------------- devices
/** Windows clients Intune can manage: enabled workstations and laptops. */
export function isEnrollable(c: ComputerObject): boolean {
  return (c.role === "Workstation" || c.role === "Laptop") && c.enabled;
}

export function deviceRecord(world: World, computerId: string): DeviceRecord | undefined {
  return world.endpoints?.devices[computerId];
}

export function managedComputers(world: World): ComputerObject[] {
  const ids = Object.keys(world.endpoints?.devices ?? {});
  return ids
    .map((id) => world.computers[id])
    .filter((c): c is ComputerObject => Boolean(c))
    .sort((a, b) => a.cn.localeCompare(b.cn));
}

/** The Intune managed device id (stable for the computer account). */
export function intuneDeviceId(c: ComputerObject): string {
  return stableGuid(`intune:${c.id}`);
}

export function enrolledAtOf(world: World, c: ComputerObject): number {
  const stored = world.endpoints?.devices[c.id]?.enrolledAt;
  if (stored) return Date.parse(stored);
  return Math.max(Date.parse(c.created) + MS_PER_DAY, Date.parse(world.epoch) - 420 * MS_PER_DAY);
}

export function deviceByRef(world: World, ref: string): ComputerObject | undefined {
  const n = ref.trim().toLowerCase();
  const byId = world.computers[ref] ?? Object.values(world.computers).find((c) => c.cn.toLowerCase() === n || c.dnsHostName.toLowerCase() === n || (world.endpoints?.devices[c.id] && intuneDeviceId(c) === n));
  return byId && world.endpoints?.devices[byId.id] ? byId : undefined;
}

export function primaryUser(world: World, c: ComputerObject): UserObject | undefined {
  const id = world.endpoints?.devices[c.id]?.primaryUserId ?? c.managedById;
  return id ? world.users[id] : undefined;
}

/** The managed device a user signs in from (their primary device). */
export function primaryDeviceOf(world: World, adUserId: string): ComputerObject | undefined {
  return managedComputers(world).find((c) => primaryUser(world, c)?.id === adUserId);
}

// ------------------------------------------------------- hardware facts
const MODELS: { maker: string; model: string; chassis: "Laptop" | "Workstation"; cpu: string }[] = [
  { maker: "Dell Inc.", model: "Latitude 7440", chassis: "Laptop", cpu: "Intel Core i7-1365U" },
  { maker: "Lenovo", model: "ThinkPad T14 Gen 4", chassis: "Laptop", cpu: "Intel Core i5-1345U" },
  { maker: "HP", model: "EliteBook 840 G10", chassis: "Laptop", cpu: "Intel Core i7-1355U" },
  { maker: "Microsoft Corporation", model: "Surface Laptop 5", chassis: "Laptop", cpu: "Intel Core i5-1245U" },
  { maker: "Dell Inc.", model: "OptiPlex 7010", chassis: "Workstation", cpu: "Intel Core i7-13700" },
  { maker: "HP", model: "EliteDesk 800 G9", chassis: "Workstation", cpu: "Intel Core i5-12500" },
  { maker: "Lenovo", model: "ThinkCentre M90q Gen 4", chassis: "Workstation", cpu: "Intel Core i5-13500T" },
];

/** The cumulative update most devices had installed when the lab was built, per Windows 11 release. */
export const BASE_UBR: Record<string, string> = { "26100": "7171", "22631": "6199", "26200": "7171" };

export interface DeviceFacts {
  manufacturer: string;
  model: string;
  serial: string;
  cpu: string;
  ramGb: number;
  diskGb: number;
  baseFreeGb: number;
  baseOsBuild: string;
}

export function deviceFacts(c: ComputerObject): DeviceFacts {
  const h = nameHash(c.cn);
  const pool = MODELS.filter((m) => m.chassis === (c.role === "Workstation" ? "Workstation" : "Laptop"));
  const m = pool[h % pool.length];
  const diskGb = h % 3 === 0 ? 512 : 256;
  const baseFreeGb = Math.round((diskGb * (0.18 + ((h >> 3) % 40) / 100)) * 10) / 10;
  const release = /\((\d+)\)/.exec(c.osVersion ?? "")?.[1] ?? "26100";
  const baseOsBuild = `${release}.${BASE_UBR[release] ?? "1"}`;
  return {
    manufacturer: m.maker,
    model: m.model,
    serial: `${m.maker.slice(0, 2).toUpperCase()}${((h * 2654435761) >>> 0).toString(36).toUpperCase().padStart(7, "0").slice(0, 7)}`,
    cpu: m.cpu,
    ramGb: h % 4 === 0 ? 32 : 16,
    diskGb,
    baseFreeGb,
    baseOsBuild,
  };
}

export function osVersionLabel(build: string): string {
  const major = build.split(".")[0];
  const release = major === "26200" ? "25H2" : major === "26100" ? "24H2" : major === "22631" ? "23H2" : major === "22621" ? "22H2" : "";
  return `Windows 11 Enterprise ${release} (10.0.${build})`;
}

function compareBuild(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

// ------------------------------------------------------------ state
export function stateAt<T>(change: StateChange<T> | undefined, base: T, atMs: number): T {
  if (!change) return base;
  return Date.parse(change.at) <= atMs ? change.value : change.previous;
}

export function change<T>(previous: StateChange<T> | undefined, base: T, value: T, atMs: number): StateChange<T> {
  const current = previous ? previous.value : base;
  return { value, at: iso(atMs), previous: current };
}

/** Delivery Optimization cache size on C: (GB). */
export function cacheGbOf(world: World, c: ComputerObject): number {
  const r = deviceRecord(world, c.id);
  return r?.doCacheGb ?? Math.round(((nameHash(c.cn) >> 4) % 15) + 3) / 10;
}

export interface DeviceState {
  online: boolean;
  lastCheckIn: number;
  bitlocker: "On" | "Suspended" | "Off";
  realtime: boolean;
  signaturesAgeDays: number;
  osBuild: string;
  freeGb: number;
  firewall: boolean;
}

/**
 * Device state at `atMs` (now for display; the check-in time for compliance).
 * Defender keeps its security intelligence current while the device is
 * online; an offline device keeps what it had at its last check-in.
 */
export function deviceState(world: World, computerId: string, atMs: number): DeviceState {
  const c = world.computers[computerId];
  const r = deviceRecord(world, computerId);
  const facts = c ? deviceFacts(c) : { baseFreeGb: 50, baseOsBuild: "22631.4460" };
  const lastCheckIn = r ? Date.parse(r.lastCheckIn) : 0;
  const online = c ? isOnline(world, computerId) : false;
  // Defender updates itself while the device is online; offline, it ages from the last check-in.
  const sigAt = online ? atMs : Math.max(lastCheckIn, r?.signaturesAt ? Date.parse(r.signaturesAt) : 0);
  return {
    online,
    lastCheckIn,
    bitlocker: stateAt(r?.bitlocker, "On", atMs),
    realtime: stateAt(r?.realtime, true, atMs),
    signaturesAgeDays: Math.max(0, Math.floor((atMs - sigAt) / MS_PER_DAY)),
    osBuild: stateAt(r?.osBuild, facts.baseOsBuild, atMs),
    freeGb: stateAt(r?.freeGb, facts.baseFreeGb, atMs),
    firewall: c ? firewallEnabled(world, computerId) : true,
  };
}

// ------------------------------------------------------------ scope
const groupCache = new WeakMap<object, Map<string, string[]>>();

/** Assignment targets that include the device: All devices, plus its primary user, All users and the user's groups. */
export function deviceGroupIds(world: World, c: ComputerObject): string[] {
  let byDevice = groupCache.get(world.entra);
  if (!byDevice) {
    byDevice = new Map();
    groupCache.set(world.entra, byDevice);
  }
  const user = primaryUser(world, c);
  const key = `${c.id}|${user?.id ?? ""}`;
  const hit = byDevice.get(key);
  if (hit) return hit;
  const cloud = user ? cloudUserBySource(world.entra, user.id) : undefined;
  const ids = [ALL_DEVICES, ...(cloud ? [ALL_USERS, cloud.id, ...cloudGroupsOf(world.entra, cloud.id).map((g) => g.id)] : [])];
  byDevice.set(key, ids);
  return ids;
}

/** Was the assignment in force at `atMs` (now, when omitted)? */
export function activeAt(a: Assignment, atMs = Number.POSITIVE_INFINITY): boolean {
  if (a.removedAt && (atMs === Number.POSITIVE_INFINITY || Date.parse(a.removedAt) <= atMs)) return false;
  return atMs === Number.POSITIVE_INFINITY || Date.parse(a.assignedAt) <= atMs;
}

export function activeAssignments(assignments: Assignment[]): Assignment[] {
  return assignments.filter((a) => !a.removedAt);
}

export function inScope(assignments: Assignment[], groups: string[], atMs = Number.POSITIVE_INFINITY): boolean {
  const live = assignments.filter((a) => activeAt(a, atMs) && groups.includes(a.groupId));
  if (live.some((a) => a.intent === "exclude")) return false;
  return live.some((a) => a.intent !== "exclude");
}

export function groupLabel(world: World, id: string): string {
  if (id === ALL_USERS) return "All users";
  if (id === ALL_DEVICES) return "All devices";
  return world.entra.groups[id]?.displayName ?? world.entra.users[id]?.userPrincipalName ?? id;
}

// ---------------------------------------------------------- profiles
export function versionAt(profile: ConfigProfile, atMs: number): ProfileVersion | undefined {
  return profile.history.find((v) => Date.parse(v.modified) <= atMs);
}

export function settingKey(s: ProfileSetting): string {
  if (s.kind === "registry") return `reg:${s.key.toLowerCase()}|${s.name.toLowerCase()}`;
  if (s.kind === "service") return `svc:${s.service.toLowerCase()}`;
  return `prn:${s.printer.toLowerCase()}`;
}

function settingValue(s: ProfileSetting): string {
  return s.kind === "registry" ? `${s.type}:${s.value}` : s.kind === "service" ? s.startType : "present";
}

export interface ProfileStatus {
  profile: ConfigProfile;
  applied?: ProfileVersion;
  latest: ProfileVersion;
  state: "Succeeded" | "Pending" | "Conflict" | "Removal pending";
  conflicts: string[];
}

export interface AppliedSettings {
  settings: { setting: ProfileSetting; profile: ConfigProfile; version: number }[];
  conflicts: Map<string, string[]>;
}

/** Settings in force on a device: the versions it received at its last check-in, minus conflicts. */
export function appliedSettings(world: World, c: ComputerObject): AppliedSettings {
  const r = deviceRecord(world, c.id);
  const groups = deviceGroupIds(world, c);
  const at = r ? Date.parse(r.lastCheckIn) : 0;
  const byKey = new Map<string, { setting: ProfileSetting; profile: ConfigProfile; version: number }[]>();
  for (const p of world.endpoints.profiles) {
    if (!inScope(p.assignments, groups, at)) continue;
    const v = versionAt(p, at);
    if (!v) continue;
    for (const s of v.settings) {
      const k = settingKey(s);
      byKey.set(k, [...(byKey.get(k) ?? []), { setting: s, profile: p, version: v.version }]);
    }
  }
  const settings: AppliedSettings["settings"] = [];
  const conflicts = new Map<string, string[]>();
  for (const [k, list] of byKey) {
    const values = new Set(list.map((x) => settingValue(x.setting)));
    if (values.size > 1) conflicts.set(k, list.map((x) => x.profile.name));
    else settings.push(list[0]);
  }
  return { settings, conflicts };
}

export function profileStatuses(world: World, c: ComputerObject): ProfileStatus[] {
  const r = deviceRecord(world, c.id);
  const groups = deviceGroupIds(world, c);
  const at = r ? Date.parse(r.lastCheckIn) : 0;
  const { conflicts } = appliedSettings(world, c);
  const out: ProfileStatus[] = [];
  for (const p of world.endpoints.profiles) {
    const now = inScope(p.assignments, groups);
    const then = inScope(p.assignments, groups, at);
    if (!now && !then) continue;
    const latest = p.history[0];
    const applied = then ? versionAt(p, at) : undefined;
    const mine = [...conflicts.entries()].filter(([, names]) => names.includes(p.name)).map(([k]) => k);
    const state = !now ? "Removal pending" : mine.length ? "Conflict" : !applied || applied.version < latest.version ? "Pending" : "Succeeded";
    out.push({ profile: p, applied, latest, state, conflicts: mine });
  }
  return out;
}

// ---------------------------------------------------------- registry
export function normKey(path: string): string {
  let p = path.trim().replace(/^["']|["']$/g, "").replace(/\//g, "\\").replace(/\\+$/, "");
  p = p.replace(/^Registry::/i, "").replace(/^HKEY_LOCAL_MACHINE/i, "HKLM").replace(/^HKLM:\\?/i, "HKLM\\").replace(/^HKLM(?=\\|$)/i, "HKLM");
  return p;
}

export interface RegValueView {
  key: string;
  name: string;
  type: RegType;
  value: string | number;
  source: string;
  readOnly: boolean;
}

const START_VALUE: Record<StartType, number> = { Automatic: 2, Manual: 3, Disabled: 4 };
export const READ_ONLY_KEYS = ["hklm\\software\\microsoft\\windows nt\\currentversion", "hklm\\system\\currentcontrolset\\services", "hklm\\system\\currentcontrolset\\control\\computername", "hklm\\software\\microsoft\\windows\\currentversion\\uninstall"];

export function isReadOnlyKey(key: string): boolean {
  const k = normKey(key).toLowerCase();
  return READ_ONLY_KEYS.some((r) => k === r || k.startsWith(`${r}\\`));
}

/** Every registry value the lab models on a device (system, installed apps, profiles, local changes). */
export function registryView(world: World, c: ComputerObject): RegValueView[] {
  const values = new Map<string, RegValueView>();
  const put = (v: RegValueView) => values.set(`${v.key.toLowerCase()}|${v.name.toLowerCase()}`, v);
  const st = deviceState(world, c.id, deviceRecord(world, c.id) ? Date.parse(deviceRecord(world, c.id)?.lastCheckIn ?? "") : 0);
  const [build, ubr] = st.osBuild.split(".");
  const cv = "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
  const sys = (key: string, name: string, type: RegType, value: string | number) => put({ key, name, type, value, source: "Windows", readOnly: true });
  sys(cv, "ProductName", "String", "Windows 10 Enterprise");
  sys(cv, "DisplayVersion", "String", osVersionLabel(st.osBuild).split(" ")[3] ?? "");
  sys(cv, "CurrentBuild", "String", build);
  sys(cv, "UBR", "DWord", Number(ubr));
  sys(cv, "EditionID", "String", "Enterprise");
  sys(cv, "RegisteredOrganization", "String", "Northstar Labs");
  sys("HKLM\\SYSTEM\\CurrentControlSet\\Control\\ComputerName\\ComputerName", "ComputerName", "String", c.cn);
  for (const s of servicesOf(world, c.id)) {
    const key = `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${s.name}`;
    sys(key, "Start", "DWord", START_VALUE[s.startType]);
    sys(key, "DisplayName", "String", s.displayName);
  }
  for (const app of installedApps(world, c)) {
    const key = `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${app.detectionKey}`;
    put({ key, name: "DisplayName", type: "String", value: app.name, source: `App: ${app.name}`, readOnly: true });
    put({ key, name: "DisplayVersion", type: "String", value: app.version, source: `App: ${app.name}`, readOnly: true });
    put({ key, name: "Publisher", type: "String", value: app.publisher, source: `App: ${app.name}`, readOnly: true });
  }
  const applied = appliedSettings(world, c);
  const managed = new Set<string>();
  for (const { setting, profile } of applied.settings) {
    if (setting.kind !== "registry") continue;
    managed.add(`${setting.key.toLowerCase()}|${setting.name.toLowerCase()}`);
    put({ key: setting.key, name: setting.name, type: setting.type, value: setting.value, source: `Profile: ${profile.name}`, readOnly: false });
  }
  const r = deviceRecord(world, c.id);
  const lastCheckIn = r ? Date.parse(r.lastCheckIn) : 0;
  for (const [key, entries] of Object.entries(r?.registry ?? {})) {
    for (const [name, entry] of Object.entries(entries)) {
      const id = `${key.toLowerCase()}|${name.toLowerCase()}`;
      // A profile re-applies its values at every check-in, so a local change only lasts until then.
      if (managed.has(id) && Date.parse(entry.setAt) <= lastCheckIn) continue;
      if (entry.deleted) values.delete(id);
      else put({ key, name, type: entry.type, value: entry.value, source: `Local (${entry.by})`, readOnly: false });
    }
  }
  return [...values.values()].sort((a, b) => a.key.localeCompare(b.key) || a.name.localeCompare(b.name));
}

/** Keys that exist on the device (including ones created empty), for Get-ChildItem and Test-Path. */
export function registryKeys(world: World, c: ComputerObject): string[] {
  const keys = new Map<string, string>();
  const add = (key: string) => {
    const parts = key.split("\\");
    for (let i = 1; i <= parts.length; i += 1) {
      const k = parts.slice(0, i).join("\\");
      if (!keys.has(k.toLowerCase())) keys.set(k.toLowerCase(), k);
    }
  };
  for (const v of registryView(world, c)) add(v.key);
  for (const key of Object.keys(deviceRecord(world, c.id)?.registry ?? {})) add(key);
  for (const k of ["HKLM\\SOFTWARE\\Policies\\Microsoft", "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall"]) add(k);
  return [...keys.values()].sort((a, b) => a.localeCompare(b));
}

export function readValue(world: World, c: ComputerObject, key: string, name: string): RegValueView | undefined {
  const k = normKey(key).toLowerCase();
  return registryView(world, c).find((v) => v.key.toLowerCase() === k && v.name.toLowerCase() === name.toLowerCase());
}

// ----------------------------------------------------------------- apps
export interface AppStatus {
  app: ManagedApp;
  /** "none": installed earlier (by an old assignment or as a dependency) but not assigned now. */
  intent: "required" | "available" | "none";
  state: "Installed" | "Failed" | "Pending" | "Available";
  error?: string;
  detail?: string;
  at?: string;
}

export function appIntent(app: ManagedApp, groups: string[], atMs = Number.POSITIVE_INFINITY): "required" | "available" | null {
  const live = app.assignments.filter((a) => activeAt(a, atMs) && groups.includes(a.groupId));
  if (live.some((a) => a.intent === "exclude")) return null;
  if (live.some((a) => a.intent === "required")) return "required";
  if (live.some((a) => a.intent === "available")) return "available";
  return null;
}

/**
 * Installed by a required assignment at an earlier check-in: the assignment
 * existed before the device's last check-in and wasn't removed before the
 * device enrolled. Intune doesn't uninstall an app when its assignment goes.
 */
function installedByAssignment(app: ManagedApp, groups: string[], rec: DeviceRecord | undefined): boolean {
  if (!rec) return false;
  const last = Date.parse(rec.lastCheckIn);
  const enrolled = rec.enrolledAt ? Date.parse(rec.enrolledAt) : 0;
  return app.assignments.some((a) => a.intent === "required" && groups.includes(a.groupId) && Date.parse(a.assignedAt) <= last && (!a.removedAt || Date.parse(a.removedAt) > enrolled));
}

export function appStatuses(world: World, c: ComputerObject): AppStatus[] {
  const r = deviceRecord(world, c.id);
  const groups = deviceGroupIds(world, c);
  const out: AppStatus[] = [];
  for (const app of world.endpoints.apps) {
    const intent = appIntent(app, groups);
    const rec = r?.apps?.[app.id];
    const implied = installedByAssignment(app, groups, r);
    if (!intent) {
      if (rec?.state === "Installed" || (!rec && implied)) out.push({ app, intent: "none", state: "Installed", at: rec?.at });
      continue;
    }
    if (rec && rec.state !== "Uninstalled") {
      out.push({ app, intent, state: rec.state === "Installed" ? "Installed" : rec.state === "Failed" ? "Failed" : "Pending", error: rec.error, detail: rec.detail, at: rec.at });
      continue;
    }
    if (implied) out.push({ app, intent, state: "Installed" });
    else out.push({ app, intent, state: intent === "available" ? "Available" : "Pending" });
  }
  return out;
}

/** When the device first became required to install the app (active assignments). */
export function requiredSince(app: ManagedApp, groups: string[]): number {
  const times = app.assignments.filter((a) => a.intent === "required" && !a.removedAt && groups.includes(a.groupId)).map((a) => Date.parse(a.assignedAt));
  return times.length ? Math.min(...times) : Number.POSITIVE_INFINITY;
}

export const DEPENDENCY_ERROR = "Dependency not met";
export const DISK_ERROR = "0x80070070";

/** Is an app present on the device (installed by assignment, as a dependency, or from Company Portal)? */
export function appInstalled(world: World, c: ComputerObject, appId: string): boolean {
  const r = deviceRecord(world, c.id);
  const rec = r?.apps?.[appId];
  if (rec) return rec.state === "Installed";
  const app = world.endpoints.apps.find((a) => a.id === appId);
  return Boolean(app && installedByAssignment(app, deviceGroupIds(world, c), r));
}

export function installedApps(world: World, c: ComputerObject): ManagedApp[] {
  return appStatuses(world, c).filter((a) => a.state === "Installed").map((a) => a.app);
}

function diskProblem(app: ManagedApp, freeGb: number): { error: string; detail: string } | null {
  return freeGb < app.sizeGb + 1 ? { error: DISK_ERROR, detail: `There is not enough space on the disk (${freeGb.toFixed(1)} GB free, ${(app.sizeGb + 1).toFixed(1)} GB needed).` } : null;
}

function installProblem(world: World, c: ComputerObject, app: ManagedApp, freeGb: number): { error: string; detail: string } | null {
  if (app.dependsOn && !appInstalled(world, c, app.dependsOn)) {
    const dep = world.endpoints.apps.find((a) => a.id === app.dependsOn);
    const name = dep?.name ?? app.dependsOn;
    if (!dep || !app.autoInstallDependency) {
      return { error: DEPENDENCY_ERROR, detail: `It depends on ${name}, which isn't installed. The dependency isn't assigned to this device and isn't set to install automatically.` };
    }
    const depDisk = diskProblem(dep, freeGb);
    if (depDisk) return { error: depDisk.error, detail: `Its dependency ${name} couldn't install: ${depDisk.detail}` };
  }
  return diskProblem(app, freeGb);
}

/** Failed required installs are offered again about 24 hours later, or sooner when the app is changed in Intune. */
export const APP_RETRY_MS = 24 * MS_PER_HOUR;

function retryDue(world: World, app: ManagedApp, failedAt: number, nowMs: number): boolean {
  if (nowMs - failedAt >= APP_RETRY_MS) return true;
  if (Date.parse(app.modified) > failedAt) return true;
  const dep = app.dependsOn ? world.endpoints.apps.find((a) => a.id === app.dependsOn) : undefined;
  return Boolean(dep && Date.parse(dep.modified) > failedAt);
}

// ------------------------------------------------------------- printers
export function printersOf(world: World, c: ComputerObject): { name: string; source: string }[] {
  const out = new Map<string, { name: string; source: string }>();
  for (const { setting, profile } of appliedSettings(world, c).settings) {
    if (setting.kind === "printer") out.set(setting.printer.toLowerCase(), { name: setting.printer, source: `Profile: ${profile.name}` });
  }
  const r = deviceRecord(world, c.id);
  for (const p of r?.printers?.added ?? []) out.set(p.toLowerCase(), { name: p, source: "Added locally" });
  for (const p of r?.printers?.removed ?? []) out.delete(p.toLowerCase());
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export interface HealthCheck {
  ok: boolean;
  summary: string;
  steps: { label: string; ok: boolean; detail: string }[];
}

/** Can this device print to a queue on the print server? */
export function printCheck(world: World, c: ComputerObject, printer?: string): HealthCheck {
  const steps: HealthCheck["steps"] = [];
  const printers = printersOf(world, c);
  const target = printer ?? printers[0]?.name;
  if (!target) return { ok: false, summary: `${c.cn} has no printers.`, steps: [{ label: "Printer mapped", ok: false, detail: "No printer connection is deployed or added." }] };
  steps.push({ label: "Printer mapped", ok: printers.some((p) => p.name.toLowerCase() === target.toLowerCase()), detail: target });
  const spooler = findService(world, c.id, "Spooler");
  const localOk = spooler?.status === "Running";
  steps.push({ label: "Print Spooler on the device", ok: localOk, detail: spooler ? `${spooler.status}, start type ${spooler.startType}` : "Not present" });
  const m = /^\\\\([^\\]+)\\(.+)$/.exec(target);
  const server = m?.[1] ?? PRINT_SERVER;
  const queue = m?.[2] ?? target;
  const from = endpointOf(world, c.id);
  const conn = from ? testConnection(world, from, server, 445) : null;
  steps.push({ label: `Connection to ${server} (TCP 445)`, ok: Boolean(conn?.tcpSucceeded), detail: conn ? (conn.tcpSucceeded ? `Connected to ${conn.remoteAddress}.` : conn.detail) : "The device has no network address." });
  const ps = conn?.targetId ? serviceRunning(world, conn.targetId, "Spooler") : false;
  steps.push({ label: `Print Spooler on ${server}`, ok: ps, detail: ps ? "Running" : "Not running or unreachable" });
  const exists = PRINT_QUEUES.some((q) => q.toLowerCase() === queue.toLowerCase());
  steps.push({ label: "Queue exists on the server", ok: exists, detail: exists ? queue : `${queue} isn't shared on ${server}.` });
  const ok = steps.every((s) => s.ok);
  const firstFail = steps.find((s) => !s.ok);
  return { ok, summary: ok ? `${c.cn} can print to ${target}.` : `${c.cn} can't print to ${target}: ${firstFail?.label.toLowerCase()} (${firstFail?.detail}).`, steps };
}

/** Can the Northstar HR Client on this device reach its server? */
export function hrClientCheck(world: World, c: ComputerObject): HealthCheck & { url: string | null } {
  const steps: HealthCheck["steps"] = [];
  const app = appStatuses(world, c).find((a) => a.app.id === "app-hrclient");
  steps.push({ label: "Northstar HR Client installed", ok: app?.state === "Installed", detail: app ? `${app.state}${app.error ? ` (${app.error})` : ""}` : "Not assigned to this device" });
  const url = readValue(world, c, HR_CLIENT_KEY, "ServerUrl");
  steps.push({ label: "Server URL configured", ok: Boolean(url), detail: url ? `${String(url.value)} (from ${url.source})` : `No ServerUrl value in ${HR_CLIENT_KEY}.` });
  let host: string | null = null;
  try {
    host = url ? new URL(String(url.value)).hostname : null;
  } catch {
    host = null;
  }
  const from = endpointOf(world, c.id);
  const conn = host && from ? testConnection(world, from, host, 443) : null;
  steps.push({
    label: `Connection to ${host ?? "the server"} (HTTPS)`,
    ok: Boolean(conn?.tcpSucceeded),
    detail: !host ? "No server to connect to." : !conn ? "The device has no network address." : conn.tcpSucceeded ? `Connected to ${conn.remoteAddress}.` : conn.nameError ? `The name ${host} doesn't resolve (${conn.nameError === "nxdomain" ? "no such name" : "DNS timed out"}).` : conn.detail,
  });
  const ok = steps.every((s) => s.ok);
  const firstFail = steps.find((s) => !s.ok);
  return { ok, url: url ? String(url.value) : null, summary: ok ? `The HR Client on ${c.cn} reaches ${String(url?.value)}.` : `The HR Client on ${c.cn} can't work: ${firstFail?.label.toLowerCase()} (${firstFail?.detail})`, steps };
}

// ----------------------------------------------------------- compliance
export interface ComplianceSetting {
  setting: string;
  ok: boolean;
  detail: string;
}

export interface CompliancePolicyResult {
  policy: CompliancePolicy;
  ok: boolean;
  settings: ComplianceSetting[];
}

export function evaluateCompliance(world: World, c: ComputerObject, atMs: number): CompliancePolicyResult[] {
  const groups = deviceGroupIds(world, c);
  const st = deviceState(world, c.id, atMs);
  const out: CompliancePolicyResult[] = [];
  for (const p of world.endpoints.compliancePolicies) {
    if (!inScope(p.assignments, groups)) continue;
    const settings: ComplianceSetting[] = [];
    if (p.requireBitLocker) settings.push({ setting: "Require BitLocker", ok: st.bitlocker === "On", detail: st.bitlocker === "On" ? "BitLocker protection is on." : `BitLocker protection is ${st.bitlocker === "Suspended" ? "suspended" : "off"}.` });
    if (p.requireRealtime) settings.push({ setting: "Microsoft Defender real-time protection", ok: st.realtime, detail: st.realtime ? "On." : "Off." });
    if (p.requireFirewall) settings.push({ setting: "Firewall", ok: st.firewall, detail: st.firewall ? "On." : "Off." });
    if (p.maxSignatureAgeDays !== null) settings.push({ setting: "Defender security intelligence up to date", ok: st.signaturesAgeDays <= p.maxSignatureAgeDays, detail: `${st.signaturesAgeDays} day${st.signaturesAgeDays === 1 ? "" : "s"} old (maximum ${p.maxSignatureAgeDays}).` });
    if (p.minOsBuild) settings.push({ setting: "Minimum OS version", ok: compareBuild(`10.0.${st.osBuild}`, p.minOsBuild) >= 0, detail: `10.0.${st.osBuild} (minimum ${p.minOsBuild}).` });
    out.push({ policy: p, ok: settings.every((s) => s.ok), settings });
  }
  return out;
}

export type ComplianceState = "Compliant" | "NonCompliant" | "InGracePeriod" | "NotEvaluated";

/** The compliance state Intune reports: evaluated at the device's last check-in. */
export function complianceOf(world: World, c: ComputerObject): { state: ComplianceState; reasons: string[]; evaluatedAt: string | null; since?: string } {
  const r = deviceRecord(world, c.id);
  if (!r) return { state: "NotEvaluated", reasons: ["The device isn't enrolled."], evaluatedAt: null };
  if (r.compliance) return { state: r.compliance.state, reasons: r.compliance.reasons, evaluatedAt: r.lastCheckIn, since: r.compliance.at };
  return { state: "Compliant", reasons: [], evaluatedAt: r.lastCheckIn };
}

/** Recompute and store the compliance result on a draft (at a check-in). */
export function storeCompliance(draft: World, c: ComputerObject, nowMs: number, log?: (key: string, params: string[], at: string) => void): void {
  const results = evaluateCompliance(draft, c, nowMs);
  const failing = results.filter((x) => !x.ok);
  const rec = draft.endpoints.devices[c.id];
  const at = iso(nowMs);
  if (!failing.length) {
    if (rec.compliance) {
      draft.endpoints.devices[c.id] = { ...rec, compliance: undefined };
      log?.("mdm.compliance", ["compliant", "All compliance settings are met."], at);
    }
    return;
  }
  const reasons = failing.flatMap((x) => x.settings.filter((s) => !s.ok).map((s) => `${s.setting}: ${s.detail}`));
  const since = rec.compliance ? Date.parse(rec.compliance.at) : nowMs;
  const grace = Math.min(...failing.map((x) => x.policy.graceDays));
  const state = nowMs - since < grace * MS_PER_DAY ? "InGracePeriod" : "NonCompliant";
  if (rec.compliance?.state !== state) log?.("mdm.compliance", [state === "NonCompliant" ? "not compliant" : "in grace period", reasons.join("; ")], at);
  draft.endpoints.devices[c.id] = { ...rec, compliance: { state, at: iso(since), reasons } };
}

// ------------------------------------------------------------- Intune RBAC
export type IntunePermission = "devices.read" | "devices.remote" | "devices.remediate" | "devices.security" | "devices.lifecycle" | "policies.write" | "apps.write" | "scripts.write";

export const INTUNE_PERMISSION_LABEL: Record<IntunePermission, string> = {
  "devices.read": "view managed devices",
  "devices.remote": "run remote tasks (sync, restart, collect diagnostics)",
  "devices.remediate": "run remediations on demand",
  "devices.security": "manage BitLocker and Microsoft Defender on devices",
  "devices.lifecycle": "enrol, retire and reassign devices",
  "policies.write": "change compliance policies and configuration profiles",
  "apps.write": "change app assignments and retry installs",
  "scripts.write": "create and assign scripts and remediations",
};

export const INTUNE_ROLES: { name: string; perms: IntunePermission[]; description: string }[] = [
  { name: "Help Desk Operator", perms: ["devices.read", "devices.remote", "devices.remediate", "devices.lifecycle"], description: "Remote tasks on devices (including retire), on-demand remediations and device enrolment; views policies and apps." },
  { name: "Policy and Profile Manager", perms: ["devices.read", "devices.remote", "policies.write", "scripts.write"], description: "Manages compliance policies, configuration profiles and scripts." },
  { name: "Application Manager", perms: ["devices.read", "devices.remote", "apps.write"], description: "Manages app deployment and assignments." },
  { name: "Endpoint Security Manager", perms: ["devices.read", "devices.remote", "devices.remediate", "devices.security", "policies.write"], description: "Manages security baselines, compliance and device security features." },
  { name: "Read Only Operator", perms: ["devices.read"], description: "Views devices, policies and apps." },
];

/** Entra directory roles with full Intune rights. */
const FULL_ROLES = ["Global Administrator", "Intune Administrator"];
const READ_ROLES = ["Global Reader"];

export function intuneRolesOf(world: World, cloudUserId: string): string[] {
  const t = world.entra;
  const ids = [cloudUserId, ...cloudGroupsOf(t, cloudUserId).map((g) => g.id)];
  const intune = world.endpoints.roleAssignments.filter((a) => ids.includes(a.principalId)).map((a) => a.role);
  const directory = directoryRolesOf(t, cloudUserId).filter((r) => FULL_ROLES.includes(r) || READ_ROLES.includes(r));
  return [...new Set([...directory, ...intune])];
}

export function intuneAuthorize(world: World, cloudUserId: string, perm: IntunePermission): { allowed: boolean; reason: string } {
  const roles = intuneRolesOf(world, cloudUserId);
  if (roles.some((r) => FULL_ROLES.includes(r))) return { allowed: true, reason: "Intune Administrator" };
  if (perm === "devices.read" && roles.some((r) => READ_ROLES.includes(r))) return { allowed: true, reason: "Global Reader" };
  if (INTUNE_ROLES.some((r) => roles.includes(r.name) && r.perms.includes(perm))) return { allowed: true, reason: "Intune role" };
  const holders = INTUNE_ROLES.filter((r) => r.perms.includes(perm)).map((r) => r.name);
  return { allowed: false, reason: `To ${INTUNE_PERMISSION_LABEL[perm]} you need ${[...holders, "Intune Administrator"].join(", ")}.${roles.length ? ` You have: ${roles.join(", ")}.` : " You have no Intune role."}` };
}

// -------------------------------------------------------------- check-in
export interface DeviceScriptRunner {
  (code: string, computerName: string): { exitCode: number; output: string; errors: string[] };
}

export interface CheckInSummary {
  device: string;
  reason: CheckInReason;
  profiles: number;
  appsInstalled: string[];
  appsFailed: string[];
  compliance: ComplianceState;
  scripts: { name: string; status: ScriptRunRecord["status"] }[];
  staged?: string;
}

function hostDraft(draft: World, id: string): HostState {
  const host: HostState = { ...(draft.hosts[id] ?? {}) };
  draft.hosts[id] = host;
  return host;
}

/** Copy the endpoint layer for writing (devices are replaced, never mutated). */
export function cloneEndpoints(e: EndpointState): EndpointState {
  return {
    ...e,
    devices: { ...e.devices },
    compliancePolicies: e.compliancePolicies.slice(),
    profiles: e.profiles.slice(),
    apps: e.apps.slice(),
    scripts: e.scripts.slice(),
    roleAssignments: e.roleAssignments.slice(),
    updates: e.updates.slice(),
    outputs: e.outputs.slice(),
  };
}

function setRecord(draft: World, computerId: string, patch: Partial<DeviceRecord>): DeviceRecord {
  const next = { ...draft.endpoints.devices[computerId], ...patch };
  draft.endpoints.devices[computerId] = next;
  return next;
}

/**
 * One device checks in with Intune: profiles, required apps, Windows updates
 * and compliance. Scripts run separately (against the live lab, see the
 * engine). Mutates the draft; only changes write events.
 */
export function checkInDevice(draft: World, computerId: string, nowMs: number, reason: CheckInReason, opts: { quiet?: boolean } = {}): CheckInSummary {
  const c = draft.computers[computerId];
  const log = (key: string, params: string[], when: string) => {
    if (!opts.quiet) appendEvent(draft, computerId, key, params, when);
  };
  const rec0 = draft.endpoints.devices[computerId];
  const at = iso(nowMs);
  // What was installed before this check-in (installs are judged against the previous check-in).
  const appsBefore = appStatuses(draft, c);
  setRecord(draft, computerId, { lastCheckIn: at });
  const summary: CheckInSummary = { device: c.cn, reason, profiles: 0, appsInstalled: [], appsFailed: [], compliance: "Compliant", scripts: [] };

  // Profiles: services are enforced on the device; registry values and printers are read from the applied versions.
  const applied = appliedSettings(draft, c);
  for (const { setting, profile } of applied.settings) {
    if (setting.kind !== "service") continue;
    const svc = findService(draft, computerId, setting.service);
    if (!svc) continue;
    const key = svc.name.toLowerCase();
    const status = setting.startType === "Disabled" ? "Stopped" : setting.startType === "Automatic" && svc.status !== "Running" ? "Running" : svc.status;
    if (svc.startType !== setting.startType || svc.status !== status) {
      const host = hostDraft(draft, computerId);
      host.services = { ...(host.services ?? {}), [key]: { ...(host.services?.[key] ?? {}), startType: setting.startType, status } };
      if (svc.startType !== setting.startType) log("mdm.policy", [profile.name, `${svc.name} start type`, setting.startType], at);
      if (svc.status !== status) log("svc.state", [svc.displayName, status === "Running" ? "running" : "stopped"], at);
    }
  }
  const before = rec0 ? appliedSettings({ ...draft, endpoints: { ...draft.endpoints, devices: { ...draft.endpoints.devices, [computerId]: rec0 } } }, c).conflicts : new Map<string, string[]>();
  for (const [k, names] of applied.conflicts) if (!before.has(k)) log("mdm.conflict", [k.replace(/^(reg|svc|prn):/, ""), names.join(" and ")], at);
  summary.profiles = applied.settings.length;

  // Required apps, dependencies first. Failures are offered again after 24 hours or when the app changes.
  for (const a of appsBefore) {
    if (a.intent !== "required" || a.state === "Installed") continue;
    const rec = draft.endpoints.devices[computerId];
    const current = rec.apps?.[a.app.id];
    // An administrator's sync or a restart retries failed installs; otherwise the 24-hour re-evaluation does.
    if (current?.state === "Failed" && reason === "Scheduled" && !retryDue(draft, a.app, Date.parse(current.at), nowMs)) continue;
    const problem = installProblem(draft, c, a.app, deviceState(draft, computerId, nowMs).freeGb);
    const apps = { ...(rec.apps ?? {}) };
    if (problem) {
      apps[a.app.id] = { state: "Failed", at, error: problem.error, detail: problem.detail };
      summary.appsFailed.push(a.app.name);
      if (!(current?.state === "Failed" && current.error === problem.error)) log("ime.appfail", [a.app.name, problem.error, problem.detail], at);
    } else {
      // A dependency set to install automatically is installed first, even though it isn't assigned.
      const dep = a.app.dependsOn ? draft.endpoints.apps.find((x) => x.id === a.app.dependsOn) : undefined;
      if (dep && !appInstalled(draft, c, dep.id)) {
        apps[dep.id] = { state: "Installed", at };
        summary.appsInstalled.push(dep.name);
        log("ime.appok", [dep.name, dep.version], at);
      }
      if (current) apps[a.app.id] = { state: "Installed", at };
      else delete apps[a.app.id];
      summary.appsInstalled.push(a.app.name);
      log("ime.appok", [a.app.name, a.app.version], at);
    }
    setRecord(draft, computerId, { apps: Object.keys(apps).length ? apps : undefined });
  }

  // Windows Update: the ring's deferral passed, so the latest cumulative update installs and waits for a restart.
  const update = availableUpdate(draft, c, nowMs);
  const rec1 = draft.endpoints.devices[computerId];
  if (update?.state === "Installing" && rec1.stagedBuild !== update.build) {
    setRecord(draft, computerId, { stagedBuild: update.build, pendingRestart: true });
    summary.staged = update.build;
    log("wu.staged", [update.kb ?? "Cumulative update", `10.0.${update.build}`], at);
  }

  storeCompliance(draft, c, nowMs, log);
  summary.compliance = complianceOf(draft, c).state;
  if (reason !== "Scheduled") log("mdm.sync", [reason === "Sync" ? "sync requested by an administrator" : reason === "Restart" ? "after restart" : "enrolment"], at);
  return summary;
}

/** Defender security intelligence version for a date (simulated numbering). */
export function signatureVersion(atMs: number): string {
  const days = Math.floor(atMs / MS_PER_DAY) - 20000;
  return `1.421.${days * 3 + 12}.0`;
}

/** Run a remote action on a draft device: restart, Defender scan or security intelligence update. */
export function applyDeviceAction(draft: World, computerId: string, action: PendingDeviceAction, nowMs: number): string {
  const c = draft.computers[computerId];
  const at = iso(nowMs);
  const rec = draft.endpoints.devices[computerId];
  if (!c || !rec) return "";
  if (action.action === "restart") {
    const notes = restartOnDraft(draft, computerId, nowMs, `Microsoft Intune (remote restart by ${action.by})`);
    return `${c.cn} restarted.${notes.length ? ` ${notes.join(" ")}` : ""}`;
  }
  if (action.action === "defenderScan") {
    draft.endpoints.devices[computerId] = { ...rec, lastScanAt: at };
    const kind = action.scriptId === "full" ? "Full scan" : "Quick scan";
    appendEvent(draft, computerId, "defender.scan", [kind, action.by], at);
    return `${kind} finished on ${c.cn}: no threats found.`;
  }
  if (action.action === "signatureUpdate") {
    draft.endpoints.devices[computerId] = { ...rec, signaturesAt: at };
    const version = signatureVersion(nowMs);
    appendEvent(draft, computerId, "defender.signature", [version], at);
    return `${c.cn}: security intelligence updated to ${version}.`;
  }
  return "";
}

/** A restart: staged updates apply, BitLocker's reboot count runs down, automatic services start. Mutates the draft. */
export function restartOnDraft(draft: World, computerId: string, nowMs: number, by: string): string[] {
  const c = draft.computers[computerId];
  const at = iso(nowMs);
  const notes: string[] = [];
  const rec = draft.endpoints.devices[computerId];
  appendEvent(draft, computerId, "sys.restart", [by], at);
  appendEvent(draft, computerId, "sys.boot", [], iso(nowMs + 90_000));
  if (rec) {
    const patch: Partial<DeviceRecord> = { pendingRestart: false, lastRestart: at, stagedBuild: undefined };
    if (rec.stagedBuild) {
      const facts = deviceFacts(c);
      patch.osBuild = change(rec.osBuild, facts.baseOsBuild, rec.stagedBuild, nowMs);
      notes.push(`Windows is now 10.0.${rec.stagedBuild}.`);
      appendEvent(draft, computerId, "wu.installed", [`10.0.${rec.stagedBuild}`], iso(nowMs + 60_000));
    }
    const bl = stateAt(rec.bitlocker, "On", nowMs);
    if (bl === "Suspended" && (rec.bitlockerRebootCount ?? 0) > 0) {
      const left = (rec.bitlockerRebootCount ?? 0) - 1;
      patch.bitlockerRebootCount = left;
      if (left === 0) {
        patch.bitlocker = change(rec.bitlocker, "On", "On", nowMs);
        appendEvent(draft, computerId, "bitlocker.resume", ["C:"], iso(nowMs + 90_000));
        notes.push("BitLocker protection resumed (its reboot count reached zero).");
      } else notes.push(`BitLocker stays suspended for ${left} more restart${left === 1 ? "" : "s"}.`);
    } else if (bl === "Suspended") notes.push("BitLocker stays suspended: it was suspended until it's resumed by hand (RebootCount 0).");
    draft.endpoints.devices[computerId] = { ...rec, ...patch };
  }
  // Boot: automatic services start, everything else stays stopped.
  const host = hostDraft(draft, computerId);
  const services = { ...(host.services ?? {}) };
  for (const svc of servicesOf(draft, computerId)) {
    const key = svc.name.toLowerCase();
    const want = svc.startType === "Automatic" ? "Running" : svc.status === "Running" && svc.startType === "Manual" ? "Stopped" : svc.status;
    if (want !== svc.status) services[key] = { ...(services[key] ?? {}), status: want };
  }
  host.services = services;
  return notes;
}

// ------------------------------------------------------------- updates
export type UpdateState = "Up to date" | "Deferred" | "Installing" | "Restart required" | "End of servicing";

export interface UpdateStatus {
  state: UpdateState;
  release: string;
  build: string;
  latest?: string;
  kb?: string;
  installAfter?: string;
  detail: string;
}

export function updateStatus(world: World, c: ComputerObject, nowMs: number): UpdateStatus {
  const st = deviceState(world, c.id, nowMs);
  const rec = deviceRecord(world, c.id);
  const release = osVersionLabel(st.osBuild).split(" ")[3] ?? "";
  const [major] = st.osBuild.split(".");
  if (rec?.pendingRestart && rec.stagedBuild) return { state: "Restart required", release, build: st.osBuild, latest: rec.stagedBuild, detail: `Update to 10.0.${rec.stagedBuild} is installed and waits for a restart.` };
  const u = (world.endpoints?.updates ?? []).find((x) => x.release === major);
  if (!u) return { state: "End of servicing", release, build: st.osBuild, detail: `Windows 11 ${release} no longer gets quality updates. Upgrade it to a supported release (a feature update).` };
  if (compareBuild(st.osBuild, u.build) >= 0) return { state: "Up to date", release, build: st.osBuild, latest: u.build, kb: u.kb, detail: `${u.kb} (10.0.${u.build}) is installed.` };
  const after = Date.parse(u.releasedAt) + world.endpoints.updateRing.qualityDeferralDays * MS_PER_DAY;
  if (after > nowMs) return { state: "Deferred", release, build: st.osBuild, latest: u.build, kb: u.kb, installAfter: iso(after), detail: `${u.kb} (10.0.${u.build}) is deferred by "${world.endpoints.updateRing.name}" until ${new Date(after).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}.` };
  return { state: "Installing", release, build: st.osBuild, latest: u.build, kb: u.kb, detail: `${u.kb} (10.0.${u.build}) installs at the next check-in.` };
}

function availableUpdate(world: World, c: ComputerObject, nowMs: number): (UpdateStatus & { build: string }) | null {
  const s = updateStatus(world, c, nowMs);
  return s.state === "Installing" && s.latest ? { ...s, build: s.latest } : null;
}

// --------------------------------------------------------------- scripts
const SCHEDULE_MS: Record<DeviceScript["schedule"], number> = { once: Number.POSITIVE_INFINITY, daily: MS_PER_DAY, hourly: MS_PER_HOUR };

export function scriptsForDevice(world: World, c: ComputerObject): DeviceScript[] {
  const groups = deviceGroupIds(world, c);
  return world.endpoints.scripts.filter((s) => inScope(s.assignments, groups));
}

const CLEAN: Record<DeviceScript["kind"], ScriptRunRecord["status"]> = { platform: "Success", remediation: "WithoutIssues" };
export const RUN_STATUSES: ScriptRunRecord["status"][] = ["Success", "Failed", "WithoutIssues", "IssueFixed", "IssueRemains", "RemediationFailed", "Error"];
const DEVICE_TOKEN = "{device}";
const OUTPUT_CAP = 400;

function outputText(world: World, index: number | undefined, cn: string): string {
  if (index === undefined || index < 0) return "";
  return (world.endpoints.outputs[index] ?? "").split(DEVICE_TOKEN).join(cn);
}

/** Store script output once in the shared table (-1: no text, -2: table full). */
function intern(draft: World, text: string | undefined, cn: string): number {
  if (!text) return -1;
  const t = text.split(cn).join(DEVICE_TOKEN);
  const i = draft.endpoints.outputs.indexOf(t);
  if (i >= 0) return i;
  if (draft.endpoints.outputs.length >= OUTPUT_CAP) return -2;
  draft.endpoints.outputs.push(t);
  return draft.endpoints.outputs.length - 1;
}

/** The last run of a script on a device: an on-demand record, or a compact scheduled run. */
export function lastScriptRun(world: World, c: ComputerObject, script: DeviceScript): ScriptRunRecord | null {
  const r = deviceRecord(world, c.id);
  const full = r?.scripts?.[script.id];
  const compact = r?.ran?.[script.id];
  const compactAt = compact ? compact[1] * MS_PER_MINUTE : -1;
  if (full && Date.parse(full.at) >= compactAt) return full;
  if (!compact) return null;
  const [version, , code = -1, det, out] = compact;
  const detection = outputText(world, det, c.cn);
  return { at: iso(compactAt), version, status: code >= 0 ? RUN_STATUSES[code] : CLEAN[script.kind], detectionOutput: detection || undefined, output: outputText(world, out, c.cn), trigger: "Schedule" };
}

export function scriptDue(world: World, c: ComputerObject, script: DeviceScript, nowMs: number): boolean {
  const last = lastScriptRun(world, c, script);
  return !last || last.version < script.version || nowMs - Date.parse(last.at) >= SCHEDULE_MS[script.schedule];
}

export function dueScripts(world: World, c: ComputerObject, nowMs: number): DeviceScript[] {
  return scriptsForDevice(world, c).filter((s) => scriptDue(world, c, s, nowMs));
}

export function isCleanRun(script: DeviceScript, status: ScriptRunRecord["status"]): boolean {
  return status === CLEAN[script.kind] || status === "IssueFixed";
}

/** Run a script (or a remediation's detection, fix and detection again) through the runner. Changes happen through the runner. */
export function executeScript(script: DeviceScript, computerName: string, nowMs: number, runner: DeviceScriptRunner, trigger: ScriptRunRecord["trigger"]): ScriptRunRecord {
  const at = iso(nowMs);
  const clip = (s: string) => (s.length > 500 ? `${s.slice(0, 500)}…` : s);
  const text = (r: { output: string; errors: string[] }) => clip([r.output, ...r.errors].filter(Boolean).join("\n"));
  try {
    if (script.kind === "platform") {
      const r = runner(script.script, computerName);
      return { at, version: script.version, status: r.exitCode === 0 && r.errors.length === 0 ? "Success" : "Failed", output: text(r), trigger };
    }
    const d1 = runner(script.detection ?? "exit 0", computerName);
    if (d1.exitCode === 0) return { at, version: script.version, status: "WithoutIssues", detectionOutput: text(d1), output: "", trigger };
    const fix = runner(script.script, computerName);
    const d2 = runner(script.detection ?? "exit 0", computerName);
    const status = d2.exitCode === 0 ? "IssueFixed" : fix.errors.length || fix.exitCode !== 0 ? "RemediationFailed" : "IssueRemains";
    return { at, version: script.version, status, detectionOutput: text(d1), output: text(fix), trigger };
  } catch (error) {
    return { at, version: script.version, status: "Error", output: clip(error instanceof Error ? error.message : String(error)), trigger };
  }
}

/** Keep a script result on a draft: scheduled runs compactly, on-demand runs in full. Logs only changes of outcome. */
export function storeScriptRun(draft: World, computerId: string, script: DeviceScript, record: ScriptRunRecord, opts: { quiet?: boolean } = {}): void {
  const c = draft.computers[computerId];
  const rec = draft.endpoints.devices[computerId];
  if (!rec || !c) return;
  const previous = lastScriptRun(draft, c, script);
  if (record.trigger === "Schedule") {
    const code = record.status === CLEAN[script.kind] ? -1 : RUN_STATUSES.indexOf(record.status);
    const det = intern(draft, record.detectionOutput, c.cn);
    const out = intern(draft, record.output, c.cn);
    if (det !== -2 && out !== -2) {
      const minutes = Math.floor(Date.parse(record.at) / MS_PER_MINUTE);
      const tuple = code < 0 && det < 0 && out < 0 ? [record.version, minutes] : [record.version, minutes, code, det, out];
      const scripts = { ...(rec.scripts ?? {}) };
      delete scripts[script.id];
      draft.endpoints.devices[computerId] = { ...rec, ran: { ...(rec.ran ?? {}), [script.id]: tuple }, scripts: Object.keys(scripts).length ? scripts : undefined };
      if (!opts.quiet && previous?.status !== record.status && !(previous === null && record.status === CLEAN[script.kind])) appendEvent(draft, computerId, "ime.script", [script.name, record.status], record.at);
      return;
    }
  }
  draft.endpoints.devices[computerId] = { ...rec, scripts: { ...(rec.scripts ?? {}), [script.id]: record } };
  appendEvent(draft, computerId, "ime.script", [script.name, record.status], record.at);
}

export function scriptStatusFor(world: World, c: ComputerObject, script: DeviceScript): ScriptRunRecord | null {
  return lastScriptRun(world, c, script);
}

// --------------------------------------------------------------- sweep
/** Devices due for their 8-hourly check-in (online only). */
export function dueDevices(world: World, nowMs: number): string[] {
  const out: string[] = [];
  for (const [id, r] of Object.entries(world.endpoints?.devices ?? {})) {
    if (!world.computers[id] || !isOnline(world, id)) continue;
    if (Date.parse(r.lastCheckIn) + CHECKIN_MS <= nowMs || (r.pending?.length ?? 0) > 0) out.push(id);
  }
  return out;
}

export function nextSweep(world: World, nowMs: number): number {
  let next = nowMs + CHECKIN_MS;
  for (const [id, r] of Object.entries(world.endpoints?.devices ?? {})) {
    if (!world.computers[id] || !isOnline(world, id)) continue;
    next = Math.min(next, Date.parse(r.lastCheckIn) + CHECKIN_MS);
  }
  return Math.max(next, nowMs + MS_PER_MINUTE);
}

export type { RegEntry };
