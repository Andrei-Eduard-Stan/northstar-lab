// Simulated Microsoft Entra ID tenant and Entra Connect Sync. Synced users and
// groups are copies of Active Directory objects as of the last sync run, so a
// change made in the directory reaches the cloud only when a sync cycle runs
// (every 30 minutes of lab time, or on demand from NS-SYNC01). Conditional
// Access, licensing and sign-in are evaluated from this state; nothing here
// talks to a real tenant, and no real MFA prompt or token is ever involved.

import { accountState, dnOf, isWithin, userBySam } from "./directory";
import { appendEvent, cidrContains, endpointOf, isOnline, locateDomainController, serviceRunning } from "./infra";
import { personaById, type PersonaId } from "./permissions";
import type {
  CaPolicy,
  ClientAppType,
  CloudGroup,
  CloudSignInEntry,
  CloudUser,
  EnterpriseApp,
  EntraTenant,
  GroupObject,
  LicenceSku,
  SyncError,
  SyncRun,
  UserObject,
  World,
} from "./types";
import { SIGNIN_CAP } from "./types";
import { iso, MS_PER_DAY, MS_PER_MINUTE } from "./util";

// -------------------------------------------------------------- constants
export const INITIAL_DOMAIN = "northstarlabs.onmicrosoft.com";
export const SYNC_SERVER_NAME = "NS-SYNC01";
export const CONNECTOR_SAM = "MSOL_7f3c2a1e9b40";
export const LICENCE_GROUP = "Licence-M365-E3";
export const SYNC_INTERVAL_MINUTES = 30;
export const DELETED_RETENTION_DAYS = 30;

export const BASELINE_SYNC_SCOPE = {
  include: ["ou-staff", "ou-groups-role", "ou-groups-resource", "ou-groups-distribution", "ou-groups-licensing"],
  exclude: ["ou-staff-contractors"],
};

export const SERVICE_PLAN_NAMES: Record<string, string> = {
  EXCHANGE_S_ENTERPRISE: "Exchange Online (Plan 2)",
  TEAMS1: "Microsoft Teams",
  SHAREPOINTENTERPRISE: "SharePoint (Plan 2)",
  OFFICESUBSCRIPTION: "Microsoft 365 Apps for enterprise",
  INTUNE_A: "Microsoft Intune Plan 1",
  AAD_PREMIUM: "Microsoft Entra ID P1",
  AAD_PREMIUM_P2: "Microsoft Entra ID P2",
};

export const BASELINE_SKUS: LicenceSku[] = [
  {
    skuId: "05e9a617-0261-4cee-bb44-138d3ef5d965",
    skuPartNumber: "SPE_E3",
    name: "Microsoft 365 E3",
    seats: 240,
    servicePlans: ["EXCHANGE_S_ENTERPRISE", "TEAMS1", "SHAREPOINTENTERPRISE", "OFFICESUBSCRIPTION", "INTUNE_A", "AAD_PREMIUM"],
  },
  { skuId: "84a661c4-e949-4bd2-a560-ed7766fcaf2b", skuPartNumber: "AAD_PREMIUM_P2", name: "Microsoft Entra ID P2", seats: 10, servicePlans: ["AAD_PREMIUM", "AAD_PREMIUM_P2"] },
];

export interface SignInLocation {
  id: string;
  name: string;
  ip: string;
  country: string;
  city: string;
}

export const SIGN_IN_LOCATIONS: SignInLocation[] = [
  { id: "london", name: "London office", ip: "198.51.100.5", country: "GB", city: "London" },
  { id: "manchester", name: "Manchester office", ip: "198.51.100.20", country: "GB", city: "Manchester" },
  { id: "edinburgh", name: "Edinburgh office", ip: "198.51.100.40", country: "GB", city: "Edinburgh" },
  { id: "home", name: "Home broadband (UK)", ip: "192.0.2.140", country: "GB", city: "Reading" },
  { id: "france", name: "Hotel Wi-Fi (France)", ip: "192.0.2.201", country: "FR", city: "Paris" },
  { id: "us", name: "Conference Wi-Fi (United States)", ip: "192.0.2.230", country: "US", city: "Seattle" },
];

export const OFFICE_EGRESS: Record<string, string> = { London: "198.51.100.5", Manchester: "198.51.100.20", Edinburgh: "198.51.100.40" };

export const CLIENT_APP_LABEL: Record<ClientAppType, string> = {
  browser: "Browser",
  modern: "Mobile apps and desktop clients",
  eas: "Exchange ActiveSync",
  legacy: "Other clients (IMAP, POP, SMTP AUTH)",
};

export type DeviceState = "hybrid" | "unmanaged";
export const DEVICE_LABEL: Record<DeviceState, string> = { hybrid: "Work device (Intune managed)", unmanaged: "Personal device (unmanaged)" };

// ------------------------------------------------------------ permissions
export type EntraPermission =
  | "users.write"
  | "users.delete"
  | "users.resetPassword"
  | "users.revoke"
  | "auth.manage"
  | "licences.write"
  | "groups.write"
  | "roles.write"
  | "policies.write"
  | "apps.assign"
  | "logs.read";

export const PERMISSION_LABEL: Record<EntraPermission, string> = {
  "users.write": "create and update users",
  "users.delete": "delete and restore users",
  "users.resetPassword": "reset passwords",
  "users.revoke": "revoke sign-in sessions",
  "auth.manage": "manage authentication methods",
  "licences.write": "assign licences",
  "groups.write": "manage group membership",
  "roles.write": "assign directory roles",
  "policies.write": "manage Conditional Access policies",
  "apps.assign": "assign users and groups to enterprise apps",
  "logs.read": "read sign-in logs",
};

