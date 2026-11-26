// Directory queries over the world model: distinguished names, identity
// resolution, membership (direct, primary, nested) and computed account state.

import type {
  ComputerObject,
  Container,
  DirectoryObject,
  GroupObject,
  UserObject,
  World,
} from "./types";
import { escapeRdn, MS_PER_DAY, MS_PER_MINUTE } from "./util";

export const RID = {
  administrator: 500,
  guest: 501,
  krbtgt: 502,
  domainAdmins: 512,
  domainUsers: 513,
  domainComputers: 515,
  domainControllers: 516,
  enterpriseAdmins: 519,
} as const;

export const WELL_KNOWN_SIDS = {
  everyone: { sid: "S-1-1-0", name: "Everyone" },
  authenticatedUsers: { sid: "S-1-5-11", name: "NT AUTHORITY\\Authenticated Users" },
  system: { sid: "S-1-5-18", name: "NT AUTHORITY\\SYSTEM" },
  creatorOwner: { sid: "S-1-3-0", name: "CREATOR OWNER" },
} as const;

interface DirectoryIndex {
  containerDn: Map<string, string>;
  objectDn: Map<string, string>;
  byDn: Map<string, { type: "container" | "object"; id: string }>;
  bySam: Map<string, string>;
  bySid: Map<string, string>;
  memberOf: Map<string, string[]>;
  childContainers: Map<string, string[]>;
  objectsIn: Map<string, string[]>;
  groupBySam: Map<string, string>;
}

const indexCache = new WeakMap<World, DirectoryIndex>();

export function normalizeDn(dn: string): string {
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < dn.length; i += 1) {
    const c = dn[i];
    if (c === "\\" && i + 1 < dn.length) {
      current += c + dn[i + 1];
      i += 1;
    } else if (c === ",") {
      parts.push(current);
      current = "";
    } else current += c;
  }
  parts.push(current);
  return parts
    .map((part) => {
      const eq = part.indexOf("=");
      if (eq < 0) return part.trim().toLowerCase();
      return `${part.slice(0, eq).trim()}=${part.slice(eq + 1).trim()}`.toLowerCase();
    })
    .join(",");
}

function buildIndex(world: World): DirectoryIndex {
  const containerDn = new Map<string, string>();
  const objectDn = new Map<string, string>();
  const byDn = new Map<string, { type: "container" | "object"; id: string }>();
  const bySam = new Map<string, string>();
  const bySid = new Map<string, string>();
  const memberOf = new Map<string, string[]>();
  const childContainers = new Map<string, string[]>();
  const objectsIn = new Map<string, string[]>();
  const groupBySam = new Map<string, string>();

  const dnFor = (id: string, guard = 0): string => {
    const cached = containerDn.get(id);
    if (cached) return cached;
    const container = world.containers[id];
    if (!container || guard > 32) return world.domain.dn;
    let dn: string;
    if (container.kind === "domain" || container.parentId === null) dn = world.domain.dn;
    else {
      const prefix = container.kind === "ou" ? "OU" : "CN";
      dn = `${prefix}=${escapeRdn(container.name)},${dnFor(container.parentId, guard + 1)}`;
    }
    containerDn.set(id, dn);
    return dn;
  };

  for (const container of Object.values(world.containers)) {
    const dn = dnFor(container.id);
    byDn.set(normalizeDn(dn), { type: "container", id: container.id });
    if (container.parentId) {
      const list = childContainers.get(container.parentId) ?? [];
      list.push(container.id);
      childContainers.set(container.parentId, list);
    }
  }

  const addObject = (obj: DirectoryObject) => {
    const dn = `CN=${escapeRdn(obj.cn)},${dnFor(obj.parentId)}`;
    objectDn.set(obj.id, dn);
    byDn.set(normalizeDn(dn), { type: "object", id: obj.id });
    bySam.set(obj.sam.toLowerCase(), obj.id);
    bySid.set(obj.sid.toUpperCase(), obj.id);
    const list = objectsIn.get(obj.parentId) ?? [];
    list.push(obj.id);
    objectsIn.set(obj.parentId, list);
  };
  for (const user of Object.values(world.users)) addObject(user);
  for (const computer of Object.values(world.computers)) addObject(computer);
  for (const group of Object.values(world.groups)) {
    addObject(group);
    groupBySam.set(group.sam.toLowerCase(), group.id);
    for (const memberId of group.memberIds) {
      const list = memberOf.get(memberId) ?? [];
      list.push(group.id);
      memberOf.set(memberId, list);
    }
  }
  return { containerDn, objectDn, byDn, bySam, bySid, memberOf, childContainers, objectsIn, groupBySam };
}

