// A Microsoft Graph-style REST API over the simulated tenant: the same URLs,
// query options ($filter, $select, $top, $orderby, $count, paging with
// @odata.nextLink), JSON shapes and error bodies as graph.microsoft.com, for
// Python's northstar.connect_graph() and PowerShell's Invoke-MgGraphRequest.
// Reads check delegated scopes and the caller's roles; writes go through the
// same audited engine operations as the admin centers.

import type { LabEngine } from "./engine";
import { appStatuses, complianceOf, deviceByRef, deviceFacts, deviceRecord, deviceState, enrolledAtOf, intuneDeviceId, managedComputers, primaryUser } from "./endpoints";
import { cloudActor, cloudUserBySource, directoryRolesOf, entraAuthorize, findCloudGroup, findCloudUser, groupMembers, licencesOf, liveUsers, skuCounts, stableGuid } from "./entra";
import { LabError } from "./lab-error";
import { ODataError, parseODataFilter, pathGetter } from "./odata-filter";
import type { AuditSource, CloudGroup, CloudUser, ComputerObject, World } from "./types";

export interface GraphConnection {
  persona: string;
  account: string;
  scopes: string[];
}

export interface GraphHttpRequest {
  method: string;
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface GraphHttpResponse {
  status: number;
  reason: string;
  headers: Record<string, string>;
  /** Parsed JSON (or a plain string/number for $count); null for 204. */
  body: unknown;
}

export const GRAPH_BASE = "https://graph.microsoft.com";

/** Delegated scopes a lab Graph session can request. */
export const GRAPH_SCOPES = [
  "User.Read",
  "User.Read.All",
  "User.ReadWrite.All",
  "Group.Read.All",
  "Group.ReadWrite.All",
  "GroupMember.Read.All",
  "GroupMember.ReadWrite.All",
  "Directory.Read.All",
  "Directory.ReadWrite.All",
  "AuditLog.Read.All",
  "Organization.Read.All",
  "LicenseAssignment.ReadWrite.All",
  "DeviceManagementManagedDevices.Read.All",
  "DeviceManagementManagedDevices.ReadWrite.All",
  "DeviceManagementManagedDevices.PrivilegedOperations.All",
];

const READ_USERS = ["User.Read.All", "User.ReadWrite.All", "Directory.Read.All", "Directory.ReadWrite.All"];
const WRITE_USERS = ["User.ReadWrite.All", "Directory.ReadWrite.All"];
const READ_GROUPS = ["Group.Read.All", "Group.ReadWrite.All", "GroupMember.Read.All", "GroupMember.ReadWrite.All", "Directory.Read.All", "Directory.ReadWrite.All"];
const WRITE_MEMBERS = ["GroupMember.ReadWrite.All", "Group.ReadWrite.All", "Directory.ReadWrite.All"];
const READ_ORG = ["Organization.Read.All", "Directory.Read.All", "Directory.ReadWrite.All", "User.Read", "User.Read.All"];
const READ_AUDIT = ["AuditLog.Read.All"];
const WRITE_LICENCES = ["LicenseAssignment.ReadWrite.All", "User.ReadWrite.All", "Directory.ReadWrite.All"];
const READ_DEVICES = ["DeviceManagementManagedDevices.Read.All", "DeviceManagementManagedDevices.ReadWrite.All"];
const PRIVILEGED_DEVICES = ["DeviceManagementManagedDevices.PrivilegedOperations.All"];

const USER_DEFAULT = ["businessPhones", "displayName", "givenName", "jobTitle", "mail", "mobilePhone", "officeLocation", "preferredLanguage", "surname", "userPrincipalName", "id"];
const PAGE_SIZE = 100;
const MAX_TOP = 999;
const REASONS: Record<number, string> = { 200: "OK", 201: "Created", 204: "No Content", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 429: "Too Many Requests", 503: "Service Unavailable" };
const CLIENT_APP: Record<string, string> = { browser: "Browser", modern: "Mobile Apps and Desktop clients", eas: "Exchange ActiveSync", legacy: "Other clients" };
const COMPLIANCE: Record<string, string> = { Compliant: "compliant", NonCompliant: "noncompliant", InGracePeriod: "inGracePeriod", NotEvaluated: "unknown" };

class GraphFailure extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
  }
}

const iso = (v: string | number | null | undefined): string | null => (v === null || v === undefined ? null : new Date(v).toISOString().replace(/\.\d{3}Z$/, "Z"));

