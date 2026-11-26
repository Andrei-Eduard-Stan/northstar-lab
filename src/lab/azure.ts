// Simulated Azure subscription: Resource Manager authorization (RBAC with
// built-in role definitions), resource locks, Azure Policy, network security
// group evaluation and connectivity. Nothing here calls Azure.

import { cloudGroupsOf } from "./entra";
import { cidrContains, ipToInt, isIpv4 } from "./infra";
import type { AzLock, AzNic, AzNsg, AzPolicyAssignment, AzPublicIp, AzResource, AzStorage, AzVm, AzVnet, AzureState, NsgRule, World } from "./types";

export const LOCATION_NAMES: Record<string, string> = {
  uksouth: "UK South",
  ukwest: "UK West",
  northeurope: "North Europe",
  westeurope: "West Europe",
  francecentral: "France Central",
  eastus: "East US",
  eastus2: "East US 2",
  westus2: "West US 2",
};

export const VM_SIZES = ["Standard_B1s", "Standard_B2s", "Standard_B2ms", "Standard_D2s_v5", "Standard_D4s_v5"];

/** vCPUs per size, for the regional quota. */
export const VM_VCPUS: Record<string, number> = { Standard_B1s: 1, Standard_B2s: 2, Standard_B2ms: 2, Standard_D2s_v5: 2, Standard_D4s_v5: 4 };

/** Total Regional vCPUs quota per location in the lab subscription. */
export const REGIONAL_VCPU_QUOTA = 20;

export interface VmImage {
  alias: string;
  urn: string;
  osType: "Windows" | "Linux";
  /** Ports the guest listens on after deployment. */
  ports: number[];
  diskGb: number;
}

export const VM_IMAGES: VmImage[] = [
  { alias: "Win2022Datacenter", urn: "MicrosoftWindowsServer:WindowsServer:2022-datacenter-azure-edition:latest", osType: "Windows", ports: [3389, 5985], diskGb: 127 },
  { alias: "Win2019Datacenter", urn: "MicrosoftWindowsServer:WindowsServer:2019-Datacenter:latest", osType: "Windows", ports: [3389, 5985], diskGb: 127 },
  { alias: "Ubuntu2204", urn: "Canonical:0001-com-ubuntu-server-jammy:22_04-lts-gen2:latest", osType: "Linux", ports: [22], diskGb: 30 },
  { alias: "Debian12", urn: "Debian:debian-12:12-gen2:latest", osType: "Linux", ports: [22], diskGb: 30 },
];

export function vmImage(ref: string): VmImage | undefined {
  const n = ref.trim().toLowerCase();
  return VM_IMAGES.find((i) => i.alias.toLowerCase() === n || i.urn.toLowerCase() === n || i.urn.toLowerCase().replace(/:latest$/, "") === n);
}

/** vCPUs counted against a region's quota: allocated VMs (deallocated ones don't count). */
export function regionalVcpuUsage(az: AzureState, location: string): number {
  return Object.values(az.resources)
    .filter((r): r is AzVm => r.type === "Microsoft.Compute/virtualMachines" && r.location === location && r.power !== "deallocated")
    .reduce((n, vm) => n + (VM_VCPUS[vm.size] ?? 2), 0);
}

export const TYPE_LABEL: Record<AzResource["type"], string> = {
  "Microsoft.Compute/virtualMachines": "Virtual machine",
  "Microsoft.Network/networkInterfaces": "Network interface",
  "Microsoft.Network/publicIPAddresses": "Public IP address",
  "Microsoft.Network/virtualNetworks": "Virtual network",
  "Microsoft.Network/networkSecurityGroups": "Network security group",
  "Microsoft.Storage/storageAccounts": "Storage account",
  "Microsoft.OperationalInsights/workspaces": "Log Analytics workspace",
  "Microsoft.Network/networkWatchers": "Network Watcher",
  "Microsoft.Compute/disks": "Disk",
};

// -------------------------------------------------------------------- ids
export function subscriptionScope(az: AzureState): string {
  return `/subscriptions/${az.subscriptionId}`;
}

export function rgScope(az: AzureState, rg: string): string {
  return `${subscriptionScope(az)}/resourceGroups/${rg}`;
}

export function resourceIdFor(az: AzureState, rg: string, type: string, name: string): string {
  return `${rgScope(az, rg)}/providers/${type}/${name}`;
}

export function getResource(az: AzureState, id: string | null | undefined): AzResource | undefined {
  return id ? az.resources[id.toLowerCase()] : undefined;
}

export function findResourceGroup(az: AzureState, name: string) {
  return az.resourceGroups.find((g) => g.name.toLowerCase() === name.trim().toLowerCase());
}