/** Drop the cached index after a world object was changed in place (drafts, generator). */
export function invalidateIndex(world: World): void {
  indexCache.delete(world);
}

export function indexOf(world: World): DirectoryIndex {
  let index = indexCache.get(world);
  if (!index) {
    index = buildIndex(world);
    indexCache.set(world, index);
  }
  return index;
}

export function getObject(world: World, id: string): DirectoryObject | undefined {
  return world.users[id] ?? world.groups[id] ?? world.computers[id];
}

export function containerDnOf(world: World, containerId: string): string {
  return indexOf(world).containerDn.get(containerId) ?? world.domain.dn;
}

export function dnOf(world: World, objectId: string): string {
  return indexOf(world).objectDn.get(objectId) ?? "";
}

export function groupBySam(world: World, sam: string): GroupObject | undefined {
  const id = indexOf(world).groupBySam.get(sam.toLowerCase());
  return id ? world.groups[id] : undefined;
}

export function userBySam(world: World, sam: string): UserObject | undefined {
  const id = indexOf(world).bySam.get(sam.toLowerCase());
  return id ? world.users[id] : undefined;
}

export function groupByRid(world: World, rid: number): GroupObject | undefined {
  return Object.values(world.groups).find((g) => g.rid === rid && g.sid.startsWith(world.domain.sidPrefix));
}

const GUID_RE = /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i;

/**
 * Resolve an -Identity value the way the ActiveDirectory module does:
 * distinguished name, objectGUID, SID or sAMAccountName. Display names and
 * UPNs are deliberately not accepted (they are not identities in AD either).
 */
export function resolveIdentity(
  world: World,
  identity: string,
  kinds?: readonly DirectoryObject["kind"][],
): DirectoryObject | undefined {
  const text = identity.trim();
  if (!text) return undefined;
  const index = indexOf(world);
  let found: DirectoryObject | undefined;
  if (GUID_RE.test(text)) {
    found = getObject(world, text.replace(/[{}]/g, "").toLowerCase());
  } else if (/^S-1-/i.test(text)) {
    const id = index.bySid.get(text.toUpperCase());
    found = id ? getObject(world, id) : undefined;
  } else if (text.includes("=")) {
    const hit = index.byDn.get(normalizeDn(text));
    found = hit && hit.type === "object" ? getObject(world, hit.id) : undefined;
  } else {
    const id = index.bySam.get(text.toLowerCase()) ?? index.bySam.get(`${text.toLowerCase()}$`);
    found = id ? getObject(world, id) : undefined;
  }
  if (found && kinds && !kinds.includes(found.kind)) return undefined;
  return found;
}

export function resolveContainer(world: World, value: string): Container | undefined {
  const text = value.trim();
  if (world.containers[text]) return world.containers[text];
  const hit = indexOf(world).byDn.get(normalizeDn(text));
  return hit && hit.type === "container" ? world.containers[hit.id] : undefined;
}

export function containerChain(world: World, containerId: string): string[] {
  const chain: string[] = [];
  let current: string | null = containerId;
  let guard = 0;
  while (current && guard < 40) {
    chain.push(current);
    current = world.containers[current]?.parentId ?? null;
    guard += 1;
  }
  return chain;
}

export function isWithin(world: World, containerId: string, scopeId: string): boolean {
  return containerChain(world, containerId).includes(scopeId);
}

