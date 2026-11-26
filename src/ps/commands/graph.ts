// Simulated Microsoft Graph PowerShell SDK cmdlets (Entra ID users, groups,
// licences, roles, Conditional Access, sign-in logs), the ADSync module on
// NS-SYNC01, and the lab's cloud sign-in test. Every call reads or changes
// the shared lab through the LabEngine as the acting persona's cloud account.
// Nothing here contacts Microsoft Graph or a real tenant.

import { AUTH_METHOD_LABEL } from "../../lab/entra-ops";
import {
  CLIENT_APP_LABEL,
  DIRECTORY_ROLES,
  directGroupsOf,
  entraAuthorize,
  findCloudGroup,
  findCloudUser,
  groupMembers,
  licencesOf,
  liveUsers,
  deletedUsers,
  SERVICE_PLAN_NAMES,
  SIGN_IN_LOCATIONS,
  skuCounts,
  stableGuid,
  SYNC_SERVER_NAME,
  type DeviceState,
} from "../../lab/entra";
import { isWhatIf, type WhatIf } from "../../lab/engine";
import { computerByName } from "../../lab/infra";
import type { CaPolicy, ClientAppType, CloudGroup, CloudUser, EntraTenant, SyncRun } from "../../lab/types";
import { ODataError, parseODataFilter, pathGetter } from "../../lab/odata-filter";
import type { CmdContext, CommandDef, Params } from "../runtime";
import { isNull, PSHashtable, PSObject, SecureStringValue, TimeSpanValue, toStr } from "../values";
import { actor, canonicalScope, cloudCall, graphFail, graphSession, isoDate, PS, world } from "./cloud-common";
import { asArray, command, p } from "./helpers";

const GRAPH_AUTH_MODULE = "Microsoft.Graph.Authentication";
const USERS = "Microsoft.Graph.Users";
const GROUPS = "Microsoft.Graph.Groups";
const DIR = "Microsoft.Graph.Identity.DirectoryManagement";
const SIGNINS = "Microsoft.Graph.Identity.SignIns";
const REPORTS = "Microsoft.Graph.Reports";
const APPS = "Microsoft.Graph.Applications";
const ACTIONS = "Microsoft.Graph.Users.Actions";
const ADSYNC = "ADSync";
const LAB = "Northstar.Lab";

const GRAPH_APP_ID = "14d82eec-204b-4c2f-b7e8-296a70dab67e";

const READ_USERS = ["User.Read.All", "User.ReadWrite.All", "Directory.Read.All", "Directory.ReadWrite.All"];
const WRITE_USERS = ["User.ReadWrite.All", "Directory.ReadWrite.All"];
const READ_GROUPS = ["Group.Read.All", "Group.ReadWrite.All", "GroupMember.Read.All", "GroupMember.ReadWrite.All", "Directory.Read.All", "Directory.ReadWrite.All"];
const WRITE_MEMBERS = ["GroupMember.ReadWrite.All", "Group.ReadWrite.All", "Directory.ReadWrite.All"];
const READ_ORG = ["Organization.Read.All", "Directory.Read.All", "Directory.ReadWrite.All", "User.Read", "User.Read.All"];
const READ_ROLES = ["RoleManagement.Read.Directory", "RoleManagement.ReadWrite.Directory", "Directory.Read.All", "Directory.ReadWrite.All"];
const READ_POLICY = ["Policy.Read.All", "Policy.ReadWrite.ConditionalAccess"];
const READ_APPS = ["Application.Read.All", "Application.ReadWrite.All", "Directory.Read.All", "Directory.ReadWrite.All"];
const READ_AUTH = ["UserAuthenticationMethod.Read.All", "UserAuthenticationMethod.ReadWrite.All"];
const WRITE_LICENCES = ["LicenseAssignment.ReadWrite.All", "User.ReadWrite.All", "Directory.ReadWrite.All"];

const UNIT = (n: string) => `Microsoft.Graph.PowerShell.Models.MicrosoftGraph${n}`;

// ------------------------------------------------------------- objects
const USER_PROPS = [
  "Id",
  "DisplayName",
  "GivenName",
  "Surname",
  "UserPrincipalName",
  "Mail",
  "JobTitle",
  "OfficeLocation",
  "BusinessPhones",
  "MobilePhone",
  "PreferredLanguage",
  "Department",
  "City",
  "CompanyName",
  "EmployeeId",
  "UsageLocation",
  "AccountEnabled",
  "UserType",
  "CreatedDateTime",
  "DeletedDateTime",
  "OnPremisesSyncEnabled",
  "OnPremisesImmutableId",
  "OnPremisesSamAccountName",
  "OnPremisesDistinguishedName",
  "OnPremisesUserPrincipalName",
  "OnPremisesLastSyncDateTime",
  "SignInSessionsValidFromDateTime",
  "LastPasswordChangeDateTime",
  "AssignedLicenses",
];
const USER_DEFAULT = ["Id", "DisplayName", "GivenName", "Surname", "UserPrincipalName", "Mail", "JobTitle", "OfficeLocation", "BusinessPhones", "MobilePhone", "PreferredLanguage"];

function userRecord(t: EntraTenant, u: CloudUser): Record<string, unknown> {
  return {
    Id: u.id,
    DisplayName: u.displayName,
    GivenName: u.givenName ?? null,
    Surname: u.surname ?? null,
    UserPrincipalName: u.userPrincipalName,
    Mail: u.mail ?? null,
    JobTitle: u.jobTitle ?? null,
    OfficeLocation: u.officeLocation ?? null,
    BusinessPhones: [],
    MobilePhone: null,
    PreferredLanguage: "en-GB",
    Department: u.department ?? null,
    City: u.city ?? null,
    CompanyName: u.companyName ?? null,
    EmployeeId: u.employeeId ?? null,
    UsageLocation: u.usageLocation ?? null,
    AccountEnabled: u.accountEnabled,
    UserType: u.userType,
    CreatedDateTime: isoDate(u.created),
    DeletedDateTime: isoDate(u.deletedAt),
    OnPremisesSyncEnabled: u.source === "synced" ? true : null,
    OnPremisesImmutableId: u.onPremisesImmutableId ?? null,
    OnPremisesSamAccountName: u.onPremisesSamAccountName ?? null,
    OnPremisesDistinguishedName: u.onPremisesDistinguishedName ?? null,
    OnPremisesUserPrincipalName: u.onPremisesUserPrincipalName ?? null,
    OnPremisesLastSyncDateTime: isoDate(u.onPremisesLastSyncDateTime),
    SignInSessionsValidFromDateTime: isoDate(u.sessionsRevokedAt ?? u.created),
    LastPasswordChangeDateTime: isoDate(u.passwordChangedAt ?? u.created),
    AssignedLicenses: licencesOf(t, u.id).map((l) => PSObject.from({ SkuId: l.sku.skuId, DisabledPlans: [] }, [UNIT("AssignedLicense")], { toStringValue: l.sku.skuId })),
  };
}

function selected(raw: unknown): string[] | null {
  if (isNull(raw) || raw === undefined) return null;
  const names = asArray(raw).flatMap((v) => toStr(v).split(",")).map((s) => s.trim()).filter(Boolean);
  if (names.includes("*")) return USER_PROPS;
  return names;
}

function userObject(t: EntraTenant, u: CloudUser, select: string[] | null): PSObject {
  const rec = userRecord(t, u);
  const keep = new Set((select ?? USER_DEFAULT).map((s) => s.toLowerCase()));
  keep.add("id");
  const out: Record<string, unknown> = {};
  for (const k of USER_PROPS) out[k] = keep.has(k.toLowerCase()) ? rec[k] : null;
  return PSObject.from(out, [UNIT("User")], { display: ["DisplayName", "Id", "Mail", "UserPrincipalName"], view: "table", toStringValue: u.id });
}

function groupObject(g: CloudGroup): PSObject {
  return PSObject.from(
    {
      Id: g.id,
      DisplayName: g.displayName,
      Description: g.description ?? null,
      MailNickname: g.onPremisesSamAccountName ?? g.displayName.replace(/[^A-Za-z0-9-]/g, ""),
      Mail: g.mail ?? null,
      MailEnabled: g.mailEnabled,
      SecurityEnabled: g.securityEnabled,
      GroupTypes: [],
      OnPremisesSyncEnabled: g.source === "synced" ? true : null,
      OnPremisesSamAccountName: g.onPremisesSamAccountName ?? null,
      OnPremisesLastSyncDateTime: isoDate(g.onPremisesLastSyncDateTime),
      AssignedLicenses: g.licences.map((l) => PSObject.from({ SkuId: l }, [UNIT("AssignedLicense")], { toStringValue: l })),
      CreatedDateTime: isoDate(g.created),
    },
    [UNIT("Group")],
    { display: ["DisplayName", "Id", "MailNickname", "Description", "GroupTypes"], view: "table", toStringValue: g.id },
  );
}