export function findResource(az: AzureState, ref: string, type?: AzResource["type"], rg?: string): AzResource | undefined {
  const byId = getResource(az, ref);
  if (byId && (!type || byId.type === type)) return byId;
  const n = ref.trim().toLowerCase();
  return Object.values(az.resources).find((r) => r.name.toLowerCase() === n && (!type || r.type === type) && (!rg || r.resourceGroup.toLowerCase() === rg.toLowerCase()));
}

export function resourcesIn(az: AzureState, rg: string): AzResource[] {
  return Object.values(az.resources)
    .filter((r) => r.resourceGroup.toLowerCase() === rg.toLowerCase())
    .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

/** Does `parent` contain (or equal) `child`? Scopes are case-insensitive paths. */
export function scopeContains(parent: string, child: string): boolean {
  const p = parent.toLowerCase().replace(/\/$/, "");
  const c = child.toLowerCase();
  return c === p || c.startsWith(`${p}/`);
}

export function scopeLabel(az: AzureState, scope: string): string {
  if (scope.toLowerCase() === subscriptionScope(az).toLowerCase()) return `Subscription (${az.subscriptionName})`;
  const rg = /\/resourceGroups\/([^/]+)$/i.exec(scope);
  if (rg) return `Resource group ${rg[1]}`;
  const r = getResource(az, scope);
  return r ? `${TYPE_LABEL[r.type]} ${r.name}` : scope;
}

export function cloneAzure(az: AzureState): AzureState {
  return {
    ...az,
    resourceGroups: az.resourceGroups.slice(),
    resources: { ...az.resources },
    roleAssignments: az.roleAssignments.slice(),
    locks: az.locks.slice(),
    policies: az.policies.slice(),
    activity: az.activity.slice(),
  };
}

export function resourceGroupOfScope(scope: string): string {
  return /\/resourceGroups\/([^/]+)/i.exec(scope)?.[1] ?? "";
}

// ------------------------------------------------------------------ RBAC
export interface RoleDefinition {
  name: string;
  id: string;
  description: string;
  actions: string[];
  notActions: string[];
}

export const ROLE_DEFINITIONS: RoleDefinition[] = [
  { name: "Owner", id: "8e3af657-a8ff-443c-a75c-2fe8c4bcb635", description: "Full access to manage all resources, including assigning roles.", actions: ["*"], notActions: [] },
  {
    name: "Contributor",
    id: "b24988ac-6180-42a0-ab88-20f7382dd24c",
    description: "Full access to manage all resources, but can't assign roles, manage locks or policy assignments.",
    actions: ["*"],
    notActions: ["Microsoft.Authorization/*/Delete", "Microsoft.Authorization/*/Write", "Microsoft.Authorization/elevateAccess/Action"],
  },
  { name: "Reader", id: "acdd72a7-3385-48ef-bd42-f606fba81ae7", description: "View all resources, but make no changes.", actions: ["*/read"], notActions: [] },
  { name: "User Access Administrator", id: "18d7d88d-d35e-4fb5-a5c3-7773c20a72d9", description: "Manage user access to Azure resources.", actions: ["*/read", "Microsoft.Authorization/*", "Microsoft.Support/*"], notActions: [] },
  {
    name: "Virtual Machine Contributor",
    id: "9980e02c-c2be-4d73-94e8-173b1dc7cf3c",
    description: "Manage virtual machines, but not the networks or storage accounts they're connected to.",
    actions: [
      "Microsoft.Authorization/*/read",
      "Microsoft.Compute/virtualMachines/*",
      "Microsoft.Network/networkInterfaces/*",
      "Microsoft.Network/networkSecurityGroups/join/action",
      "Microsoft.Network/networkSecurityGroups/read",
      "Microsoft.Network/publicIPAddresses/join/action",
      "Microsoft.Network/publicIPAddresses/read",
      "Microsoft.Network/virtualNetworks/read",
      "Microsoft.Network/virtualNetworks/subnets/join/action",
      "Microsoft.Resources/deployments/*",
      "Microsoft.Resources/subscriptions/resourceGroups/read",
      "Microsoft.Storage/storageAccounts/read",
      "Microsoft.Compute/disks/*",
    ],
    notActions: [],
  },
  {
    name: "Network Contributor",
    id: "4d97b98b-1d4f-4787-a291-c67834d212e7",
    description: "Manage networks, but not access to them.",
    actions: ["Microsoft.Authorization/*/read", "Microsoft.Network/*", "Microsoft.ResourceHealth/availabilityStatuses/read", "Microsoft.Resources/deployments/*", "Microsoft.Resources/subscriptions/resourceGroups/read"],
    notActions: [],
  },
  {
    name: "Storage Account Contributor",
    id: "17d1049b-9a84-46fb-8f53-869881c3d3ab",
    description: "Manage storage accounts, but not access to them.",
    actions: ["Microsoft.Authorization/*/read", "Microsoft.Storage/storageAccounts/*", "Microsoft.Resources/deployments/*", "Microsoft.Resources/subscriptions/resourceGroups/read"],
    notActions: [],
  },
];

export function roleDefinition(name: string): RoleDefinition | undefined {
  return ROLE_DEFINITIONS.find((r) => r.name.toLowerCase() === name.trim().toLowerCase() || r.id === name.trim().toLowerCase());
}

function actionMatches(pattern: string, action: string): boolean {
  const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");
  return re.test(action);
}

export function roleAllows(role: RoleDefinition, action: string): boolean {
  return role.actions.some((p) => actionMatches(p, action)) && !role.notActions.some((p) => actionMatches(p, action));
}

/** The user plus every Entra group it's in (Azure RBAC honours group assignments). */
export function principalIdsFor(world: World, userId: string): string[] {
  return [userId, ...cloudGroupsOf(world.entra, userId).map((g) => g.id)];
}

export function assignmentsFor(world: World, userId: string, scope?: string) {
  const ids = principalIdsFor(world, userId);
  return world.azure.roleAssignments.filter((a) => ids.includes(a.principalId) && (!scope || scopeContains(a.scope, scope)));
}

export function azureAuthorize(world: World, userId: string, action: string, scope: string): { allowed: boolean; via?: string } {
  for (const a of assignmentsFor(world, userId, scope)) {
    const role = roleDefinition(a.role);
    if (role && roleAllows(role, action)) return { allowed: true, via: `${a.role} at ${scopeLabel(world.azure, a.scope)}` };
  }
  return { allowed: false };
}

export function canRead(world: World, userId: string, scope: string): boolean {
  return azureAuthorize(world, userId, "Microsoft.Resources/subscriptions/resourceGroups/read", scope).allowed || assignmentsFor(world, userId).some((a) => scopeContains(scope, a.scope) || scopeContains(a.scope, scope));
}

export function authorizationFailedMessage(upn: string, objectId: string, action: string, scope: string): string {
  return `The client '${upn}' with object id '${objectId}' does not have authorization to perform action '${action}' over scope '${scope}' or the scope is invalid. If access was recently granted, please refresh your credentials.`;
}

// ------------------------------------------------------------------ locks
export type LockOperation = "write" | "delete" | "action";

export function blockingLock(az: AzureState, scope: string, op: LockOperation): AzLock | undefined {
  return az.locks.find((l) => scopeContains(l.scope, scope) && (l.level === "ReadOnly" || op === "delete"));
}

/** Deleting a resource group also needs every lock inside it to be gone. */
export function locksWithin(az: AzureState, scope: string): AzLock[] {
  return az.locks.filter((l) => scopeContains(scope, l.scope) || scopeContains(l.scope, scope));
}

export function scopeLockedMessage(scope: string, op: LockOperation, locks: AzLock[]): string {
  const verb = op === "delete" ? "delete" : op === "action" ? "action" : "write";
  return `The scope '${scope}' cannot perform ${verb} operation because following scope(s) are locked: '${locks.map((l) => l.scope).join("', '")}'. Please remove the lock and try again.`;
}

// ----------------------------------------------------------------- policy
export const POLICY_DEFINITION_NAME: Record<AzPolicyAssignment["definition"], string> = {
  allowedLocations: "Allowed locations",
  requireRgTag: "Require a tag on resource groups",
  storageNetworkRestriction: "Storage accounts should restrict network access",
  storagePublicAccess: "Storage account public access should be disallowed",
};

export interface PolicyRequest {
  kind: "resourceGroup" | "resource";
  scope: string;
  name: string;
  location: string;
  tags: Record<string, string>;
  type?: AzResource["type"];
}

function hasTag(tags: Record<string, string>, name: string): boolean {
  return Object.keys(tags).some((k) => k.toLowerCase() === name.toLowerCase());
}

/** The first enforced Deny assignment the request violates. */
export function policyDenial(az: AzureState, req: PolicyRequest): AzPolicyAssignment | undefined {
  return az.policies.find((p) => {
    if (p.effect !== "Deny" || p.enforcement !== "Default" || !scopeContains(p.scope, req.scope)) return false;
    if (p.definition === "allowedLocations" && req.kind === "resource") {
      const allowed = (p.params.listOfAllowedLocations as string[]) ?? [];
      return req.location !== "global" && !allowed.includes(req.location.toLowerCase());
    }
    if (p.definition === "requireRgTag" && req.kind === "resourceGroup") return !hasTag(req.tags, String(p.params.tagName ?? ""));
    return false;
  });
}

export function policyDeniedMessage(p: AzPolicyAssignment, name: string): string {
  return `Resource '${name}' was disallowed by policy. Reasons: '${p.definition === "allowedLocations" ? `The location isn't in the allowed list (${((p.params.listOfAllowedLocations as string[]) ?? []).join(", ")}).` : `The '${String(p.params.tagName)}' tag is required.`}'. Policy assignment: '${p.displayName}' (${p.name}).`;
}

export interface ComplianceRow {
  assignment: AzPolicyAssignment;
  resourceId: string;
  name: string;
  compliant: boolean;
  reason: string;
}

export function policyCompliance(az: AzureState): ComplianceRow[] {
  const rows: ComplianceRow[] = [];
  for (const p of az.policies) {
    if (p.definition === "requireRgTag") {
      for (const g of az.resourceGroups) {
        if (!scopeContains(p.scope, rgScope(az, g.name))) continue;
        const ok = hasTag(g.tags, String(p.params.tagName));
        rows.push({ assignment: p, resourceId: rgScope(az, g.name), name: g.name, compliant: ok, reason: ok ? "Tag present." : `No '${String(p.params.tagName)}' tag.` });
      }
      continue;
    }
    for (const r of Object.values(az.resources)) {
      if (!scopeContains(p.scope, r.id)) continue;
      if (p.definition === "allowedLocations") {
        const allowed = (p.params.listOfAllowedLocations as string[]) ?? [];
        const ok = allowed.includes(r.location);
        rows.push({ assignment: p, resourceId: r.id, name: r.name, compliant: ok, reason: ok ? `In ${LOCATION_NAMES[r.location] ?? r.location}.` : `In ${r.location}, which isn't allowed.` });
      } else if (r.type === "Microsoft.Storage/storageAccounts") {
        const ok = p.definition === "storageNetworkRestriction" ? r.defaultAction === "Deny" : !r.allowBlobPublicAccess;
        const reason = p.definition === "storageNetworkRestriction" ? (ok ? "The firewall denies by default." : "The storage firewall allows all networks.") : ok ? "Blob public access is disabled." : "Blob public access is allowed.";
        rows.push({ assignment: p, resourceId: r.id, name: r.name, compliant: ok, reason });
      }
    }
  }
  return rows;
}

