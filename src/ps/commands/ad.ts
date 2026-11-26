// Simulated ActiveDirectory module. Every cmdlet reads or changes the shared
// Northstar Labs directory through the LabEngine; nothing here talks to a
// real domain controller.

import {
  accountState,
  containerDnOf,
  directGroups,
  dnOf,
  getObject,
  groupMembers,
  objectsInContainer,
  primaryGroupOf,
  resolveContainer,
  resolveIdentity,
} from "../../lab/directory";
import { LabError, type NewUserInput, type UserChanges } from "../../lab/engine";
import type { ComputerObject, Container, DirectoryObject, GroupObject, UserObject, World } from "../../lab/types";
import { AdFilterError, evaluateFilter, parseAdFilter, type AttributeBag } from "../ad-filter";
import type { ErrorCategory } from "../errors";
import type { CmdContext, CommandDef, Params } from "../runtime";
import { enumerate, isEnumerable, isNull, PSHashtable, PSObject, ScriptBlockValue, SecureStringValue, TimeSpanValue, toStr } from "../values";
import { asArray, command, p } from "./helpers";
import { computerByName, endpointOf, locateDomainController } from "../../lab/infra";

const AD = "Northstar.ActiveDirectory";
const T = "NorthstarLab.ActiveDirectory";

const date = (iso: string | null | undefined) => (iso ? new Date(iso) : null);

function canonicalName(world: World, dn: string): string {
  const parts = dn.split(/,(?=(?:CN|OU|DC)=)/i);
  const dcs = parts.filter((x) => /^DC=/i.test(x)).map((x) => x.slice(3));
  const rest = parts.filter((x) => !/^DC=/i.test(x)).map((x) => x.replace(/^(CN|OU)=/i, "")).reverse();
  void world;
  return `${dcs.join(".")}/${rest.join("/")}`;
}

type Getter<T> = (world: World, obj: T, now: number) => unknown;

const USER_DEFAULT = ["DistinguishedName", "Enabled", "GivenName", "Name", "ObjectClass", "ObjectGUID", "SamAccountName", "SID", "Surname", "UserPrincipalName"];

const USER_PROPS: Record<string, Getter<UserObject>> = {
  DistinguishedName: (w, u) => dnOf(w, u.id),
  Enabled: (_w, u) => u.enabled,
  GivenName: (_w, u) => u.givenName ?? null,
  Name: (_w, u) => u.cn,
  ObjectClass: () => "user",
  ObjectGUID: (_w, u) => u.id,
  SamAccountName: (_w, u) => u.sam,
  SID: (_w, u) => u.sid,
  Surname: (_w, u) => u.surname ?? null,
  UserPrincipalName: (_w, u) => u.upn || null,
  AccountExpirationDate: (_w, u) => date(u.accountExpires),
  AccountLockoutTime: (w, u, now) => (accountState(w, u, now).lockedOut ? date(u.lockoutTime) : null),
  adminCount: (_w, u) => (u.adminCount ? 1 : null),
  BadLogonCount: (_w, u) => u.badPwdCount,
  badPwdCount: (_w, u) => u.badPwdCount,
  CannotChangePassword: (_w, u) => u.cannotChangePassword,
  CanonicalName: (w, u) => canonicalName(w, dnOf(w, u.id)),
  City: (_w, u) => u.city ?? null,
  CN: (_w, u) => u.cn,
  Company: (_w, u) => u.company ?? null,
  Created: (_w, u) => date(u.created),
  Department: (_w, u) => u.department ?? null,
  Description: (_w, u) => u.description ?? null,
  DisplayName: (_w, u) => u.displayName ?? null,
  EmailAddress: (_w, u) => u.mail ?? null,
  EmployeeID: (_w, u) => u.employeeId ?? null,
  LastBadPasswordAttempt: (_w, u) => date(u.lastBadPassword),
  LastLogonDate: (_w, u) => date(u.lastLogon),
  LockedOut: (w, u, now) => accountState(w, u, now).lockedOut,
  logonCount: (_w, u) => u.logonCount,
  mail: (_w, u) => u.mail ?? null,
  Manager: (w, u) => (u.managerId && w.users[u.managerId] ? dnOf(w, u.managerId) : null),
  MemberOf: (w, u) => directGroups(w, u.id).map((g) => dnOf(w, g.id)),
  Modified: (_w, u) => date(u.modified),
  Office: (_w, u) => u.office ?? null,
  OfficePhone: (_w, u) => u.phone ?? null,
  PasswordExpired: (w, u, now) => accountState(w, u, now).passwordExpired,
  PasswordLastSet: (_w, u) => date(u.pwdLastSet),
  PasswordNeverExpires: (_w, u) => u.passwordNeverExpires,
  PasswordNotRequired: () => false,
  PrimaryGroup: (w, u) => {
    const g = primaryGroupOf(w, u);
    return g ? dnOf(w, g.id) : null;
  },
  ProtectedFromAccidentalDeletion: () => false,
  telephoneNumber: (_w, u) => u.phone ?? null,
  Title: (_w, u) => u.title ?? null,
  whenChanged: (_w, u) => date(u.modified),
  whenCreated: (_w, u) => date(u.created),
};

const GROUP_DEFAULT = ["DistinguishedName", "GroupCategory", "GroupScope", "Name", "ObjectClass", "ObjectGUID", "SamAccountName", "SID"];

const GROUP_PROPS: Record<string, Getter<GroupObject>> = {
  DistinguishedName: (w, g) => dnOf(w, g.id),
  GroupCategory: (_w, g) => g.category,
  GroupScope: (_w, g) => g.scope,
  Name: (_w, g) => g.cn,
  ObjectClass: () => "group",
  ObjectGUID: (_w, g) => g.id,
  SamAccountName: (_w, g) => g.sam,
  SID: (_w, g) => g.sid,
  adminCount: (_w, g) => (g.adminCount ? 1 : null),
  CanonicalName: (w, g) => canonicalName(w, dnOf(w, g.id)),
  CN: (_w, g) => g.cn,
  Created: (_w, g) => date(g.created),
  Description: (_w, g) => g.description ?? null,
  DisplayName: (_w, g) => g.cn,
  mail: (_w, g) => g.mail ?? null,
  ManagedBy: (w, g) => (g.managedById && getObject(w, g.managedById) ? dnOf(w, g.managedById) : null),
  Members: (w, g) => g.memberIds.filter((id) => getObject(w, id)).map((id) => dnOf(w, id)),
  MemberOf: (w, g) => directGroups(w, g.id).map((x) => dnOf(w, x.id)),
  Modified: (_w, g) => date(g.modified),
  ProtectedFromAccidentalDeletion: (_w, g) => Boolean(g.builtin),
  whenChanged: (_w, g) => date(g.modified),
  whenCreated: (_w, g) => date(g.created),
};

const COMPUTER_DEFAULT = ["DistinguishedName", "DNSHostName", "Enabled", "Name", "ObjectClass", "ObjectGUID", "SamAccountName", "SID", "UserPrincipalName"];

const COMPUTER_PROPS: Record<string, Getter<ComputerObject>> = {
  DistinguishedName: (w, c) => dnOf(w, c.id),
  DNSHostName: (_w, c) => c.dnsHostName,
  Enabled: (_w, c) => c.enabled,
  Name: (_w, c) => c.cn,
  ObjectClass: () => "computer",
  ObjectGUID: (_w, c) => c.id,
  SamAccountName: (_w, c) => c.sam,
  SID: (_w, c) => c.sid,
  UserPrincipalName: () => null,
  CanonicalName: (w, c) => canonicalName(w, dnOf(w, c.id)),
  CN: (_w, c) => c.cn,
  Created: (_w, c) => date(c.created),
  Description: (_w, c) => c.description ?? null,
  IPv4Address: () => null,
  LastLogonDate: (_w, c) => date(c.lastLogon),
  Location: (_w, c) => c.location ?? null,
  ManagedBy: (w, c) => (c.managedById && getObject(w, c.managedById) ? dnOf(w, c.managedById) : null),
  MemberOf: (w, c) => directGroups(w, c.id).map((g) => dnOf(w, g.id)),
  Modified: (_w, c) => date(c.modified),
  OperatingSystem: (_w, c) => c.os,
  OperatingSystemVersion: (_w, c) => c.osVersion,
  PasswordLastSet: (_w, c) => date(c.pwdLastSet),
  PrimaryGroup: (w, c) => {
    const g = primaryGroupOf(w, c);
    return g ? dnOf(w, g.id) : null;
  },
  whenChanged: (_w, c) => date(c.modified),
  whenCreated: (_w, c) => date(c.created),
};