export const DIRECTORY_ROLES: { name: string; perms: EntraPermission[] | "*" }[] = [
  { name: "Global Administrator", perms: "*" },
  { name: "Privileged Role Administrator", perms: ["roles.write"] },
  { name: "User Administrator", perms: ["users.write", "users.delete", "users.resetPassword", "users.revoke", "licences.write", "groups.write"] },
  { name: "Helpdesk Administrator", perms: ["users.resetPassword", "users.revoke"] },
  { name: "Authentication Administrator", perms: ["auth.manage", "users.revoke"] },
  { name: "License Administrator", perms: ["licences.write"] },
  { name: "Groups Administrator", perms: ["groups.write"] },
  { name: "Security Administrator", perms: ["policies.write", "logs.read"] },
  { name: "Conditional Access Administrator", perms: ["policies.write"] },
  { name: "Application Administrator", perms: ["apps.assign"] },
  { name: "Hybrid Identity Administrator", perms: [] },
  { name: "Intune Administrator", perms: [] },
  { name: "Global Reader", perms: ["logs.read"] },
  { name: "Reports Reader", perms: ["logs.read"] },
];

const PRIVILEGED_TARGET: EntraPermission[] = ["users.write", "users.delete", "users.resetPassword", "users.revoke", "auth.manage"];

export const PERSONA_CLOUD_ADMINS: { persona: Exclude<PersonaId, "employee">; sam: string; name: string; roles: string[] }[] = [
  { persona: "support", sam: "sd-analyst", name: "Service Desk Analyst", roles: ["Helpdesk Administrator", "License Administrator", "Authentication Administrator", "Reports Reader"] },
  { persona: "sysadmin", sam: "sys-admin", name: "Systems Administrator", roles: ["User Administrator", "Groups Administrator"] },
  { persona: "infra", sam: "infra-admin", name: "Infrastructure Administrator", roles: ["Hybrid Identity Administrator", "Intune Administrator"] },
  { persona: "azure", sam: "az-admin", name: "Azure Administrator", roles: ["Global Reader"] },
  { persona: "security", sam: "sec-admin", name: "Security Administrator", roles: ["Security Administrator", "Conditional Access Administrator"] },
  { persona: "global", sam: "ga-admin", name: "Global Administrator", roles: ["Global Administrator"] },
];

export function cloudAdminUpn(sam: string): string {
  return `${sam}@${INITIAL_DOMAIN}`;
}

// ---------------------------------------------------------------- helpers
/** A stable GUID derived from text (cloud object ids for synced objects). */
export function stableGuid(text: string): string {
  const parts: string[] = [];
  for (let salt = 0; salt < 4; salt += 1) {
    let h = (0x811c9dc5 ^ (salt * 0x9e3779b1)) >>> 0;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    parts.push(h.toString(16).padStart(8, "0"));
  }
  const hex = parts.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** sourceAnchor as Entra Connect computes it: base64 of the objectGUID's .NET byte order. */
export function guidToImmutableId(guid: string): string {
  const hex = guid.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) return "";
  const b = (i: number) => parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const order = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];
  return btoa(String.fromCharCode(...order.map(b)));
}

export function liveUsers(t: EntraTenant): CloudUser[] {
  return Object.values(t.users).filter((u) => !u.deletedAt);
}

export function deletedUsers(t: EntraTenant): CloudUser[] {
  return Object.values(t.users).filter((u) => u.deletedAt);
}

export function cloudUserByUpn(t: EntraTenant, upn: string): CloudUser | undefined {
  const n = upn.trim().toLowerCase();
  return Object.values(t.users).find((u) => !u.deletedAt && u.userPrincipalName.toLowerCase() === n);
}

export function cloudUserBySource(t: EntraTenant, adId: string, includeDeleted = false): CloudUser | undefined {
  return Object.values(t.users).find((u) => u.onPremisesObjectId === adId && (includeDeleted || !u.deletedAt));
}

export function cloudGroupBySource(t: EntraTenant, adId: string): CloudGroup | undefined {
  return Object.values(t.groups).find((g) => g.onPremisesObjectId === adId);
}

export function cloudGroupByName(t: EntraTenant, name: string): CloudGroup | undefined {
  const n = name.trim().toLowerCase();
  return Object.values(t.groups).find((g) => g.displayName.toLowerCase() === n);
}

/** Resolve a user by object id, UPN or (for synced users) sAMAccountName. */
export function findCloudUser(t: EntraTenant, ref: string, includeDeleted = false): CloudUser | undefined {
  const n = ref.trim().toLowerCase();
  const pool = Object.values(t.users).filter((u) => includeDeleted || !u.deletedAt);
  return pool.find((u) => u.id === n) ?? pool.find((u) => u.userPrincipalName.toLowerCase() === n) ?? pool.find((u) => u.onPremisesSamAccountName?.toLowerCase() === n);
}

export function findCloudGroup(t: EntraTenant, ref: string): CloudGroup | undefined {
  const n = ref.trim().toLowerCase();
  return t.groups[n] ?? Object.values(t.groups).find((g) => g.id === n || g.displayName.toLowerCase() === n);
}

/** The cloud account the acting persona uses in the admin centers and in Graph/Az sessions. */
export function cloudActor(world: World, personaId: PersonaId): CloudUser | undefined {
  const t = world.entra;
  if (!t) return undefined;
  if (personaId === "employee") {
    const ad = userBySam(world, personaById("employee").sam);
    return ad ? cloudUserBySource(t, ad.id) : undefined;
  }
  const def = PERSONA_CLOUD_ADMINS.find((d) => d.persona === personaId);
  return def ? cloudUserByUpn(t, cloudAdminUpn(def.sam)) : undefined;
}

/** Groups an object belongs to, directly or through nesting (live members only). */
export function cloudGroupsOf(t: EntraTenant, objectId: string): CloudGroup[] {
  const out = new Map<string, CloudGroup>();
  const queue = [objectId];
  while (queue.length) {
    const id = queue.shift() as string;
    for (const g of Object.values(t.groups)) {
      if (!out.has(g.id) && g.memberIds.includes(id)) {
        out.set(g.id, g);
        queue.push(g.id);
      }
    }
  }
  return [...out.values()];
}

/** A user's UPN or a group's display name, for messages. */
export function principalName(t: EntraTenant, id: string): string {
  const u = t.users[id] as CloudUser | undefined;
  if (u) return u.userPrincipalName;
  const g = t.groups[id] as CloudGroup | undefined;
  return g ? g.displayName : id;
}

export function directGroupsOf(t: EntraTenant, objectId: string): CloudGroup[] {
  return Object.values(t.groups).filter((g) => g.memberIds.includes(objectId));
}