// ---------------------------------------------------------------- network
export const AZURE_LOAD_BALANCER_IP = "168.63.129.16";
export const SERVICE_TAGS = ["Internet", "VirtualNetwork", "AzureLoadBalancer"];

function isPrivate(ip: string): boolean {
  return ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"].some((c) => cidrContains(c, ip));
}

function vnetSpaces(az: AzureState): string[] {
  return Object.values(az.resources).flatMap((r) => (r.type === "Microsoft.Network/virtualNetworks" ? r.addressSpace : []));
}

function prefixMatches(prefix: string, ip: string, spaces: string[]): boolean {
  return prefix.split(",").some((raw) => {
    const p = raw.trim();
    if (p === "*" || p.toLowerCase() === "any") return true;
    if (p.toLowerCase() === "internet") return !isPrivate(ip) && !spaces.some((s) => cidrContains(s, ip)) && ip !== AZURE_LOAD_BALANCER_IP;
    if (p.toLowerCase() === "virtualnetwork") return spaces.some((s) => cidrContains(s, ip));
    if (p.toLowerCase() === "azureloadbalancer") return ip === AZURE_LOAD_BALANCER_IP;
    return cidrContains(p.includes("/") ? p : `${p}/32`, ip);
  });
}

function portMatches(range: string, port: number | null): boolean {
  return range.split(",").some((raw) => {
    const r = raw.trim();
    if (r === "*") return true;
    if (port === null) return false;
    const [lo, hi] = r.split("-").map(Number);
    return hi === undefined ? port === lo : port >= lo && port <= hi;
  });
}