function propertyList(table: Record<string, unknown>, defaults: string[], requested: unknown): string[] {
  const names = new Set(defaults);
  for (const raw of asArray(requested).map(toStr)) {
    if (raw === "*") {
      for (const k of Object.keys(table)) names.add(k);
      continue;
    }
    const key = Object.keys(table).find((k) => k.toLowerCase() === raw.toLowerCase());
    if (!key) {
      throw new AdFilterError(`One or more properties are invalid.\nParameter name: ${raw}`);
    }
    names.add(key);
  }
  return [...names].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
}

function build<T extends { id: string }>(world: World, obj: T, table: Record<string, Getter<T>>, names: string[], now: number, typeNames: string[]): PSObject {
  const record: Record<string, unknown> = {};
  for (const name of names) record[name] = table[name](world, obj, now);
  return PSObject.from(record, typeNames, { view: "list", toStringValue: dnOf(world, obj.id) });
}

export function toADUser(world: World, user: UserObject, now: number, requested?: unknown): PSObject {
  return build(world, user, USER_PROPS, propertyList(USER_PROPS, USER_DEFAULT, requested), now, [`${T}.ADUser`, `${T}.ADAccount`, `${T}.ADPrincipal`, `${T}.ADObject`]);
}

export function toADGroup(world: World, group: GroupObject, now: number, requested?: unknown): PSObject {
  return build(world, group, GROUP_PROPS, propertyList(GROUP_PROPS, GROUP_DEFAULT, requested), now, [`${T}.ADGroup`, `${T}.ADPrincipal`, `${T}.ADObject`]);
}

export function toADComputer(world: World, computer: ComputerObject, now: number, requested?: unknown): PSObject {
  return build(world, computer, COMPUTER_PROPS, propertyList(COMPUTER_PROPS, COMPUTER_DEFAULT, requested), now, [`${T}.ADComputer`, `${T}.ADAccount`, `${T}.ADPrincipal`, `${T}.ADObject`]);
}

function toADPrincipal(world: World, obj: DirectoryObject): PSObject {
  return PSObject.from(
    { distinguishedName: dnOf(world, obj.id), name: obj.cn, objectClass: obj.kind, objectGUID: obj.id, SamAccountName: obj.sam, SID: obj.sid },
    [`${T}.ADPrincipal`, `${T}.ADObject`],
    { view: "list", toStringValue: dnOf(world, obj.id) },
  );
}

function toADAccount(world: World, obj: UserObject | ComputerObject, now: number): PSObject {
  const state = obj.kind === "user" ? accountState(world, obj, now) : null;
  return PSObject.from(
    {
      AccountExpirationDate: obj.kind === "user" ? date(obj.accountExpires) : null,
      DistinguishedName: dnOf(world, obj.id),
      Enabled: obj.enabled,
      LastLogonDate: date(obj.lastLogon),
      LockedOut: state?.lockedOut ?? false,
      Name: obj.cn,
      ObjectClass: obj.kind,
      ObjectGUID: obj.id,
      PasswordExpired: state?.passwordExpired ?? false,
      PasswordNeverExpires: obj.kind === "user" ? obj.passwordNeverExpires : false,
      SamAccountName: obj.sam,
      SID: obj.sid,
      UserPrincipalName: obj.kind === "user" ? obj.upn || null : null,
    },
    [`${T}.ADAccount`, `${T}.ADPrincipal`, `${T}.ADObject`],
    { view: "list", toStringValue: dnOf(world, obj.id) },
  );
}

function toADOU(world: World, c: Container, requested?: unknown): PSObject {
  const all = asArray(requested).map(toStr).some((x) => x === "*");
  const wanted = new Set(asArray(requested).map((x) => toStr(x).toLowerCase()));
  const record: Record<string, unknown> = {
    City: null,
    Country: null,
    DistinguishedName: containerDnOf(world, c.id),
    LinkedGroupPolicyObjects: [],
    ManagedBy: null,
    Name: c.name,
    ObjectClass: c.kind === "ou" ? "organizationalUnit" : "container",
    ObjectGUID: c.guid,
    PostalCode: null,
    State: null,
    StreetAddress: null,
  };
  if (all || wanted.has("description")) record.Description = c.description ?? null;
  if (all || wanted.has("protectedfromaccidentaldeletion")) record.ProtectedFromAccidentalDeletion = c.protectedFromDeletion;
  if (all || wanted.has("created") || wanted.has("whencreated")) record.Created = date(c.created);
  if (all || wanted.has("canonicalname")) record.CanonicalName = canonicalName(world, containerDnOf(world, c.id));
  return PSObject.from(record, [`${T}.ADOrganizationalUnit`, `${T}.ADObject`], { view: "list", toStringValue: containerDnOf(world, c.id) });
}

// ------------------------------------------------------- error mapping
const AD_EXCEPTIONS: Record<LabError["code"], { category: ErrorCategory; types: string[] }> = {
  NotFound: {
    category: "ObjectNotFound",
    types: ["Microsoft.ActiveDirectory.Management.ADIdentityNotFoundException", "Microsoft.ActiveDirectory.Management.ADIdentityResolutionException", "Microsoft.ActiveDirectory.Management.ADException", "System.InvalidOperationException", "System.SystemException", "System.Exception"],
  },
  AlreadyExists: {
    category: "ResourceExists",
    types: ["Microsoft.ActiveDirectory.Management.ADIdentityAlreadyExistsException", "Microsoft.ActiveDirectory.Management.ADException", "System.InvalidOperationException", "System.Exception"],
  },
  AccessDenied: { category: "PermissionDenied", types: ["System.UnauthorizedAccessException", "System.SystemException", "System.Exception"] },
  InvalidArgument: { category: "InvalidArgument", types: ["System.ArgumentException", "System.SystemException", "System.Exception"] },
  Constraint: { category: "InvalidOperation", types: ["Microsoft.ActiveDirectory.Management.ADException", "System.InvalidOperationException", "System.Exception"] },
  PasswordPolicy: {
    category: "InvalidData",
    types: ["Microsoft.ActiveDirectory.Management.ADPasswordComplexityException", "Microsoft.ActiveDirectory.Management.ADPasswordException", "Microsoft.ActiveDirectory.Management.ADException", "System.Exception"],
  },
  NotSupported: { category: "NotImplemented", types: ["System.NotSupportedException", "System.Exception"] },
  Unavailable: {
    category: "ResourceUnavailable",
    types: ["Microsoft.ActiveDirectory.Management.ADServerDownException", "Microsoft.ActiveDirectory.Management.ADException", "System.Exception"],
  },
};

function fail(ctx: CmdContext, error: unknown, target?: unknown): never {
  if (error instanceof LabError) {
    const map = AD_EXCEPTIONS[error.code];
    ctx.terminate(
      ctx.error(error.message, {
        category: map.category,
        exceptionType: map.types[0],
        exceptionTypes: map.types,
        errorId: `ActiveDirectoryCmdlet:${map.types[0]},Microsoft.ActiveDirectory.Management.Commands.${ctx.name.replace(/-/g, "")}`,
        target: target ?? error.target,
      }),
    );
  }
  if (error instanceof AdFilterError) {
    ctx.terminate(ctx.error(error.message, { category: "InvalidArgument", errorId: "ActiveDirectoryCmdlet:System.ArgumentException", exceptionType: "System.ArgumentException", target }));
  }
  throw error;
}

function notFound(ctx: CmdContext, world: World, identity: string): never {
  return fail(ctx, new LabError("NotFound", `Cannot find an object with identity: '${identity}' under: '${world.domain.dn}'.`, identity));
}