export function childContainers(world: World, containerId: string): Container[] {
  return (indexOf(world).childContainers.get(containerId) ?? [])
    .map((id) => world.containers[id])
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function objectsInContainer(world: World, containerId: string, subtree: boolean): DirectoryObject[] {
  const index = indexOf(world);
  const ids: string[] = [];
  const visit = (id: string) => {
    ids.push(...(index.objectsIn.get(id) ?? []));
    if (subtree) for (const child of index.childContainers.get(id) ?? []) visit(child);
  };
  visit(containerId);
  return ids.map((id) => getObject(world, id)).filter((o): o is DirectoryObject => Boolean(o));
}

export function primaryGroupOf(world: World, obj: DirectoryObject): GroupObject | undefined {
  if (obj.kind === "user") return groupByRid(world, RID.domainUsers);
  if (obj.kind === "computer") {
    return groupByRid(world, obj.role === "DomainController" ? RID.domainControllers : RID.domainComputers);
  }
  return undefined;
}

export function directGroups(world: World, objectId: string): GroupObject[] {
  return (indexOf(world).memberOf.get(objectId) ?? [])
    .map((id) => world.groups[id])
    .filter(Boolean)
    .sort((a, b) => a.sam.localeCompare(b.sam));
}

export interface GroupPath {
  group: GroupObject;
  /** Group ids from the first (direct or primary) group to this group. */
  path: string[];
  viaPrimary: boolean;
}

/** All groups an object belongs to, with the nesting path that grants each one. */
export function transitiveGroups(world: World, objectId: string): GroupPath[] {
  const obj = getObject(world, objectId);
  if (!obj) return [];
  const index = indexOf(world);
  const result = new Map<string, GroupPath>();
  const queue: GroupPath[] = [];
  for (const gid of index.memberOf.get(objectId) ?? []) {
    const group = world.groups[gid];
    if (group) queue.push({ group, path: [gid], viaPrimary: false });
  }
  const primary = primaryGroupOf(world, obj);
  if (primary) queue.push({ group: primary, path: [primary.id], viaPrimary: true });
  while (queue.length > 0) {
    const item = queue.shift() as GroupPath;
    if (result.has(item.group.id)) continue;
    result.set(item.group.id, item);
    for (const parentId of index.memberOf.get(item.group.id) ?? []) {
      const parent = world.groups[parentId];
      if (parent && !result.has(parentId)) {
        queue.push({ group: parent, path: [...item.path, parentId], viaPrimary: item.viaPrimary });
      }
    }
  }
  return [...result.values()];
}

/** Members of a group, optionally expanded through nested groups (cycle safe). */
export function groupMembers(world: World, groupId: string, recursive: boolean): DirectoryObject[] {
  const group = world.groups[groupId];
  if (!group) return [];
  const seenGroups = new Set<string>([groupId]);
  const out = new Map<string, DirectoryObject>();
  const visit = (g: GroupObject) => {
    for (const memberId of g.memberIds) {
      const member = getObject(world, memberId);
      if (!member) continue;
      if (member.kind === "group" && recursive) {
        if (!seenGroups.has(member.id)) {
          seenGroups.add(member.id);
          visit(member);
        }
      } else out.set(member.id, member);
    }
  };
  visit(group);
  if (group.rid === RID.domainUsers && group.sid.startsWith(world.domain.sidPrefix)) {
    for (const user of Object.values(world.users)) out.set(user.id, user);
  }
  if (group.rid === RID.domainComputers && group.sid.startsWith(world.domain.sidPrefix)) {
    for (const c of Object.values(world.computers)) if (c.role !== "DomainController") out.set(c.id, c);
  }
  return [...out.values()];
}

export interface AccountState {
  lockedOut: boolean;
  mustChangePassword: boolean;
  passwordExpired: boolean;
  passwordExpiredByAge: boolean;
  passwordExpiresAt: number | null;
  accountExpired: boolean;
}

export function accountState(world: World, user: UserObject, nowMs: number): AccountState {
  const policy = world.policy;
  const lockoutMs = user.lockoutTime ? Date.parse(user.lockoutTime) : null;
  const lockedOut =
    lockoutMs !== null &&
    (policy.lockoutDurationMinutes === 0 || nowMs < lockoutMs + policy.lockoutDurationMinutes * MS_PER_MINUTE);
  const mustChangePassword = user.pwdLastSet === null;
  const passwordExpiresAt =
    user.passwordNeverExpires || user.pwdLastSet === null
      ? null
      : Date.parse(user.pwdLastSet) + policy.maxAgeDays * MS_PER_DAY;
  const passwordExpiredByAge = passwordExpiresAt !== null && nowMs >= passwordExpiresAt;
  const accountExpired = user.accountExpires !== null && nowMs >= Date.parse(user.accountExpires);
  return {
    lockedOut,
    mustChangePassword,
    passwordExpired: mustChangePassword || passwordExpiredByAge,
    passwordExpiredByAge,
    passwordExpiresAt,
    accountExpired,
  };
}

export function displayNameOf(world: World, id: string): string {
  const obj = getObject(world, id);
  if (!obj) return id;
  if (obj.kind === "user") return obj.displayName || obj.cn;
  return obj.cn;
}

export function qualifiedName(world: World, obj: DirectoryObject): string {
  return `${world.domain.netbios}\\${obj.sam}`;
}

export function isProtected(obj: DirectoryObject): boolean {
  return obj.kind !== "computer" && obj.adminCount;
}

export function computerKind(c: ComputerObject): string {
  return c.role === "DomainController" ? "Domain controller" : c.role;
}