export const DEFAULT_RULES: NsgRule[] = [
  { name: "AllowVnetInBound", priority: 65000, direction: "Inbound", access: "Allow", protocol: "*", sourceAddressPrefix: "VirtualNetwork", sourcePortRange: "*", destinationAddressPrefix: "VirtualNetwork", destinationPortRange: "*", description: "Allow inbound traffic from all VMs in VNET" },
  { name: "AllowAzureLoadBalancerInBound", priority: 65001, direction: "Inbound", access: "Allow", protocol: "*", sourceAddressPrefix: "AzureLoadBalancer", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "*", description: "Allow inbound traffic from azure load balancer" },
  { name: "DenyAllInBound", priority: 65500, direction: "Inbound", access: "Deny", protocol: "*", sourceAddressPrefix: "*", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "*", description: "Deny all inbound traffic" },
  { name: "AllowVnetOutBound", priority: 65000, direction: "Outbound", access: "Allow", protocol: "*", sourceAddressPrefix: "VirtualNetwork", sourcePortRange: "*", destinationAddressPrefix: "VirtualNetwork", destinationPortRange: "*", description: "Allow outbound traffic from all VMs to all VMs in VNET" },
  { name: "AllowInternetOutBound", priority: 65001, direction: "Outbound", access: "Allow", protocol: "*", sourceAddressPrefix: "*", sourcePortRange: "*", destinationAddressPrefix: "Internet", destinationPortRange: "*", description: "Allow outbound traffic from all VMs to Internet" },
  { name: "DenyAllOutBound", priority: 65500, direction: "Outbound", access: "Deny", protocol: "*", sourceAddressPrefix: "*", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "*", description: "Deny all outbound traffic" },
];