/** The identity text of a -Identity value (string or AD object). */
function identityText(ctx: CmdContext, value: unknown, typeLabel: string): string {
  if (isEnumerable(value)) {
    const items = enumerate(value);
    if (items.length === 1) return identityText(ctx, items[0], typeLabel);
    ctx.terminate(
      ctx.error(`Cannot convert 'System.Object[]' to the type 'Microsoft.ActiveDirectory.Management.${typeLabel}' required by parameter 'Identity'. Specified method is not supported.`, {
        category: "InvalidArgument",
        errorId: "CannotConvertArgument",
        exceptionType: "System.Management.Automation.ParameterBindingException",
      }),
    );
  }
  if (value instanceof PSObject) {
    const guid = value.get("ObjectGUID") ?? value.get("objectGUID");
    if (guid) return toStr(guid);
    const dn = value.get("DistinguishedName") ?? value.get("distinguishedName");
    if (dn) return toStr(dn);
    const sam = value.get("SamAccountName");
    if (sam) return toStr(sam);
  }
  if (isNull(value)) {
    ctx.terminate(ctx.error("Cannot validate argument on parameter 'Identity'. The argument is null. Provide a valid value for the argument, and then try running the command again.", { category: "InvalidData", errorId: "ParameterArgumentValidationError" }));
  }
  return toStr(value);
}

function resolveOrFail(ctx: CmdContext, value: unknown, kinds: DirectoryObject["kind"][], typeLabel: string): DirectoryObject {
  const world = ctx.rt.engine.world;
  const text = identityText(ctx, value, typeLabel);
  const found = resolveIdentity(world, text, kinds);
  if (!found) notFound(ctx, world, text);
  return found as DirectoryObject;
}

function resolvePath(ctx: CmdContext, value: unknown): string {
  const world = ctx.rt.engine.world;
  const container = resolveContainer(world, toStr(value));
  if (!container) {
    fail(ctx, new LabError("NotFound", "Directory object not found", toStr(value)), value);
  }
  return (container as Container).id;
}

function checkServer(ctx: CmdContext, p: Params) {
  if (p.Server === undefined) return;
  const server = toStr(p.Server).toLowerCase();
  const ok = ["ns-dc01", "ns-dc02", "ns-dc01.northstar.test", "ns-dc02.northstar.test", "northstar.test", "northstar"].includes(server);
  if (!ok) {
    ctx.terminate(ctx.error("Unable to contact the server. This may be because this server does not exist, it is currently down, or it does not have the Active Directory Web Services running.", { category: "ResourceUnavailable", errorId: "ActiveDirectoryServer:0,Microsoft.ActiveDirectory.Management.ADServerDownException", exceptionType: "Microsoft.ActiveDirectory.Management.ADServerDownException", target: p.Server }));
  }
}

function checkCredential(ctx: CmdContext, p: Params) {
  if (p.Credential !== undefined) {
    ctx.terminate(ctx.error("-Credential isn't supported: switch persona with 'Acting as' in the top bar instead. The lab never handles real credentials.", { category: "NotImplemented", errorId: "CredentialNotSupported" }));
  }
}

const common = () => [p.str("Server"), p.obj("Credential"), p.str("AuthType")];

function filterText(ctx: CmdContext, value: unknown): string {
  if (value instanceof ScriptBlockValue) return value.text;
  return toStr(value);
}

function bagFor(world: World, obj: DirectoryObject, now: number): AttributeBag {
  const bag: AttributeBag = new Map();
  const set = (keys: string[], value: unknown) => {
    for (const k of keys) bag.set(k.toLowerCase(), value);
  };
  set(["name", "cn"], obj.cn);
  set(["samaccountname"], obj.sam);
  set(["distinguishedname"], dnOf(world, obj.id));
  set(["objectguid"], obj.id);
  set(["sid", "objectsid"], obj.sid);
  set(["objectclass"], obj.kind);
  set(["created", "whencreated"], date(obj.created));
  set(["modified", "whenchanged"], date(obj.modified));
  set(["memberof"], directGroups(world, obj.id).map((g) => dnOf(world, g.id)));
  set(["description"], "description" in obj ? obj.description ?? null : null);
  if (obj.kind === "user") {
    const state = accountState(world, obj, now);
    set(["givenname"], obj.givenName ?? null);
    set(["surname", "sn"], obj.surname ?? null);
    set(["displayname"], obj.displayName ?? null);
    set(["department"], obj.department ?? null);
    set(["title"], obj.title ?? null);
    set(["office", "physicaldeliveryofficename"], obj.office ?? null);
    set(["city", "l"], obj.city ?? null);
    set(["company"], obj.company ?? null);
    set(["emailaddress", "mail"], obj.mail ?? null);
    set(["userprincipalname"], obj.upn || null);
    set(["enabled"], obj.enabled);
    set(["employeeid"], obj.employeeId ?? null);
    set(["manager"], obj.managerId && world.users[obj.managerId] ? dnOf(world, obj.managerId) : null);
    set(["lastlogondate", "lastlogontimestamp"], date(obj.lastLogon));
    set(["passwordlastset", "pwdlastset"], date(obj.pwdLastSet));
    set(["passwordneverexpires"], obj.passwordNeverExpires);
    set(["accountexpirationdate", "accountexpires"], date(obj.accountExpires));
    set(["telephonenumber", "officephone"], obj.phone ?? null);
    set(["admincount"], obj.adminCount ? 1 : null);
    set(["badpwdcount", "badlogoncount"], obj.badPwdCount);
    set(["logoncount"], obj.logonCount);
    void state;
  } else if (obj.kind === "group") {
    set(["groupscope"], obj.scope);
    set(["groupcategory"], obj.category);
    set(["mail"], obj.mail ?? null);
    set(["member", "members"], obj.memberIds.filter((id) => getObject(world, id)).map((id) => dnOf(world, id)));
    set(["admincount"], obj.adminCount ? 1 : null);
    set(["managedby"], obj.managedById && getObject(world, obj.managedById) ? dnOf(world, obj.managedById) : null);
  } else {
    set(["dnshostname"], obj.dnsHostName);
    set(["enabled"], obj.enabled);
    set(["operatingsystem"], obj.os);
    set(["operatingsystemversion"], obj.osVersion);
    set(["lastlogondate", "lastlogontimestamp"], date(obj.lastLogon));
    set(["passwordlastset", "pwdlastset"], date(obj.pwdLastSet));
    set(["location"], obj.location ?? null);
    set(["managedby"], obj.managedById && getObject(world, obj.managedById) ? dnOf(world, obj.managedById) : null);
  }
  return bag;
}

const COMPUTED_PROPERTIES = new Set(["lockedout", "passwordexpired", "accountlockouttime", "primarygroup", "canonicalname"]);

function search<T extends DirectoryObject>(ctx: CmdContext, p: Params, kind: T["kind"]): T[] {
  const world = ctx.rt.engine.world;
  const now = ctx.rt.engine.now();
  const baseId = p.SearchBase !== undefined ? resolvePath(ctx, p.SearchBase) : "domain";
  const scope = toStr(p.SearchScope ?? "Subtree").toLowerCase();
  let candidates: DirectoryObject[];
  if (scope === "base") candidates = [];
  else candidates = objectsInContainer(world, baseId, scope !== "onelevel");
  const filtered = candidates.filter((o): o is T => o.kind === kind);
  if (p.LDAPFilter !== undefined) {
    ctx.terminate(ctx.error("LDAP filters aren't supported in Northstar Labs yet. Use -Filter, for example -Filter \"Department -eq 'Finance'\".", { category: "NotImplemented", errorId: "LDAPFilterNotSupported" }));
  }
  let node;
  try {
    node = parseAdFilter(filterText(ctx, p.Filter), (name) => ctx.variable(name));
  } catch (error) {
    return fail(ctx, error, p.Filter);
  }
  const used = JSON.stringify(node).toLowerCase();
  for (const computed of COMPUTED_PROPERTIES) {
    if (used.includes(`"attribute":"${computed}"`)) {
      ctx.terminate(
        ctx.error(`${computed === "lockedout" ? "LockedOut" : computed} is calculated by the cmdlet, not stored in the directory, so it can't be used in -Filter. ${computed === "lockedout" || computed === "passwordexpired" ? "Use Search-ADAccount -LockedOut or -PasswordExpired." : "Filter on stored attributes instead."}`, { category: "InvalidArgument", errorId: "ActiveDirectoryCmdlet:System.ArgumentException", exceptionType: "System.ArgumentException" }),
      );
    }
  }
  const sample = filtered[0] ?? null;
  const knownKeys = sample ? new Set(bagFor(world, sample, now).keys()) : null;
  try {
    const out = filtered.filter((o) => evaluateFilter(node, bagFor(world, o, now), (key) => !knownKeys || knownKeys.has(key)));
    const limit = typeof p.ResultSetSize === "number" ? p.ResultSetSize : out.length;
    return out.slice(0, limit);
  } catch (error) {
    return fail(ctx, error, p.Filter);
  }
}