export function groupMembers(t: EntraTenant, group: CloudGroup): (CloudUser | CloudGroup)[] {
  const out: (CloudUser | CloudGroup)[] = [];
  for (const id of group.memberIds) {
    const u = t.users[id] as CloudUser | undefined;
    if (u) {
      if (!u.deletedAt) out.push(u);
      continue;
    }
    const g = t.groups[id] as CloudGroup | undefined;
    if (g) out.push(g);
  }
  return out;
}

export function directoryRolesOf(t: EntraTenant, principalId: string): string[] {
  return [...new Set(t.roleAssignments.filter((a) => a.principalId === principalId).map((a) => a.role))].sort();
}

export function entraAuthorize(t: EntraTenant, actorId: string, perm: EntraPermission, targetUserId?: string): { allowed: boolean; reason: string } {
  const roles = directoryRolesOf(t, actorId);
  const holders = DIRECTORY_ROLES.filter((r) => r.perms === "*" || r.perms.includes(perm)).map((r) => r.name);
  const isGa = roles.includes("Global Administrator");
  if (targetUserId && targetUserId !== actorId && PRIVILEGED_TARGET.includes(perm) && directoryRolesOf(t, targetUserId).length > 0 && !isGa) {
    return { allowed: false, reason: "The target holds an administrator role, so only a Global Administrator can do this." };
  }
  if (roles.some((r) => holders.includes(r))) return { allowed: true, reason: "Granted by directory role." };
  return { allowed: false, reason: `To ${PERMISSION_LABEL[perm]} you need one of these roles: ${holders.join(", ")}.` };
}

// ---------------------------------------------------------------- licences
export interface LicenceAssignment {
  sku: LicenceSku;
  direct: boolean;
  groupIds: string[];
  active: boolean;
  error?: "CountViolation";
}

interface SkuUsage {
  active: Set<string>;
  demand: Map<string, { direct: boolean; groupIds: string[] }>;
}

const usageCache = new WeakMap<EntraTenant, Map<string, SkuUsage>>();

/**
 * Forget a tenant's cached seat allocation. Operations change a draft tenant in
 * place after reading it, so the engine calls this whenever it commits.
 */
export function invalidateLicenceUsage(t: EntraTenant | undefined): void {
  if (t) usageCache.delete(t);
}

export function licenceUsage(t: EntraTenant): Map<string, SkuUsage> {
  const cached = usageCache.get(t);
  if (cached) return cached;
  const result = new Map<string, SkuUsage>();
  const byCreated = (a: CloudUser, b: CloudUser) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id);
  for (const sku of t.skus) {
    const demand = new Map<string, { direct: boolean; groupIds: string[] }>();
    const direct = liveUsers(t).filter((u) => u.licences.includes(sku.skuPartNumber)).sort(byCreated);
    for (const u of direct) demand.set(u.id, { direct: true, groupIds: [] });
    const viaGroup: CloudUser[] = [];
    for (const g of Object.values(t.groups).filter((x) => x.licences.includes(sku.skuPartNumber))) {
      for (const id of g.memberIds) {
        const u = t.users[id];
        if (!u || u.deletedAt) continue;
        const entry = demand.get(u.id);
        if (entry) {
          if (!entry.groupIds.includes(g.id)) entry.groupIds.push(g.id);
        } else {
          demand.set(u.id, { direct: false, groupIds: [g.id] });
          viaGroup.push(u);
        }
      }
    }
    const ordered = [...direct, ...viaGroup.sort(byCreated)];
    result.set(sku.skuPartNumber, { active: new Set(ordered.slice(0, sku.seats).map((u) => u.id)), demand });
  }
  usageCache.set(t, result);
  return result;
}

export function licencesOf(t: EntraTenant, userId: string): LicenceAssignment[] {
  const usage = licenceUsage(t);
  const out: LicenceAssignment[] = [];
  for (const sku of t.skus) {
    const u = usage.get(sku.skuPartNumber);
    const d = u?.demand.get(userId);
    if (!u || !d) continue;
    const active = u.active.has(userId);
    out.push({ sku, direct: d.direct, groupIds: d.groupIds, active, error: active ? undefined : "CountViolation" });
  }
  return out;
}

export function servicePlansOf(t: EntraTenant, userId: string): Set<string> {
  return new Set(licencesOf(t, userId).filter((l) => l.active).flatMap((l) => l.sku.servicePlans));
}

export function skuCounts(t: EntraTenant, sku: LicenceSku): { assigned: number; errors: number; available: number } {
  const u = licenceUsage(t).get(sku.skuPartNumber);
  const assigned = u?.active.size ?? 0;
  const errors = (u?.demand.size ?? 0) - assigned;
  return { assigned, errors, available: Math.max(0, sku.seats - assigned) };
}

// ------------------------------------------------- Conditional Access / sign-in
export interface SignInRequest {
  upn: string;
  app: string;
  location: string;
  clientApp: ClientAppType;
  device: DeviceState;
}

export type PolicyOutcome = "notApplied" | "notEnabled" | "success" | "failure" | "reportOnlySuccess" | "reportOnlyFailure" | "reportOnlyInterrupted";

export interface PolicyResult {
  id: string;
  name: string;
  state: CaPolicy["state"];
  outcome: PolicyOutcome;
  detail: string;
}

export interface CloudSignInEvaluation {
  request: SignInRequest;
  user?: CloudUser;
  app?: EnterpriseApp;
  location: SignInLocation;
  signIn: "Success" | "Failure" | "Interrupted";
  access: boolean;
  errorCode: number | null;
  reason: string;
  mfaRequired: boolean;
  steps: { label: string; passed: boolean; detail: string }[];
  policies: PolicyResult[];
}

export const OUTCOME_LABEL: Record<PolicyOutcome, string> = {
  notApplied: "Not applied",
  notEnabled: "Off",
  success: "Success",
  failure: "Failure",
  reportOnlySuccess: "Report-only: success",
  reportOnlyFailure: "Report-only: failure",
  reportOnlyInterrupted: "Report-only: user action required",
};

function locationMatches(t: EntraTenant, locationIds: string[], loc: SignInLocation): boolean {
  return locationIds.some((id) => {
    const named = t.namedLocations.find((n) => n.id === id);
    if (!named) return false;
    if (named.kind === "ip") return (named.ranges ?? []).some((r) => cidrContains(r, loc.ip));
    return (named.countries ?? []).includes(loc.country);
  });
}