export interface NsgDecision {
  access: "Allow" | "Deny";
  ruleName: string;
  rule: NsgRule;
}

/** First matching rule by priority, custom then default rules (Azure NSG semantics). */
export function evaluateNsg(az: AzureState, nsg: AzNsg, direction: "Inbound" | "Outbound", protocol: "Tcp" | "Udp" | "Icmp", remoteIp: string, localIp: string, localPort: number | null): NsgDecision {
  const spaces = vnetSpaces(az);
  const rules = [...nsg.rules.map((r) => ({ r, d: false })), ...DEFAULT_RULES.map((r) => ({ r, d: true }))]
    .filter(({ r }) => r.direction === direction)
    .sort((a, b) => a.r.priority - b.r.priority);
  for (const { r, d } of rules) {
    if (r.protocol !== "*" && r.protocol !== protocol) continue;
    const [src, dst] = direction === "Inbound" ? [remoteIp, localIp] : [localIp, remoteIp];
    if (!prefixMatches(r.sourceAddressPrefix, src, spaces) || !prefixMatches(r.destinationAddressPrefix, dst, spaces)) continue;
    if (!portMatches(r.destinationPortRange, protocol === "Icmp" ? null : localPort) && r.destinationPortRange !== "*") continue;
    return { access: r.access, ruleName: `${d ? "defaultSecurityRules" : "securityRules"}/${r.name}`, rule: r };
  }
  return { access: "Deny", ruleName: "defaultSecurityRules/DenyAllInBound", rule: DEFAULT_RULES[2] };
}

export interface VmNetwork {
  nic?: AzNic;
  vnet?: AzVnet;
  subnetName?: string;
  subnetNsg?: AzNsg;
  nicNsg?: AzNsg;
  publicIp?: AzPublicIp;
}

export function vmNetwork(az: AzureState, vm: AzVm): VmNetwork {
  const nic = getResource(az, vm.nicId) as AzNic | undefined;
  if (!nic) return {};
  const vnetId = nic.subnetId.replace(/\/subnets\/[^/]+$/i, "");
  const vnet = getResource(az, vnetId) as AzVnet | undefined;
  const subnetName = /\/subnets\/([^/]+)$/i.exec(nic.subnetId)?.[1];
  const subnet = vnet?.subnets.find((s) => s.name.toLowerCase() === subnetName?.toLowerCase());
  return {
    nic,
    vnet,
    subnetName,
    subnetNsg: getResource(az, subnet?.nsgId) as AzNsg | undefined,
    nicNsg: getResource(az, nic.nsgId) as AzNsg | undefined,
    publicIp: getResource(az, nic.publicIpId) as AzPublicIp | undefined,
  };
}

export interface IpFlowResult {
  access: "Allow" | "Deny";
  ruleName: string;
  nsgName: string;
}

/** Network Watcher IP flow verify: subnet NSG, then NIC NSG (inbound). */
export function ipFlowVerify(az: AzureState, vm: AzVm, protocol: "Tcp" | "Udp", localPort: number, remoteIp: string): IpFlowResult {
  const net = vmNetwork(az, vm);
  const localIp = net.nic?.privateIp ?? "0.0.0.0";
  for (const nsg of [net.subnetNsg, net.nicNsg]) {
    if (!nsg) continue;
    const d = evaluateNsg(az, nsg, "Inbound", protocol, remoteIp, localIp, localPort);
    if (d.access === "Deny") return { access: "Deny", ruleName: d.ruleName, nsgName: nsg.name };
  }
  const last = net.nicNsg ?? net.subnetNsg;
  if (!last) return { access: net.publicIp?.sku === "Standard" ? "Deny" : "Allow", ruleName: "", nsgName: "" };
  return { access: "Allow", ruleName: evaluateNsg(az, last, "Inbound", protocol, remoteIp, localIp, localPort).ruleName, nsgName: last.name };
}

export type AzFlowStage = "ok" | "stopped" | "no-route" | "nsg" | "not-listening" | "no-public-ip";

export const AZ_STAGE_TEXT: Record<AzFlowStage, string> = {
  ok: "Connected",
  stopped: "No response (timed out)",
  "no-route": "No route",
  nsg: "No response (timed out)",
  "not-listening": "Connection refused",
  "no-public-ip": "No response (timed out)",
};

export interface AzFlowResult {
  allowed: boolean;
  stage: AzFlowStage;
  targetIp: string;
  sourceIp: string;
  ruleName?: string;
  nsgName?: string;
  detail: string;
}