function emitOrFail(ctx: CmdContext, build: () => PSObject) {
  try {
    ctx.emit(build());
  } catch (error) {
    fail(ctx, error);
  }
}

const FILTER_EXAMPLES = (noun: string, sample: string) => [
  { code: `Get-${noun} -Filter "${sample}" -Properties *`, remarks: "Filter syntax is PowerShell-like: attribute, operator (-eq, -like, -ne, -gt...), value." },
];

function getCommandFor<T extends DirectoryObject>(
  noun: string,
  kind: T["kind"],
  typeLabel: string,
  convert: (world: World, obj: T, now: number, props?: unknown) => PSObject,
  synopsis: string,
  examples: { code: string; remarks: string }[],
): CommandDef {
  return command({
    name: `Get-${noun}`,
    module: AD,
    kind: "Simulated",
    synopsis,
    description: `Returns ${typeLabel} objects from the Northstar Labs directory. -Identity accepts a distinguished name, objectGUID, SID or sAMAccountName (not a display name). Extra attributes are only returned when you ask for them with -Properties.`,
    examples,
    params: [
      p.obj("Identity", { position: 0, mandatory: true, pipeline: true, sets: ["Identity"], help: "Distinguished name, GUID, SID or sAMAccountName." }),
      p.obj("Filter", { mandatory: true, sets: ["Filter"], help: "A PowerShell-style AD filter string or script block, or * for everything." }),
      p.str("LDAPFilter", { mandatory: true, sets: ["LDAPFilter"] }),
      p.strs("Properties", { aliases: ["Property"], help: "Extra attributes to load, or * for all modelled attributes." }),
      p.str("SearchBase", { sets: ["Filter", "LDAPFilter"], help: "Distinguished name of the OU to search." }),
      p.str("SearchScope", { sets: ["Filter", "LDAPFilter"], validateSet: ["Base", "OneLevel", "Subtree"] }),
      p.int("ResultSetSize", { sets: ["Filter", "LDAPFilter"] }),
      ...common(),
    ],
    defaultSet: "Filter",
    process(ctx, p) {
      checkServer(ctx, p);
      checkCredential(ctx, p);
      const world = ctx.rt.engine.world;
      const now = ctx.rt.engine.now();
      if (p.Identity !== undefined) {
        const obj = resolveOrFail(ctx, p.Identity, [kind], typeLabel) as T;
        emitOrFail(ctx, () => convert(world, obj, now, p.Properties));
        return;
      }
      try {
        propertyList(kind === "user" ? USER_PROPS : kind === "group" ? GROUP_PROPS : COMPUTER_PROPS, [], p.Properties);
      } catch (error) {
        fail(ctx, error);
      }
      for (const obj of search<T>(ctx, p, kind)) ctx.emit(convert(world, obj, now, p.Properties));
    },
  });
}

const getADUser = getCommandFor<UserObject>("ADUser", "user", "ADUser", toADUser, "Gets one or more Active Directory users.", [
  { code: 'Get-ADUser -Identity dokafor -Properties Department, MemberOf', remarks: "One user by sAMAccountName, with two extra attributes." },
  { code: "Get-ADUser -Filter \"Department -eq 'Finance' -and Enabled -eq $true\"", remarks: "Enabled Finance users." },
  { code: "Get-ADUser -Filter 'Name -like \"Dan*\"' -SearchBase 'OU=Staff,OU=Northstar Labs,DC=northstar,DC=test'", remarks: "Wildcard search within an OU." },
]);

const getADGroup = getCommandFor<GroupObject>("ADGroup", "group", "ADGroup", toADGroup, "Gets one or more Active Directory groups.", [
  { code: "Get-ADGroup Finance-Share-RW -Properties Members, Description", remarks: "A group with its direct members." },
  ...FILTER_EXAMPLES("ADGroup", "GroupScope -eq 'DomainLocal'"),
]);

const getADComputer = getCommandFor<ComputerObject>("ADComputer", "computer", "ADComputer", toADComputer, "Gets one or more Active Directory computers.", [
  { code: "Get-ADComputer -Filter \"OperatingSystem -like '*Server*'\" -Properties OperatingSystem", remarks: "Server computer objects." },
  { code: "Get-ADComputer NS-FS01 -Properties *", remarks: "Everything modelled about the file server's computer object." },
]);

function shouldProcess(ctx: CmdContext, target: string, action: string): boolean {
  return ctx.shouldProcess(target, action);
}

function run<T>(ctx: CmdContext, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    return fail(ctx, error);
  }
}

const USER_ATTRIBUTE_PARAMS = () => [
  p.str("GivenName"),
  p.str("Surname"),
  p.str("DisplayName"),
  p.str("Department"),
  p.str("Title"),
  p.str("Office"),
  p.str("Company"),
  p.str("City"),
  p.obj("Manager"),
  p.str("EmailAddress"),
  p.str("EmployeeID"),
  p.str("Description"),
  p.str("OfficePhone"),
  p.str("UserPrincipalName"),
  p.str("SamAccountName"),
  p.bool("PasswordNeverExpires"),
  p.bool("ChangePasswordAtLogon"),
];

const newADUser = command({
  name: "New-ADUser",
  module: AD,
  kind: "Simulated",
  synopsis: "Creates an Active Directory user.",
  description:
    "Creates the account in -Path (default CN=Users). Without -AccountPassword the account is created disabled, as in Active Directory. Always pass -SamAccountName: if you don't, AD generates a random one.",
  supportsShouldProcess: true,
  confirmImpact: "Medium",
  params: [
    p.str("Name", { position: 0, mandatory: true }),
    p.str("Path"),
    ...USER_ATTRIBUTE_PARAMS(),
    p.bool("Enabled"),
    p.secure("AccountPassword"),
    p.date("AccountExpirationDate"),
    p.sw("PassThru"),
    p.hash("OtherAttributes"),
    p.obj("Instance"),
    ...common(),
  ],
  examples: [
    {
      code: "New-ADUser -Name 'Alice Morgan' -GivenName Alice -Surname Morgan -SamAccountName amorgan -UserPrincipalName amorgan@northstar.test -Path 'OU=Finance,OU=Staff,OU=Northstar Labs,DC=northstar,DC=test' -Department Finance -Title 'Accounts Payable Analyst'",
      remarks: "Creates a disabled account (no password yet).",
    },
    { code: "$pw = Read-Host -AsSecureString   # not available here; use: $pw = ConvertTo-SecureString $text -AsPlainText -Force", remarks: "Lab passwords are validated against the domain policy and never stored." },
  ],
  process(ctx, p) {
    checkServer(ctx, p);
    checkCredential(ctx, p);
    if (p.OtherAttributes !== undefined || p.Instance !== undefined) {
      ctx.terminate(ctx.error("-OtherAttributes and -Instance aren't supported in Northstar Labs yet; set attributes with the named parameters.", { category: "NotImplemented", errorId: "ParameterNotSupported" }));
    }
    const world = ctx.rt.engine.world;
    const parentId = p.Path !== undefined ? resolvePath(ctx, p.Path) : "cn-users";
    const target = `CN=${toStr(p.Name)},${containerDnOf(world, parentId)}`;
    if (!shouldProcess(ctx, target, "New")) return;
    const managerId = p.Manager !== undefined && !isNull(p.Manager) ? resolveOrFail(ctx, p.Manager, ["user"], "ADUser").id : undefined;
    const pw = p.AccountPassword instanceof SecureStringValue ? p.AccountPassword.reveal() : undefined;
    const input: NewUserInput = {
      name: toStr(p.Name),
      parentId,
      sam: p.SamAccountName as string | undefined,
      upn: p.UserPrincipalName as string | undefined,
      givenName: p.GivenName as string | undefined,
      surname: p.Surname as string | undefined,
      displayName: p.DisplayName as string | undefined,
      department: p.Department as string | undefined,
      title: p.Title as string | undefined,
      office: p.Office as string | undefined,
      company: p.Company as string | undefined,
      city: p.City as string | undefined,
      managerId,
      mail: p.EmailAddress as string | undefined,
      employeeId: p.EmployeeID as string | undefined,
      description: p.Description as string | undefined,
      phone: p.OfficePhone as string | undefined,
      enabled: p.Enabled as boolean | undefined,
      password: pw,
      changePasswordAtLogon: p.ChangePasswordAtLogon as boolean | undefined,
      passwordNeverExpires: p.PasswordNeverExpires as boolean | undefined,
      accountExpires: p.AccountExpirationDate instanceof Date ? p.AccountExpirationDate.toISOString() : null,
    };
    const user = run(ctx, () => ctx.rt.engine.createUser(input, { source: "PowerShell" }));
    if (p.PassThru && "id" in user) ctx.emit(toADUser(ctx.rt.engine.world, ctx.rt.engine.world.users[user.id], ctx.rt.engine.now()));
  },
});