/** A directoryObject as Graph returns it for members and memberships: Id plus AdditionalProperties. */
function directoryObject(t: EntraTenant, id: string): PSObject {
  const u = t.users[id] as CloudUser | undefined;
  const g = t.groups[id] as CloudGroup | undefined;
  const add = new PSHashtable();
  if (u) {
    add.set("@odata.type", "#microsoft.graph.user");
    add.set("displayName", u.displayName);
    add.set("userPrincipalName", u.userPrincipalName);
    add.set("accountEnabled", u.accountEnabled);
  } else if (g) {
    add.set("@odata.type", "#microsoft.graph.group");
    add.set("displayName", g.displayName);
    add.set("securityEnabled", g.securityEnabled);
  }
  return PSObject.from({ Id: id, DeletedDateTime: null, AdditionalProperties: add }, [UNIT("DirectoryObject")], { display: ["Id", "DeletedDateTime"], view: "table", toStringValue: id });
}

function roleId(name: string): string {
  return stableGuid(`directoryRole:${name}`);
}

// ------------------------------------------------------------- helpers
function requireUser(ctx: CmdContext, ref: unknown, includeDeleted = false): CloudUser {
  const t = world(ctx).entra;
  const id = toStr(ref).trim();
  const u = findCloudUser(t, id, includeDeleted);
  if (!u) graphFail(ctx, "NotFound", "Request_ResourceNotFound", `Resource '${id}' does not exist or one of its queried reference-property objects are not present.`);
  return u as CloudUser;
}

function requireGroup(ctx: CmdContext, ref: unknown): CloudGroup {
  const t = world(ctx).entra;
  const id = toStr(ref).trim();
  const g = findCloudGroup(t, id);
  if (!g) graphFail(ctx, "NotFound", "Request_ResourceNotFound", `Resource '${id}' does not exist or one of its queried reference-property objects are not present.`);
  return g as CloudGroup;
}

function filterBy<T>(ctx: CmdContext, items: T[], filter: unknown, record: (item: T) => Record<string, unknown>): T[] {
  if (isNull(filter) || filter === undefined || toStr(filter).trim() === "") return items;
  try {
    const predicate = parseODataFilter(toStr(filter));
    return items.filter((i) => predicate(pathGetter(record(i))));
  } catch (error) {
    if (error instanceof ODataError) graphFail(ctx, "InvalidArgument", "Request_UnsupportedQuery", error.message);
    throw error;
  }
}

function page<T>(items: T[], params: Params, pageSize = 100): T[] {
  if (params.All) return items;
  const top = params.Top === undefined ? pageSize : Math.max(0, Number(params.Top));
  return items.slice(0, top);
}

function boolParam(value: unknown): boolean | undefined {
  if (value === undefined || isNull(value)) return undefined;
  if (typeof value === "boolean") return value;
  const s = toStr(value).toLowerCase();
  return s === "true" || s === "1" || s === "$true";
}

function passwordFrom(profile: unknown): { password: string; forceChange?: boolean } | null {
  if (!(profile instanceof PSHashtable)) return null;
  const raw = profile.get("Password");
  const password = raw instanceof SecureStringValue ? raw.reveal() : toStr(raw ?? "");
  const force = profile.get("ForceChangePasswordNextSignIn");
  return { password, forceChange: force === undefined ? undefined : boolParam(force) };
}

function done<T>(value: T | undefined): Exclude<T, WhatIf> | undefined {
  return value === undefined || isWhatIf(value) ? undefined : (value as Exclude<T, WhatIf>);
}

function signInObject(t: EntraTenant, s: EntraTenant["signIns"][number]): PSObject {
  const status = PSObject.from({ ErrorCode: s.errorCode ?? 0, FailureReason: s.failureReason || null, AdditionalDetails: null }, [UNIT("SignInStatus")], { toStringValue: s.errorCode ? `ErrorCode ${s.errorCode}` : "Success" });
  const location = PSObject.from({ City: s.location, CountryOrRegion: s.country, State: null }, [UNIT("SignInLocation")], { toStringValue: `${s.location}, ${s.country}` });
  const user = s.userId ? t.users[s.userId] : undefined;
  return PSObject.from(
    {
      Id: stableGuid(`signin:${s.seq}`),
      CreatedDateTime: new Date(s.at),
      UserPrincipalName: s.userPrincipalName,
      UserDisplayName: user?.displayName ?? null,
      UserId: s.userId ?? null,
      AppDisplayName: s.app,
      IPAddress: s.ip,
      ClientAppUsed: CLIENT_APP_LABEL[s.clientApp],
      ConditionalAccessStatus: s.caStatus,
      Status: status,
      Location: location,
      AppliedConditionalAccessPolicies: s.policies.map((pol) => PSObject.from({ DisplayName: pol.name, Result: pol.result }, [UNIT("AppliedConditionalAccessPolicy")], { toStringValue: `${pol.name}: ${pol.result}` })),
    },
    [UNIT("SignIn")],
    { display: ["CreatedDateTime", "UserPrincipalName", "AppDisplayName", "IPAddress", "ConditionalAccessStatus", "Status"], view: "table" },
  );
}

function policyObject(t: EntraTenant, pol: CaPolicy): PSObject {
  const name = (id: string) => t.groups[id]?.displayName ?? id;
  const conditions = PSObject.from(
    {
      Users: PSObject.from({ IncludeUsers: pol.includeUsers === "all" ? ["All"] : [], IncludeRoles: pol.includeUsers === "admins" ? ["(administrator roles)"] : [], ExcludeGroups: pol.excludeGroupIds }, [UNIT("ConditionalAccessUsers")], {
        toStringValue: `${pol.includeUsers === "all" ? "All users" : "Administrator roles"}; excluding ${pol.excludeGroupIds.map(name).join(", ") || "nobody"}`,
      }),
      Applications: PSObject.from({ IncludeApplications: pol.includeApps === "all" ? ["All"] : pol.includeApps.map((k) => t.apps.find((a) => a.key === k)?.appId ?? k) }, [UNIT("ConditionalAccessApplications")], {
        toStringValue: pol.includeApps === "all" ? "All cloud apps" : pol.includeApps.map((k) => t.apps.find((a) => a.key === k)?.name ?? k).join(", "),
      }),
      ClientAppTypes: pol.clientApps === "any" ? ["all"] : pol.clientApps.map((c) => (c === "eas" ? "exchangeActiveSync" : c === "legacy" ? "other" : c === "modern" ? "mobileAppsAndDesktopClients" : "browser")),
      Locations: pol.locations
        ? PSObject.from({ IncludeLocations: pol.locations.include === "any" ? ["All"] : pol.locations.include, ExcludeLocations: pol.locations.exclude }, [UNIT("ConditionalAccessLocations")], {
            toStringValue: `Any location; excluding ${pol.locations.exclude.map((id) => t.namedLocations.find((n) => n.id === id)?.name ?? id).join(", ") || "none"}`,
          })
        : null,
    },
    [UNIT("ConditionalAccessConditionSet")],
  );
  const grant = PSObject.from({ Operator: "OR", BuiltInControls: [pol.grant === "block" ? "block" : pol.grant === "mfa" ? "mfa" : pol.grant === "compliant" ? "compliantDevice" : "domainJoinedDevice"] }, [UNIT("ConditionalAccessGrantControls")], {
    toStringValue: pol.grant === "block" ? "Block access" : pol.grant === "mfa" ? "Require multifactor authentication" : pol.grant === "compliant" ? "Require device to be marked as compliant" : "Require a hybrid joined device",
  });
  return PSObject.from({ Id: pol.id, DisplayName: pol.name, State: pol.state, ModifiedDateTime: new Date(pol.modified), Conditions: conditions, GrantControls: grant }, [UNIT("ConditionalAccessPolicy")], {
    display: ["DisplayName", "State", "Id"],
    view: "table",
  });
}