export type AzFlowSource = { kind: "internet" | "office"; ip: string; label: string } | { kind: "vm"; vm: AzVm };

export const INTERNET_CLIENT_IP = "192.0.2.10";

export function azureFlow(world: World, source: AzFlowSource, target: AzVm, port: number, protocol: "Tcp" | "Udp" = "Tcp"): AzFlowResult {
  const az = world.azure;
  const net = vmNetwork(az, target);
  const viaPublic = source.kind !== "vm";
  const sourceIp = source.kind === "vm" ? (vmNetwork(az, source.vm).nic?.privateIp ?? "") : source.ip;
  const targetIp = viaPublic ? (net.publicIp?.ip ?? "") : (net.nic?.privateIp ?? "");
  const base = { targetIp, sourceIp };
  if (viaPublic && !net.publicIp) return { ...base, allowed: false, stage: "no-public-ip", detail: `${target.name} has no public IP address, so it can't be reached from outside Azure.` };
  if (!viaPublic) {
    const srcNet = vmNetwork(az, (source as { vm: AzVm }).vm);
    if (!srcNet.vnet || srcNet.vnet.id !== net.vnet?.id) return { ...base, allowed: false, stage: "no-route", detail: "The virtual machines are in different virtual networks with no peering." };
  }
  if (target.power !== "running") return { ...base, allowed: false, stage: "stopped", detail: `${target.name} is ${target.power}.` };
  const flow = ipFlowVerify(az, target, protocol, port, sourceIp);
  if (flow.access === "Deny") {
    return { ...base, allowed: false, stage: "nsg", ruleName: flow.ruleName, nsgName: flow.nsgName, detail: flow.nsgName ? `${flow.nsgName} denies it (${flow.ruleName}).` : "Standard public IP addresses block inbound traffic unless a network security group allows it." };
  }
  if (!target.ports.includes(port)) return { ...base, allowed: false, stage: "not-listening", ruleName: flow.ruleName, nsgName: flow.nsgName, detail: `Nothing on ${target.name} listens on ${protocol.toUpperCase()} ${port}.` };
  return { ...base, allowed: true, stage: "ok", ruleName: flow.ruleName, nsgName: flow.nsgName, detail: `Allowed by ${flow.nsgName || "no NSG"} (${flow.ruleName || "no rule"}), and ${target.name} accepts the connection.` };
}

export function vmByPublicIp(az: AzureState, ip: string): AzVm | undefined {
  const pip = Object.values(az.resources).find((r): r is AzPublicIp => r.type === "Microsoft.Network/publicIPAddresses" && r.ip === ip);
  const nic = getResource(az, pip?.nicId) as AzNic | undefined;
  return getResource(az, nic?.vmId) as AzVm | undefined;
}

export function vmByPrivateIp(az: AzureState, ip: string): AzVm | undefined {
  const nic = Object.values(az.resources).find((r): r is AzNic => r.type === "Microsoft.Network/networkInterfaces" && r.privateIp === ip);
  return getResource(az, nic?.vmId) as AzVm | undefined;
}

export function inAzureAddressSpace(az: AzureState, ip: string): boolean {
  return vnetSpaces(az).some((s) => cidrContains(s, ip));
}

export function vmHealth(vm: AzVm): { status: "Available" | "Unavailable"; detail: string } {
  if (vm.power === "running") return { status: "Available", detail: "There aren't any known Azure platform problems affecting this virtual machine." };
  return { status: "Unavailable", detail: vm.power === "deallocated" ? "The virtual machine was deallocated by a user or process; it isn't running or billed for compute." : "The virtual machine was stopped by a user or process from inside the guest; compute is still billed." };
}

// ------------------------------------------------------------- validation
const RULE_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,78}[A-Za-z0-9_])?$/;

function validPrefix(p: string): boolean {
  return p.split(",").every((raw) => {
    const x = raw.trim();
    if (x === "*" || SERVICE_TAGS.some((t) => t.toLowerCase() === x.toLowerCase())) return true;
    const [ip, bits] = x.split("/");
    return isIpv4(ip) && (bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= 32));
  });
}

function validPorts(p: string): boolean {
  return p.split(",").every((raw) => {
    const x = raw.trim();
    if (x === "*") return true;
    const parts = x.split("-").map(Number);
    return parts.length <= 2 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 65535);
  });
}