function policyApplies(t: EntraTenant, p: CaPolicy, user: CloudUser, appKey: string, req: SignInRequest, loc: SignInLocation): { applies: boolean; why: string } {
  if (p.includeUsers === "admins" && directoryRolesOf(t, user.id).length === 0) return { applies: false, why: "The user holds no administrator role." };
  const groups = cloudGroupsOf(t, user.id).map((g) => g.id);
  if (p.includeGroupIds?.length && !p.includeGroupIds.some((id) => groups.includes(id))) return { applies: false, why: `The user isn't in ${p.includeGroupIds.map((id) => t.groups[id]?.displayName ?? id).join(" or ")}.` };
  const excluded = p.excludeGroupIds.find((id) => groups.includes(id));
  if (excluded) return { applies: false, why: `Excluded: member of ${t.groups[excluded]?.displayName ?? "an excluded group"}.` };
  if (p.includeApps !== "all" && !p.includeApps.includes(appKey)) return { applies: false, why: "The policy doesn't target this application." };
  if (p.clientApps !== "any" && !p.clientApps.includes(req.clientApp)) return { applies: false, why: `The policy doesn't target ${CLIENT_APP_LABEL[req.clientApp].toLowerCase()}.` };
  if (p.locations) {
    const included = p.locations.include === "any" || locationMatches(t, p.locations.include, loc);
    if (!included || locationMatches(t, p.locations.exclude, loc)) return { applies: false, why: `The location (${loc.name}) is excluded.` };
  }
  return { applies: true, why: "All conditions match." };
}

/** The compliance of the device a user signs in from (their assigned, Intune-managed computer). */
export function signInDeviceCompliance(world: World, user: CloudUser, device: DeviceState): { compliant: boolean; detail: string } {
  if (device === "unmanaged") return { compliant: false, detail: "A personal device isn't managed by Intune, so it can't be marked compliant." };
  const adId = user.onPremisesObjectId;
  const c = adId ? Object.values(world.computers).find((x) => x.managedById === adId && world.endpoints?.devices[x.id]) : undefined;
  if (!c) return { compliant: false, detail: "The user has no Intune-managed device." };
  const rec = world.endpoints.devices[c.id];
  const state = rec.compliance?.state ?? "Compliant";
  if (state === "NonCompliant") return { compliant: false, detail: `${c.cn} is marked not compliant by Intune (${rec.compliance?.reasons.join("; ")}).` };
  return { compliant: true, detail: `${c.cn} is ${state === "InGracePeriod" ? "in its compliance grace period" : "compliant"} (as of its last check-in).` };
}

export function signInLocation(id: string): SignInLocation {
  return SIGN_IN_LOCATIONS.find((l) => l.id === id) ?? SIGN_IN_LOCATIONS[0];
}