const REPLACE_MAP: Record<string, keyof UserChanges> = {
  department: "department",
  title: "title",
  physicaldeliveryofficename: "office",
  office: "office",
  company: "company",
  l: "city",
  city: "city",
  mail: "mail",
  emailaddress: "mail",
  employeeid: "employeeId",
  description: "description",
  telephonenumber: "phone",
  displayname: "displayName",
  givenname: "givenName",
  sn: "surname",
  manager: "managerId",
  userprincipalname: "upn",
};

const setADUser = command({
  name: "Set-ADUser",
  module: AD,
  kind: "Simulated",
  synopsis: "Changes attributes of an Active Directory user.",
  supportsShouldProcess: true,
  confirmImpact: "Medium",
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), ...USER_ATTRIBUTE_PARAMS(), p.bool("Enabled"), p.bool("CannotChangePassword"), p.hash("Replace"), p.strs("Clear"), p.hash("Add"), p.hash("Remove"), p.sw("PassThru"), ...common()],
  examples: [
    { code: "Set-ADUser dokafor -Title 'Senior Accounts Payable Analyst' -Office London", remarks: "Named parameters for common attributes." },
    { code: "Set-ADUser dokafor -Replace @{department='Finance'} -Clear description", remarks: "LDAP attribute names with -Replace and -Clear." },
  ],
  process(ctx, p) {
    checkServer(ctx, p);
    checkCredential(ctx, p);
    if (p.Add !== undefined || p.Remove !== undefined) {
      ctx.terminate(ctx.error("-Add and -Remove aren't supported for users yet; use -Replace or the named parameters.", { category: "NotImplemented", errorId: "ParameterNotSupported" }));
    }
    const user = resolveOrFail(ctx, p.Identity, ["user"], "ADUser") as UserObject;
    const world = ctx.rt.engine.world;
    const changes: UserChanges = {};
    const map: [string, keyof UserChanges][] = [
      ["GivenName", "givenName"], ["Surname", "surname"], ["DisplayName", "displayName"], ["Department", "department"], ["Title", "title"], ["Office", "office"],
      ["Company", "company"], ["City", "city"], ["EmailAddress", "mail"], ["EmployeeID", "employeeId"], ["Description", "description"], ["OfficePhone", "phone"],
      ["UserPrincipalName", "upn"], ["SamAccountName", "sam"],
    ];
    for (const [param, key] of map) if (ctx.bound.has(param)) (changes as Record<string, unknown>)[key] = isNull(p[param]) ? null : toStr(p[param]);
    if (ctx.bound.has("Manager")) changes.managerId = isNull(p.Manager) ? null : resolveOrFail(ctx, p.Manager, ["user"], "ADUser").id;
    if (ctx.bound.has("PasswordNeverExpires")) changes.passwordNeverExpires = Boolean(p.PasswordNeverExpires);
    if (ctx.bound.has("ChangePasswordAtLogon")) changes.changePasswordAtLogon = Boolean(p.ChangePasswordAtLogon);
    if (ctx.bound.has("CannotChangePassword")) changes.cannotChangePassword = Boolean(p.CannotChangePassword);
    const attr = (name: string): keyof UserChanges => {
      const key = REPLACE_MAP[name.toLowerCase()];
      if (!key) ctx.terminate(ctx.error(`The specified directory service attribute or value does not exist\nParameter name: ${name}`, { category: "InvalidArgument", errorId: "ActiveDirectoryCmdlet:System.ArgumentException", exceptionType: "System.ArgumentException" }));
      return key;
    };
    if (p.Replace instanceof PSHashtable) {
      for (const [k, v] of p.Replace.entries()) {
        const key = attr(toStr(k));
        (changes as Record<string, unknown>)[key] = key === "managerId" ? resolveOrFail(ctx, v, ["user"], "ADUser").id : toStr(isEnumerable(v) ? enumerate(v)[0] : v);
      }
    }
    for (const name of (p.Clear as string[] | undefined) ?? []) (changes as Record<string, unknown>)[attr(name)] = null;
    const dn = dnOf(world, user.id);
    if (!shouldProcess(ctx, dn, "Set")) return;
    if (Object.keys(changes).length) run(ctx, () => ctx.rt.engine.updateUser(user.id, changes, { source: "PowerShell" }));
    if (ctx.bound.has("Enabled")) run(ctx, () => ctx.rt.engine.setAccountEnabled(user.id, Boolean(p.Enabled), { source: "PowerShell" }));
    if (p.PassThru) ctx.emit(toADUser(ctx.rt.engine.world, ctx.rt.engine.world.users[user.id], ctx.rt.engine.now()));
  },
});

function removeCommand(noun: string, kinds: DirectoryObject["kind"][], typeLabel: string): CommandDef {
  return command({
    name: `Remove-${noun}`,
    module: AD,
    kind: "Simulated",
    synopsis: `Deletes an Active Directory ${noun.replace("AD", "").toLowerCase()}.`,
    description: "High-impact: this console can't prompt, so pass -Confirm:$false to go ahead (or -WhatIf to preview).",
    supportsShouldProcess: true,
    confirmImpact: "High",
    params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), ...common()],
    examples: [{ code: `Remove-${noun} <identity> -Confirm:$false`, remarks: "Deletes without prompting. Use -WhatIf first." }],
    process(ctx, p) {
      checkServer(ctx, p);
      checkCredential(ctx, p);
      const obj = resolveOrFail(ctx, p.Identity, kinds, typeLabel);
      if (!shouldProcess(ctx, dnOf(ctx.rt.engine.world, obj.id), "Remove")) return;
      run(ctx, () => ctx.rt.engine.deleteObject(obj.id, { source: "PowerShell" }));
    },
  });
}

function enableCommand(enable: boolean): CommandDef {
  return command({
    name: enable ? "Enable-ADAccount" : "Disable-ADAccount",
    module: AD,
    kind: "Simulated",
    synopsis: enable ? "Enables an Active Directory user or computer account." : "Disables an Active Directory user or computer account.",
    supportsShouldProcess: true,
    confirmImpact: "Medium",
    params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.sw("PassThru"), ...common()],
    examples: enable
      ? [{ code: "Enable-ADAccount amorgan", remarks: "Fails if the account has no password yet: reset it first." }]
      : [
          { code: "Disable-ADAccount dokafor", remarks: "Sign-in then fails with status 0xC0000072 (Test-LabSignIn shows why)." },
          { code: "Get-ADUser -Filter \"Department -eq 'Finance'\" | Disable-ADAccount -WhatIf", remarks: "Preview a bulk change." },
        ],
    process(ctx, p) {
      checkServer(ctx, p);
      checkCredential(ctx, p);
      const obj = resolveOrFail(ctx, p.Identity, ["user", "computer"], "ADAccount");
      if (!shouldProcess(ctx, dnOf(ctx.rt.engine.world, obj.id), "Set")) return;
      run(ctx, () => ctx.rt.engine.setAccountEnabled(obj.id, enable, { source: "PowerShell" }));
      if (p.PassThru) ctx.emit(toADAccount(ctx.rt.engine.world, getObject(ctx.rt.engine.world, obj.id) as UserObject, ctx.rt.engine.now()));
    },
  });
}