// ------------------------------------------------------------------ shapes
function userJson(world: World, u: CloudUser): Record<string, unknown> {
  const t = world.entra;
  return {
    id: u.id,
    businessPhones: [],
    displayName: u.displayName,
    givenName: u.givenName ?? null,
    jobTitle: u.jobTitle ?? null,
    mail: u.mail ?? null,
    mobilePhone: null,
    officeLocation: u.officeLocation ?? null,
    preferredLanguage: "en-GB",
    surname: u.surname ?? null,
    userPrincipalName: u.userPrincipalName,
    accountEnabled: u.accountEnabled,
    department: u.department ?? null,
    city: u.city ?? null,
    companyName: u.companyName ?? null,
    employeeId: u.employeeId ?? null,
    usageLocation: u.usageLocation ?? null,
    userType: u.userType,
    createdDateTime: iso(u.created),
    onPremisesSyncEnabled: u.source === "synced" ? true : null,
    onPremisesImmutableId: u.onPremisesImmutableId ?? null,
    onPremisesSamAccountName: u.onPremisesSamAccountName ?? null,
    onPremisesDistinguishedName: u.onPremisesDistinguishedName ?? null,
    onPremisesUserPrincipalName: u.onPremisesUserPrincipalName ?? null,
    onPremisesLastSyncDateTime: iso(u.onPremisesLastSyncDateTime),
    signInSessionsValidFromDateTime: iso(u.sessionsRevokedAt ?? u.created),
    lastPasswordChangeDateTime: iso(u.passwordChangedAt ?? u.created),
    assignedLicenses: licencesOf(t, u.id).map((l) => ({ disabledPlans: [], skuId: l.sku.skuId })),
  };
}

function signInActivity(world: World, u: CloudUser): Record<string, unknown> {
  const upn = u.userPrincipalName.toLowerCase();
  const cloud = world.entra.signIns.filter((s) => s.userPrincipalName.toLowerCase() === upn && s.status === "Success").map((s) => Date.parse(s.at));
  const ad = u.onPremisesObjectId ? world.users[u.onPremisesObjectId]?.lastLogon : undefined;
  const last = Math.max(0, ...cloud, ad ? Date.parse(ad) : 0);
  return { lastSignInDateTime: last ? iso(last) : null, lastNonInteractiveSignInDateTime: last ? iso(last) : null };
}

function groupJson(g: CloudGroup): Record<string, unknown> {
  return {
    id: g.id,
    displayName: g.displayName,
    description: g.description ?? null,
    groupTypes: [],
    mail: g.mail ?? null,
    mailEnabled: g.mailEnabled,
    mailNickname: g.displayName.replace(/[^A-Za-z0-9]/g, ""),
    securityEnabled: g.securityEnabled,
    onPremisesSyncEnabled: g.source === "synced" ? true : null,
    onPremisesSamAccountName: g.onPremisesSamAccountName ?? null,
    onPremisesLastSyncDateTime: iso(g.onPremisesLastSyncDateTime),
  };
}

function deviceJson(world: World, c: ComputerObject, now: number): Record<string, unknown> {
  const rec = deviceRecord(world, c.id);
  const st = deviceState(world, c.id, now);
  const facts = deviceFacts(c);
  const user = primaryUser(world, c);
  const cloud = user ? cloudUserBySource(world.entra, user.id) : undefined;
  const comp = complianceOf(world, c);
  return {
    id: intuneDeviceId(c),
    deviceName: c.cn,
    userPrincipalName: cloud?.userPrincipalName ?? "",
    userDisplayName: user?.displayName ?? "",
    userId: cloud?.id ?? null,
    operatingSystem: "Windows",
    osVersion: `10.0.${st.osBuild}`,
    complianceState: COMPLIANCE[comp.state] ?? "unknown",
    lastSyncDateTime: iso(rec?.lastCheckIn ?? 0),
    enrolledDateTime: iso(enrolledAtOf(world, c)),
    managementAgent: "mdm",
    managedDeviceOwnerType: "company",
    joinType: "hybridAzureADJoined",
    azureADDeviceId: stableGuid(`entra-device:${c.id}`),
    manufacturer: facts.manufacturer,
    model: facts.model,
    serialNumber: facts.serial,
    isEncrypted: st.bitlocker !== "Off",
    freeStorageSpaceInBytes: Math.round(st.freeGb * 1024 ** 3),
    totalStorageSpaceInBytes: Math.round((facts.diskGb - 1.4) * 1024 ** 3),
    physicalMemoryInBytes: facts.ramGb * 1024 ** 3,
    failedAppInstalls: appStatuses(world, c).filter((a) => a.state === "Failed").length,
  };
}