export function evaluateCloudSignIn(world: World, req: SignInRequest): CloudSignInEvaluation {
  const t = world.entra;
  const loc = signInLocation(req.location);
  const app = t.apps.find((a) => a.key === req.app);
  const steps: CloudSignInEvaluation["steps"] = [];
  const base = { request: req, app, location: loc, policies: [] as PolicyResult[], mfaRequired: false };
  const user = cloudUserByUpn(t, req.upn);
  if (!user) {
    const ad = Object.values(world.users).find((u) => u.upn.toLowerCase() === req.upn.trim().toLowerCase());
    steps.push({ label: "Account found in the tenant", passed: false, detail: ad ? "An Active Directory account has this UPN, but it isn't in Entra ID yet. Check the sync scope, sync errors and the last sync time." : "No account has this user name." });
    return { ...base, signIn: "Failure", access: false, errorCode: 50034, reason: `AADSTS50034: The user account {EmailHidden} does not exist in the ${t.initialDomain} directory. To sign into this application, the account must be added to the directory.`, steps };
  }
  steps.push({ label: "Account found in the tenant", passed: true, detail: `${user.userPrincipalName} (${user.source === "synced" ? "synced from Active Directory" : "cloud-only"})` });
  if (!user.accountEnabled) {
    steps.push({ label: "Sign-in allowed", passed: false, detail: user.source === "synced" ? "Blocked: the account is disabled in Active Directory (as of the last sync)." : "Blocked: sign-in is turned off for this account." });
    return { ...base, user, signIn: "Failure", access: false, errorCode: 50057, reason: "AADSTS50057: The user account is disabled.", steps };
  }
  steps.push({ label: "Sign-in allowed", passed: true, detail: "The account is enabled." });
  if (app?.assignmentRequired) {
    const ids = [user.id, ...cloudGroupsOf(t, user.id).map((g) => g.id)];
    const assigned = app.assignedPrincipalIds.some((id) => ids.includes(id));
    steps.push({ label: "Assigned to the application", passed: assigned, detail: assigned ? `${app.name} requires assignment, and the user is assigned.` : `${app.name} requires assignment, and the user isn't assigned (directly or through a group).` });
    if (!assigned) {
      return { ...base, user, signIn: "Failure", access: false, errorCode: 50105, reason: `AADSTS50105: Your administrator has configured the application ${app.name} ('${app.appId}') to block users unless they are specifically granted ('assigned') access to the application.`, steps };
    }
  }

  const enforced = { block: [] as CaPolicy[], mfa: [] as CaPolicy[], device: [] as CaPolicy[], compliant: [] as CaPolicy[] };
  const compliance = signInDeviceCompliance(world, user, req.device);
  const evaluated: { p: CaPolicy; applies: boolean; why: string }[] = [];
  for (const p of t.policies) {
    if (p.state === "disabled") {
      evaluated.push({ p, applies: false, why: "The policy is off." });
      continue;
    }
    const r = policyApplies(t, p, user, req.app, req, loc);
    evaluated.push({ p, ...r });
    if (r.applies && p.state === "enabled") enforced[p.grant].push(p);
  }
  const hasMfa = user.authMethods.length > 0;
  const legacy = req.clientApp === "legacy" || req.clientApp === "eas";
  const blocked = enforced.block.length > 0;
  const deviceFail = !blocked && ((enforced.device.length > 0 && req.device !== "hybrid") || (enforced.compliant.length > 0 && !compliance.compliant));
  const mfaRequired = !blocked && !deviceFail && enforced.mfa.length > 0;
  const mfaFail = mfaRequired && (!hasMfa || legacy);
  const grantOutcome = (p: CaPolicy): "success" | "failure" | "interrupted" => {
    if (p.grant === "block") return "failure";
    if (p.grant === "device") return req.device === "hybrid" ? "success" : "failure";
    if (p.grant === "compliant") return compliance.compliant ? "success" : "failure";
    if (legacy) return "failure";
    return hasMfa ? "success" : "interrupted";
  };
  const policies: PolicyResult[] = evaluated.map(({ p, applies, why }) => {
    if (p.state === "disabled") return { id: p.id, name: p.name, state: p.state, outcome: "notEnabled", detail: why };
    if (!applies) return { id: p.id, name: p.name, state: p.state, outcome: "notApplied", detail: why };
    const g = grantOutcome(p);
    const control = p.grant === "block" ? "Block access" : p.grant === "device" ? "Require a compliant or hybrid joined device" : p.grant === "compliant" ? "Require device to be marked as compliant" : "Require multifactor authentication";
    if (p.state === "enabledForReportingButNotEnforced") {
      return { id: p.id, name: p.name, state: p.state, outcome: g === "success" ? "reportOnlySuccess" : g === "failure" ? "reportOnlyFailure" : "reportOnlyInterrupted", detail: `${control} (report-only, not enforced).` };
    }
    if (blocked && p.grant !== "block") return { id: p.id, name: p.name, state: p.state, outcome: "notApplied", detail: "Another policy blocked the sign-in first." };
    return { id: p.id, name: p.name, state: p.state, outcome: g === "interrupted" ? "failure" : g, detail: control };
  });
  steps.push({
    label: "Conditional Access",
    passed: !blocked && !deviceFail && !mfaFail,
    detail: blocked
      ? `Blocked by ${enforced.block.map((p) => p.name).join(", ")}.`
      : deviceFail
        ? enforced.compliant.length && !compliance.compliant
          ? `${enforced.compliant.map((p) => p.name).join(", ")} requires a compliant device. ${compliance.detail}`
          : `${enforced.device.map((p) => p.name).join(", ")} requires a managed device.`
        : mfaRequired
          ? `${enforced.mfa.map((p) => p.name).join(", ")} requires MFA. ${legacy ? "Legacy clients can't perform MFA." : hasMfa ? "The user has a method registered and completes MFA (simulated)." : "The user has no MFA method registered."}`
          : evaluated.some((e) => e.applies && e.p.state === "enabled")
            ? "Every applied policy is satisfied."
            : "No enforced policy applies.",
  });
  const withPolicies = { ...base, user, policies, mfaRequired };
  if (blocked) return { ...withPolicies, signIn: "Failure", access: false, errorCode: 53003, reason: "AADSTS53003: Access has been blocked by Conditional Access policies. The access policy does not allow token issuance.", steps };
  if (deviceFail) {
    const compliantOnly = enforced.compliant.length > 0 && !compliance.compliant;
    return {
      ...withPolicies,
      signIn: "Failure",
      access: false,
      errorCode: 53000,
      reason: compliantOnly
        ? `AADSTS53000: Device is not in required device state: compliant. Conditional Access policy requires a compliant device, and the device is not compliant. ${compliance.detail}`
        : "AADSTS53000: Device is not in required device state: compliant or domain joined. Conditional Access policy requires a compliant or hybrid joined device, and the device isn't.",
      steps,
    };
  }
  if (mfaFail) {
    if (legacy) return { ...withPolicies, signIn: "Failure", access: false, errorCode: 50076, reason: "AADSTS50076: Due to a configuration change made by your administrator, or because you moved to a new location, you must use multi-factor authentication to access this resource. (Legacy clients can't complete MFA.)", steps };
    return { ...withPolicies, signIn: "Interrupted", access: false, errorCode: 50079, reason: "AADSTS50079: Due to a configuration change made by your administrator, or because you moved to a new location, you must enroll in multi-factor authentication to access this resource.", steps };
  }
  if (app?.servicePlan) {
    const plans = servicePlansOf(t, user.id);
    const ok = plans.has(app.servicePlan);
    const planName = SERVICE_PLAN_NAMES[app.servicePlan] ?? app.servicePlan;
    steps.push({ label: "Licensed for the service", passed: ok, detail: ok ? `Has ${planName}.` : `No active licence includes ${planName}.` });
    if (!ok) return { ...withPolicies, signIn: "Success", access: false, errorCode: null, reason: `Signed in, but ${app.name} isn't available: no active licence includes ${planName}.`, steps };
  }
  return { ...withPolicies, signIn: "Success", access: true, errorCode: null, reason: mfaRequired ? "Signed in after multifactor authentication." : "Signed in.", steps };
}

export function signInEntry(e: CloudSignInEvaluation, at: string, seq: number): CloudSignInEntry {
  const applied = e.policies.filter((p) => p.outcome === "success" || p.outcome === "failure");
  return {
    seq,
    at,
    userPrincipalName: e.request.upn,
    userId: e.user?.id,
    app: e.app?.name ?? e.request.app,
    ip: e.location.ip,
    location: e.location.city,
    country: e.location.country,
    clientApp: e.request.clientApp,
    status: e.signIn,
    errorCode: e.errorCode,
    failureReason: e.signIn === "Success" ? "" : e.reason,
    caStatus: applied.some((p) => p.outcome === "failure") ? "failure" : applied.length ? "success" : "notApplied",
    policies: e.policies.map((p) => ({ name: p.name, result: OUTCOME_LABEL[p.outcome] })),
  };
}

export function appendSignIn(draft: World, entry: Omit<CloudSignInEntry, "seq">): void {
  const t = draft.entra;
  t.signInSeq += 1;
  t.signIns = [...t.signIns, { ...entry, seq: t.signInSeq }];
  if (t.signIns.length > SIGNIN_CAP) t.signIns = t.signIns.slice(t.signIns.length - SIGNIN_CAP);
}