const unlockADAccount = command({
  name: "Unlock-ADAccount",
  module: AD,
  kind: "Simulated",
  synopsis: "Unlocks a locked-out Active Directory account.",
  supportsShouldProcess: true,
  confirmImpact: "Medium",
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.sw("PassThru"), ...common()],
  examples: [{ code: "Search-ADAccount -LockedOut -UsersOnly | Unlock-ADAccount -WhatIf", remarks: "Preview unlocking every locked-out user." }],
  process(ctx, p) {
    checkServer(ctx, p);
    checkCredential(ctx, p);
    const obj = resolveOrFail(ctx, p.Identity, ["user"], "ADAccount");
    if (!shouldProcess(ctx, dnOf(ctx.rt.engine.world, obj.id), "Set")) return;
    run(ctx, () => ctx.rt.engine.unlockAccount(obj.id, { source: "PowerShell" }));
    if (p.PassThru) ctx.emit(toADAccount(ctx.rt.engine.world, ctx.rt.engine.world.users[obj.id], ctx.rt.engine.now()));
  },
});

const setADAccountPassword = command({
  name: "Set-ADAccountPassword",
  module: AD,
  kind: "Simulated",
  synopsis: "Resets an account's password (checked against the domain policy, never stored).",
  supportsShouldProcess: true,
  confirmImpact: "Medium",
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.secure("NewPassword"), p.secure("OldPassword"), p.sw("Reset"), p.sw("PassThru"), ...common()],
  examples: [
    {
      code: "$pw = ConvertTo-SecureString $newPassword -AsPlainText -Force; Set-ADAccountPassword dokafor -Reset -NewPassword $pw; Set-ADUser dokafor -ChangePasswordAtLogon $true",
      remarks: "Reset, then require a change at next sign-in. The lab checks length and complexity, then discards the value.",
    },
  ],
  process(ctx, p) {
    checkServer(ctx, p);
    checkCredential(ctx, p);
    const obj = resolveOrFail(ctx, p.Identity, ["user"], "ADAccount");
    if (!p.Reset) {
      ctx.terminate(ctx.error("Changing a password with -OldPassword isn't modelled (the lab stores no passwords). Use -Reset, as a service desk analyst would.", { category: "NotImplemented", errorId: "OldPasswordNotSupported" }));
    }
    if (!(p.NewPassword instanceof SecureStringValue)) {
      ctx.terminate(ctx.error("Cannot process command because of one or more missing mandatory parameters: NewPassword.", { category: "InvalidArgument", errorId: "MissingMandatoryParameter" }));
    }
    if (!shouldProcess(ctx, dnOf(ctx.rt.engine.world, obj.id), "Set-ADAccountPassword")) return;
    run(ctx, () => ctx.rt.engine.resetPassword(obj.id, (p.NewPassword as SecureStringValue).reveal(), {}, { source: "PowerShell" }));
    if (p.PassThru) ctx.emit(toADAccount(ctx.rt.engine.world, ctx.rt.engine.world.users[obj.id], ctx.rt.engine.now()));
  },
});

const setADAccountExpiration = command({
  name: "Set-ADAccountExpiration",
  module: AD,
  kind: "Simulated",
  synopsis: "Sets the date an account expires.",
  supportsShouldProcess: true,
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.date("DateTime", { position: 1 }), p.span("TimeSpan"), p.sw("PassThru"), ...common()],
  process(ctx, p) {
    const obj = resolveOrFail(ctx, p.Identity, ["user"], "ADAccount");
    const when = p.DateTime instanceof Date ? p.DateTime : p.TimeSpan instanceof TimeSpanValue ? new Date(ctx.rt.engine.now() + p.TimeSpan.ms) : null;
    if (!when) ctx.terminate(ctx.error("Supply -DateTime or -TimeSpan.", { category: "InvalidArgument", errorId: "MissingDateTime" }));
    if (!shouldProcess(ctx, dnOf(ctx.rt.engine.world, obj.id), "Set")) return;
    run(ctx, () => ctx.rt.engine.setAccountExpiration(obj.id, (when as Date).toISOString(), { source: "PowerShell" }));
  },
});

const clearADAccountExpiration = command({
  name: "Clear-ADAccountExpiration",
  module: AD,
  kind: "Simulated",
  synopsis: "Removes an account's expiry date.",
  supportsShouldProcess: true,
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.sw("PassThru"), ...common()],
  process(ctx, p) {
    const obj = resolveOrFail(ctx, p.Identity, ["user"], "ADAccount");
    if (!shouldProcess(ctx, dnOf(ctx.rt.engine.world, obj.id), "Set")) return;
    run(ctx, () => ctx.rt.engine.setAccountExpiration(obj.id, null, { source: "PowerShell" }));
  },
});

const SEARCH_SWITCHES = ["LockedOut", "AccountDisabled", "AccountExpired", "AccountExpiring", "AccountInactive", "PasswordExpired", "PasswordNeverExpires"];

const searchADAccount = command({
  name: "Search-ADAccount",
  module: AD,
  kind: "Simulated",
  synopsis: "Finds locked-out, disabled, expired, inactive or password-expired accounts.",
  params: [
    ...SEARCH_SWITCHES.map((s) => p.sw(s, { mandatory: true, sets: [s] })),
    p.span("TimeSpan", { sets: ["AccountExpiring", "AccountInactive"] }),
    p.date("DateTime", { sets: ["AccountExpiring", "AccountInactive"] }),
    p.sw("UsersOnly"),
    p.sw("ComputersOnly"),
    p.str("SearchBase"),
    p.str("SearchScope", { validateSet: ["Base", "OneLevel", "Subtree"] }),
    p.int("ResultSetSize"),
    ...common(),
  ],
  examples: [
    { code: "Search-ADAccount -LockedOut -UsersOnly | Select-Object Name, SamAccountName, LastLogonDate", remarks: "Who is locked out right now." },
    { code: "Search-ADAccount -AccountInactive -TimeSpan 90.00:00:00 -UsersOnly", remarks: "Users with no sign-in for 90 days (or never)." },
  ],
  process(ctx, p) {
    checkServer(ctx, p);
    const world = ctx.rt.engine.world;
    const now = ctx.rt.engine.now();
    const baseId = p.SearchBase !== undefined ? resolvePath(ctx, p.SearchBase) : "domain";
    const objs = objectsInContainer(world, baseId, toStr(p.SearchScope ?? "Subtree").toLowerCase() !== "onelevel").filter(
      (o): o is UserObject | ComputerObject => (o.kind === "user" && !p.ComputersOnly) || (o.kind === "computer" && !p.UsersOnly),
    );
    const span = p.TimeSpan instanceof TimeSpanValue ? p.TimeSpan.ms : null;
    const inactiveCutoff = p.DateTime instanceof Date ? p.DateTime.getTime() : now - (span ?? 15 * 86_400_000);
    const expiringCutoff = p.DateTime instanceof Date ? p.DateTime.getTime() : now + (span ?? 5 * 86_400_000);
    const match = (o: UserObject | ComputerObject): boolean => {
      const state = o.kind === "user" ? accountState(world, o, now) : null;
      if (p.LockedOut) return Boolean(state?.lockedOut);
      if (p.AccountDisabled) return !o.enabled;
      if (p.AccountExpired) return Boolean(state?.accountExpired);
      if (p.AccountExpiring) return o.kind === "user" && o.accountExpires !== null && Date.parse(o.accountExpires) > now && Date.parse(o.accountExpires) <= expiringCutoff;
      if (p.AccountInactive) return o.lastLogon === null || Date.parse(o.lastLogon) < inactiveCutoff;
      if (p.PasswordExpired) return Boolean(state?.passwordExpired);
      if (p.PasswordNeverExpires) return o.kind === "user" && o.passwordNeverExpires;
      return false;
    };
    const results = objs.filter(match);
    const limit = typeof p.ResultSetSize === "number" ? p.ResultSetSize : results.length;
    for (const o of results.slice(0, limit)) ctx.emit(toADAccount(world, o, now));
  },
});