function signInJson(world: World, s: World["entra"]["signIns"][number]): Record<string, unknown> {
  return {
    id: stableGuid(`signin:${s.seq}`),
    createdDateTime: iso(s.at),
    userDisplayName: s.userId ? (world.entra.users[s.userId]?.displayName ?? null) : null,
    userPrincipalName: s.userPrincipalName,
    userId: s.userId ?? null,
    appDisplayName: world.entra.apps.find((a) => a.key === s.app)?.name ?? s.app,
    ipAddress: s.ip,
    clientAppUsed: CLIENT_APP[s.clientApp] ?? s.clientApp,
    conditionalAccessStatus: s.caStatus,
    status: { errorCode: s.errorCode ?? 0, failureReason: s.failureReason || "Other.", additionalDetails: null },
    location: { city: s.location, state: null, countryOrRegion: s.country },
    appliedConditionalAccessPolicies: s.policies.map((p) => ({ displayName: p.name, result: p.result })),
  };
}

// --------------------------------------------------------------- the API
export class GraphApi {
  private requestSeq = 0;
  constructor(
    private readonly engine: LabEngine,
    private readonly source: AuditSource,
  ) {}

  /** Sign in as the acting persona (Conditional Access applies) and get a session with the requested delegated scopes. */
  connect(scopes: string[], operation: string): GraphConnection {
    const bad = scopes.find((s) => !GRAPH_SCOPES.some((g) => g.toLowerCase() === s.toLowerCase()));
    if (bad) throw new GraphFailure(400, "AADSTS70011", `AADSTS70011: The provided value for the input parameter 'scope' is not valid. The scope ${bad} is not valid.`, `Scopes look like User.Read.All. The lab supports: ${GRAPH_SCOPES.join(", ")}.`);
    const e = this.engine.entra.signInAsActor("graph", { source: this.source, operation });
    if (!e.access) throw new GraphFailure(401, `AADSTS${e.errorCode ?? 50126}`, e.reason);
    return { persona: this.engine.personaId, account: e.upn, scopes: scopes.length ? scopes.map((s) => GRAPH_SCOPES.find((g) => g.toLowerCase() === s.toLowerCase()) as string) : ["User.Read"] };
  }

  request(conn: GraphConnection, req: GraphHttpRequest): GraphHttpResponse {
    try {
      return this.route(conn, req);
    } catch (error) {
      if (error instanceof GraphFailure) return this.errorResponse(error.status, error.code, error.message, error.hint);
      if (error instanceof ODataError) return this.errorResponse(400, "BadRequest", error.message);
      if (error instanceof LabError) {
        const map: Record<string, [number, string]> = { NotFound: [404, "Request_ResourceNotFound"], AccessDenied: [403, "Authorization_RequestDenied"], InvalidArgument: [400, "Request_BadRequest"], AlreadyExists: [400, "Request_BadRequest"], Constraint: [400, "Request_BadRequest"], PasswordPolicy: [400, "Request_BadRequest"], NotSupported: [400, "Request_BadRequest"], Unavailable: [503, "serviceNotAvailable"] };
        const [status, code] = map[error.code] ?? [400, "BadRequest"];
        const svc = error.serviceCode;
        const finalStatus = svc === "Authorization_RequestDenied" ? 403 : svc === "Request_ResourceNotFound" ? 404 : status;
        return this.errorResponse(finalStatus, svc ?? code, error.message, error.detail);
      }
      throw error;
    }
  }

  private errorResponse(status: number, code: string, message: string, hint?: string): GraphHttpResponse {
    this.requestSeq += 1;
    const id = stableGuid(`graph-request:${this.engine.now()}:${this.requestSeq}`);
    const body: Record<string, unknown> = { error: { code, message, innerError: { date: iso(this.engine.now()), "request-id": id, "client-request-id": id } } };
    if (hint) (body.error as Record<string, unknown>).labHint = hint;
    return { status, reason: REASONS[status] ?? "Error", headers: { "content-type": "application/json", "request-id": id }, body };
  }

  private ok(body: unknown, status = 200): GraphHttpResponse {
    return { status, reason: REASONS[status], headers: status === 204 ? {} : { "content-type": "application/json;odata.metadata=minimal" }, body: status === 204 ? null : body };
  }