export function nsgRuleProblem(rule: NsgRule, others: NsgRule[]): string | null {
  if (!RULE_NAME.test(rule.name)) return `'${rule.name}' isn't a valid rule name: use 1-80 letters, digits, dots, dashes or underscores, starting with a letter or digit.`;
  if (!Number.isInteger(rule.priority) || rule.priority < 100 || rule.priority > 4096) return `Priority ${rule.priority} is out of range. Use a whole number from 100 to 4096.`;
  const clash = others.find((o) => o.name.toLowerCase() !== rule.name.toLowerCase() && o.direction === rule.direction && o.priority === rule.priority);
  if (clash) return `Rule '${rule.name}' has the same priority (${rule.priority}) and direction as '${clash.name}'. Priorities must be unique per direction. (SecurityRuleConflict)`;
  if (!["Tcp", "Udp", "Icmp", "*"].includes(rule.protocol)) return `'${rule.protocol}' isn't a protocol. Use Tcp, Udp, Icmp or *.`;
  if (!["Allow", "Deny"].includes(rule.access) || !["Inbound", "Outbound"].includes(rule.direction)) return "Access must be Allow or Deny, and direction Inbound or Outbound.";
  if (!validPrefix(rule.sourceAddressPrefix) || !validPrefix(rule.destinationAddressPrefix)) return "Address prefixes must be *, a service tag (Internet, VirtualNetwork, AzureLoadBalancer), an IP address or a CIDR range.";
  if (!validPorts(rule.destinationPortRange) || !validPorts(rule.sourcePortRange)) return "Port ranges must be *, a port, or a range such as 1000-2000.";
  return null;
}

export function storageNameProblem(name: string): string | null {
  if (!/^[a-z0-9]{3,24}$/.test(name)) return `'${name}' isn't a valid storage account name. Use 3 to 24 lower-case letters and digits. (AccountNameInvalid)`;
  return null;
}

/** Names already used by other (fictional) Azure customers: storage account names are global. */
export const TAKEN_STORAGE_NAMES = ["storage", "test", "northstar", "backup", "data", "files", "logs", "prod", "dev", "careers"];

export function resourceGroupNameProblem(name: string): string | null {
  if (!/^[-\w.()]{1,90}$/.test(name) || name.endsWith(".")) return `'${name}' isn't a valid resource group name: up to 90 letters, digits, underscores, hyphens, periods and parentheses, not ending in a period.`;
  return null;
}

export function ipFromInt(n: number | null): string {
  return n === null ? "" : [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

export function nextFreeIp(az: AzureState, prefix: string): string {
  const base = ipToInt(prefix.split("/")[0]) ?? 0;
  const used = new Set(Object.values(az.resources).flatMap((r) => (r.type === "Microsoft.Network/networkInterfaces" ? [r.privateIp] : [])));
  for (let i = 4; i < 250; i += 1) {
    const ip = ipFromInt(base + i);
    if (!used.has(ip)) return ip;
  }
  return ipFromInt(base + 250);
}

// ------------------------------------------------------ names and addresses
const NAME_RULES: Record<string, { re: RegExp; text: string }> = {
  "Microsoft.Network/virtualNetworks": { re: /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9_])?$/, text: "2 to 64 letters, digits, underscores, periods or hyphens, starting with a letter or digit and ending with a letter, digit or underscore" },
  "Microsoft.Network/networkSecurityGroups": { re: /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,78}[A-Za-z0-9_])?$/, text: "1 to 80 letters, digits, underscores, periods or hyphens, starting with a letter or digit and ending with a letter, digit or underscore" },
  "Microsoft.Network/publicIPAddresses": { re: /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,78}[A-Za-z0-9_])?$/, text: "1 to 80 letters, digits, underscores, periods or hyphens, starting with a letter or digit and ending with a letter, digit or underscore" },
  "Microsoft.Network/networkInterfaces": { re: /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,78}[A-Za-z0-9_])?$/, text: "1 to 80 letters, digits, underscores, periods or hyphens, starting with a letter or digit and ending with a letter, digit or underscore" },
  subnet: { re: /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,78}[A-Za-z0-9_])?$/, text: "1 to 80 letters, digits, underscores, periods or hyphens" },
};

export function azureNameProblem(type: keyof typeof NAME_RULES | "Microsoft.Compute/virtualMachines", name: string, osType: "Windows" | "Linux" = "Windows"): string | null {
  if (type === "Microsoft.Compute/virtualMachines") {
    if (osType === "Windows" && (!/^[A-Za-z0-9-]{1,15}$/.test(name) || /^\d+$/.test(name))) return `'${name}' isn't a valid Windows computer name: 1 to 15 letters, digits or hyphens, not only digits. (InvalidParameter)`;
    if (osType === "Linux" && !/^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$/.test(name)) return `'${name}' isn't a valid Linux host name: up to 64 letters, digits, periods or hyphens. (InvalidParameter)`;
    return null;
  }
  const rule = NAME_RULES[type];
  return rule.re.test(name) ? null : `'${name}' isn't a valid name: use ${rule.text}. (InvalidResourceName)`;
}