const newADGroup = command({
  name: "New-ADGroup",
  module: AD,
  kind: "Simulated",
  synopsis: "Creates an Active Directory group.",
  supportsShouldProcess: true,
  params: [
    p.str("Name", { position: 0, mandatory: true }),
    p.str("GroupScope", { position: 1, mandatory: true, validateSet: ["DomainLocal", "Global", "Universal"] }),
    p.str("GroupCategory", { validateSet: ["Security", "Distribution"] }),
    p.str("Path"),
    p.str("Description"),
    p.str("SamAccountName"),
    p.str("DisplayName"),
    p.obj("ManagedBy"),
    p.sw("PassThru"),
    ...common(),
  ],
  examples: [{ code: "New-ADGroup -Name Finance-Projects -GroupScope Global -GroupCategory Security -Path 'OU=Role Groups,OU=Groups,OU=Northstar Labs,DC=northstar,DC=test'", remarks: "A role group (Global)." }],
  process(ctx, p) {
    checkServer(ctx, p);
    checkCredential(ctx, p);
    const world = ctx.rt.engine.world;
    const parentId = p.Path !== undefined ? resolvePath(ctx, p.Path) : "cn-users";
    if (!shouldProcess(ctx, `CN=${toStr(p.Name)},${containerDnOf(world, parentId)}`, "New")) return;
    const managedById = p.ManagedBy !== undefined && !isNull(p.ManagedBy) ? resolveOrFail(ctx, p.ManagedBy, ["user"], "ADPrincipal").id : undefined;
    const group = run(ctx, () =>
      ctx.rt.engine.createGroup(
        { name: toStr(p.Name), scope: toStr(p.GroupScope) as GroupObject["scope"], category: (p.GroupCategory as GroupObject["category"]) ?? "Security", parentId, description: p.Description as string | undefined, sam: p.SamAccountName as string | undefined, managedById },
        { source: "PowerShell" },
      ),
    );
    if (p.PassThru && "id" in group) ctx.emit(toADGroup(ctx.rt.engine.world, ctx.rt.engine.world.groups[group.id], ctx.rt.engine.now()));
  },
});

const getADGroupMember = command({
  name: "Get-ADGroupMember",
  module: AD,
  kind: "Simulated",
  synopsis: "Lists the members of a group (with -Recursive, the users and computers in nested groups too).",
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.sw("Recursive"), ...common()],
  examples: [
    { code: "Get-ADGroupMember Finance-Share-RW", remarks: "Direct members: here the Finance-Staff group (AGDLP nesting)." },
    { code: "Get-ADGroupMember Finance-Share-RW -Recursive | Select-Object Name, SamAccountName", remarks: "Everyone who effectively gets the group's access." },
  ],
  process(ctx, p) {
    checkServer(ctx, p);
    const group = resolveOrFail(ctx, p.Identity, ["group"], "ADGroup") as GroupObject;
    const world = ctx.rt.engine.world;
    const members = p.Recursive ? groupMembers(world, group.id, true) : group.memberIds.map((id) => getObject(world, id)).filter((o): o is DirectoryObject => Boolean(o));
    for (const m of members) ctx.emit(toADPrincipal(world, m));
  },
});

function membershipCommand(add: boolean): CommandDef {
  return command({
    name: add ? "Add-ADGroupMember" : "Remove-ADGroupMember",
    module: AD,
    kind: "Simulated",
    synopsis: add ? "Adds users, computers or groups to a group." : "Removes members from a group.",
    description: add
      ? "Nesting follows AD scope rules: Global groups hold users, computers and Global groups; DomainLocal groups can hold Global and Universal groups (the AGDLP pattern)."
      : "High-impact in Active Directory: pass -Confirm:$false to go ahead in this console.",
    supportsShouldProcess: true,
    confirmImpact: add ? "Medium" : "High",
    params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.objs("Members", { position: 1, mandatory: true, aliases: ["Member"] }), p.sw("PassThru"), ...common()],
    examples: add
      ? [
          { code: "Add-ADGroupMember -Identity Finance-Staff -Members dokafor", remarks: "Role-based: Finance-Staff is nested in Finance-Share-RW." },
          { code: "Add-ADGroupMember Finance-Share-RW -Members (Get-ADUser amorgan)", remarks: "Members accepts names or AD objects." },
        ]
      : [{ code: "Remove-ADGroupMember -Identity Operations-Staff -Members dokafor -Confirm:$false", remarks: "Removes the previous team's access after a move." }],
    process(ctx, p) {
      checkServer(ctx, p);
      checkCredential(ctx, p);
      const group = resolveOrFail(ctx, p.Identity, ["group"], "ADGroup") as GroupObject;
      const members = asArray(p.Members).map((m) => resolveOrFail(ctx, m, ["user", "group", "computer"], "ADPrincipal"));
      if (!shouldProcess(ctx, dnOf(ctx.rt.engine.world, group.id), "Set")) return;
      run(ctx, () =>
        add
          ? ctx.rt.engine.addGroupMembers(group.id, members.map((m) => m.id), { source: "PowerShell" })
          : ctx.rt.engine.removeGroupMembers(group.id, members.map((m) => m.id), { source: "PowerShell" }),
      );
      if (p.PassThru) ctx.emit(toADGroup(ctx.rt.engine.world, ctx.rt.engine.world.groups[group.id], ctx.rt.engine.now()));
    },
  });
}

const getADPrincipalGroupMembership = command({
  name: "Get-ADPrincipalGroupMembership",
  module: AD,
  kind: "Simulated",
  synopsis: "Lists the groups a user, computer or group is a direct member of (including its primary group).",
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), ...common()],
  examples: [{ code: "Get-ADPrincipalGroupMembership dokafor | Select-Object Name, GroupScope", remarks: "Direct memberships; nested ones are not expanded." }],
  process(ctx, p) {
    checkServer(ctx, p);
    const obj = resolveOrFail(ctx, p.Identity, ["user", "group", "computer"], "ADPrincipal");
    const world = ctx.rt.engine.world;
    const now = ctx.rt.engine.now();
    const groups = directGroups(world, obj.id);
    const primary = primaryGroupOf(world, obj);
    const all = primary ? [primary, ...groups.filter((g) => g.id !== primary.id)] : groups;
    for (const g of all) ctx.emit(toADGroup(world, g, now));
  },
});

function principalMembershipCommand(add: boolean): CommandDef {
  return command({
    name: add ? "Add-ADPrincipalGroupMembership" : "Remove-ADPrincipalGroupMembership",
    module: AD,
    kind: "Simulated",
    synopsis: add ? "Adds one account to several groups." : "Removes one account from several groups.",
    supportsShouldProcess: true,
    confirmImpact: add ? "Medium" : "High",
    params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.objs("MemberOf", { position: 1, mandatory: true }), p.sw("PassThru"), ...common()],
    process(ctx, p) {
      checkServer(ctx, p);
      checkCredential(ctx, p);
      const obj = resolveOrFail(ctx, p.Identity, ["user", "group", "computer"], "ADPrincipal");
      const groups = asArray(p.MemberOf).map((g) => resolveOrFail(ctx, g, ["group"], "ADGroup"));
      if (!shouldProcess(ctx, dnOf(ctx.rt.engine.world, obj.id), "Set")) return;
      for (const g of groups) {
        run(ctx, () => (add ? ctx.rt.engine.addGroupMembers(g.id, [obj.id], { source: "PowerShell" }) : ctx.rt.engine.removeGroupMembers(g.id, [obj.id], { source: "PowerShell" })));
      }
    },
  });
}

const getADOrganizationalUnit = command({
  name: "Get-ADOrganizationalUnit",
  module: AD,
  kind: "Simulated",
  synopsis: "Gets organisational units.",
  params: [
    p.obj("Identity", { position: 0, mandatory: true, pipeline: true, sets: ["Identity"] }),
    p.obj("Filter", { mandatory: true, sets: ["Filter"] }),
    p.str("SearchBase", { sets: ["Filter"] }),
    p.str("SearchScope", { sets: ["Filter"], validateSet: ["Base", "OneLevel", "Subtree"] }),
    p.strs("Properties"),
    ...common(),
  ],
  defaultSet: "Filter",
  examples: [{ code: "Get-ADOrganizationalUnit -Filter * | Select-Object Name, DistinguishedName", remarks: "Every OU in the domain." }],
  process(ctx, p) {
    checkServer(ctx, p);
    const world = ctx.rt.engine.world;
    if (p.Identity !== undefined) {
      const c = resolveContainer(world, identityText(ctx, p.Identity, "ADOrganizationalUnit"));
      if (!c || c.kind !== "ou") notFound(ctx, world, identityText(ctx, p.Identity, "ADOrganizationalUnit"));
      ctx.emit(toADOU(world, c as Container, p.Properties));
      return;
    }
    const baseId = p.SearchBase !== undefined ? resolvePath(ctx, p.SearchBase) : "domain";
    const scope = toStr(p.SearchScope ?? "Subtree").toLowerCase();
    let node;
    try {
      node = parseAdFilter(filterText(ctx, p.Filter), (name) => ctx.variable(name));
    } catch (error) {
      fail(ctx, error, p.Filter);
    }
    const ous = Object.values(world.containers).filter((c) => {
      if (c.kind !== "ou") return false;
      if (scope === "base") return c.id === baseId;
      if (scope === "onelevel") return c.parentId === baseId;
      let cur: string | null = c.id;
      while (cur) {
        if (cur === baseId) return true;
        cur = world.containers[cur]?.parentId ?? null;
      }
      return false;
    });
    for (const ou of ous.sort((a, b) => containerDnOf(world, a.id).length - containerDnOf(world, b.id).length)) {
      const bag: AttributeBag = new Map<string, unknown>([
        ["name", ou.name],
        ["distinguishedname", containerDnOf(world, ou.id)],
        ["description", ou.description ?? null],
        ["objectclass", "organizationalUnit"],
        ["protectedfromaccidentaldeletion", ou.protectedFromDeletion],
      ]);
      try {
        if (evaluateFilter(node as never, bag, (k) => bag.has(k))) ctx.emit(toADOU(world, ou, p.Properties));
      } catch (error) {
        fail(ctx, error, p.Filter);
      }
    }
  },
});