  private need(conn: GraphConnection, anyOf: string[]) {
    if (!anyOf.some((need) => conn.scopes.some((have) => have.toLowerCase() === need.toLowerCase()))) {
      throw new GraphFailure(403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation.", `The session's delegated scopes are ${conn.scopes.join(", ")}. Connect again with one of: ${anyOf.join(", ")}.`);
    }
  }

  private world(): World {
    return this.engine.world;
  }

  private actor(conn: GraphConnection): CloudUser {
    const a = cloudActor(this.world(), this.engine.personaId);
    if (!a || conn.persona !== this.engine.personaId) throw new GraphFailure(401, "InvalidAuthenticationToken", "Access token validation failure. Invalid audience.", "The persona changed since this session connected: connect again.");
    if (!a.accountEnabled) throw new GraphFailure(401, "InvalidAuthenticationToken", "Continuous access evaluation resulted in challenge: the user account is disabled.");
    return a;
  }

  private route(conn: GraphConnection, req: GraphHttpRequest): GraphHttpResponse {
    const method = req.method.toUpperCase();
    let url = req.url.trim();
    if (url.toLowerCase().startsWith(GRAPH_BASE)) url = url.slice(GRAPH_BASE.length);
    if (/^https?:\/\//i.test(url)) throw new GraphFailure(400, "BadRequest", `Only ${GRAPH_BASE} is reachable from the lab.`);
    if (!url.startsWith("/")) url = `/${url}`;
    if (!/^\/(v1\.0|beta)(\/|$|\?)/i.test(url)) url = `/v1.0${url}`;
    const qAt = url.indexOf("?");
    const path = qAt < 0 ? url : url.slice(0, qAt);
    const query = new URLSearchParams(qAt < 0 ? "" : url.slice(qAt + 1));
    const version = path.split("/")[1];
    const segs = path.split("/").slice(2).filter(Boolean).map((s) => decodeURIComponent(s));
    const headers = Object.fromEntries(Object.entries(req.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const me = this.actor(conn);
    const w = this.world();
    const lower = segs.map((s) => s.toLowerCase());
    const notFound = (seg: string): never => {
      throw new GraphFailure(400, "BadRequest", `Resource not found for the segment '${seg}'.`);
    };
    const methodNotAllowed = (): never => {
      throw new GraphFailure(405, "Request_BadRequest", `The HTTP method '${method}' isn't allowed on /${segs.join("/")}.`);
    };
    const ctx = { source: this.source };
    const ctxUrl = `${GRAPH_BASE}/${version}/$metadata#`;
    if (!segs.length) throw new GraphFailure(400, "BadRequest", "Invalid request: name a resource such as /users.");

    // /me is /users/{the signed-in user}
    if (lower[0] === "me") {
      segs.splice(0, 1, "users", me.id);
      lower.splice(0, 1, "users", me.id);
    }

    // /users
    if (lower[0] === "users") {
      if (segs.length === 1) {
        if (method === "GET") {
          this.need(conn, READ_USERS);
          const users = liveUsers(w.entra).sort((a, b) => a.userPrincipalName.localeCompare(b.userPrincipalName));
          return this.collection(
            users.map((u) => ({ full: userJson(w, u), u })),
            query,
            `${ctxUrl}users`,
            headers,
            req.url,
            { defaults: USER_DEFAULT },
          );
        }
        if (method === "POST") {
          this.need(conn, WRITE_USERS);
          const b = this.body(req.body);
          const pwd = (b.passwordProfile as Record<string, unknown> | undefined)?.password;
          for (const k of ["accountEnabled", "displayName", "mailNickname", "userPrincipalName"]) if (b[k] === undefined) throw new GraphFailure(400, "Request_BadRequest", `Invalid value specified for property '${k}' of resource 'User'.`);
          if (typeof pwd !== "string") throw new GraphFailure(400, "Request_BadRequest", "Invalid value specified for property 'passwordProfile' of resource 'User'.");
          const r = this.engine.entra.createUser({ displayName: String(b.displayName), userPrincipalName: String(b.userPrincipalName), password: pwd, usageLocation: (b.usageLocation as string | undefined) ?? null, department: b.department as string | undefined, jobTitle: b.jobTitle as string | undefined, accountEnabled: b.accountEnabled !== false }, ctx);
          return this.ok({ "@odata.context": `${ctxUrl}users/$entity`, ...this.select(userJson(this.world(), r as CloudUser), new URLSearchParams(), USER_DEFAULT, w, r as CloudUser) }, 201);
        }
        return methodNotAllowed();
      }
      if (lower[1] === "$count") return this.count(liveUsers(w.entra).length, headers);
      const u = findCloudUser(w.entra, segs[1]);
      if (!u) throw new GraphFailure(404, "Request_ResourceNotFound", `Resource '${segs[1]}' does not exist or one of its queried reference-property objects are not present.`);
      if (segs.length === 2) {
        if (method === "GET") {
          if (u.id !== me.id) this.need(conn, READ_USERS);
          else this.need(conn, ["User.Read", ...READ_USERS]);
          return this.ok({ "@odata.context": `${ctxUrl}users/$entity`, ...this.select(userJson(w, u), query, USER_DEFAULT, w, u) });
        }
        if (method === "PATCH") {
          this.need(conn, WRITE_USERS);
          const b = this.body(req.body);
          const allowed = ["displayName", "jobTitle", "department", "officeLocation", "usageLocation", "accountEnabled"];
          const unknown = Object.keys(b).find((k) => !allowed.includes(k));
          if (unknown) throw new GraphFailure(400, "Request_BadRequest", `Property '${unknown}' can't be updated through the lab's Graph.`, `Patchable properties: ${allowed.join(", ")}.`);
          this.engine.entra.updateUser(u.id, b as never, ctx);
          return this.ok(null, 204);
        }
        if (method === "DELETE") {
          this.need(conn, WRITE_USERS);
          this.engine.entra.deleteUser(u.id, ctx);
          return this.ok(null, 204);
        }
        return methodNotAllowed();
      }
      if (lower[2] === "memberof" && method === "GET") {
        this.need(conn, u.id === me.id ? ["User.Read", ...READ_USERS] : READ_USERS);
        return this.collection(this.memberOf(w, u), query, `${ctxUrl}directoryObjects`, headers, req.url);
      }
      if (lower[2] === "revokesigninsessions") {
        if (method !== "POST") return methodNotAllowed();
        this.need(conn, WRITE_USERS);
        this.engine.entra.revokeSessions(u.id, ctx);
        return this.ok({ "@odata.context": `${ctxUrl}Edm.Boolean`, value: true });
      }
      if (lower[2] === "assignlicense") {
        if (method !== "POST") return methodNotAllowed();
        this.need(conn, WRITE_LICENCES);
        const b = this.body(req.body);
        const add = Array.isArray(b.addLicenses) ? (b.addLicenses as { skuId?: string }[]) : [];
        const remove = Array.isArray(b.removeLicenses) ? (b.removeLicenses as string[]) : [];
        const sku = (id: string) => {
          const s = w.entra.skus.find((x) => x.skuId.toLowerCase() === String(id).toLowerCase());
          if (!s) throw new GraphFailure(400, "Request_BadRequest", `License ${id} does not correspond to a valid company License.`);
          return s.skuPartNumber;
        };
        for (const a of add) this.engine.entra.setLicence(u.id, sku(String(a.skuId)), true, ctx);
        for (const r of remove) this.engine.entra.setLicence(u.id, sku(r), false, ctx);
        return this.ok({ "@odata.context": `${ctxUrl}users/$entity`, ...this.select(userJson(this.world(), this.world().entra.users[u.id]), new URLSearchParams(), USER_DEFAULT, w, u) });
      }
      return notFound(segs[2]);
    }

    // /groups
    if (lower[0] === "groups") {
      this.need(conn, method === "GET" ? READ_GROUPS : WRITE_MEMBERS);
      if (segs.length === 1) {
        if (method !== "GET") return methodNotAllowed();
        const groups = Object.values(w.entra.groups).sort((a, b) => a.displayName.localeCompare(b.displayName));
        return this.collection(groups.map((g) => ({ full: groupJson(g) })), query, `${ctxUrl}groups`, headers, req.url);
      }
      if (lower[1] === "$count") return this.count(Object.keys(w.entra.groups).length, headers);
      const g = findCloudGroup(w.entra, segs[1]);
      if (!g) throw new GraphFailure(404, "Request_ResourceNotFound", `Resource '${segs[1]}' does not exist or one of its queried reference-property objects are not present.`);
      if (segs.length === 2 && method === "GET") return this.ok({ "@odata.context": `${ctxUrl}groups/$entity`, ...this.select(groupJson(g), query, null, w) });
      if (lower[2] === "members") {
        if (segs.length === 3 && method === "GET") {
          const members = groupMembers(w.entra, g).map((m) => ("userPrincipalName" in m ? { full: { "@odata.type": "#microsoft.graph.user", ...userJson(w, m) } } : { full: { "@odata.type": "#microsoft.graph.group", ...groupJson(m) } }));
          return this.collection(members, query, `${ctxUrl}directoryObjects`, headers, req.url, { defaults: ["@odata.type", ...USER_DEFAULT] });
        }
        if (lower[3] === "$ref" && method === "POST") {
          const ref = String(this.body(req.body)["@odata.id"] ?? "");
          const id = ref.split("/").pop() ?? "";
          if (!id) throw new GraphFailure(400, "Request_BadRequest", "Invalid URL format specified in @odata.id of the request body.");
          this.engine.entra.addGroupMember(g.id, id, ctx);
          return this.ok(null, 204);
        }
        if (segs.length === 5 && lower[4] === "$ref" && method === "DELETE") {
          this.engine.entra.removeGroupMember(g.id, segs[3], ctx);
          return this.ok(null, 204);
        }
        return methodNotAllowed();
      }
      return notFound(segs[2] ?? segs[1]);
    }

    // /subscribedSkus and /organization
    if (lower[0] === "subscribedskus") {
      this.need(conn, READ_ORG);
      if (method !== "GET") return methodNotAllowed();
      const rows = w.entra.skus.map((s) => {
        const c = skuCounts(w.entra, s);
        return { full: { capabilityStatus: "Enabled", consumedUnits: c.assigned, id: `${w.entra.tenantId}_${s.skuId}`, prepaidUnits: { enabled: s.seats, suspended: 0, warning: 0 }, servicePlans: s.servicePlans.map((p) => ({ servicePlanName: p, provisioningStatus: "Success", appliesTo: "User" })), skuId: s.skuId, skuPartNumber: s.skuPartNumber, appliesTo: "User" } };
      });
      return this.collection(rows, query, `${ctxUrl}subscribedSkus`, headers, req.url);
    }
    if (lower[0] === "organization") {
      this.need(conn, READ_ORG);
      return this.collection([{ full: { id: w.entra.tenantId, displayName: w.entra.name, verifiedDomains: w.entra.verifiedDomains.map((d, i) => ({ name: d, isDefault: i === 0, isInitial: d === w.entra.initialDomain, type: "Managed" })), onPremisesSyncEnabled: true, countryLetterCode: "GB" } }], query, `${ctxUrl}organization`, headers, req.url);
    }

    // /auditLogs/signIns
    if (lower[0] === "auditlogs") {
      if (lower[1] !== "signins") return notFound(segs[1] ?? "auditLogs");
      this.need(conn, READ_AUDIT);
      const access = entraAuthorize(w.entra, me.id, "logs.read");
      if (!access.allowed) throw new GraphFailure(403, "Authentication_RequestFromNonPremiumTenantOrB2CTenant", "Insufficient privileges to complete the operation.", access.reason);
      if (method !== "GET") return methodNotAllowed();
      const rows = [...w.entra.signIns].sort((a, b) => b.seq - a.seq).map((s) => ({ full: signInJson(w, s) }));
      return this.collection(rows, query, `${ctxUrl}auditLogs/signIns`, headers, req.url, { pageSize: 50 });
    }

    // /deviceManagement/managedDevices
    if (lower[0] === "devicemanagement") {
      if (lower[1] !== "manageddevices") return notFound(segs[1] ?? "deviceManagement");
      const now = this.engine.now();
      if (segs.length === 2) {
        this.need(conn, READ_DEVICES);
        this.intune("devices.read");
        if (method !== "GET") return methodNotAllowed();
        const rows = managedComputers(w).map((c) => ({ full: deviceJson(w, c, now) }));
        return this.collection(rows, query, `${ctxUrl}deviceManagement/managedDevices`, headers, req.url);
      }
      const c = deviceByRef(w, segs[2]);
      if (!c || !deviceRecord(w, c.id)) throw new GraphFailure(404, "ResourceNotFound", `The managed device '${segs[2]}' wasn't found.`);
      if (segs.length === 3) {
        this.need(conn, READ_DEVICES);
        this.intune("devices.read");
        if (method !== "GET") return methodNotAllowed();
        return this.ok({ "@odata.context": `${ctxUrl}deviceManagement/managedDevices/$entity`, ...this.select(deviceJson(w, c, now), query, null, w) });
      }
      if (method !== "POST") return methodNotAllowed();
      this.need(conn, PRIVILEGED_DEVICES);
      switch (lower[3]) {
        case "syncdevice":
          this.engine.endpoints.sync(c.id, ctx);
          return this.ok(null, 204);
        case "rebootnow":
          this.engine.endpoints.restart(c.id, ctx);
          return this.ok(null, 204);
        case "windowsdefenderscan":
          this.engine.endpoints.defender(c.id, this.body(req.body).quickScan === false ? "fullScan" : "quickScan", ctx);
          return this.ok(null, 204);
        case "windowsdefenderupdatesignatures":
          this.engine.endpoints.defender(c.id, "signatures", ctx);
          return this.ok(null, 204);
        case "retire":
          this.engine.endpoints.retire(c.id, ctx);
          return this.ok(null, 204);
      }
      return notFound(segs[3]);
    }
    return notFound(segs[0]);
  }

  private intune(perm: "devices.read") {
    const r = this.engine.endpoints.can(perm);
    if (!r.allowed) throw new GraphFailure(403, "Forbidden", "Application is not authorized to perform this operation. Application must have one of the following scopes: DeviceManagementManagedDevices.Read.All, DeviceManagementManagedDevices.ReadWrite.All", r.reason);
  }

  private body(raw: unknown): Record<string, unknown> {
    if (raw === undefined || raw === null) return {};
    if (typeof raw === "string") {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
      } catch {
        throw new GraphFailure(400, "BadRequest", "Unable to read JSON request payload. Please ensure Content-Type header is set and payload is of valid JSON format.");
      }
    }
    if (typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
    throw new GraphFailure(400, "BadRequest", "Unable to read JSON request payload.");
  }

  private memberOf(w: World, u: CloudUser): { full: Record<string, unknown> }[] {
    const groups = Object.values(w.entra.groups).filter((g) => g.memberIds.includes(u.id)).map((g) => ({ full: { "@odata.type": "#microsoft.graph.group", ...groupJson(g) } }));
    const roles = directoryRolesOf(w.entra, u.id).map((r) => ({ full: { "@odata.type": "#microsoft.graph.directoryRole", id: stableGuid(`role:${r}`), displayName: r, roleTemplateId: stableGuid(`role-template:${r}`) } }));
    return [...groups, ...roles];
  }

  private select(full: Record<string, unknown>, query: URLSearchParams, defaults: string[] | null, w: World, u?: CloudUser): Record<string, unknown> {
    const raw = query.get("$select");
    if (!raw) {
      if (!defaults) return full;
      return Object.fromEntries(defaults.filter((k) => k in full).map((k) => [k, full[k]]));
    }
    const names = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const out: Record<string, unknown> = {};
    for (const n of names) {
      if (n.toLowerCase() === "signinactivity" && u) {
        const access = entraAuthorize(w.entra, cloudActor(w, this.engine.personaId)?.id ?? "", "logs.read");
        if (!access.allowed) throw new GraphFailure(403, "Authorization_RequestDenied", "Insufficient privileges to complete the operation.", "signInActivity needs AuditLog.Read.All and a role that can read sign-in logs (Reports Reader, Security Administrator, Global Reader).");
        out.signInActivity = signInActivity(w, u);
        continue;
      }
      const key = Object.keys(full).find((k) => k.toLowerCase() === n.toLowerCase());
      if (key === undefined) throw new GraphFailure(400, "BadRequest", `Could not find a property named '${n}' on type 'microsoft.graph.${u ? "user" : "entity"}'.`);
      out[key] = full[key];
    }
    return out;
  }

  private count(n: number, headers: Record<string, string>): GraphHttpResponse {
    if ((headers.consistencylevel ?? "").toLowerCase() !== "eventual") throw new GraphFailure(400, "Request_BadRequest", "$count is not currently supported.", "Add the header ConsistencyLevel: eventual to count directory objects.");
    return { status: 200, reason: "OK", headers: { "content-type": "text/plain" }, body: n };
  }

  private collection(rows: { full: Record<string, unknown>; u?: CloudUser }[], query: URLSearchParams, context: string, headers: Record<string, string>, originalUrl: string, opts: { defaults?: string[]; pageSize?: number } = {}): GraphHttpResponse {
    const eventual = (headers.consistencylevel ?? "").toLowerCase() === "eventual";
    let items = rows;
    const filter = query.get("$filter");
    if (filter) {
      const advanced = /\bendswith\(|\bne\b|\bnot\b|\bcontains\(/i.test(filter);
      if (advanced && !eventual) throw new GraphFailure(400, "Request_UnsupportedQuery", "Unsupported Query.", "endswith, ne, not and contains are advanced queries: add the header ConsistencyLevel: eventual and $count=true.");
      if (advanced && query.get("$count") !== "true") throw new GraphFailure(400, "Request_UnsupportedQuery", "Unsupported Query.", "Advanced queries also need $count=true in the URL.");
      const pred = parseODataFilter(filter);
      items = items.filter((r) => pred(pathGetter(r.full)));
    }
    const search = query.get("$search");
    if (search) {
      if (!eventual) throw new GraphFailure(400, "Request_BadRequest", "Search is not supported without the ConsistencyLevel header set to eventual.", "Add the header ConsistencyLevel: eventual.");
      const m = /^"?(\w+):([^"]*)"?$/.exec(search);
      if (!m) throw new GraphFailure(400, "Request_BadRequest", "Syntax error: the $search value should look like \"displayName:anna\".");
      const prop = m[1].toLowerCase();
      const needle = m[2].toLowerCase();
      items = items.filter((r) => {
        const key = Object.keys(r.full).find((k) => k.toLowerCase() === prop);
        return key !== undefined && String(r.full[key] ?? "").toLowerCase().includes(needle);
      });
    }
    const orderby = query.get("$orderby");
    if (orderby) {
      const [prop, dir] = orderby.trim().split(/\s+/);
      const get = (r: { full: Record<string, unknown> }) => pathGetter(r.full)(prop);
      items = [...items].sort((a, b) => {
        const x = get(a);
        const y = get(b);
        const c = x === y ? 0 : x === null || x === undefined ? 1 : y === null || y === undefined ? -1 : String(x).localeCompare(String(y), undefined, { numeric: true });
        return dir?.toLowerCase() === "desc" ? -c : c;
      });
    }
    const topText = query.get("$top");
    const top = topText ? Number(topText) : null;
    if (top !== null && (!Number.isInteger(top) || top < 1 || top > MAX_TOP)) throw new GraphFailure(400, "Request_BadRequest", `Invalid page size specified: '${topText}'. Must be between 1 and ${MAX_TOP} inclusive.`);
    const pageSize = top ?? opts.pageSize ?? PAGE_SIZE;
    const skipToken = query.get("$skiptoken");
    const offset = skipToken ? Number(atob(skipToken).replace(/^offset:/, "")) || 0 : 0;
    const page = items.slice(offset, offset + pageSize);
    const body: Record<string, unknown> = { "@odata.context": context };
    if (query.get("$count") === "true") {
      if (!eventual) throw new GraphFailure(400, "Request_BadRequest", "$count is not currently supported.", "Add the header ConsistencyLevel: eventual to count directory objects.");
      body["@odata.count"] = items.length;
    }
    if (offset + pageSize < items.length) {
      const next = new URLSearchParams(query);
      next.set("$skiptoken", btoa(`offset:${offset + pageSize}`));
      const base = originalUrl.split("?")[0];
      const rel = base.replace(/^\//, "");
      const absolute = base.toLowerCase().startsWith(GRAPH_BASE) ? base : `${GRAPH_BASE}/${/^(v1\.0|beta)\//i.test(rel) ? rel : `v1.0/${rel}`}`;
      body["@odata.nextLink"] = `${absolute}?${[...next.entries()].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
    }
    body.value = page.map((r) => this.select(r.full, query, opts.defaults ?? null, this.world(), r.u));
    return this.ok(body);
  }
}

/** Status line text, e.g. "403 Forbidden". */
export function statusText(r: GraphHttpResponse): string {
  return `${r.status} ${r.reason}`;
}

export function graphErrorOf(r: GraphHttpResponse): { code: string; message: string; hint?: string } | null {
  if (r.status < 400) return null;
  const e = (r.body as { error?: { code?: string; message?: string; labHint?: string } } | null)?.error;
  return { code: e?.code ?? "UnknownError", message: e?.message ?? statusText(r), hint: e?.labHint };
}

export function isGraphFailure(error: unknown): error is GraphFailure {
  return error instanceof GraphFailure;
}

export { GraphFailure };