// ------------------------------------------------------- Graph commands
const GRAPH_COMMANDS: CommandDef[] = [
  command({
    name: "Connect-MgGraph",
    module: GRAPH_AUTH_MODULE,
    kind: "Simulated",
    synopsis: "Signs the console in to Microsoft Graph as the acting persona's cloud account, with delegated scopes.",
    notes: "Simulated: no browser prompt or token. The sign-in is evaluated by Conditional Access and recorded in the sign-in log. Delegated access = scopes AND the account's directory roles.",
    examples: [
      { code: "Connect-MgGraph -Scopes 'User.Read.All','AuditLog.Read.All' -NoWelcome", remarks: "Read users and sign-in logs." },
      { code: "Connect-MgGraph -Scopes 'GroupMember.ReadWrite.All'", remarks: "Change group membership (if your roles allow it)." },
    ],
    params: [p.strs("Scopes", { position: 0 }), p.sw("NoWelcome"), p.str("TenantId"), p.str("ContextScope", { validateSet: ["CurrentUser", "Process"] })],
    end(ctx, params) {
      const t = world(ctx).entra;
      const requested = params.Scopes === undefined ? ["User.Read"] : asArray(params.Scopes).flatMap((s) => toStr(s).split(",")).map((s) => s.trim()).filter(Boolean);
      const scopes: string[] = [];
      for (const s of requested) {
        const c = canonicalScope(s);
        if (!c) graphFail(ctx, "InvalidArgument", "AADSTS70011", `AADSTS70011: The provided value for the input parameter 'scope' is not valid. The scope ${s} is not valid.`, "Scopes look like User.Read.All or GroupMember.ReadWrite.All.");
        if (c && !scopes.includes(c)) scopes.push(c);
      }
      if (params.TenantId !== undefined) {
        const id = toStr(params.TenantId).toLowerCase();
        if (id !== t.tenantId && !t.verifiedDomains.includes(id)) graphFail(ctx, "NotFound", "AADSTS90002", `AADSTS90002: Tenant '${toStr(params.TenantId)}' not found. Check to make sure you have the correct tenant ID and are signing into the correct cloud.`);
      }
      const me = actor(ctx);
      const e = ctx.rt.engine.entra.signInAsActor("graph", { ...PS, operation: "Connect-MgGraph" });
      if (!e.access) ctx.terminate(ctx.error(e.reason, { category: "PermissionDenied", errorId: `AADSTS${e.errorCode ?? 0},Connect-MgGraph` }));
      const all = scopes.includes("User.Read") ? scopes : ["User.Read", ...scopes];
      ctx.rt.cloudSession().graph = { account: me.userPrincipalName, accountId: me.id, persona: ctx.rt.engine.personaId, scopes: all, connectedAt: new Date(ctx.rt.engine.now()) };
      if (!params.NoWelcome) {
        ctx.writeHost("Welcome to Microsoft Graph! (simulated)");
        ctx.writeHost("");
        ctx.writeHost(`Connected via delegated access using ${GRAPH_APP_ID}`);
        ctx.writeHost(`Account: ${me.userPrincipalName}${e.mfaRequired ? " (MFA satisfied, simulated)" : ""}`);
        ctx.writeHost(`Scopes: ${all.join(", ")}`);
        ctx.writeHost("");
        ctx.writeHost("NOTE: You can use the -NoWelcome parameter to suppress this message.");
      }
    },
  }),
  command({
    name: "Disconnect-MgGraph",
    module: GRAPH_AUTH_MODULE,
    kind: "Simulated",
    synopsis: "Signs the console out of Microsoft Graph.",
    params: [],
    end(ctx) {
      const s = ctx.rt.cloudSession();
      if (!s.graph) ctx.terminate(ctx.error("No application to sign out from.", { category: "InvalidOperation", errorId: "SignOutFailed" }));
      s.graph = undefined;
    },
  }),
  command({
    name: "Get-MgContext",
    module: GRAPH_AUTH_MODULE,
    kind: "Simulated",
    synopsis: "Shows the Microsoft Graph session: account, tenant and delegated scopes.",
    params: [],
    end(ctx) {
      const s = ctx.rt.cloudSession().graph;
      if (!s) return;
      ctx.emit(
        PSObject.from(
          { ClientId: GRAPH_APP_ID, TenantId: world(ctx).entra.tenantId, Scopes: s.scopes, AuthType: "Delegated", Account: s.account, AppName: "Microsoft Graph Command Line Tools", ContextScope: "CurrentUser", Environment: "Global" },
          ["Microsoft.Graph.PowerShell.Authentication.AuthContext"],
          { view: "list" },
        ),
      );
    },
  }),
  command({
    name: "Get-MgOrganization",
    module: DIR,
    kind: "Simulated",
    synopsis: "Gets the tenant: name, id, verified domains and directory sync status.",
    params: [],
    end(ctx) {
      graphSession(ctx, READ_ORG);
      const t = world(ctx).entra;
      ctx.emit(
        PSObject.from(
          {
            Id: t.tenantId,
            DisplayName: t.name,
            VerifiedDomains: t.verifiedDomains.map((d) => PSObject.from({ Name: d, IsDefault: d === t.verifiedDomains[0], IsInitial: d === t.initialDomain, Type: "Managed" }, [UNIT("VerifiedDomain")], { toStringValue: d })),
            OnPremisesSyncEnabled: true,
            OnPremisesLastSyncDateTime: isoDate(t.sync.lastSuccessAt),
            CountryLetterCode: "GB",
          },
          [UNIT("Organization")],
          { display: ["DisplayName", "Id", "OnPremisesSyncEnabled", "OnPremisesLastSyncDateTime"], view: "table" },
        ),
      );
    },
  }),
  command({
    name: "Get-MgUser",
    module: USERS,
    kind: "Simulated",
    synopsis: "Gets Entra ID users: one by id or UPN, or a filtered list.",
    notes:
      "Like the real SDK: without -All you get the first page (100 users), and most properties (AccountEnabled, Department, UsageLocation, OnPremises*) are empty unless you ask for them with -Property. -Filter takes OData: \"startswith(displayName,'Leon')\", \"accountEnabled eq false\", \"onPremisesSyncEnabled eq true\".",
    examples: [
      { code: "Get-MgUser -UserId pshah@northstar.test -Property DisplayName,AccountEnabled,UsageLocation,OnPremisesSyncEnabled | Format-List DisplayName,AccountEnabled,UsageLocation,OnPremisesSyncEnabled", remarks: "Properties outside the default set need -Property." },
      { code: "Get-MgUser -Filter \"startswith(displayName,'Leon')\"", remarks: "Server-side filter." },
      { code: "Get-MgUser -All -Property UserPrincipalName,Department | Group-Object Department", remarks: "Every user, not just the first page." },
    ],
    params: [
      p.str("UserId", { position: 0, aliases: ["Id"], pipelineByName: true }),
      p.str("Filter"),
      p.str("Search"),
      p.strs("Property", { aliases: ["Select"] }),
      p.int("Top"),
      p.sw("All"),
      p.str("ConsistencyLevel", { validateSet: ["eventual"] }),
    ],
    process(ctx, params) {
      const session = graphSession(ctx, []);
      const t = world(ctx).entra;
      const select = selected(params.Property);
      const readAll = READ_USERS.some((s) => session.scopes.includes(s));
      if (params.UserId !== undefined) {
        const u = requireUser(ctx, params.UserId);
        if (!readAll && u.id !== session.accountId) graphSession(ctx, READ_USERS);
        ctx.emit(userObject(t, u, select));
        return;
      }
      if (!readAll) graphSession(ctx, READ_USERS);
      let list = liveUsers(t).sort((a, b) => a.userPrincipalName.localeCompare(b.userPrincipalName));
      if (params.Search !== undefined) {
        if (toStr(params.ConsistencyLevel) !== "eventual") graphFail(ctx, "InvalidArgument", "Request_UnsupportedQuery", "Request with $search query parameter only works through MSGraph with a special request header: 'ConsistencyLevel: eventual'.", "Add -ConsistencyLevel eventual.");
        const m = /^"?\s*(\w+)\s*:\s*(.*?)\s*"?$/.exec(toStr(params.Search));
        if (!m) graphFail(ctx, "InvalidArgument", "Request_UnsupportedQuery", "Syntax error: the $search value must look like \"displayName:leon\".");
        const [, prop, term] = m as RegExpExecArray;
        list = list.filter((u) => toStr(pathGetter(userRecord(t, u))(prop) ?? "").toLowerCase().split(/[\s.@_-]+/).some((w) => w.startsWith(term.toLowerCase())));
      }
      list = filterBy(ctx, list, params.Filter, (u) => userRecord(t, u));
      for (const u of page(list, params)) ctx.emit(userObject(t, u, select));
    },
  }),
  command({
    name: "New-MgUser",
    module: USERS,
    kind: "Simulated",
    synopsis: "Creates a cloud-only Entra ID user.",
    examples: [
      {
        code: "New-MgUser -DisplayName 'Sam Lee' -UserPrincipalName sam.lee@northstarlabs.onmicrosoft.com -MailNickname samlee -AccountEnabled -UsageLocation GB -PasswordProfile @{ ForceChangePasswordNextSignIn = $true; Password = $pw }",
        remarks: "Synced staff are created in Active Directory instead; this is for cloud-only accounts.",
      },
    ],
    params: [
      p.str("DisplayName", { mandatory: true }),
      p.str("UserPrincipalName", { mandatory: true }),
      p.str("MailNickname", { mandatory: true }),
      p.sw("AccountEnabled"),
      p.hash("PasswordProfile", { mandatory: true }),
      p.str("UsageLocation"),
      p.str("Department"),
      p.str("JobTitle"),
    ],
    supportsShouldProcess: true,
    end(ctx, params) {
      graphSession(ctx, WRITE_USERS);
      const pw = passwordFrom(params.PasswordProfile);
      if (!pw?.password) graphFail(ctx, "InvalidArgument", "Request_BadRequest", "Property 'passwordProfile.password' is required.");
      const upn = toStr(params.UserPrincipalName);
      if (!ctx.shouldProcess(upn, "New-MgUser")) return;
      const u = done(
        cloudCall(ctx, "graph", () =>
          ctx.rt.engine.entra.createUser(
            {
              displayName: toStr(params.DisplayName),
              userPrincipalName: upn,
              password: pw?.password ?? "",
              usageLocation: params.UsageLocation === undefined ? null : toStr(params.UsageLocation),
              department: params.Department === undefined ? undefined : toStr(params.Department),
              jobTitle: params.JobTitle === undefined ? undefined : toStr(params.JobTitle),
              accountEnabled: params.AccountEnabled === true,
            },
            PS,
          ),
        ),
      );
      if (u) ctx.emit(userObject(world(ctx).entra, u, null));
    },
  }),
  command({
    name: "Update-MgUser",
    module: USERS,
    kind: "Simulated",
    synopsis: "Changes an Entra ID user's properties, or resets a cloud-only user's password with -PasswordProfile.",
    notes: "Synced users are mastered in Active Directory: only cloud-mastered properties such as UsageLocation can change here.",
    examples: [
      { code: "Update-MgUser -UserId lfischer@northstar.test -UsageLocation GB", remarks: "Usage location is required before a direct licence assignment." },
      { code: "Update-MgUser -UserId sam.lee@northstarlabs.onmicrosoft.com -AccountEnabled:$false", remarks: "Blocks sign-in for a cloud-only account." },
    ],
    params: [
      p.str("UserId", { position: 0, mandatory: true, aliases: ["Id"], pipelineByName: true }),
      p.str("DisplayName"),
      p.str("JobTitle"),
      p.str("Department"),
      p.str("OfficeLocation"),
      p.str("UsageLocation"),
      p.bool("AccountEnabled"),
      p.hash("PasswordProfile"),
      p.sw("PassThru"),
    ],
    supportsShouldProcess: true,
    process(ctx, params) {
      graphSession(ctx, WRITE_USERS);
      const u = requireUser(ctx, params.UserId);
      if (!ctx.shouldProcess(u.userPrincipalName, "Update-MgUser")) return;
      const pw = passwordFrom(params.PasswordProfile);
      if (pw) cloudCall(ctx, "graph", () => ctx.rt.engine.entra.resetPassword(u.id, pw.password, { ...PS, forceChange: pw.forceChange }));
      const changes = {
        ...(params.DisplayName !== undefined ? { displayName: toStr(params.DisplayName) } : {}),
        ...(params.JobTitle !== undefined ? { jobTitle: toStr(params.JobTitle) } : {}),
        ...(params.Department !== undefined ? { department: toStr(params.Department) } : {}),
        ...(params.OfficeLocation !== undefined ? { officeLocation: toStr(params.OfficeLocation) } : {}),
        ...(params.UsageLocation !== undefined ? { usageLocation: isNull(params.UsageLocation) ? null : toStr(params.UsageLocation) } : {}),
        ...(params.AccountEnabled !== undefined ? { accountEnabled: boolParam(params.AccountEnabled) } : {}),
      };
      if (Object.keys(changes).length) cloudCall(ctx, "graph", () => ctx.rt.engine.entra.updateUser(u.id, changes, PS));
      else if (!pw) graphFail(ctx, "InvalidArgument", "Request_BadRequest", "Specify at least one property to update.");
      if (params.PassThru) ctx.emit(true);
    },
  }),
  command({
    name: "Remove-MgUser",
    module: USERS,
    kind: "Simulated",
    synopsis: "Deletes a cloud-only user (restorable for 30 days).",
    params: [p.str("UserId", { position: 0, mandatory: true, aliases: ["Id"], pipelineByName: true }), p.sw("PassThru")],
    supportsShouldProcess: true,
    process(ctx, params) {
      graphSession(ctx, WRITE_USERS);
      const u = requireUser(ctx, params.UserId);
      if (!ctx.shouldProcess(u.userPrincipalName, "Remove-MgUser")) return;
      const r = done(cloudCall(ctx, "graph", () => ctx.rt.engine.entra.deleteUser(u.id, PS)));
      if (r && params.PassThru) ctx.emit(true);
    },
  }),
  command({
    name: "Get-MgDirectoryDeletedItemAsUser",
    module: DIR,
    kind: "Simulated",
    synopsis: "Lists deleted users that can still be restored.",
    params: [p.str("DirectoryObjectId", { position: 0 })],
    end(ctx, params) {
      graphSession(ctx, READ_USERS);
      const t = world(ctx).entra;
      const list = deletedUsers(t).filter((u) => params.DirectoryObjectId === undefined || u.id === toStr(params.DirectoryObjectId));
      for (const u of list) {
        const o = userObject(t, u, ["Id", "DisplayName", "UserPrincipalName", "DeletedDateTime", "OnPremisesSyncEnabled"]);
        o.displayProperties = ["Id", "DisplayName", "UserPrincipalName", "DeletedDateTime"];
        ctx.emit(o);
      }
    },
  }),
  command({
    name: "Restore-MgDirectoryDeletedItem",
    module: DIR,
    kind: "Simulated",
    synopsis: "Restores a deleted cloud-only user.",
    params: [p.str("DirectoryObjectId", { position: 0, mandatory: true, aliases: ["Id"], pipelineByName: true })],
    supportsShouldProcess: true,
    process(ctx, params) {
      graphSession(ctx, WRITE_USERS);
      const u = requireUser(ctx, params.DirectoryObjectId, true);
      if (!ctx.shouldProcess(u.userPrincipalName, "Restore-MgDirectoryDeletedItem")) return;
      const r = done(cloudCall(ctx, "graph", () => ctx.rt.engine.entra.restoreUser(u.id, PS)));
      if (r) ctx.emit(directoryObject(world(ctx).entra, r.id));
    },
  }),
  command({
    name: "Revoke-MgUserSignInSession",
    module: ACTIONS,
    kind: "Simulated",
    synopsis: "Invalidates a user's refresh tokens and session cookies, so apps ask them to sign in again.",
    params: [p.str("UserId", { position: 0, mandatory: true, aliases: ["Id"], pipelineByName: true })],
    supportsShouldProcess: true,
    process(ctx, params) {
      graphSession(ctx, WRITE_USERS);
      const u = requireUser(ctx, params.UserId);
      if (!ctx.shouldProcess(u.userPrincipalName, "Revoke-MgUserSignInSession")) return;
      const r = done(cloudCall(ctx, "graph", () => ctx.rt.engine.entra.revokeSessions(u.id, PS)));
      if (r) ctx.emit(PSObject.from({ Value: true }, ["Microsoft.Graph.PowerShell.Models.IPathsRevokeSignInSessions"], { view: "table" }));
    },
  }),
  command({
    name: "Get-MgUserAuthenticationMethod",
    module: SIGNINS,
    kind: "Simulated",
    synopsis: "Lists a user's registered authentication methods (password, Authenticator, phone, FIDO2).",
    notes: "Like the real SDK, the method type is in AdditionalProperties['@odata.type'].",
    examples: [{ code: "Get-MgUserAuthenticationMethod -UserId pshah@northstar.test | ForEach-Object { $_.AdditionalProperties['@odata.type'] }", remarks: "Which methods are registered." }],
    params: [p.str("UserId", { position: 0, mandatory: true, aliases: ["Id"], pipelineByName: true })],
    process(ctx, params) {
      graphSession(ctx, READ_AUTH);
      const u = requireUser(ctx, params.UserId);
      const types: Record<string, string> = { microsoftAuthenticator: "#microsoft.graph.microsoftAuthenticatorAuthenticationMethod", phone: "#microsoft.graph.phoneAuthenticationMethod", fido2: "#microsoft.graph.fido2AuthenticationMethod" };
      const emit = (id: string, type: string, label: string) => {
        const add = new PSHashtable();
        add.set("@odata.type", type);
        add.set("displayName", label);
        ctx.emit(PSObject.from({ Id: id, AdditionalProperties: add }, [UNIT("AuthenticationMethod")], { display: ["Id"], view: "table", toStringValue: id }));
      };
      emit("28c10230-6103-485e-b985-444c60001490", "#microsoft.graph.passwordAuthenticationMethod", "Password");
      for (const m of u.authMethods) emit(stableGuid(`auth:${u.id}:${m}`), types[m], AUTH_METHOD_LABEL[m]);
    },
  }),
  command({
    name: "Get-MgGroup",
    module: GROUPS,
    kind: "Simulated",
    synopsis: "Gets Entra ID groups (synced from AD or cloud-only).",
    examples: [
      { code: "Get-MgGroup -Filter \"startswith(displayName,'CA-')\"", remarks: "Conditional Access exclusion groups." },
      { code: "Get-MgGroup -Filter \"onPremisesSyncEnabled eq true\" -All", remarks: "Groups synced from Active Directory." },
    ],
    params: [p.str("GroupId", { position: 0, aliases: ["Id"], pipelineByName: true }), p.str("Filter"), p.strs("Property", { aliases: ["Select"] }), p.int("Top"), p.sw("All")],
    process(ctx, params) {
      graphSession(ctx, READ_GROUPS);
      const t = world(ctx).entra;
      if (params.GroupId !== undefined) {
        ctx.emit(groupObject(requireGroup(ctx, params.GroupId)));
        return;
      }
      const list = Object.values(t.groups).sort((a, b) => a.displayName.localeCompare(b.displayName));
      for (const g of page(filterBy(ctx, list, params.Filter, (g) => { const o = groupObject(g); return Object.fromEntries(o.entries()); }), params)) ctx.emit(groupObject(g));
    },
  }),
  command({
    name: "Get-MgGroupMember",
    module: GROUPS,
    kind: "Simulated",
    synopsis: "Lists a group's direct members (users or groups) as directory objects.",
    notes: "Like the real SDK, names are in AdditionalProperties: $_.AdditionalProperties.displayName or .userPrincipalName.",
    examples: [{ code: "Get-MgGroupMember -GroupId (Get-MgGroup -Filter \"displayName eq 'CA-Exclusion-Travel'\").Id | ForEach-Object { $_.AdditionalProperties.userPrincipalName }", remarks: "Who is excluded from the country block." }],
    params: [p.str("GroupId", { position: 0, mandatory: true, aliases: ["Id"], pipelineByName: true }), p.int("Top"), p.sw("All")],
    process(ctx, params) {
      graphSession(ctx, READ_GROUPS);
      const t = world(ctx).entra;
      const g = requireGroup(ctx, params.GroupId);
      for (const m of page(groupMembers(t, g), params)) ctx.emit(directoryObject(t, m.id));
    },
  }),
  command({
    name: "Get-MgUserMemberOf",
    module: USERS,
    kind: "Simulated",
    synopsis: "Lists the groups and directory roles a user is a direct member of.",
    params: [p.str("UserId", { position: 0, mandatory: true, aliases: ["Id"], pipelineByName: true }), p.sw("All")],
    process(ctx, params) {
      graphSession(ctx, READ_GROUPS);
      const t = world(ctx).entra;
      const u = requireUser(ctx, params.UserId);
      for (const g of directGroupsOf(t, u.id)) ctx.emit(directoryObject(t, g.id));
      for (const a of t.roleAssignments.filter((r) => r.principalId === u.id)) {
        const add = new PSHashtable();
        add.set("@odata.type", "#microsoft.graph.directoryRole");
        add.set("displayName", a.role);
        ctx.emit(PSObject.from({ Id: roleId(a.role), DeletedDateTime: null, AdditionalProperties: add }, [UNIT("DirectoryObject")], { display: ["Id", "DeletedDateTime"], view: "table" }));
      }
    },
  }),
  command({
    name: "New-MgGroupMember",
    module: GROUPS,
    kind: "Simulated",
    synopsis: "Adds a user or group to a cloud group.",
    notes: "Groups synced from Active Directory can't be changed here: change them in AD and let Entra Connect sync.",
    params: [p.str("GroupId", { mandatory: true, aliases: ["Id"] }), p.str("DirectoryObjectId", { mandatory: true })],
    supportsShouldProcess: true,
    end(ctx, params) {
      graphSession(ctx, WRITE_MEMBERS);
      const g = requireGroup(ctx, params.GroupId);
      const ref = toStr(params.DirectoryObjectId);
      const t = world(ctx).entra;
      const member = findCloudUser(t, ref) ?? findCloudGroup(t, ref);
      if (!member) graphFail(ctx, "NotFound", "Request_ResourceNotFound", `Resource '${ref}' does not exist or one of its queried reference-property objects are not present.`);
      if (!ctx.shouldProcess(g.displayName, "New-MgGroupMember")) return;
      cloudCall(ctx, "graph", () => ctx.rt.engine.entra.addGroupMember(g.id, member?.id ?? ref, PS));
    },
  }),
  command({
    name: "Remove-MgGroupMemberDirectoryObjectByRef",
    module: GROUPS,
    kind: "Simulated",
    synopsis: "Removes a member from a cloud group.",
    params: [p.str("GroupId", { mandatory: true, aliases: ["Id"] }), p.str("DirectoryObjectId", { mandatory: true })],
    supportsShouldProcess: true,
    end(ctx, params) {
      graphSession(ctx, WRITE_MEMBERS);
      const g = requireGroup(ctx, params.GroupId);
      const ref = toStr(params.DirectoryObjectId);
      const t = world(ctx).entra;
      const member = findCloudUser(t, ref) ?? findCloudGroup(t, ref);
      if (!ctx.shouldProcess(g.displayName, "Remove-MgGroupMemberDirectoryObjectByRef")) return;
      cloudCall(ctx, "graph", () => ctx.rt.engine.entra.removeGroupMember(g.id, member?.id ?? ref, PS));
    },
  }),
  command({
    name: "Get-MgSubscribedSku",
    module: DIR,
    kind: "Simulated",
    synopsis: "Lists the tenant's licence subscriptions with seats used.",
    params: [],
    end(ctx) {
      graphSession(ctx, READ_ORG);
      const t = world(ctx).entra;
      for (const sku of t.skus) {
        const c = skuCounts(t, sku);
        ctx.emit(
          PSObject.from(
            {
              SkuId: sku.skuId,
              SkuPartNumber: sku.skuPartNumber,
              ConsumedUnits: c.assigned,
              PrepaidUnits: PSObject.from({ Enabled: sku.seats, Suspended: 0, Warning: 0 }, [UNIT("LicenseUnitsDetail")], { toStringValue: `Enabled: ${sku.seats}` }),
              CapabilityStatus: "Enabled",
              AppliesTo: "User",
              ServicePlans: sku.servicePlans.map((sp) => PSObject.from({ ServicePlanName: sp, ProvisioningStatus: "Success", AppliesTo: "User" }, [UNIT("ServicePlanInfo")], { toStringValue: sp })),
            },
            [UNIT("SubscribedSku")],
            { display: ["SkuPartNumber", "SkuId", "ConsumedUnits", "PrepaidUnits", "CapabilityStatus"], view: "table" },
          ),
        );
      }
    },
  }),
  command({
    name: "Get-MgUserLicenseDetail",
    module: USERS,
    kind: "Simulated",
    synopsis: "Lists a user's active licences and their service plans.",
    params: [p.str("UserId", { position: 0, mandatory: true, aliases: ["Id"], pipelineByName: true })],
    process(ctx, params) {
      graphSession(ctx, READ_USERS);
      const t = world(ctx).entra;
      const u = requireUser(ctx, params.UserId);
      for (const l of licencesOf(t, u.id).filter((x) => x.active)) {
        ctx.emit(
          PSObject.from(
            {
              Id: stableGuid(`licence:${u.id}:${l.sku.skuId}`),
              SkuId: l.sku.skuId,
              SkuPartNumber: l.sku.skuPartNumber,
              ServicePlans: l.sku.servicePlans.map((sp) => PSObject.from({ ServicePlanName: sp, ProvisioningStatus: "Success", AppliesTo: "User" }, [UNIT("ServicePlanInfo")], { toStringValue: `${sp} (${SERVICE_PLAN_NAMES[sp] ?? sp})` })),
            },
            [UNIT("LicenseDetails")],
            { display: ["Id", "SkuId", "SkuPartNumber"], view: "table" },
          ),
        );
      }
    },
  }),
  command({
    name: "Set-MgUserLicense",
    module: USERS,
    kind: "Simulated",
    synopsis: "Adds or removes direct licence assignments for a user.",
    notes: "Both parameters are required; pass @() for the one you don't need. Licences inherited from a group can't be removed here.",
    examples: [{ code: "$e3 = Get-MgSubscribedSku | Where-Object SkuPartNumber -eq 'SPE_E3'\nSet-MgUserLicense -UserId sam.lee@northstarlabs.onmicrosoft.com -AddLicenses @(@{ SkuId = $e3.SkuId }) -RemoveLicenses @()", remarks: "A direct Microsoft 365 E3 assignment." }],
    params: [p.str("UserId", { position: 0, mandatory: true, aliases: ["Id"], pipelineByName: true }), p.objs("AddLicenses", { mandatory: true }), p.objs("RemoveLicenses", { mandatory: true })],
    supportsShouldProcess: true,
    process(ctx, params) {
      graphSession(ctx, WRITE_LICENCES);
      const u = requireUser(ctx, params.UserId);
      if (!ctx.shouldProcess(u.userPrincipalName, "Set-MgUserLicense")) return;
      for (const item of asArray(params.AddLicenses)) {
        const sku = item instanceof PSHashtable ? toStr(item.get("SkuId") ?? "") : toStr(item);
        if (sku) cloudCall(ctx, "graph", () => ctx.rt.engine.entra.setLicence(u.id, sku, true, PS));
      }
      for (const item of asArray(params.RemoveLicenses)) {
        const sku = item instanceof PSHashtable ? toStr(item.get("SkuId") ?? "") : toStr(item);
        if (sku) cloudCall(ctx, "graph", () => ctx.rt.engine.entra.setLicence(u.id, sku, false, PS));
      }
      const after = world(ctx).entra.users[u.id];
      if (after) ctx.emit(userObject(world(ctx).entra, after, null));
    },
  }),
  command({
    name: "Get-MgDirectoryRole",
    module: DIR,
    kind: "Simulated",
    synopsis: "Lists activated directory roles (roles with at least one member).",
    params: [p.str("DirectoryRoleId", { position: 0, aliases: ["Id"] }), p.str("Filter")],
    end(ctx, params) {
      graphSession(ctx, READ_ROLES);
      const t = world(ctx).entra;
      const active = DIRECTORY_ROLES.filter((r) => t.roleAssignments.some((a) => a.role === r.name));
      const records = active.map((r) => ({ Id: roleId(r.name), DisplayName: r.name, RoleTemplateId: stableGuid(`roleTemplate:${r.name}`), Description: r.perms === "*" ? "Can manage all aspects of Microsoft Entra ID and Microsoft services that use Microsoft Entra identities." : `Lab permissions: ${r.perms.join(", ") || "sync administration"}.` }));
      const list = filterBy(ctx, records.filter((r) => params.DirectoryRoleId === undefined || r.Id === toStr(params.DirectoryRoleId)), params.Filter, (r) => r);
      for (const r of list) ctx.emit(PSObject.from(r, [UNIT("DirectoryRole")], { display: ["DisplayName", "Id", "Description"], view: "table" }));
    },
  }),
  command({
    name: "Get-MgDirectoryRoleMember",
    module: DIR,
    kind: "Simulated",
    synopsis: "Lists the members of an activated directory role.",
    examples: [{ code: "$role = Get-MgDirectoryRole -Filter \"displayName eq 'Global Administrator'\"\nGet-MgDirectoryRoleMember -DirectoryRoleId $role.Id | ForEach-Object { $_.AdditionalProperties.userPrincipalName }", remarks: "Who holds Global Administrator." }],
    params: [p.str("DirectoryRoleId", { position: 0, mandatory: true, aliases: ["Id"] })],
    end(ctx, params) {
      graphSession(ctx, READ_ROLES);
      const t = world(ctx).entra;
      const role = DIRECTORY_ROLES.find((r) => roleId(r.name) === toStr(params.DirectoryRoleId) || r.name.toLowerCase() === toStr(params.DirectoryRoleId).toLowerCase());
      if (!role) graphFail(ctx, "NotFound", "Request_ResourceNotFound", `Resource '${toStr(params.DirectoryRoleId)}' does not exist or one of its queried reference-property objects are not present.`);
      for (const a of t.roleAssignments.filter((x) => x.role === role?.name && !t.users[x.principalId]?.deletedAt)) ctx.emit(directoryObject(t, a.principalId));
    },
  }),
  command({
    name: "Get-MgIdentityConditionalAccessPolicy",
    module: SIGNINS,
    kind: "Simulated",
    synopsis: "Lists Conditional Access policies and their conditions.",
    examples: [{ code: "Get-MgIdentityConditionalAccessPolicy | Format-List DisplayName,State,Conditions,GrantControls", remarks: "Each policy's conditions and controls." }],
    params: [p.str("ConditionalAccessPolicyId", { position: 0, aliases: ["Id"] }), p.str("Filter")],
    end(ctx, params) {
      graphSession(ctx, READ_POLICY);
      const t = world(ctx).entra;
      let list = t.policies;
      if (params.ConditionalAccessPolicyId !== undefined) {
        list = list.filter((x) => x.id === toStr(params.ConditionalAccessPolicyId));
        if (!list.length) graphFail(ctx, "NotFound", "Request_ResourceNotFound", `Conditional Access policy '${toStr(params.ConditionalAccessPolicyId)}' wasn't found.`);
      }
      for (const pol of filterBy(ctx, list, params.Filter, (x) => ({ id: x.id, displayName: x.name, state: x.state }))) ctx.emit(policyObject(t, pol));
    },
  }),
  command({
    name: "Update-MgIdentityConditionalAccessPolicy",
    module: SIGNINS,
    kind: "Simulated",
    synopsis: "Changes a Conditional Access policy's state (enabled, disabled or report-only).",
    notes: "Turning a block policy off or to report-only affects every user it covers. For one person, use the policy's exclusion group.",
    params: [p.str("ConditionalAccessPolicyId", { position: 0, mandatory: true, aliases: ["Id"] }), p.str("State", { mandatory: true, validateSet: ["enabled", "disabled", "enabledForReportingButNotEnforced"] })],
    supportsShouldProcess: true,
    end(ctx, params) {
      graphSession(ctx, ["Policy.ReadWrite.ConditionalAccess"]);
      const t = world(ctx).entra;
      const id = toStr(params.ConditionalAccessPolicyId);
      const pol = t.policies.find((x) => x.id === id || x.name.toLowerCase() === id.toLowerCase());
      if (!pol) graphFail(ctx, "NotFound", "Request_ResourceNotFound", `Conditional Access policy '${id}' wasn't found.`);
      if (!ctx.shouldProcess(pol?.name ?? id, "Update-MgIdentityConditionalAccessPolicy")) return;
      cloudCall(ctx, "graph", () => ctx.rt.engine.entra.updatePolicy(pol?.id ?? id, { state: toStr(params.State) as CaPolicy["state"] }, PS));
    },
  }),
  command({
    name: "Get-MgAuditLogSignIn",
    module: REPORTS,
    kind: "Simulated",
    synopsis: "Reads the Entra ID sign-in log (newest first).",
    notes: "Needs AuditLog.Read.All and a role that can read reports (Reports Reader, Security Administrator, Global Reader...). -Filter takes OData, e.g. \"userPrincipalName eq 'x'\" or \"status/errorCode ne 0\".",
    examples: [
      { code: "Get-MgAuditLogSignIn -Filter \"status/errorCode ne 0\" -Top 10 | Format-Table CreatedDateTime,UserPrincipalName,AppDisplayName,@{n='Error';e={$_.Status.ErrorCode}}", remarks: "Recent failures with their error codes." },
      { code: "(Get-MgAuditLogSignIn -Top 1 -Filter \"userPrincipalName eq 'pshah@northstar.test'\").AppliedConditionalAccessPolicies", remarks: "Which policies applied." },
    ],
    params: [p.str("SignInId", { position: 0, aliases: ["Id"] }), p.str("Filter"), p.int("Top"), p.sw("All")],
    end(ctx, params) {
      graphSession(ctx, ["AuditLog.Read.All"]);
      const t = world(ctx).entra;
      const me = actor(ctx);
      const access = entraAuthorize(t, me.id, "logs.read");
      if (!access.allowed) graphFail(ctx, "AccessDenied", "Authorization_RequestDenied", "Insufficient privileges to complete the operation.", access.reason);
      let list = t.signIns.slice().reverse();
      if (params.SignInId !== undefined) list = list.filter((s) => stableGuid(`signin:${s.seq}`) === toStr(params.SignInId));
      list = filterBy(ctx, list, params.Filter, (s) => ({ userPrincipalName: s.userPrincipalName, appDisplayName: s.app, ipAddress: s.ip, createdDateTime: s.at, conditionalAccessStatus: s.caStatus, status: { errorCode: s.errorCode ?? 0 }, location: { city: s.location, countryOrRegion: s.country } }));
      for (const s of page(list, params, 1000)) ctx.emit(signInObject(t, s));
    },
  }),
  command({
    name: "Get-MgApplication",
    module: APPS,
    kind: "Simulated",
    synopsis: "Lists app registrations and their client secrets' expiry dates.",
    examples: [{ code: "Get-MgApplication | ForEach-Object { foreach ($s in $_.PasswordCredentials) { [pscustomobject]@{ App = $_.DisplayName; Secret = $s.DisplayName; Expires = $s.EndDateTime } } }", remarks: "Secrets and when they expire." }],
    params: [p.str("ApplicationId", { position: 0, aliases: ["Id"] }), p.str("Filter")],
    end(ctx, params) {
      graphSession(ctx, READ_APPS);
      const t = world(ctx).entra;
      const list = filterBy(ctx, t.appRegistrations.filter((a) => params.ApplicationId === undefined || a.id === toStr(params.ApplicationId) || a.appId === toStr(params.ApplicationId)), params.Filter, (a) => ({ displayName: a.name, appId: a.appId, id: a.id }));
      for (const a of list) {
        ctx.emit(
          PSObject.from(
            {
              Id: a.id,
              AppId: a.appId,
              DisplayName: a.name,
              CreatedDateTime: new Date(a.created),
              SignInAudience: "AzureADMyOrg",
              PasswordCredentials: a.secrets.map((s) => PSObject.from({ DisplayName: s.displayName, KeyId: s.id, EndDateTime: new Date(s.expires), Hint: s.id.slice(0, 3) }, [UNIT("PasswordCredential")], { toStringValue: `${s.displayName} (expires ${s.expires.slice(0, 10)})` })),
            },
            [UNIT("Application")],
            { display: ["DisplayName", "Id", "AppId", "SignInAudience"], view: "table" },
          ),
        );
      }
    },
  }),
  command({
    name: "Add-MgApplicationPassword",
    module: APPS,
    kind: "Simulated",
    synopsis: "Adds a client secret to an app registration. The secret value is shown once, in SecretText.",
    description: "The lifetime comes from -PasswordCredential @{ EndDateTime = ... } (rounded to whole months, 1 to 24), and defaults to 6 months. Needs Application.ReadWrite.All and an app-administrator role.",
    examples: [
      { code: "$app = Get-MgApplication -Filter \"displayName eq 'Northstar HR Integration'\"\n$s = Add-MgApplicationPassword -ApplicationId $app.Id -PasswordCredential @{ DisplayName = 'HR feed 2027'; EndDateTime = (Get-Date).AddMonths(12) }\n$s.SecretText", remarks: "A 12-month secret; copy SecretText now, it can't be read again." },
    ],
    params: [p.str("ApplicationId", { mandatory: true, position: 0, aliases: ["Id"] }), p.hash("PasswordCredential")],
    supportsShouldProcess: true,
    end(ctx, params) {
      graphSession(ctx, ["Application.ReadWrite.All", "Directory.ReadWrite.All"]);
      const t = world(ctx).entra;
      const id = toStr(params.ApplicationId);
      const reg = t.appRegistrations.find((a) => a.id === id || a.appId === id);
      if (!reg) return ctx.terminate(ctx.error(`[Request_ResourceNotFound] : Resource '${id}' does not exist or one of its queried reference-property objects are not present.`, { category: "ObjectNotFound", errorId: "Request_ResourceNotFound,Microsoft.Graph.PowerShell.Cmdlets.AddMgApplicationPassword_AddExpanded" }));
      const cred = params.PasswordCredential instanceof PSHashtable ? params.PasswordCredential : null;
      const name = cred ? toStr(cred.get("DisplayName") ?? cred.get("displayName") ?? "Client secret") : "Client secret";
      const end = cred ? (cred.get("EndDateTime") ?? cred.get("endDateTime")) : undefined;
      const endMs = end instanceof Date ? end.getTime() : end !== undefined && !isNull(end) ? Date.parse(toStr(end)) : NaN;
      const months = Number.isFinite(endMs) ? Math.min(24, Math.max(1, Math.round((endMs - ctx.rt.engine.now()) / (30.44 * 86_400_000)))) : 6;
      if (!ctx.shouldProcess(reg.name, `Add-MgApplicationPassword (${months} months)`)) return;
      const r = cloudCall(ctx, "graph", () => ctx.rt.engine.entra.addAppSecret(reg.id, name, months, PS));
      if (!r || isWhatIf(r)) return;
      const added = r.app.secrets[r.app.secrets.length - 1];
      ctx.emit(PSObject.from({ DisplayName: added.displayName, KeyId: added.id, StartDateTime: new Date(ctx.rt.engine.now()), EndDateTime: new Date(added.expires), Hint: r.secretText.slice(0, 3), SecretText: r.secretText }, [UNIT("PasswordCredential")], { view: "list" }));
    },
  }),
  command({
    name: "Remove-MgApplicationPassword",
    module: APPS,
    kind: "Simulated",
    synopsis: "Removes a client secret from an app registration by its KeyId.",
    examples: [{ code: "$app = Get-MgApplication -Filter \"displayName eq 'Payroll export'\"\n$old = $app.PasswordCredentials | Where-Object EndDateTime -lt (Get-Date)\nRemove-MgApplicationPassword -ApplicationId $app.Id -KeyId $old.KeyId", remarks: "Removes the expired secret." }],
    params: [p.str("ApplicationId", { mandatory: true, position: 0, aliases: ["Id"] }), p.str("KeyId", { mandatory: true })],
    supportsShouldProcess: true,
    end(ctx, params) {
      graphSession(ctx, ["Application.ReadWrite.All", "Directory.ReadWrite.All"]);
      const t = world(ctx).entra;
      const id = toStr(params.ApplicationId);
      const reg = t.appRegistrations.find((a) => a.id === id || a.appId === id);
      if (!reg) return ctx.terminate(ctx.error(`[Request_ResourceNotFound] : Resource '${id}' does not exist or one of its queried reference-property objects are not present.`, { category: "ObjectNotFound", errorId: "Request_ResourceNotFound,Microsoft.Graph.PowerShell.Cmdlets.RemoveMgApplicationPassword_RemoveExpanded" }));
      const key = toStr(params.KeyId);
      if (!reg.secrets.some((s) => s.id === key)) return ctx.terminate(ctx.error(`[CannotDeleteNonexistentCredential] : No password credential with KeyId ${key} on ${reg.name}.`, { category: "ObjectNotFound", errorId: "CannotDeleteNonexistentCredential" }));
      if (!ctx.shouldProcess(reg.name, `Remove-MgApplicationPassword ${key}`)) return;
      cloudCall(ctx, "graph", () => ctx.rt.engine.entra.removeAppSecret(reg.id, key, PS));
    },
  }),
  command({
    name: "Get-MgServicePrincipal",
    module: APPS,
    kind: "Simulated",
    synopsis: "Lists enterprise applications (service principals), including whether assignment is required.",
    params: [p.str("ServicePrincipalId", { position: 0, aliases: ["Id"] }), p.str("Filter")],
    end(ctx, params) {
      graphSession(ctx, READ_APPS);
      const t = world(ctx).entra;
      const list = filterBy(ctx, t.apps.filter((a) => params.ServicePrincipalId === undefined || a.id === toStr(params.ServicePrincipalId)), params.Filter, (a) => ({ displayName: a.name, appId: a.appId, id: a.id, appRoleAssignmentRequired: a.assignmentRequired }));
      for (const a of list) {
        ctx.emit(
          PSObject.from(
            { Id: a.id, AppId: a.appId, DisplayName: a.name, AppRoleAssignmentRequired: a.assignmentRequired, AccountEnabled: true, PublisherName: a.publisher, ServicePrincipalType: "Application" },
            [UNIT("ServicePrincipal")],
            { display: ["DisplayName", "Id", "AppId", "AppRoleAssignmentRequired"], view: "table" },
          ),
        );
      }
    },
  }),
];