const newADOrganizationalUnit = command({
  name: "New-ADOrganizationalUnit",
  module: AD,
  kind: "Simulated",
  synopsis: "Creates an organisational unit.",
  supportsShouldProcess: true,
  params: [p.str("Name", { position: 0, mandatory: true }), p.str("Path"), p.str("Description"), p.bool("ProtectedFromAccidentalDeletion"), p.sw("PassThru"), ...common()],
  process(ctx, p) {
    checkServer(ctx, p);
    const world = ctx.rt.engine.world;
    const parentId = p.Path !== undefined ? resolvePath(ctx, p.Path) : "domain";
    if (!shouldProcess(ctx, `OU=${toStr(p.Name)},${containerDnOf(world, parentId)}`, "New")) return;
    const ou = run(ctx, () => ctx.rt.engine.createOrganizationalUnit(toStr(p.Name), parentId, p.ProtectedFromAccidentalDeletion !== false, p.Description as string | undefined, { source: "PowerShell" }));
    if (p.PassThru && "id" in ou) ctx.emit(toADOU(ctx.rt.engine.world, ctx.rt.engine.world.containers[ou.id]));
  },
});

const moveADObject = command({
  name: "Move-ADObject",
  module: AD,
  kind: "Simulated",
  synopsis: "Moves a user, group or computer to another OU.",
  supportsShouldProcess: true,
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.str("TargetPath", { position: 1, mandatory: true }), p.sw("PassThru"), ...common()],
  examples: [{ code: "Get-ADUser jdoe | Move-ADObject -TargetPath 'OU=Leavers,OU=Northstar Labs,DC=northstar,DC=test'", remarks: "Offboarding: move a disabled account to Leavers." }],
  process(ctx, p) {
    checkServer(ctx, p);
    checkCredential(ctx, p);
    const obj = resolveOrFail(ctx, p.Identity, ["user", "group", "computer"], "ADObject");
    const targetId = resolvePath(ctx, p.TargetPath);
    if (!shouldProcess(ctx, dnOf(ctx.rt.engine.world, obj.id), "Move")) return;
    run(ctx, () => ctx.rt.engine.moveObject(obj.id, targetId, { source: "PowerShell" }));
  },
});

const getADDomain = command({
  name: "Get-ADDomain",
  module: AD,
  kind: "Simulated",
  synopsis: "Gets the domain's settings.",
  params: [p.obj("Identity", { position: 0 }), ...common()],
  process(ctx) {
    const w = ctx.rt.engine.world;
    ctx.emit(
      PSObject.from(
        {
          ComputersContainer: containerDnOf(w, "cn-computers"),
          DistinguishedName: w.domain.dn,
          DNSRoot: w.domain.dnsRoot,
          DomainControllersContainer: containerDnOf(w, "ou-dcs"),
          DomainMode: w.domain.domainMode,
          DomainSID: w.domain.sidPrefix,
          Forest: w.domain.dnsRoot,
          InfrastructureMaster: w.domain.pdcEmulator,
          Name: w.domain.netbios.toLowerCase(),
          NetBIOSName: w.domain.netbios,
          PDCEmulator: w.domain.pdcEmulator,
          ReplicaDirectoryServers: [`NS-DC01.${w.domain.dnsRoot}`, `NS-DC02.${w.domain.dnsRoot}`],
          RIDMaster: w.domain.pdcEmulator,
          UsersContainer: containerDnOf(w, "cn-users"),
        },
        [`${T}.ADDomain`],
        { view: "list" },
      ),
    );
  },
});

const getADDefaultDomainPasswordPolicy = command({
  name: "Get-ADDefaultDomainPasswordPolicy",
  module: AD,
  kind: "Simulated",
  synopsis: "Gets the domain password and lockout policy.",
  params: [p.obj("Identity", { position: 0 }), ...common()],
  process(ctx) {
    const pol = ctx.rt.engine.world.policy;
    ctx.emit(
      PSObject.from(
        {
          ComplexityEnabled: pol.complexity,
          DistinguishedName: ctx.rt.engine.world.domain.dn,
          LockoutDuration: new TimeSpanValue(pol.lockoutDurationMinutes * 60_000),
          LockoutObservationWindow: new TimeSpanValue(pol.lockoutObservationMinutes * 60_000),
          LockoutThreshold: pol.lockoutThreshold,
          MaxPasswordAge: new TimeSpanValue(pol.maxAgeDays * 86_400_000),
          MinPasswordAge: new TimeSpanValue(pol.minAgeDays * 86_400_000),
          MinPasswordLength: pol.minLength,
          PasswordHistoryCount: pol.historyCount,
          ReversibleEncryptionEnabled: false,
        },
        [`${T}.ADDefaultDomainPasswordPolicy`],
        { view: "list" },
      ),
    );
  },
});

const AD_COMMAND_DEFS: CommandDef[] = [
  getADUser,
  newADUser,
  setADUser,
  removeCommand("ADUser", ["user"], "ADUser"),
  enableCommand(true),
  enableCommand(false),
  unlockADAccount,
  setADAccountPassword,
  setADAccountExpiration,
  clearADAccountExpiration,
  searchADAccount,
  getADGroup,
  newADGroup,
  removeCommand("ADGroup", ["group"], "ADGroup"),
  getADGroupMember,
  membershipCommand(true),
  membershipCommand(false),
  getADPrincipalGroupMembership,
  principalMembershipCommand(true),
  principalMembershipCommand(false),
  getADComputer,
  removeCommand("ADComputer", ["computer"], "ADComputer"),
  getADOrganizationalUnit,
  newADOrganizationalUnit,
  moveADObject,
  getADDomain,
  getADDefaultDomainPasswordPolicy,
];

/** Like the real module, every AD cmdlet first needs a domain controller answering on Active Directory Web Services (TCP 9389). */
function requireDirectoryService(def: CommandDef): CommandDef {
  const begin = def.begin;
  return {
    ...def,
    begin(ctx, params) {
      const world = ctx.rt.engine.world;
      const here = computerByName(world, ctx.rt.computer);
      const source = (here && endpointOf(world, here.id)) ?? ctx.rt.engine.adminEndpoint(world);
      const located = locateDomainController(world, source, "adws", params.Server === undefined ? undefined : toStr(params.Server));
      if (!located.dc) {
        ctx.terminate(
          ctx.error("Unable to contact the server. This may be because this server does not exist, it is currently down, or it does not have the Active Directory Web Services running.", {
            category: "ResourceUnavailable",
            errorId: `ActiveDirectoryServer:0,Microsoft.ActiveDirectory.Management.Commands.${def.name.replace(/-/g, "")}`,
            exceptionType: "Microsoft.ActiveDirectory.Management.ADServerDownException",
            exceptionTypes: ["Microsoft.ActiveDirectory.Management.ADServerDownException", "Microsoft.ActiveDirectory.Management.ADException", "System.Exception"],
            target: params.Server ?? null,
          }),
        );
      }
      begin?.(ctx, params);
    },
  };
}

export const AD_COMMANDS: CommandDef[] = AD_COMMAND_DEFS.map(requireDirectoryService);
