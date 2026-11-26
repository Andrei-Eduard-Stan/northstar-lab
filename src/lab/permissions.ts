// Simulated delegation model: which administrative persona may perform which
// directory operation where. Rights are granted to groups on a container
// scope (like delegated OU permissions); protected (adminCount) objects need
// Domain Admins regardless of scope (like AdminSDHolder).

import { containerChain, getObject, transitiveGroups, userBySam } from "./directory";
import type { DirectoryObject, World } from "./types";

export type Right =
  | "user.create"
  | "user.modify"
  | "user.enable"
  | "user.unlock"
  | "user.resetPassword"
  | "user.delete"
  | "group.create"
  | "group.membership"
  | "group.delete"
  | "computer.enable"
  | "computer.modify"
  | "computer.delete"
  | "ou.create"
  | "computer.remote"
  | "service.control"
  | "firewall.manage"
  | "dns.manage"
  | "sync.run"
  | "sync.configure"
  | "servicedesk.work";

export const RIGHT_LABELS: Record<Right, string> = {
  "user.create": "Create user",
  "user.modify": "Modify user attributes",
  "user.enable": "Enable or disable account",
  "user.unlock": "Unlock account",
  "user.resetPassword": "Reset password",
  "user.delete": "Delete user",
  "group.create": "Create group",
  "group.membership": "Change group membership",
  "group.delete": "Delete group",
  "computer.enable": "Enable or disable computer",
  "computer.modify": "Modify computer",
  "computer.delete": "Delete computer",
  "ou.create": "Create organisational unit",
  "computer.remote": "Connect remotely (WinRM)",
  "service.control": "Start, stop and configure services",
  "firewall.manage": "Manage firewall rules",
  "dns.manage": "Manage DNS records",
  "sync.run": "Run directory synchronisation",
  "sync.configure": "Configure directory synchronisation",
  "servicedesk.work": "Work service desk tickets",
};

export interface Delegation {
  groupSam: string;
  scopeId: string;
  rights: Right[];
}

const USER_ADMIN: Right[] = [
  "user.create",
  "user.modify",
  "user.enable",
  "user.unlock",
  "user.resetPassword",
  "user.delete",
];
const GROUP_ADMIN: Right[] = ["group.create", "group.membership", "group.delete"];
const COMPUTER_ADMIN: Right[] = ["computer.enable", "computer.modify", "computer.delete"];
const HOST_ADMIN: Right[] = ["computer.remote", "service.control", "firewall.manage"];

export const DELEGATIONS: Delegation[] = [
  {
    groupSam: "ServiceDesk-Analysts",
    scopeId: "ou-staff",
    rights: ["user.create", "user.modify", "user.enable", "user.unlock", "user.resetPassword"],
  },
  { groupSam: "ServiceDesk-Analysts", scopeId: "ou-leavers", rights: ["user.create", "user.modify", "user.enable"] },
  { groupSam: "ServiceDesk-Analysts", scopeId: "ou-groups-role", rights: ["group.membership"] },
  { groupSam: "ServiceDesk-Analysts", scopeId: "ou-groups-resource", rights: ["group.membership"] },
  { groupSam: "ServiceDesk-Analysts", scopeId: "ou-groups-distribution", rights: ["group.membership"] },
  { groupSam: "ServiceDesk-Analysts", scopeId: "ou-groups-licensing", rights: ["group.membership"] },
  { groupSam: "ServiceDesk-Analysts", scopeId: "ou-workstations", rights: ["computer.enable", "computer.modify", "computer.remote", "service.control"] },
  { groupSam: "ServiceDesk-Analysts", scopeId: "ou-laptops", rights: ["computer.enable", "computer.modify", "computer.remote", "service.control"] },
  { groupSam: "ServiceDesk-Analysts", scopeId: "cn-computers", rights: ["computer.modify"] },
  {
    groupSam: "Directory-Admins",
    scopeId: "ou-northstar",
    rights: [...USER_ADMIN, ...GROUP_ADMIN, ...COMPUTER_ADMIN, ...HOST_ADMIN, "ou.create"],
  },
  { groupSam: "Infrastructure-Admins", scopeId: "ou-servers", rights: [...COMPUTER_ADMIN, ...HOST_ADMIN] },
  { groupSam: "Infrastructure-Admins", scopeId: "ou-workstations", rights: [...COMPUTER_ADMIN, ...HOST_ADMIN] },
  { groupSam: "Infrastructure-Admins", scopeId: "ou-laptops", rights: [...COMPUTER_ADMIN, ...HOST_ADMIN] },
  { groupSam: "Infrastructure-Admins", scopeId: "domain", rights: ["dns.manage"] },
  { groupSam: "Infrastructure-Admins", scopeId: "ou-servers", rights: ["sync.run", "sync.configure"] },
  { groupSam: "Security-Operations", scopeId: "ou-staff", rights: ["user.enable"] },
  { groupSam: "Security-Operations", scopeId: "ou-northstar", rights: ["computer.remote", "firewall.manage"] },
  {
    groupSam: "Domain Admins",
    scopeId: "domain",
    rights: [...USER_ADMIN, ...GROUP_ADMIN, ...COMPUTER_ADMIN, ...HOST_ADMIN, "dns.manage", "sync.run", "sync.configure", "ou.create"],
  },
];

/** Groups whose members may work tickets in the service desk. */
export const SERVICE_DESK_GROUPS = [
  "ServiceDesk-Analysts",
  "Directory-Admins",
  "Infrastructure-Admins",
  "Azure-Admins",
  "Security-Operations",
  "Domain Admins",
];