// --------------------------------------------------------------- ADSync
function onSyncServer(ctx: CmdContext): void {
  const server = computerByName(world(ctx), SYNC_SERVER_NAME);
  if (!server || ctx.rt.computer.toLowerCase() !== server.cn.toLowerCase()) {
    ctx.terminate(
      ctx.error(`The term '${ctx.name}' is not recognized as a name of a cmdlet, function, script file, or executable program.\nLab hint: the ADSync module is installed only on the Entra Connect server. Run it there: Invoke-Command -ComputerName ${SYNC_SERVER_NAME} { ${ctx.name}${ctx.name === "Start-ADSyncSyncCycle" ? " -PolicyType Delta" : ""} }`, {
        category: "ObjectNotFound",
        errorId: "CommandNotFoundException",
        exceptionType: "System.Management.Automation.CommandNotFoundException",
      }),
    );
  }
}

function span(minutes: number): TimeSpanValue {
  return new TimeSpanValue(minutes * 60_000);
}

function runResult(r: SyncRun): PSObject {
  return PSObject.from(
    {
      RunNumber: r.id,
      ConnectorName: "northstar.test",
      RunProfileName: `${r.kind === "Initial" ? "Full" : "Delta"} Synchronization`,
      Result: r.status,
      StartDate: new Date(r.start),
      EndDate: new Date(Date.parse(r.start) + 42_000),
      Trigger: r.trigger,
      Adds: r.adds,
      Updates: r.updates,
      Deletes: r.deletes,
      ExportErrors: r.errors,
      Details: r.message,
    },
    ["Microsoft.IdentityManagement.PowerShell.ObjectModel.RunHistory"],
    { display: ["RunNumber", "RunProfileName", "Result", "StartDate", "Adds", "Updates", "Deletes", "ExportErrors"], view: "table" },
  );
}