// -------------------------------------------------------------- the sync
export function inSyncScope(world: World, containerId: string): boolean {
  const scope = world.entra.sync.scope;
  return scope.include.some((id) => isWithin(world, containerId, id)) && !scope.exclude.some((id) => isWithin(world, containerId, id));
}

export interface PendingChange {
  kind: "add" | "update" | "delete" | "restore";
  objectType: "user" | "group";
  name: string;
  adObjectId: string;
  attributes: { name: string; before: string; after: string }[];
}

export interface SyncPlan {
  tenant: EntraTenant;
  changes: PendingChange[];
  errors: SyncError[];
  adds: number;
  updates: number;
  deletes: number;
  stopped?: { status: string; message: string };
}

const SYNC_ATTRS: (keyof CloudUser)[] = [
  "userPrincipalName",
  "displayName",
  "givenName",
  "surname",
  "mail",
  "department",
  "jobTitle",
  "officeLocation",
  "city",
  "companyName",
  "employeeId",
  "accountEnabled",
  "onPremisesSamAccountName",
  "onPremisesDistinguishedName",
  "onPremisesUserPrincipalName",
];

const text = (v: unknown) => (v === undefined || v === null || v === "" ? "" : String(v));

export function cloneTenant(t: EntraTenant): EntraTenant {
  return {
    ...t,
    users: { ...t.users },
    groups: { ...t.groups },
    roleAssignments: t.roleAssignments.slice(),
    policies: t.policies.slice(),
    apps: t.apps.slice(),
    signIns: t.signIns.slice(),
    sync: { ...t.sync, scope: { include: t.sync.scope.include.slice(), exclude: t.sync.scope.exclude.slice() }, runs: t.sync.runs.slice(), errors: t.sync.errors.slice() },
  };
}

function wantedUpn(t: EntraTenant, ad: UserObject): string {
  const raw = ad.upn || `${ad.sam}@${t.initialDomain}`;
  const [prefix, suffix = ""] = raw.split("@");
  return t.verifiedDomains.some((d) => d.toLowerCase() === suffix.toLowerCase()) ? raw : `${prefix}@${t.initialDomain}`;
}