export type PersonaId = "employee" | "support" | "sysadmin" | "infra" | "azure" | "security" | "global";

export interface Persona {
  id: PersonaId;
  label: string;
  sam: string;
  summary: string;
}

export const PERSONAS: Persona[] = [
  { id: "employee", label: "Standard employee", sam: "pshah", summary: "Reads the directory; no administrative rights. Signs in to Microsoft 365 as pshah@northstar.test (synced)." },
  {
    id: "support",
    label: "IT Support Analyst",
    sam: "sd-analyst",
    summary: "Creates, edits, unlocks and enables staff accounts; manages role, resource, distribution and licensing group membership; manages services on client devices. In Entra ID: Helpdesk, License and Authentication Administrator, Reports Reader. No Azure access. Intune: Help Desk Operator (sync, restart, Defender, on-demand remediations).",
  },
  {
    id: "sysadmin",
    label: "Systems Administrator",
    sam: "sys-admin",
    summary: "Full control of users, groups, computers, OUs, services and firewall rules under OU=Northstar Labs, except protected objects and domain controllers. In Entra ID: User and Groups Administrator. Azure: Reader. Intune: Policy and Profile Manager, Application Manager.",
  },
  {
    id: "infra",
    label: "Infrastructure Administrator",
    sam: "infra-admin",
    summary: "Manages member servers and client devices (computer objects, services, firewall), DNS records and Entra Connect sync on NS-SYNC01. In Entra ID: Hybrid Identity and Intune Administrator. Azure: network and VM operator.",
  },
  { id: "azure", label: "Azure Administrator", sam: "az-admin", summary: "Reads the directory. Azure: Contributor on the subscription (manages resources, but not access or locks). In Entra ID: Global Reader. Intune: Read Only Operator." },
  {
    id: "security",
    label: "Security Administrator",
    sam: "sec-admin",
    summary: "Can disable or enable staff accounts during an incident and manage host firewall rules; reads everything else. In Entra ID: Security and Conditional Access Administrator. Azure: Reader. Intune: Endpoint Security Manager.",
  },
  {
    id: "global",
    label: "Global Administrator",
    sam: "ga-admin",
    summary: "Domain Admins: every right, including protected accounts, privileged groups and domain controllers. Global Administrator in Entra ID and Owner of the Azure subscription.",
  },
];

export function personaById(id: PersonaId): Persona {
  return PERSONAS.find((p) => p.id === id) ?? PERSONAS[1];
}

export interface AuthorizationResult {
  allowed: boolean;
  right: Right;
  /** Groups that hold the right at a scope covering the target. */
  grantedTo: string[];
  reason: string;
}

function actorGroupSams(world: World, actorId: string): Set<string> {
  return new Set(transitiveGroups(world, actorId).map((g) => g.group.sam.toLowerCase()));
}

export function authorize(
  world: World,
  actorId: string,
  right: Right,
  target: { containerId: string; object?: DirectoryObject },
): AuthorizationResult {
  const actor = world.users[actorId];
  if (!actor) {
    return { allowed: false, right, grantedTo: [], reason: "The acting account no longer exists." };
  }
  const groups = actorGroupSams(world, actorId);
  const chain = containerChain(world, target.containerId);
  const grantedTo = new Set<string>();
  for (const delegation of DELEGATIONS) {
    if (delegation.rights.includes(right) && chain.includes(delegation.scopeId)) grantedTo.add(delegation.groupSam);
  }
  const protectedTarget = Boolean(target.object && target.object.kind !== "computer" && target.object.adminCount);
  const isDomainAdmin = groups.has("domain admins");
  if (protectedTarget && !isDomainAdmin) {
    return {
      allowed: false,
      right,
      grantedTo: ["Domain Admins"],
      reason: `${target.object?.cn} is a protected object (adminCount=1). Only Domain Admins can change it.`,
    };
  }
  const allowed = [...grantedTo].some((sam) => groups.has(sam.toLowerCase()));
  return {
    allowed,
    right,
    grantedTo: [...grantedTo],
    reason: allowed
      ? "Granted by delegation."
      : grantedTo.size > 0
        ? `'${RIGHT_LABELS[right]}' here is delegated to ${[...grantedTo].join(", ")}.`
        : `No group is delegated '${RIGHT_LABELS[right]}' here.`,
  };
}

export function canWorkTickets(world: World, actorId: string): boolean {
  const groups = actorGroupSams(world, actorId);
  return SERVICE_DESK_GROUPS.some((g) => groups.has(g.toLowerCase()));
}

export function personaAccount(world: World, personaId: PersonaId) {
  return userBySam(world, personaById(personaId).sam);
}

/** Effective rights of a persona, for the permissions matrix. */
export function personaRights(world: World, personaId: PersonaId): { scopeId: string; rights: Right[] }[] {
  const account = personaAccount(world, personaId);
  if (!account) return [];
  const groups = actorGroupSams(world, account.id);
  const byScope = new Map<string, Set<Right>>();
  for (const d of DELEGATIONS) {
    if (!groups.has(d.groupSam.toLowerCase())) continue;
    const set = byScope.get(d.scopeId) ?? new Set<Right>();
    for (const r of d.rights) set.add(r);
    byScope.set(d.scopeId, set);
  }
  return [...byScope.entries()].map(([scopeId, rights]) => ({ scopeId, rights: [...rights] }));
}

export function objectContainer(world: World, objectId: string): string | undefined {
  return getObject(world, objectId)?.parentId;
}