const ADSYNC_COMMANDS: CommandDef[] = [
  command({
    name: "Start-ADSyncSyncCycle",
    module: ADSYNC,
    kind: "Simulated",
    synopsis: "Starts an Entra Connect sync cycle (Delta or Initial) on NS-SYNC01.",
    notes: "Only on NS-SYNC01, as an account with rights on the sync server (Infrastructure Administrator or Global Administrator persona).",
    examples: [{ code: "Invoke-Command -ComputerName NS-SYNC01 { Start-ADSyncSyncCycle -PolicyType Delta }", remarks: "Push a directory change to Entra ID now instead of waiting up to 30 minutes." }],
    params: [p.str("PolicyType", { position: 0, validateSet: ["Delta", "Initial"] })],
    supportsShouldProcess: true,
    end(ctx, params) {
      onSyncServer(ctx);
      const kind = toStr(params.PolicyType ?? "Delta") === "Initial" ? "Initial" : "Delta";
      if (!ctx.shouldProcess(SYNC_SERVER_NAME, `Start-ADSyncSyncCycle (${kind})`)) return;
      const run = done(cloudCall(ctx, "plain", () => ctx.rt.engine.entra.runSync(kind, PS)));
      if (!run) return;
      ctx.emit(PSObject.from({ Result: "Success" }, ["Microsoft.IdentityManagement.PowerShell.ObjectModel.SchedulerOperationStatus"], { view: "table" }));
      if (run.status !== "success") ctx.writeWarning(`The cycle ran but ended with '${run.status}': ${run.message} (Get-ADSyncRunProfileResult shows the history.)`);
    },
  }),
  command({
    name: "Get-ADSyncScheduler",
    module: ADSYNC,
    kind: "Simulated",
    synopsis: "Shows the Entra Connect sync scheduler: interval, next run and whether it's enabled.",
    params: [],
    end(ctx) {
      onSyncServer(ctx);
      const s = world(ctx).entra.sync;
      ctx.emit(
        PSObject.from(
          {
            AllowedSyncCycleInterval: span(30),
            CurrentlyEffectiveSyncCycleInterval: span(s.intervalMinutes),
            CustomizedSyncCycleInterval: s.intervalMinutes === 30 ? null : span(s.intervalMinutes),
            NextSyncCyclePolicyType: "Delta",
            NextSyncCycleStartTimeInUTC: new Date(s.nextRunAt),
            PurgeRunHistoryInterval: new TimeSpanValue(7 * 86_400_000),
            SyncCycleEnabled: s.schedulerEnabled,
            MaintenanceEnabled: true,
            StagingModeEnabled: false,
            SchedulerSuspended: false,
            SyncCycleInProgress: false,
          },
          ["Microsoft.IdentityManagement.PowerShell.ObjectModel.SchedulerSettings"],
          { view: "list" },
        ),
      );
    },
  }),
  command({
    name: "Set-ADSyncScheduler",
    module: ADSYNC,
    kind: "Simulated",
    synopsis: "Turns the sync scheduler on or off, or changes its interval (30 minutes minimum).",
    params: [p.bool("SyncCycleEnabled"), p.span("CustomizedSyncCycleInterval")],
    supportsShouldProcess: true,
    end(ctx, params) {
      onSyncServer(ctx);
      const changes = {
        ...(params.SyncCycleEnabled !== undefined ? { enabled: boolParam(params.SyncCycleEnabled) } : {}),
        ...(params.CustomizedSyncCycleInterval instanceof TimeSpanValue ? { intervalMinutes: Math.round(params.CustomizedSyncCycleInterval.ms / 60_000) } : {}),
      };
      if (!ctx.shouldProcess(SYNC_SERVER_NAME, "Set-ADSyncScheduler")) return;
      cloudCall(ctx, "plain", () => ctx.rt.engine.entra.setScheduler(changes, PS));
    },
  }),
  command({
    name: "Get-ADSyncRunProfileResult",
    module: ADSYNC,
    kind: "Simulated",
    synopsis: "Shows recent sync run history (newest first).",
    params: [p.int("NumberRequested")],
    end(ctx, params) {
      onSyncServer(ctx);
      const runs = world(ctx).entra.sync.runs.slice(0, params.NumberRequested === undefined ? 20 : Number(params.NumberRequested));
      for (const r of runs) ctx.emit(runResult(r));
    },
  }),
];