/** Problems with a CIDR prefix: format, host bits set, or a size outside min..max bits. */
export function cidrProblem(prefix: string, minBits: number, maxBits: number): string | null {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(prefix.trim());
  if (!m || ipToInt(m[1]) === null) return `'${prefix}' isn't a CIDR prefix such as 10.60.0.0/16. (InvalidAddressPrefixFormat)`;
  const bits = Number(m[2]);
  if (bits < minBits || bits > maxBits) return `'${prefix}' has a /${bits} mask; use /${minBits} to /${maxBits}. (InvalidAddressPrefix)`;
  const base = ipToInt(m[1]) as number;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  if (((base & mask) >>> 0) !== base) return `'${prefix}' has host bits set: the network address is ${ipFromInt((base & mask) >>> 0)}/${bits}. (InvalidCIDRNotation)`;
  return null;
}

function cidrRange(prefix: string): [number, number] {
  const [ip, bitsText] = prefix.split("/");
  const base = ipToInt(ip) ?? 0;
  const bits = Number(bitsText);
  const size = 2 ** (32 - bits);
  return [base, base + size - 1];
}

export function cidrOverlaps(a: string, b: string): boolean {
  const [a0, a1] = cidrRange(a);
  const [b0, b1] = cidrRange(b);
  return a0 <= b1 && b0 <= a1;
}

export function cidrWithin(inner: string, outer: string): boolean {
  const [i0, i1] = cidrRange(inner);
  const [o0, o1] = cidrRange(outer);
  return i0 >= o0 && i1 <= o1;
}

/** Problems with a VM admin password (Azure's rules; the lab never stores it). */
export function vmPasswordProblem(candidate: string, username: string, osType: "Windows" | "Linux"): string | null {
  const min = osType === "Windows" ? 12 : 6;
  const max = osType === "Windows" ? 123 : 72;
  if (candidate.length < min || candidate.length > max) return `The supplied password must be between ${min}-${max} characters long and must satisfy at least 3 of password complexity requirements. (InvalidParameter)`;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(candidate)).length;
  if (classes < 3) return `The supplied password must be between ${min}-${max} characters long and must satisfy at least 3 of password complexity requirements from the following: 1) Contains an uppercase character 2) Contains a lowercase character 3) Contains a numeric digit 4) Contains a special character. (InvalidParameter)`;
  if (username && candidate.toLowerCase().includes(username.toLowerCase())) return "The password can't contain the user name. (InvalidParameter)";
  return null;
}

const RESERVED_ADMIN_NAMES = ["administrator", "admin", "user", "user1", "test", "test1", "guest", "root", "sql", "support", "server", "owner", "sys", "1", "123", "a"];

export function adminUsernameProblem(name: string): string | null {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,19}$/.test(name) || name.endsWith(".")) return `'${name}' isn't a valid admin user name: 1 to 20 letters, digits, underscores, periods or hyphens. (InvalidParameter)`;
  if (RESERVED_ADMIN_NAMES.includes(name.toLowerCase())) return `The admin user name '${name}' is reserved. Choose another name. (InvalidParameter)`;
  return null;
}

/** The first free address in a subnet: Azure keeps .0 to .3 and the last address. */
export function freeIpInSubnet(az: AzureState, prefix: string): string | null {
  const [first, last] = cidrRange(prefix);
  const used = new Set(Object.values(az.resources).flatMap((r) => (r.type === "Microsoft.Network/networkInterfaces" ? [r.privateIp] : [])));
  for (let n = first + 4; n < last; n += 1) {
    const ip = ipFromInt(n);
    if (!used.has(ip)) return ip;
  }
  return null;
}

/** Deterministic public IP in the lab's documentation range for new public IP resources. */
export function nextPublicIp(az: AzureState): string {
  const used = new Set(Object.values(az.resources).flatMap((r) => (r.type === "Microsoft.Network/publicIPAddresses" ? [r.ip] : [])));
  for (let i = 40; i < 250; i += 1) {
    const ip = `203.0.113.${i}`;
    if (!used.has(ip)) return ip;
  }
  return "203.0.113.250";
}

/** NICs whose subnet is in this VNet (or this subnet). */
export function nicsInSubnet(az: AzureState, vnetId: string, subnetName?: string): AzNic[] {
  const base = `${vnetId}/subnets/`.toLowerCase();
  return Object.values(az.resources).filter((r): r is AzNic => r.type === "Microsoft.Network/networkInterfaces" && r.subnetId.toLowerCase().startsWith(base) && (!subnetName || r.subnetId.toLowerCase() === `${base}${subnetName.toLowerCase()}`));
}

export function storageSummary(s: AzStorage): string {
  return s.defaultAction === "Deny" ? `Selected networks (${s.ipRules.length} IP rule${s.ipRules.length === 1 ? "" : "s"}, ${s.vnetSubnetIds.length} subnet${s.vnetSubnetIds.length === 1 ? "" : "s"})` : "All networks";
}