/** The temporary UPN Entra Connect gives an object whose UPN is already taken (duplicate attribute resiliency). */
export function placeholderUpn(t: EntraTenant, upn: string, adId: string): string {
  let h = 0;
  for (const ch of adId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `${upn.split("@")[0]}+${String(1000 + (h % 9000))}@${t.initialDomain}`;
}

function projectUser(world: World, ad: UserObject): Partial<CloudUser> {
  return {
    displayName: ad.displayName || ad.cn,
    givenName: ad.givenName,
    surname: ad.surname,
    mail: ad.mail ?? null,
    department: ad.department,
    jobTitle: ad.title,
    officeLocation: ad.office,
    city: ad.city,
    companyName: ad.company,
    employeeId: ad.employeeId,
    accountEnabled: ad.enabled,
    onPremisesSamAccountName: ad.sam,
    onPremisesDistinguishedName: dnOf(world, ad.id),
    onPremisesUserPrincipalName: ad.upn || undefined,
  };
}

/** What the next sync run would change (on a copy of the tenant). */
export function planSync(world: World, nowMs: number): SyncPlan {
  const t = cloneTenant(world.entra);
  const now = iso(nowMs);
  const changes: PendingChange[] = [];
  const errors: SyncError[] = [];
  const previousErrors = world.entra.sync.errors;
  const err = (e: Omit<SyncError, "firstSeen">) => {
    const prior = previousErrors.find((p) => p.adObjectId === e.adObjectId && p.attribute === e.attribute);
    errors.push({ ...e, firstSeen: prior?.firstSeen ?? now });
  };
  const users = Object.values(world.users)
    .filter((u) => u.accountType !== "builtin" && inSyncScope(world, u.parentId))
    .sort((a, b) => a.created.localeCompare(b.created) || a.sam.localeCompare(b.sam));
  const groups = Object.values(world.groups)
    .filter((g) => !g.builtin && inSyncScope(world, g.parentId))
    .sort((a, b) => a.created.localeCompare(b.created) || a.sam.localeCompare(b.sam));
  const wantedUsers = new Set(users.map((u) => u.id));
  const wantedGroups = new Set(groups.map((g) => g.id));

  const userDeletes = Object.values(t.users).filter((u) => u.source === "synced" && !u.deletedAt && u.onPremisesObjectId && !wantedUsers.has(u.onPremisesObjectId));
  const groupDeletes = Object.values(t.groups).filter((g) => g.source === "synced" && g.onPremisesObjectId && !wantedGroups.has(g.onPremisesObjectId));
  const threshold = world.entra.sync.deletionThreshold;
  if (threshold > 0 && userDeletes.length + groupDeletes.length > threshold) {
    return {
      tenant: world.entra,
      changes: [],
      errors: previousErrors,
      adds: 0,
      updates: 0,
      deletes: 0,
      stopped: {
        status: "stopped-deletion-threshold-exceeded",
        message: `The run would delete ${userDeletes.length + groupDeletes.length} objects, more than the configured deletion threshold of ${threshold}. Nothing was exported. If the deletions are intended, disable the threshold, run a sync and enable it again.`,
      },
    };
  }

  const upnOwner = new Map<string, string>();
  const mailOwner = new Map<string, string>();
  for (const u of liveUsers(t)) {
    upnOwner.set(u.userPrincipalName.toLowerCase(), u.id);
    if (u.mail) mailOwner.set(u.mail.toLowerCase(), u.id);
  }
  for (const g of Object.values(t.groups)) if (g.mail) mailOwner.set(g.mail.toLowerCase(), g.id);

  let adds = 0;
  let updates = 0;
  let deletes = 0;
  for (const u of userDeletes) {
    t.users[u.id] = { ...u, deletedAt: now };
    upnOwner.delete(u.userPrincipalName.toLowerCase());
    if (u.mail) mailOwner.delete(u.mail.toLowerCase());
    changes.push({ kind: "delete", objectType: "user", name: u.userPrincipalName, adObjectId: u.onPremisesObjectId ?? "", attributes: [] });
    deletes += 1;
  }
  for (const g of groupDeletes) {
    delete t.groups[g.id];
    for (const other of Object.values(t.groups)) if (other.memberIds.includes(g.id)) t.groups[other.id] = { ...other, memberIds: other.memberIds.filter((m) => m !== g.id) };
    changes.push({ kind: "delete", objectType: "group", name: g.displayName, adObjectId: g.onPremisesObjectId ?? "", attributes: [] });
    deletes += 1;
  }

  for (const ad of users) {
    const existing = cloudUserBySource(t, ad.id, true);
    const attrs = projectUser(world, ad);
    let upn = wantedUpn(t, ad);
    const owner = upnOwner.get(upn.toLowerCase());
    if (owner && owner !== existing?.id) {
      const holder = t.users[owner];
      const placeholder = placeholderUpn(t, upn, ad.id);
      err({
        adObjectId: ad.id,
        cloudObjectId: existing?.id,
        objectName: ad.displayName || ad.cn,
        type: "AttributeValueMustBeUnique",
        attribute: "UserPrincipalName",
        value: upn,
        conflictingObjectId: owner,
        message: `Unable to update this object because the following attributes associated with this object have values that may already be associated with another object in your local directory services: [UserPrincipalName ${upn};]. Correct or remove the duplicate values in your local directory. The UPN conflicts with ${holder?.displayName ?? "another object"} (${holder?.source === "cloud" ? "cloud-only" : "synced"}), so it was given the temporary UPN ${placeholder}.`,
      });
      upn = placeholder;
    }
    attrs.userPrincipalName = upn;
    if (attrs.mail) {
      const mo = mailOwner.get(attrs.mail.toLowerCase());
      if (mo && mo !== existing?.id) {
        err({
          adObjectId: ad.id,
          cloudObjectId: existing?.id,
          objectName: ad.displayName || ad.cn,
          type: "AttributeValueMustBeUnique",
          attribute: "ProxyAddresses",
          value: `SMTP:${attrs.mail}`,
          conflictingObjectId: mo,
          message: `Unable to update this object because the following attributes associated with this object have values that may already be associated with another object in your local directory services: [ProxyAddresses SMTP:${attrs.mail};]. The address was quarantined on the cloud object.`,
        });
        attrs.mail = null;
      }
    }
    if (!existing) {
      const id = stableGuid(`user:${ad.id}`);
      t.users[id] = {
        id,
        userPrincipalName: upn,
        displayName: attrs.displayName ?? ad.cn,
        ...attrs,
        usageLocation: "GB",
        userType: "Member",
        source: "synced",
        onPremisesObjectId: ad.id,
        onPremisesImmutableId: guidToImmutableId(ad.id),
        onPremisesLastSyncDateTime: now,
        licences: [],
        authMethods: [],
        created: now,
        accountEnabled: ad.enabled,
      } as CloudUser;
      changes.push({ kind: "add", objectType: "user", name: upn, adObjectId: ad.id, attributes: [] });
      adds += 1;
    } else {
      const diff = SYNC_ATTRS.filter((k) => text(existing[k]) !== text(attrs[k])).map((k) => ({ name: k, before: text(existing[k]), after: text(attrs[k]) }));
      const restoring = Boolean(existing.deletedAt);
      if (diff.length || restoring) {
        if (existing.userPrincipalName.toLowerCase() !== upn.toLowerCase()) upnOwner.delete(existing.userPrincipalName.toLowerCase());
        if (existing.mail && existing.mail.toLowerCase() !== (attrs.mail ?? "").toLowerCase()) mailOwner.delete(existing.mail.toLowerCase());
        t.users[existing.id] = { ...existing, ...attrs, deletedAt: null, onPremisesLastSyncDateTime: now } as CloudUser;
        changes.push({ kind: restoring ? "restore" : "update", objectType: "user", name: upn, adObjectId: ad.id, attributes: diff });
        if (restoring) adds += 1;
        else updates += 1;
      }
    }
    const id = cloudUserBySource(t, ad.id)?.id;
    if (id) {
      upnOwner.set(upn.toLowerCase(), id);
      const mail = t.users[id].mail;
      if (mail) mailOwner.set(mail.toLowerCase(), id);
    }
  }

  const groupAttrs = (g: GroupObject) => ({
    displayName: g.cn,
    description: g.description,
    mail: g.mail ?? null,
    securityEnabled: g.category === "Security",
    mailEnabled: g.category === "Distribution" || Boolean(g.mail),
    onPremisesSamAccountName: g.sam,
  });
  for (const ad of groups) {
    const existing = cloudGroupBySource(t, ad.id);
    const attrs = groupAttrs(ad);
    if (!existing) {
      const id = stableGuid(`group:${ad.id}`);
      t.groups[id] = { id, ...attrs, source: "synced", onPremisesObjectId: ad.id, onPremisesLastSyncDateTime: now, memberIds: [], licences: [], created: now };
      changes.push({ kind: "add", objectType: "group", name: ad.cn, adObjectId: ad.id, attributes: [] });
      adds += 1;
    } else {
      const keys = Object.keys(attrs) as (keyof typeof attrs)[];
      const diff = keys.filter((k) => text(existing[k]) !== text(attrs[k])).map((k) => ({ name: k, before: text(existing[k]), after: text(attrs[k]) }));
      if (diff.length) {
        t.groups[existing.id] = { ...existing, ...attrs, onPremisesLastSyncDateTime: now };
        changes.push({ kind: "update", objectType: "group", name: ad.cn, adObjectId: ad.id, attributes: diff });
        updates += 1;
      }
    }
  }
  for (const ad of groups) {
    const cg = cloudGroupBySource(t, ad.id);
    if (!cg) continue;
    const members = ad.memberIds
      .map((id) => (world.users[id] ? cloudUserBySource(t, id)?.id : world.groups[id] ? cloudGroupBySource(t, id)?.id : undefined))
      .filter((id): id is string => Boolean(id));
    const current = cg.memberIds.filter((id) => t.groups[id]?.source === "synced" || t.users[id]?.source === "synced");
    const added = members.filter((id) => !current.includes(id));
    const removed = current.filter((id) => !members.includes(id));
    if (added.length || removed.length) {
      const keep = cg.memberIds.filter((id) => !removed.includes(id));
      t.groups[cg.id] = { ...cg, memberIds: [...keep, ...added], onPremisesLastSyncDateTime: now };
      const name = (id: string) => t.users[id]?.userPrincipalName ?? t.groups[id]?.displayName ?? id;
      const existingChange = changes.find((c) => c.objectType === "group" && c.adObjectId === ad.id && c.kind !== "delete");
      const attr = { name: "members", before: removed.map(name).join(", "), after: added.map(name).join(", ") };
      if (existingChange) existingChange.attributes.push(attr);
      else {
        changes.push({ kind: "update", objectType: "group", name: ad.cn, adObjectId: ad.id, attributes: [attr] });
        updates += 1;
      }
    }
  }
  for (const u of deletedUsers(t)) {
    if (u.deletedAt && nowMs - Date.parse(u.deletedAt) > DELETED_RETENTION_DAYS * MS_PER_DAY) delete t.users[u.id];
  }
  t.sync = { ...t.sync, errors };
  return { tenant: t, changes, errors, adds, updates, deletes };
}

/** Why the sync server can't run a cycle at all (it isn't there, is off, or ADSync isn't running). */
export function syncServerProblem(world: World): string | null {
  const server = world.computers[world.entra.sync.serverId];
  if (!server) return `The sync server ${SYNC_SERVER_NAME} no longer exists.`;
  if (!isOnline(world, server.id)) return `${server.cn} isn't responding on the network.`;
  if (!serviceRunning(world, server.id, "ADSync")) return `The Microsoft Azure AD Sync service (ADSync) isn't running on ${server.cn}.`;
  return null;
}

/** Why a cycle would stop before exporting (connector account, domain controller), or null. */
export function syncRunProblem(world: World, nowMs: number): { status: string; message: string } | null {
  const server = world.computers[world.entra.sync.serverId];
  const connector = userBySam(world, world.entra.sync.connectorSam);
  if (!connector) return { status: "no-start-credentials", message: `The AD DS connector account ${world.domain.netbios}\\${world.entra.sync.connectorSam} doesn't exist.` };
  const state = accountState(world, connector, nowMs);
  const problem = !connector.enabled ? "is disabled" : state.lockedOut ? "is locked out" : state.accountExpired ? "has expired" : state.passwordExpired ? "has an expired password" : null;
  if (problem) return { status: "no-start-credentials", message: `The AD DS connector account ${world.domain.netbios}\\${connector.sam} ${problem}, so the import from northstar.test couldn't start.` };
  const source = server ? endpointOf(world, server.id) : null;
  const dc = source ? locateDomainController(world, source, "ldap") : null;
  if (!dc?.dc) return { status: "stopped-server-down", message: `No domain controller answered LDAP from ${SYNC_SERVER_NAME}. ${dc?.reason ?? ""}`.trim() };
  return null;
}

/** Run a sync cycle on a draft world (the caller owns draft.entra and draft.events). */
export function applySyncRun(draft: World, nowMs: number, kind: SyncRun["kind"], trigger: SyncRun["trigger"]): SyncRun {
  const now = iso(nowMs);
  const sync = draft.entra.sync;
  const problem = syncRunProblem(draft, nowMs);
  const plan = problem ? null : planSync(draft, nowMs);
  const stopped = problem ?? plan?.stopped ?? null;
  const run: SyncRun = {
    id: sync.runSeq + 1,
    kind,
    trigger,
    start: now,
    status: stopped ? stopped.status : plan && plan.errors.length ? "completed-export-errors" : "success",
    adds: plan && !stopped ? plan.adds : 0,
    updates: plan && !stopped ? plan.updates : 0,
    deletes: plan && !stopped ? plan.deletes : 0,
    errors: plan && !stopped ? plan.errors.length : sync.errors.length,
    message: stopped ? stopped.message : `${kind} sync: ${plan?.adds ?? 0} added, ${plan?.updates ?? 0} updated, ${plan?.deletes ?? 0} deleted${plan?.errors.length ? `, ${plan.errors.length} with errors` : ""}.`,
  };
  if (plan && !stopped) draft.entra = plan.tenant;
  else draft.entra = cloneTenant(draft.entra);
  const s = draft.entra.sync;
  draft.entra.sync = {
    ...s,
    runSeq: run.id,
    lastRunAt: now,
    lastSuccessAt: stopped ? s.lastSuccessAt : now,
    nextRunAt: trigger === "Scheduler" || trigger === "Baseline" ? iso(nowMs + s.intervalMinutes * MS_PER_MINUTE) : s.nextRunAt,
    runs: [run, ...s.runs].slice(0, 20),
  };
  if (stopped) appendEvent(draft, s.serverId, "adsync.runfail", [kind === "Initial" ? "Full Import" : "Delta Import", run.status, stopped.message], now);
  else if (trigger === "Manual") appendEvent(draft, s.serverId, "adsync.run", [kind, run.message], now);
  return run;
}

/** Sync health summary for diagnostics and the Identity page. */
export function syncHealth(world: World, nowMs: number): { status: "Healthy" | "Warning" | "Error"; detail: string } {
  const sync = world.entra.sync;
  const server = syncServerProblem(world);
  const last = sync.runs[0];
  const ageMin = sync.lastSuccessAt ? Math.round((nowMs - Date.parse(sync.lastSuccessAt)) / MS_PER_MINUTE) : null;
  if (server) return { status: "Error", detail: `${server} No sync cycles are running.` };
  if (last && (last.status.startsWith("stopped") || last.status === "no-start-credentials")) return { status: "Error", detail: `The last run stopped: ${last.message}` };
  if (!sync.schedulerEnabled) return { status: "Warning", detail: "The sync scheduler is disabled, so changes only reach Entra ID when someone runs a cycle." };
  if (ageMin !== null && ageMin > 3 * sync.intervalMinutes) return { status: "Warning", detail: `The last successful sync was ${ageMin} minutes ago.` };
  if (sync.errors.length) return { status: "Warning", detail: `${sync.errors.length} object${sync.errors.length === 1 ? " has" : "s have"} sync errors.` };
  return { status: "Healthy", detail: ageMin === null ? "Waiting for the first sync." : `Last sync ${ageMin} minute${ageMin === 1 ? "" : "s"} ago.` };
}