// ------------------------------------------------------------- lab tools
const APP_KEYS = ["exchange", "teams", "sharepoint", "hr", "azure", "graph"];
const LOCATIONS = SIGN_IN_LOCATIONS.map((l) => l.id);

const LAB_CLOUD_COMMANDS: CommandDef[] = [
  command({
    name: "Test-LabCloudSignIn",
    module: LAB,
    kind: "Simulated",
    synopsis: "Simulates a user signing in to a Microsoft 365 app from a location, and shows how Entra ID decided.",
    notes: "Lab-only. Recorded in the sign-in log and the audit trail (tickets use it as evidence). Simulated: no real MFA prompt or token.",
    examples: [
      { code: "Test-LabCloudSignIn -UserPrincipalName lfischer@northstar.test -Application teams", remarks: "Can the new starter use Teams?" },
      { code: "Test-LabCloudSignIn ldavies@northstar.test -Application exchange -Location france | Format-List", remarks: "A travelling user's email access." },
    ],
    params: [
      p.str("UserPrincipalName", { position: 0, mandatory: true }),
      p.str("Application", { validateSet: APP_KEYS }),
      p.str("Location", { validateSet: LOCATIONS }),
      p.str("ClientApp", { validateSet: ["browser", "modern", "eas", "legacy"] }),
      p.str("Device", { validateSet: ["hybrid", "unmanaged"] }),
    ],
    end(ctx, params) {
      const e = ctx.rt.engine.entra.testSignIn(
        {
          upn: toStr(params.UserPrincipalName),
          app: toStr(params.Application ?? "exchange"),
          location: toStr(params.Location ?? "london"),
          clientApp: toStr(params.ClientApp ?? "modern") as ClientAppType,
          device: toStr(params.Device ?? "hybrid") as DeviceState,
        },
        PS,
      );
      ctx.emit(
        PSObject.from(
          {
            UserPrincipalName: toStr(params.UserPrincipalName),
            Application: e.app?.name ?? toStr(params.Application ?? "exchange"),
            Location: `${e.location.name} (${e.location.ip})`,
            SignIn: e.signIn,
            Access: e.access,
            ErrorCode: e.errorCode,
            Reason: e.reason,
            Policies: e.policies.filter((x) => x.outcome !== "notApplied" && x.outcome !== "notEnabled").map((x) => `${x.name}: ${x.outcome}`),
            Steps: e.steps.map((s) => `${s.passed ? "[ok]" : "[x]"} ${s.label}: ${s.detail}`),
          },
          ["NorthstarLab.CloudSignInResult"],
          { display: ["UserPrincipalName", "Application", "SignIn", "Access", "ErrorCode", "Reason"], view: "list" },
        ),
      );
    },
  }),
];

export const GRAPH_ALL_COMMANDS: CommandDef[] = [...GRAPH_COMMANDS, ...ADSYNC_COMMANDS, ...LAB_CLOUD_COMMANDS];
