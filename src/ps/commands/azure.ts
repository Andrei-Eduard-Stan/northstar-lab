// Simulated Az PowerShell cmdlets (Az.Accounts, Az.Resources, Az.Compute,
// Az.Network, Az.Storage, Az.Monitor, Az.PolicyInsights) over the lab's
// Azure subscription. Reads honour Azure RBAC; changes go through the
// LabEngine, which applies RBAC, resource locks and Azure Policy the way
// Azure Resource Manager does. Nothing here contacts Azure.

import {
  authorizationFailedMessage,
  canRead,
  DEFAULT_RULES,
  findResourceGroup,
  getResource,
  policyCompliance,
  rgScope,
  ROLE_DEFINITIONS,
  roleDefinition,
  scopeContains,
  subscriptionScope,
  vmNetwork,
} from "../../lab/azure";
import type { ConnectionSource } from "../../lab/azure-ops";
import { cloudGroupByName, findCloudUser, OFFICE_EGRESS, principalName } from "../../lab/entra";
import { isWhatIf, type WhatIf } from "../../lab/engine";
import type { AzLock, AzNic, AzNsg, AzPublicIp, AzResource, AzResourceGroup, AzRoleAssignment, AzStorage, AzureState, AzVm, AzVnet, NsgRule } from "../../lab/types";
import { ODataError, parseODataFilter, pathGetter } from "../../lab/odata-filter";
import type { CmdContext, CommandDef, Params } from "../runtime";
import { isNull, PSHashtable, PSObject, toStr } from "../values";
import { actor, azFail, azSession, cloudCall, PS, world } from "./cloud-common";
import { asArray, command, p } from "./helpers";

const ACCOUNTS = "Az.Accounts";
export const RESOURCES = "Az.Resources";
export const COMPUTE = "Az.Compute";
export const NETWORK = "Az.Network";
const STORAGE = "Az.Storage";
const MONITOR = "Az.Monitor";
const POLICY = "Az.PolicyInsights";
const LAB = "Northstar.Lab";

export const T = (n: string) => `Microsoft.Azure.Commands.${n}`;

export function az(ctx: CmdContext): AzureState {
  return world(ctx).azure;
}

export function done<T>(value: T | undefined): Exclude<T, WhatIf> | undefined {
  return value === undefined || isWhatIf(value) ? undefined : (value as Exclude<T, WhatIf>);
}

export function tagsTable(tags: Record<string, string>): PSHashtable {
  const h = new PSHashtable();
  for (const [k, v] of Object.entries(tags)) h.set(k, v);
  return h;
}

export function tagsFrom(value: unknown): Record<string, string> {
  if (!(value instanceof PSHashtable)) return {};
  return Object.fromEntries(value.keys().map((k) => [toStr(k), toStr(value.get(k) ?? "")]));
}

function canSee(ctx: CmdContext, scope: string): boolean {
  return canRead(world(ctx), actor(ctx).id, scope);
}

function denyRead(ctx: CmdContext, action: string, scope: string): never {
  const me = actor(ctx);
  return azFail(ctx, "AccessDenied", "AuthorizationFailed", authorizationFailedMessage(me.userPrincipalName, me.id, action, scope), "Reading needs an Azure role (Reader or above) at this scope or above it.");
}

export function requireRg(ctx: CmdContext, name: unknown): AzResourceGroup {
  const n = toStr(name);
  const rg = findResourceGroup(az(ctx), n);
  if (!rg) azFail(ctx, "NotFound", "ResourceGroupNotFound", `Resource group '${n}' could not be found.`);
  if (!canSee(ctx, rgScope(az(ctx), rg?.name ?? n))) denyRead(ctx, "Microsoft.Resources/subscriptions/resourceGroups/read", rgScope(az(ctx), rg?.name ?? n));
  return rg as AzResourceGroup;
}

export function requireResource<K extends AzResource["type"]>(ctx: CmdContext, type: K, name: unknown, rgName?: unknown): Extract<AzResource, { type: K }> {
  const n = toStr(name);
  const rg = rgName === undefined || isNull(rgName) ? undefined : toStr(rgName);
  const r = Object.values(az(ctx).resources).find((x) => x.type === type && x.name.toLowerCase() === n.toLowerCase() && (!rg || x.resourceGroup.toLowerCase() === rg.toLowerCase()));
  if (!r) azFail(ctx, "NotFound", "ResourceNotFound", `The Resource '${type}/${n}' under resource group '${rg ?? "(any)"}' was not found.`);
  if (!canSee(ctx, (r as AzResource).id)) denyRead(ctx, `${type}/read`, (r as AzResource).id);
  return r as Extract<AzResource, { type: K }>;
}

export function visibleOfType<K extends AzResource["type"]>(ctx: CmdContext, type: K, rgName?: unknown): Extract<AzResource, { type: K }>[] {
  const rg = rgName === undefined || isNull(rgName) ? undefined : toStr(rgName);
  if (rg) requireRg(ctx, rg);
  return Object.values(az(ctx).resources)
    .filter((r): r is Extract<AzResource, { type: K }> => r.type === type && (!rg || r.resourceGroup.toLowerCase() === rg.toLowerCase()) && canSee(ctx, r.id))
    .sort((a, b) => a.resourceGroup.localeCompare(b.resourceGroup) || a.name.localeCompare(b.name));
}

// ------------------------------------------------------------- objects
function rgObject(state: AzureState, rg: AzResourceGroup): PSObject {
  return PSObject.from(
    { ResourceGroupName: rg.name, Location: rg.location, ProvisioningState: "Succeeded", Tags: tagsTable(rg.tags), ResourceId: rgScope(state, rg.name) },
    [T("ResourceManager.Cmdlets.SdkModels.PSResourceGroup")],
    { view: "list", display: ["ResourceGroupName", "Location", "ProvisioningState", "Tags", "ResourceId"] },
  );
}

export function resourceObject(r: AzResource): PSObject {
  return PSObject.from(
    { Name: r.name, ResourceGroupName: r.resourceGroup, ResourceType: r.type, Location: r.location, ResourceId: r.id, Id: r.id, Tags: tagsTable(r.tags) },
    [T("ResourceManager.Cmdlets.SdkModels.PSResource")],
    { view: "table", display: ["Name", "ResourceGroupName", "ResourceType", "Location"] },
  );
}

const POWER_TEXT: Record<AzVm["power"], string> = { running: "VM running", stopped: "VM stopped", deallocated: "VM deallocated" };

export function vmObject(state: AzureState, vm: AzVm, status: boolean): PSObject {
  const nic = getResource(state, vm.nicId) as AzNic | undefined;
  const obj = PSObject.from(
    {
      ResourceGroupName: vm.resourceGroup,
      Name: vm.name,
      Location: vm.location,
      VmSize: vm.size,
      OsType: vm.osType,
      NIC: nic?.name ?? null,
      ProvisioningState: "Succeeded",
      PowerState: status ? POWER_TEXT[vm.power] : null,
      Id: vm.id,
      HardwareProfile: PSObject.from({ VmSize: vm.size }, ["Microsoft.Azure.Management.Compute.Models.HardwareProfile"], { toStringValue: vm.size }),
      StorageProfile: PSObject.from({ ImageReference: vm.image }, ["Microsoft.Azure.Management.Compute.Models.StorageProfile"], { toStringValue: vm.image }),
      OSProfile: PSObject.from({ ComputerName: vm.name.replace(/^vm-/, "").slice(0, 15), AdminUsername: vm.adminUsername }, ["Microsoft.Azure.Management.Compute.Models.OSProfile"], { toStringValue: vm.adminUsername }),
      Tags: tagsTable(vm.tags),
    },
    [T("Compute.Models.PSVirtualMachine")],
    { view: "table", display: status ? ["ResourceGroupName", "Name", "Location", "VmSize", "OsType", "NIC", "ProvisioningState", "PowerState"] : ["ResourceGroupName", "Name", "Location", "VmSize", "OsType", "NIC", "ProvisioningState"] },
  );
  return obj;
}

export function ruleObject(r: NsgRule, isDefault = false): PSObject {
  const split = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);
  return PSObject.from(
    {
      Name: r.name,
      Description: r.description ?? null,
      Protocol: r.protocol,
      SourcePortRange: split(r.sourcePortRange),
      DestinationPortRange: split(r.destinationPortRange),
      SourceAddressPrefix: split(r.sourceAddressPrefix),
      DestinationAddressPrefix: split(r.destinationAddressPrefix),
      Access: r.access,
      Priority: r.priority,
      Direction: r.direction,
      ProvisioningState: "Succeeded",
      IsDefault: isDefault,
    },
    [T("Network.Models.PSSecurityRule")],
    { view: "table", display: ["Name", "Priority", "Direction", "Access", "Protocol", "SourceAddressPrefix", "DestinationPortRange"], toStringValue: r.name },
  );
}

export function nsgObject(state: AzureState, nsg: AzNsg): PSObject {
  const subnets = Object.values(state.resources).flatMap((r) => (r.type === "Microsoft.Network/virtualNetworks" ? r.subnets.filter((s) => s.nsgId?.toLowerCase() === nsg.id.toLowerCase()).map((s) => `${r.id}/subnets/${s.name}`) : []));
  const nics = Object.values(state.resources).flatMap((r) => (r.type === "Microsoft.Network/networkInterfaces" && r.nsgId?.toLowerCase() === nsg.id.toLowerCase() ? [r.id] : []));
  return PSObject.from(
    {
      Name: nsg.name,
      ResourceGroupName: nsg.resourceGroup,
      Location: nsg.location,
      Id: nsg.id,
      SecurityRules: nsg.rules.map((r) => ruleObject(r)),
      DefaultSecurityRules: DEFAULT_RULES.map((r) => ruleObject(r, true)),
      Subnets: subnets,
      NetworkInterfaces: nics,
      ProvisioningState: "Succeeded",
      Tag: tagsTable(nsg.tags),
    },
    [T("Network.Models.PSNetworkSecurityGroup")],
    { view: "list", display: ["Name", "ResourceGroupName", "Location", "Id", "SecurityRules", "Subnets", "ProvisioningState"], toStringValue: nsg.name },
  );
}

function nsgFrom(ctx: CmdContext, value: unknown): PSObject {
  const v = Array.isArray(value) ? value[0] : value;
  if (!(v instanceof PSObject) || !v.typeNames.includes(T("Network.Models.PSNetworkSecurityGroup"))) {
    ctx.terminate(ctx.error("Cannot bind parameter 'NetworkSecurityGroup': pass the object from Get-AzNetworkSecurityGroup.", { category: "InvalidArgument", errorId: "ParameterBindingFailed" }));
  }
  return v as PSObject;
}

function protocolOf(value: string): NsgRule["protocol"] {
  const v = value.trim().toLowerCase();
  if (v === "tcp") return "Tcp";
  if (v === "udp") return "Udp";
  if (v === "icmp") return "Icmp";
  if (v === "*" || v === "any") return "*";
  return value as NsgRule["protocol"];
}

function joined(value: unknown, fallback = "*"): string {
  const parts = asArray(value).map((v) => toStr(v).trim()).filter(Boolean);
  return parts.length ? parts.join(",") : fallback;
}

export function ruleFromObject(o: PSObject): NsgRule {
  const dir = toStr(o.get("Direction") ?? "Inbound");
  const access = toStr(o.get("Access") ?? "Allow");
  return {
    name: toStr(o.get("Name")),
    priority: Number(o.get("Priority")),
    direction: (dir.toLowerCase() === "outbound" ? "Outbound" : dir.toLowerCase() === "inbound" ? "Inbound" : dir) as NsgRule["direction"],
    access: (access.toLowerCase() === "deny" ? "Deny" : access.toLowerCase() === "allow" ? "Allow" : access) as NsgRule["access"],
    protocol: protocolOf(toStr(o.get("Protocol") ?? "*")),
    sourceAddressPrefix: joined(o.get("SourceAddressPrefix")),
    sourcePortRange: joined(o.get("SourcePortRange")),
    destinationAddressPrefix: joined(o.get("DestinationAddressPrefix")),
    destinationPortRange: joined(o.get("DestinationPortRange")),
    description: isNull(o.get("Description")) ? undefined : toStr(o.get("Description")),
  };
}

export const RULE_PARAMS = [
  p.str("Name", { mandatory: true }),
  p.str("Description"),
  p.str("Protocol", { validateSet: ["Tcp", "Udp", "Icmp", "*"] }),
  p.strs("SourcePortRange"),
  p.strs("DestinationPortRange"),
  p.strs("SourceAddressPrefix"),
  p.strs("DestinationAddressPrefix"),
  p.str("Access", { validateSet: ["Allow", "Deny"] }),
  p.int("Priority"),
  p.str("Direction", { validateSet: ["Inbound", "Outbound"] }),
];

export function ruleFromParams(params: Params, base?: NsgRule): NsgRule {
  const pick = (key: string, fallback: string) => (params[key] === undefined ? fallback : joined(params[key]));
  return {
    name: toStr(params.Name),
    description: params.Description === undefined ? base?.description : toStr(params.Description),
    protocol: params.Protocol === undefined ? (base?.protocol ?? "*") : protocolOf(toStr(params.Protocol)),
    sourcePortRange: pick("SourcePortRange", base?.sourcePortRange ?? "*"),
    destinationPortRange: pick("DestinationPortRange", base?.destinationPortRange ?? "*"),
    sourceAddressPrefix: pick("SourceAddressPrefix", base?.sourceAddressPrefix ?? "*"),
    destinationAddressPrefix: pick("DestinationAddressPrefix", base?.destinationAddressPrefix ?? "*"),
    access: (params.Access === undefined ? (base?.access ?? "Allow") : toStr(params.Access)) as NsgRule["access"],
    priority: params.Priority === undefined ? (base?.priority ?? 0) : Number(params.Priority),
    direction: (params.Direction === undefined ? (base?.direction ?? "Inbound") : toStr(params.Direction)) as NsgRule["direction"],
  };
}

function storageObject(s: AzStorage): PSObject {
  return PSObject.from(
    {
      StorageAccountName: s.name,
      ResourceGroupName: s.resourceGroup,
      PrimaryLocation: s.location,
      SkuName: s.sku,
      Kind: s.kind,
      AccessTier: "Hot",
      CreationTime: new Date(s.created),
      ProvisioningState: "Succeeded",
      EnableHttpsTrafficOnly: true,
      AllowBlobPublicAccess: s.allowBlobPublicAccess,
      MinimumTlsVersion: s.minimumTlsVersion,
      NetworkRuleSet: networkRuleSetObject(s),
      Id: s.id,
      Tags: tagsTable(s.tags),
    },
    [T("Management.Storage.Models.PSStorageAccount")],
    { view: "table", display: ["StorageAccountName", "ResourceGroupName", "PrimaryLocation", "SkuName", "Kind", "AccessTier", "CreationTime", "ProvisioningState", "EnableHttpsTrafficOnly"] },
  );
}

function networkRuleSetObject(s: AzStorage): PSObject {
  return PSObject.from(
    {
      Bypass: "AzureServices",
      DefaultAction: s.defaultAction,
      IpRules: s.ipRules.map((r) => PSObject.from({ Action: "Allow", IPAddressOrRange: r }, [T("Management.Storage.Models.PSIpRule")], { toStringValue: r })),
      VirtualNetworkRules: s.vnetSubnetIds.map((id) => PSObject.from({ Action: "Allow", VirtualNetworkResourceId: id, State: "Succeeded" }, [T("Management.Storage.Models.PSVirtualNetworkRule")], { toStringValue: id.split("/").slice(-3).join("/") })),
    },
    [T("Management.Storage.Models.PSNetworkRuleSet")],
    { view: "list", toStringValue: s.defaultAction === "Deny" ? "Selected networks" : "All networks" },
  );
}

function assignmentObject(ctx: CmdContext, a: AzRoleAssignment): PSObject {
  const t = world(ctx).entra;
  const u = t.users[a.principalId];
  const g = t.groups[a.principalId];
  const def = roleDefinition(a.role);
  return PSObject.from(
    {
      RoleAssignmentName: a.id.split("/").pop() ?? a.id,
      RoleAssignmentId: a.id,
      Scope: a.scope,
      DisplayName: u ? u.displayName : g ? g.displayName : null,
      SignInName: u?.userPrincipalName ?? null,
      RoleDefinitionName: a.role,
      RoleDefinitionId: def?.id ?? null,
      ObjectId: a.principalId,
      ObjectType: u ? "User" : g ? "Group" : "Unknown",
      CanDelegate: false,
    },
    [T("Resources.Models.Authorization.PSRoleAssignment")],
    { view: "list" },
  );
}

function lockObject(state: AzureState, l: AzLock): PSObject {
  const rg = /\/resourceGroups\/([^/]+)/i.exec(l.scope)?.[1] ?? null;
  return PSObject.from(
    {
      Name: l.name,
      ResourceId: l.id,
      ResourceName: l.name,
      ResourceType: "Microsoft.Authorization/locks",
      ExtensionResourceName: l.name,
      ResourceGroupName: rg,
      SubscriptionId: state.subscriptionId,
      Properties: PSObject.from({ level: l.level, notes: l.notes }, ["System.Management.Automation.PSCustomObject"], { toStringValue: `@{level=${l.level}; notes=${l.notes}}` }),
      LockId: l.id,
    },
    [T("ResourceManager.Cmdlets.Entities.Locks.PSResourceLock")],
    { view: "list", display: ["Name", "ResourceId", "ResourceName", "ResourceType", "ResourceGroupName", "Properties", "LockId"] },
  );
}

function principalFrom(ctx: CmdContext, params: Params): string {
  const t = world(ctx).entra;
  if (params.ObjectId !== undefined) {
    const id = toStr(params.ObjectId);
    if (!t.users[id] && !t.groups[id]) azFail(ctx, "NotFound", "PrincipalNotFound", `Principal ${id} does not exist in the directory ${t.tenantId}.`);
    return id;
  }
  if (params.SignInName !== undefined) {
    const u = findCloudUser(t, toStr(params.SignInName));
    if (!u) azFail(ctx, "NotFound", "PrincipalNotFound", `Cannot find principal using the specified options: '${toStr(params.SignInName)}'.`);
    return u?.id ?? "";
  }
  if (params.GroupName !== undefined) {
    const g = cloudGroupByName(t, toStr(params.GroupName));
    if (!g) azFail(ctx, "NotFound", "PrincipalNotFound", `Cannot find a group named '${toStr(params.GroupName)}'.`);
    return g?.id ?? "";
  }
  return ctx.terminate(ctx.error("Specify -ObjectId, -SignInName or -GroupName.", { category: "InvalidArgument", errorId: "MissingPrincipal" }));
}

function scopeFrom(ctx: CmdContext, params: Params): string {
  const state = az(ctx);
  if (params.Scope !== undefined) return toStr(params.Scope).replace(/\/$/, "");
  if (params.ResourceGroupName !== undefined) return rgScope(state, requireRg(ctx, params.ResourceGroupName).name);
  return subscriptionScope(state);
}

function operationResult(ctx: CmdContext, ok: boolean): PSObject {
  const now = new Date(ctx.rt.engine.now());
  return PSObject.from(
    { OperationId: `${Math.abs(now.getTime() % 1e9).toString(16)}-lab`, Status: ok ? "Succeeded" : "Failed", StartTime: now, EndTime: new Date(now.getTime() + 31_000), Error: null },
    [T("Compute.Models.PSComputeLongRunningOperation")],
    { view: "table", display: ["OperationId", "Status", "StartTime", "EndTime"] },
  );
}

// ------------------------------------------------------------ accounts
const ACCOUNT_COMMANDS: CommandDef[] = [
  command({
    name: "Connect-AzAccount",
    module: ACCOUNTS,
    kind: "Simulated",
    synopsis: "Signs the console in to Azure as the acting persona's cloud account and selects its subscription.",
    notes: "Simulated: no browser prompt or token. The sign-in is evaluated by Conditional Access and recorded in the sign-in log. What you can see and change depends on Azure role assignments (RBAC).",
    examples: [{ code: "Connect-AzAccount", remarks: "Then Get-AzContext shows the account and subscription." }],
    params: [p.str("Tenant", { aliases: ["TenantId"] }), p.str("Subscription", { aliases: ["SubscriptionId", "SubscriptionName"] }), p.sw("UseDeviceAuthentication")],
    end(ctx, params) {
      const w = world(ctx);
      if (params.Tenant !== undefined && toStr(params.Tenant).toLowerCase() !== w.entra.tenantId && !w.entra.verifiedDomains.includes(toStr(params.Tenant).toLowerCase())) {
        ctx.terminate(ctx.error(`AADSTS90002: Tenant '${toStr(params.Tenant)}' not found.`, { category: "ObjectNotFound", errorId: "TenantNotFound" }));
      }
      const me = actor(ctx);
      const e = ctx.rt.engine.entra.signInAsActor("azure", { ...PS, operation: "Connect-AzAccount" });
      if (!e.access) ctx.terminate(ctx.error(e.reason, { category: "PermissionDenied", errorId: `AADSTS${e.errorCode ?? 0},Connect-AzAccount` }));
      const state = w.azure;
      const sub = subscriptionScope(state);
      const hasAccess = canRead(w, me.id, sub);
      if (params.Subscription !== undefined && ![state.subscriptionId, state.subscriptionName.toLowerCase()].includes(toStr(params.Subscription).toLowerCase())) {
        ctx.terminate(ctx.error(`The provided account ${me.userPrincipalName} does not have access to subscription ID "${toStr(params.Subscription)}". Please try logging in with different credentials or a different subscription ID.`, { category: "PermissionDenied", errorId: "SubscriptionNotFound" }));
      }
      ctx.rt.cloudSession().az = { account: me.userPrincipalName, accountId: me.id, persona: ctx.rt.engine.personaId, subscriptionId: hasAccess ? state.subscriptionId : null, connectedAt: new Date(ctx.rt.engine.now()) };
      if (!hasAccess) ctx.writeWarning(`No subscriptions found for ${me.userPrincipalName} in tenant ${w.entra.tenantId}. (Lab: this persona has no Azure role assignment; the Azure Administrator, Infrastructure Administrator and Global Administrator personas do.)`);
      ctx.emit(
        PSObject.from({ Account: me.userPrincipalName, SubscriptionName: hasAccess ? state.subscriptionName : null, TenantId: w.entra.tenantId, Environment: "AzureCloud" }, [T("Profile.Models.Core.PSAzureProfile")], { view: "table" }),
      );
    },
  }),
  command({
    name: "Disconnect-AzAccount",
    module: ACCOUNTS,
    kind: "Simulated",
    synopsis: "Signs the console out of Azure.",
    params: [],
    end(ctx) {
      const s = ctx.rt.cloudSession();
      if (!s.az) ctx.terminate(ctx.error("Run Connect-AzAccount to login.", { category: "InvalidOperation", errorId: "AzureContextNotFound" }));
      s.az = undefined;
    },
  }),
  command({
    name: "Get-AzContext",
    module: ACCOUNTS,
    kind: "Simulated",
    synopsis: "Shows the Azure context: account, tenant and subscription.",
    params: [],
    end(ctx) {
      const s = ctx.rt.cloudSession().az;
      if (!s) return;
      const w = world(ctx);
      const subName = s.subscriptionId ? w.azure.subscriptionName : null;
      ctx.emit(
        PSObject.from(
          {
            Name: s.subscriptionId ? `${subName} (${s.subscriptionId}) - ${w.entra.tenantId} - ${s.account}` : `${s.account} - ${w.entra.tenantId}`,
            Account: s.account,
            SubscriptionName: subName,
            Environment: "AzureCloud",
            TenantId: w.entra.tenantId,
            Subscription: s.subscriptionId ? PSObject.from({ Id: s.subscriptionId, Name: subName, State: "Enabled", TenantId: w.entra.tenantId }, [T("Profile.Models.PSAzureSubscription")], { view: "table", toStringValue: s.subscriptionId }) : null,
            Tenant: PSObject.from({ Id: w.entra.tenantId }, [T("Profile.Models.PSAzureTenant")], { toStringValue: w.entra.tenantId }),
          },
          [T("Profile.Models.Core.PSAzureContext")],
          { view: "table", display: ["Name", "Account", "SubscriptionName", "Environment"] },
        ),
      );
    },
  }),
  command({
    name: "Get-AzSubscription",
    module: ACCOUNTS,
    kind: "Simulated",
    synopsis: "Lists the subscriptions the signed-in account can access.",
    params: [],
    end(ctx) {
      const s = azSession(ctx, false);
      if (!s.subscriptionId) return;
      const w = world(ctx);
      ctx.emit(PSObject.from({ Name: w.azure.subscriptionName, Id: w.azure.subscriptionId, TenantId: w.entra.tenantId, State: "Enabled" }, [T("Profile.Models.PSAzureSubscription")], { view: "table" }));
    },
  }),
];

// ----------------------------------------------------------- resources
const RESOURCE_COMMANDS: CommandDef[] = [
  command({
    name: "Get-AzResourceGroup",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Gets resource groups you can read.",
    params: [p.str("Name", { position: 0, aliases: ["ResourceGroupName"] }), p.str("Location"), p.hash("Tag")],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      if (params.Name !== undefined && !/[*?]/.test(toStr(params.Name))) {
        const rg = findResourceGroup(state, toStr(params.Name));
        if (!rg) azFail(ctx, "NotFound", "ResourceGroupNotFound", "Provided resource group does not exist.");
        ctx.emit(rgObject(state, requireRg(ctx, params.Name)));
        return;
      }
      const tag = tagsFrom(params.Tag);
      const re = params.Name === undefined ? null : new RegExp(`^${toStr(params.Name).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
      for (const rg of state.resourceGroups) {
        if (!canSee(ctx, rgScope(state, rg.name))) continue;
        if (re && !re.test(rg.name)) continue;
        if (params.Location !== undefined && rg.location !== toStr(params.Location).toLowerCase()) continue;
        if (Object.entries(tag).some(([k, v]) => rg.tags[k] !== v)) continue;
        ctx.emit(rgObject(state, rg));
      }
    },
  }),
  command({
    name: "New-AzResourceGroup",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Creates a resource group (Azure Policy may require tags or locations).",
    examples: [{ code: "New-AzResourceGroup -Name rg-test-uks -Location uksouth -Tag @{ CostCentre = 'IT-LAB' }", remarks: "Policy requires a CostCentre tag on resource groups." }],
    params: [p.str("Name", { position: 0, mandatory: true, aliases: ["ResourceGroupName"] }), p.str("Location", { position: 1, mandatory: true }), p.hash("Tag"), p.sw("Force")],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const name = toStr(params.Name);
      if (!ctx.shouldProcess(name, "New-AzResourceGroup")) return;
      const rg = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.createResourceGroup(name, toStr(params.Location), tagsFrom(params.Tag), PS)));
      if (rg) ctx.emit(rgObject(az(ctx), rg));
    },
  }),
  command({
    name: "Set-AzResourceGroup",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Replaces a resource group's tags.",
    params: [p.str("Name", { position: 0, mandatory: true, aliases: ["ResourceGroupName"] }), p.hash("Tag", { mandatory: true })],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const rg = requireRg(ctx, params.Name);
      if (!ctx.shouldProcess(rg.name, "Set-AzResourceGroup")) return;
      const next = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.setResourceGroupTags(rg.name, tagsFrom(params.Tag), PS)));
      if (next) ctx.emit(rgObject(az(ctx), next));
    },
  }),
  command({
    name: "Remove-AzResourceGroup",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Deletes a resource group and everything in it (resource locks block this).",
    params: [p.str("Name", { position: 0, mandatory: true, aliases: ["ResourceGroupName"] }), p.sw("Force")],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const rg = requireRg(ctx, params.Name);
      if (!ctx.shouldProcess(rg.name, "Remove-AzResourceGroup")) return;
      const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.deleteResourceGroup(rg.name, PS)));
      if (r) ctx.emit(true);
    },
  }),
  command({
    name: "Get-AzResource",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Lists resources you can read, by resource group, name or type.",
    params: [p.str("ResourceGroupName"), p.str("Name", { position: 0 }), p.str("ResourceType"), p.str("ResourceId")],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      if (params.ResourceId !== undefined) {
        const r = getResource(state, toStr(params.ResourceId));
        if (!r) azFail(ctx, "NotFound", "ResourceNotFound", `The Resource '${toStr(params.ResourceId)}' was not found.`);
        if (!canSee(ctx, (r as AzResource).id)) denyRead(ctx, `${(r as AzResource).type}/read`, (r as AzResource).id);
        ctx.emit(resourceObject(r as AzResource));
        return;
      }
      if (params.ResourceGroupName !== undefined) requireRg(ctx, params.ResourceGroupName);
      const rg = params.ResourceGroupName === undefined ? null : toStr(params.ResourceGroupName).toLowerCase();
      const name = params.Name === undefined ? null : toStr(params.Name).toLowerCase();
      const type = params.ResourceType === undefined ? null : toStr(params.ResourceType).toLowerCase();
      const list = Object.values(state.resources)
        .filter((r) => (!rg || r.resourceGroup.toLowerCase() === rg) && (!name || r.name.toLowerCase() === name) && (!type || r.type.toLowerCase() === type) && canSee(ctx, r.id))
        .sort((a, b) => a.resourceGroup.localeCompare(b.resourceGroup) || a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
      for (const r of list) ctx.emit(resourceObject(r));
    },
  }),
  command({
    name: "Get-AzRoleDefinition",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Lists Azure RBAC role definitions and their actions.",
    params: [p.str("Name", { position: 0 })],
    end(ctx, params) {
      azSession(ctx, false);
      const list = params.Name === undefined ? ROLE_DEFINITIONS : ROLE_DEFINITIONS.filter((r) => r.name.toLowerCase() === toStr(params.Name).toLowerCase());
      if (params.Name !== undefined && !list.length) azFail(ctx, "NotFound", "RoleDefinitionDoesNotExist", `The specified role definition with name '${toStr(params.Name)}' does not exist.`);
      for (const r of list) {
        ctx.emit(PSObject.from({ Name: r.name, Id: r.id, IsCustom: false, Description: r.description, Actions: r.actions, NotActions: r.notActions, AssignableScopes: ["/"] }, [T("Resources.Models.Authorization.PSRoleDefinition")], { view: "list" }));
      }
    },
  }),
  command({
    name: "Get-AzRoleAssignment",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Lists Azure role assignments at a scope, including inherited ones.",
    examples: [
      { code: "Get-AzRoleAssignment -ResourceGroupName rg-network-uks | Format-Table DisplayName,RoleDefinitionName,Scope", remarks: "Who can manage the core network." },
      { code: "Get-AzRoleAssignment -SignInName infra-admin@northstarlabs.onmicrosoft.com", remarks: "One person's direct assignments (group assignments show under the group)." },
    ],
    params: [p.str("ResourceGroupName"), p.str("Scope"), p.str("SignInName"), p.str("ObjectId"), p.str("RoleDefinitionName")],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      const scope = params.Scope !== undefined || params.ResourceGroupName !== undefined ? scopeFrom(ctx, params) : null;
      if (scope && !canSee(ctx, scope)) denyRead(ctx, "Microsoft.Authorization/roleAssignments/read", scope);
      const principal = params.SignInName !== undefined || params.ObjectId !== undefined ? principalFrom(ctx, params) : null;
      const list = state.roleAssignments.filter(
        (a) =>
          canSee(ctx, a.scope) &&
          (!scope || scopeContains(a.scope, scope) || scopeContains(scope, a.scope)) &&
          (!principal || a.principalId === principal) &&
          (params.RoleDefinitionName === undefined || a.role.toLowerCase() === toStr(params.RoleDefinitionName).toLowerCase()),
      );
      for (const a of list) ctx.emit(assignmentObject(ctx, a));
    },
  }),
  command({
    name: "New-AzRoleAssignment",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Assigns an Azure role to a user or group at a scope.",
    notes: "Needs Owner or User Access Administrator at the scope; Contributor can't grant access.",
    examples: [{ code: "New-AzRoleAssignment -SignInName sys-admin@northstarlabs.onmicrosoft.com -RoleDefinitionName 'Virtual Machine Contributor' -ResourceGroupName rg-careers-uks", remarks: "Least privilege: one role, one resource group." }],
    params: [p.str("SignInName"), p.str("ObjectId"), p.str("GroupName"), p.str("RoleDefinitionName", { mandatory: true }), p.str("ResourceGroupName"), p.str("Scope")],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const principal = principalFrom(ctx, params);
      const scope = scopeFrom(ctx, params);
      if (!ctx.shouldProcess(`${principalName(world(ctx).entra, principal)} at ${scope}`, "New-AzRoleAssignment")) return;
      const a = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.createRoleAssignment(principal, toStr(params.RoleDefinitionName), scope, PS)));
      if (a) ctx.emit(assignmentObject(ctx, a));
    },
  }),
  command({
    name: "Remove-AzRoleAssignment",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Removes an Azure role assignment.",
    params: [p.str("SignInName"), p.str("ObjectId"), p.str("GroupName"), p.str("RoleDefinitionName", { mandatory: true }), p.str("ResourceGroupName"), p.str("Scope")],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const principal = principalFrom(ctx, params);
      const scope = scopeFrom(ctx, params);
      const a = az(ctx).roleAssignments.find((x) => x.principalId === principal && x.role.toLowerCase() === toStr(params.RoleDefinitionName).toLowerCase() && x.scope.toLowerCase() === scope.toLowerCase());
      if (!a) azFail(ctx, "NotFound", "RoleAssignmentNotFound", "The provided information does not map to a role assignment.");
      if (!ctx.shouldProcess(`${a?.role} at ${scope}`, "Remove-AzRoleAssignment")) return;
      const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.removeRoleAssignment(a?.id ?? "", PS)));
      if (r) ctx.emit(assignmentObject(ctx, r));
    },
  }),
  command({
    name: "Get-AzResourceLock",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Lists resource locks (CanNotDelete, ReadOnly) at or under a scope.",
    params: [p.str("ResourceGroupName"), p.str("LockName"), p.str("Scope")],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      const scope = params.Scope !== undefined || params.ResourceGroupName !== undefined ? scopeFrom(ctx, params) : subscriptionScope(state);
      const list = state.locks.filter((l) => (scopeContains(scope, l.scope) || scopeContains(l.scope, scope)) && canSee(ctx, l.scope) && (params.LockName === undefined || l.name.toLowerCase() === toStr(params.LockName).toLowerCase()));
      for (const l of list) ctx.emit(lockObject(state, l));
    },
  }),
  command({
    name: "New-AzResourceLock",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Locks a resource group or resource against deletion (CanNotDelete) or any change (ReadOnly).",
    params: [p.str("LockName", { mandatory: true, aliases: ["Name"] }), p.str("LockLevel", { mandatory: true, validateSet: ["CanNotDelete", "ReadOnly"] }), p.str("ResourceGroupName"), p.str("Scope"), p.str("LockNotes"), p.sw("Force")],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const scope = scopeFrom(ctx, params);
      if (!ctx.shouldProcess(scope, "New-AzResourceLock")) return;
      const l = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.createLock({ name: toStr(params.LockName), level: toStr(params.LockLevel) as AzLock["level"], scope, notes: params.LockNotes === undefined ? "" : toStr(params.LockNotes) }, PS)));
      if (l) ctx.emit(lockObject(az(ctx), l));
    },
  }),
  command({
    name: "Remove-AzResourceLock",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Removes a resource lock (Owner or User Access Administrator).",
    params: [p.str("LockId"), p.str("LockName", { aliases: ["Name"] }), p.str("ResourceGroupName"), p.str("Scope"), p.sw("Force")],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      let lock: AzLock | undefined;
      if (params.LockId !== undefined) lock = state.locks.find((l) => l.id.toLowerCase() === toStr(params.LockId).toLowerCase());
      else {
        const scope = scopeFrom(ctx, params);
        lock = state.locks.find((l) => l.scope.toLowerCase() === scope.toLowerCase() && l.name.toLowerCase() === toStr(params.LockName).toLowerCase());
      }
      if (!lock) azFail(ctx, "NotFound", "LockNotFound", "The lock doesn't exist.");
      if (!ctx.shouldProcess(lock?.name ?? "", "Remove-AzResourceLock")) return;
      const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.removeLock(lock?.id ?? "", PS)));
      if (r) ctx.emit(true);
    },
  }),
  command({
    name: "Get-AzPolicyAssignment",
    module: RESOURCES,
    kind: "Simulated",
    synopsis: "Lists Azure Policy assignments and their effects.",
    params: [p.str("Name", { position: 0 })],
    end(ctx, params) {
      azSession(ctx);
      for (const pa of az(ctx).policies.filter((x) => params.Name === undefined || x.name.toLowerCase() === toStr(params.Name).toLowerCase())) {
        const parameter = new PSHashtable();
        for (const [k, v] of Object.entries(pa.params)) parameter.set(k, v);
        ctx.emit(PSObject.from({ Name: pa.name, DisplayName: pa.displayName, Scope: pa.scope, EnforcementMode: pa.enforcement, Effect: pa.effect, PolicyDefinitionName: pa.definition, Parameter: parameter, Id: pa.id }, [T("ResourceManager.Cmdlets.Implementation.Policy.PsPolicyAssignment")], { view: "table", display: ["Name", "DisplayName", "Effect", "EnforcementMode"] }));
      }
    },
  }),
  command({
    name: "Get-AzPolicyState",
    module: POLICY,
    kind: "Simulated",
    synopsis: "Shows compliance results for Azure Policy (Audit and Deny policies).",
    examples: [{ code: "Get-AzPolicyState -Filter \"ComplianceState eq 'NonCompliant'\" | Format-Table ResourceId,PolicyAssignmentName", remarks: "What's out of policy." }],
    params: [p.str("ResourceGroupName"), p.str("Filter"), p.int("Top")],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      let rows = policyCompliance(state).filter((r) => canSee(ctx, r.resourceId));
      if (params.ResourceGroupName !== undefined) {
        const scope = rgScope(state, requireRg(ctx, params.ResourceGroupName).name);
        rows = rows.filter((r) => scopeContains(scope, r.resourceId));
      }
      const objects = rows.map((r) => ({
        Timestamp: new Date(ctx.rt.engine.now()),
        ResourceId: r.resourceId,
        ResourceName: r.name,
        PolicyAssignmentName: r.assignment.name,
        PolicyDefinitionName: r.assignment.definition,
        ComplianceState: r.compliant ? "Compliant" : "NonCompliant",
        IsCompliant: r.compliant,
        PolicyDefinitionAction: r.assignment.effect.toLowerCase(),
        Reason: r.reason,
      }));
      let list = objects;
      if (params.Filter !== undefined) {
        try {
          const pred = parseODataFilter(toStr(params.Filter));
          list = objects.filter((o) => pred(pathGetter(o)));
        } catch (error) {
          if (error instanceof ODataError) azFail(ctx, "InvalidArgument", "InvalidFilterInQueryString", error.message);
          throw error;
        }
      }
      for (const o of list.slice(0, params.Top === undefined ? undefined : Number(params.Top))) {
        ctx.emit(PSObject.from(o, [T("PolicyInsights.Models.PolicyState")], { view: "table", display: ["ResourceName", "PolicyAssignmentName", "ComplianceState", "Reason"] }));
      }
    },
  }),
  command({
    name: "Get-AzActivityLog",
    module: MONITOR,
    kind: "Simulated",
    synopsis: "Reads the subscription's activity log: who changed what, and whether it worked (newest first).",
    examples: [{ code: "Get-AzActivityLog -ResourceGroupName rg-network-uks -StartTime (Get-Date).AddHours(-2) | Format-Table EventTimestamp,Caller,OperationName,Status", remarks: "Recent network changes." }],
    params: [p.str("ResourceGroupName"), p.str("ResourceId"), p.date("StartTime"), p.date("EndTime"), p.str("Caller"), p.str("Status"), p.int("MaxRecord")],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      const now = ctx.rt.engine.now();
      const start = params.StartTime instanceof Date ? params.StartTime.getTime() : now - 7 * 86_400_000;
      const end = params.EndTime instanceof Date ? params.EndTime.getTime() : now;
      if (params.ResourceGroupName !== undefined) requireRg(ctx, params.ResourceGroupName);
      const list = state.activity
        .filter((a) => {
          const t = Date.parse(a.at);
          return t >= start && t <= end && canSee(ctx, a.resourceGroup ? rgScope(state, a.resourceGroup) : subscriptionScope(state));
        })
        .filter((a) => params.ResourceGroupName === undefined || a.resourceGroup.toLowerCase() === toStr(params.ResourceGroupName).toLowerCase())
        .filter((a) => params.ResourceId === undefined || a.resourceId.toLowerCase().startsWith(toStr(params.ResourceId).toLowerCase()))
        .filter((a) => params.Caller === undefined || a.caller.toLowerCase() === toStr(params.Caller).toLowerCase())
        .filter((a) => params.Status === undefined || a.status.toLowerCase() === toStr(params.Status).toLowerCase())
        .reverse()
        .slice(0, params.MaxRecord === undefined ? 1000 : Number(params.MaxRecord));
      for (const a of list) {
        ctx.emit(
          PSObject.from(
            {
              EventTimestamp: new Date(a.at),
              Caller: a.caller,
              OperationName: a.operation,
              Status: a.status,
              ResourceGroupName: a.resourceGroup || null,
              ResourceId: a.resourceId,
              SubStatus: a.errorCode ?? null,
              Level: a.status === "Failed" ? "Error" : "Informational",
            },
            [T("Insights.OutputClasses.PSEventData")],
            { view: "table", display: ["EventTimestamp", "Caller", "OperationName", "Status", "SubStatus"] },
          ),
        );
      }
    },
  }),
];

// -------------------------------------------------------------- compute
function vmPower(name: "Start-AzVM" | "Stop-AzVM" | "Restart-AzVM"): CommandDef {
  return command({
    name,
    module: COMPUTE,
    kind: "Simulated",
    synopsis: name === "Start-AzVM" ? "Starts a virtual machine." : name === "Stop-AzVM" ? "Stops a virtual machine (deallocates it unless -StayProvisioned)." : "Restarts a running virtual machine.",
    params: [p.str("ResourceGroupName", { mandatory: true }), p.str("Name", { mandatory: true, aliases: ["VMName"] }), ...(name === "Stop-AzVM" ? [p.sw("StayProvisioned"), p.sw("Force")] : [])],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const vm = requireResource(ctx, "Microsoft.Compute/virtualMachines", params.Name, params.ResourceGroupName);
      if (!ctx.shouldProcess(vm.name, name)) return;
      const action = name === "Start-AzVM" ? "start" : name === "Restart-AzVM" ? "restart" : params.StayProvisioned ? "stop" : "deallocate";
      const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.setVmPower(vm.id, action, PS)));
      if (r) ctx.emit(operationResult(ctx, true));
    },
  });
}

const COMPUTE_COMMANDS: CommandDef[] = [
  command({
    name: "Get-AzVM",
    module: COMPUTE,
    kind: "Simulated",
    synopsis: "Gets virtual machines; -Status adds the power state.",
    params: [p.str("ResourceGroupName"), p.str("Name", { position: 0 }), p.sw("Status")],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      if (params.Name !== undefined) {
        ctx.emit(vmObject(state, requireResource(ctx, "Microsoft.Compute/virtualMachines", params.Name, params.ResourceGroupName), params.Status === true));
        return;
      }
      for (const vm of visibleOfType(ctx, "Microsoft.Compute/virtualMachines", params.ResourceGroupName)) ctx.emit(vmObject(state, vm, params.Status === true));
    },
  }),
  vmPower("Start-AzVM"),
  vmPower("Stop-AzVM"),
  vmPower("Restart-AzVM"),
];

// -------------------------------------------------------------- network
const NETWORK_COMMANDS: CommandDef[] = [
  command({
    name: "Get-AzNetworkSecurityGroup",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Gets network security groups (NSGs) and their rules.",
    examples: [{ code: "$nsg = Get-AzNetworkSecurityGroup -Name nsg-snet-web -ResourceGroupName rg-network-uks\n$nsg.SecurityRules | Sort-Object Priority | Format-Table Name,Priority,Access,SourceAddressPrefix,DestinationPortRange", remarks: "Rules in the order Azure processes them." }],
    params: [p.str("Name", { position: 0 }), p.str("ResourceGroupName")],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      if (params.Name !== undefined) {
        ctx.emit(nsgObject(state, requireResource(ctx, "Microsoft.Network/networkSecurityGroups", params.Name, params.ResourceGroupName)));
        return;
      }
      for (const nsg of visibleOfType(ctx, "Microsoft.Network/networkSecurityGroups", params.ResourceGroupName)) ctx.emit(nsgObject(state, nsg));
    },
  }),
  command({
    name: "Get-AzNetworkSecurityRuleConfig",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Reads rules from an NSG object (custom rules, or the default rules with -DefaultRules).",
    params: [p.obj("NetworkSecurityGroup", { mandatory: true, pipeline: true }), p.str("Name"), p.sw("DefaultRules")],
    process(ctx, params, input) {
      const nsg = nsgFrom(ctx, input.hasInput ? input.value : params.NetworkSecurityGroup);
      const rules = asArray(nsg.get(params.DefaultRules ? "DefaultSecurityRules" : "SecurityRules")).filter((r): r is PSObject => r instanceof PSObject);
      const list = params.Name === undefined ? rules : rules.filter((r) => toStr(r.get("Name")).toLowerCase() === toStr(params.Name).toLowerCase());
      for (const r of list) ctx.emit(r);
    },
  }),
  command({
    name: "Add-AzNetworkSecurityRuleConfig",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Adds a rule to an NSG object in memory. Save it with Set-AzNetworkSecurityGroup.",
    examples: [
      {
        code: "Get-AzNetworkSecurityGroup -Name nsg-snet-web -ResourceGroupName rg-network-uks |\n  Add-AzNetworkSecurityRuleConfig -Name Deny-Scanner -Priority 105 -Direction Inbound -Access Deny -Protocol * -SourceAddressPrefix 192.0.2.66 -SourcePortRange * -DestinationAddressPrefix * -DestinationPortRange * |\n  Set-AzNetworkSecurityGroup",
        remarks: "Read, change, then PUT the whole NSG back.",
      },
    ],
    params: [p.obj("NetworkSecurityGroup", { mandatory: true, pipeline: true }), ...RULE_PARAMS],
    process(ctx, params, input) {
      const nsg = nsgFrom(ctx, input.hasInput ? input.value : params.NetworkSecurityGroup);
      const rules = asArray(nsg.get("SecurityRules")).filter((r): r is PSObject => r instanceof PSObject);
      if (rules.some((r) => toStr(r.get("Name")).toLowerCase() === toStr(params.Name).toLowerCase())) {
        ctx.terminate(ctx.error(`Rule with the specified name already exists`, { category: "InvalidArgument", errorId: "ArgumentException" }));
      }
      nsg.set("SecurityRules", [...rules, ruleObject(ruleFromParams(params))]);
      ctx.emit(nsg);
    },
  }),
  command({
    name: "Set-AzNetworkSecurityRuleConfig",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Changes a rule on an NSG object in memory. Save it with Set-AzNetworkSecurityGroup.",
    notes: "Parameters you leave out are reset in the real cmdlet; here they keep the rule's current values.",
    params: [p.obj("NetworkSecurityGroup", { mandatory: true, pipeline: true }), ...RULE_PARAMS],
    process(ctx, params, input) {
      const nsg = nsgFrom(ctx, input.hasInput ? input.value : params.NetworkSecurityGroup);
      const rules = asArray(nsg.get("SecurityRules")).filter((r): r is PSObject => r instanceof PSObject);
      const idx = rules.findIndex((r) => toStr(r.get("Name")).toLowerCase() === toStr(params.Name).toLowerCase());
      if (idx < 0) ctx.terminate(ctx.error("Rule with the specified name does not exist", { category: "ObjectNotFound", errorId: "ArgumentException" }));
      const next = rules.slice();
      next[idx] = ruleObject(ruleFromParams({ ...params, Name: toStr(rules[idx].get("Name")) }, ruleFromObject(rules[idx])));
      nsg.set("SecurityRules", next);
      ctx.emit(nsg);
    },
  }),
  command({
    name: "Remove-AzNetworkSecurityRuleConfig",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Removes a rule from an NSG object in memory. Save it with Set-AzNetworkSecurityGroup.",
    params: [p.obj("NetworkSecurityGroup", { mandatory: true, pipeline: true }), p.str("Name", { mandatory: true })],
    process(ctx, params, input) {
      const nsg = nsgFrom(ctx, input.hasInput ? input.value : params.NetworkSecurityGroup);
      const rules = asArray(nsg.get("SecurityRules")).filter((r): r is PSObject => r instanceof PSObject);
      nsg.set("SecurityRules", rules.filter((r) => toStr(r.get("Name")).toLowerCase() !== toStr(params.Name).toLowerCase()));
      ctx.emit(nsg);
    },
  }),
  command({
    name: "Set-AzNetworkSecurityGroup",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Saves an NSG object (PUT): its rule list replaces the one in Azure.",
    notes: "A PUT is a write, so a CanNotDelete lock doesn't block it; a ReadOnly lock does.",
    params: [p.obj("NetworkSecurityGroup", { mandatory: true, pipeline: true })],
    supportsShouldProcess: true,
    process(ctx, params, input) {
      azSession(ctx);
      const obj = nsgFrom(ctx, input.hasInput ? input.value : params.NetworkSecurityGroup);
      const id = toStr(obj.get("Id"));
      const rules = asArray(obj.get("SecurityRules")).filter((r): r is PSObject => r instanceof PSObject).map(ruleFromObject);
      if (!ctx.shouldProcess(toStr(obj.get("Name")), "Set-AzNetworkSecurityGroup")) return;
      const nsg = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.setNsgRules(id, rules, PS)));
      if (nsg) ctx.emit(nsgObject(az(ctx), nsg));
    },
  }),
  command({
    name: "Get-AzVirtualNetwork",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Gets virtual networks, their address space and subnets.",
    params: [p.str("Name", { position: 0 }), p.str("ResourceGroupName")],
    end(ctx, params) {
      azSession(ctx);
      const list = params.Name !== undefined ? [requireResource(ctx, "Microsoft.Network/virtualNetworks", params.Name, params.ResourceGroupName)] : visibleOfType(ctx, "Microsoft.Network/virtualNetworks", params.ResourceGroupName);
      for (const v of list as AzVnet[]) {
        ctx.emit(
          PSObject.from(
            {
              Name: v.name,
              ResourceGroupName: v.resourceGroup,
              Location: v.location,
              Id: v.id,
              AddressSpace: PSObject.from({ AddressPrefixes: v.addressSpace }, [T("Network.Models.PSAddressSpace")], { toStringValue: v.addressSpace.join(", ") }),
              Subnets: v.subnets.map((s) => PSObject.from({ Name: s.name, AddressPrefix: [s.prefix], NetworkSecurityGroup: s.nsgId ? PSObject.from({ Id: s.nsgId }, [T("Network.Models.PSNetworkSecurityGroup")], { toStringValue: s.nsgId.split("/").pop() ?? s.nsgId }) : null, Id: `${v.id}/subnets/${s.name}` }, [T("Network.Models.PSSubnet")], { toStringValue: `${s.name} (${s.prefix})` })),
              ProvisioningState: "Succeeded",
            },
            [T("Network.Models.PSVirtualNetwork")],
            { view: "list", display: ["Name", "ResourceGroupName", "Location", "Id", "AddressSpace", "Subnets"] },
          ),
        );
      }
    },
  }),
  command({
    name: "Get-AzPublicIpAddress",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Gets public IP addresses and what they're attached to.",
    params: [p.str("Name", { position: 0 }), p.str("ResourceGroupName")],
    end(ctx, params) {
      azSession(ctx);
      const list = params.Name !== undefined ? [requireResource(ctx, "Microsoft.Network/publicIPAddresses", params.Name, params.ResourceGroupName)] : visibleOfType(ctx, "Microsoft.Network/publicIPAddresses", params.ResourceGroupName);
      for (const ip of list as AzPublicIp[]) {
        ctx.emit(
          PSObject.from(
            { Name: ip.name, ResourceGroupName: ip.resourceGroup, Location: ip.location, IpAddress: ip.ip, PublicIpAllocationMethod: "Static", Sku: PSObject.from({ Name: ip.sku, Tier: "Regional" }, [T("Network.Models.PSPublicIpAddressSku")], { toStringValue: ip.sku }), IpConfiguration: ip.nicId ? `${ip.nicId}/ipConfigurations/ipconfig1` : null, Id: ip.id },
            [T("Network.Models.PSPublicIpAddress")],
            { view: "table", display: ["Name", "ResourceGroupName", "Location", "IpAddress", "PublicIpAllocationMethod", "Sku"] },
          ),
        );
      }
    },
  }),
  command({
    name: "Get-AzNetworkInterface",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Gets network interfaces: private IP, subnet, public IP and NSG.",
    params: [p.str("Name", { position: 0 }), p.str("ResourceGroupName")],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      const list = params.Name !== undefined ? [requireResource(ctx, "Microsoft.Network/networkInterfaces", params.Name, params.ResourceGroupName)] : visibleOfType(ctx, "Microsoft.Network/networkInterfaces", params.ResourceGroupName);
      for (const nic of list as AzNic[]) {
        const pip = getResource(state, nic.publicIpId) as AzPublicIp | undefined;
        ctx.emit(
          PSObject.from(
            {
              Name: nic.name,
              ResourceGroupName: nic.resourceGroup,
              Location: nic.location,
              Id: nic.id,
              VirtualMachine: nic.vmId ? (getResource(state, nic.vmId)?.name ?? nic.vmId) : null,
              PrivateIpAddress: nic.privateIp,
              Subnet: nic.subnetId,
              PublicIpAddress: pip ? `${pip.name} (${pip.ip})` : null,
              NetworkSecurityGroup: nic.nsgId,
            },
            [T("Network.Models.PSNetworkInterface")],
            { view: "list" },
          ),
        );
      }
    },
  }),
  command({
    name: "Get-AzEffectiveNetworkSecurityGroup",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Shows the NSG rules in effect on a network interface (subnet and NIC NSGs), in processing order.",
    notes: "Like Azure, this needs the VM to be running.",
    params: [p.str("NetworkInterfaceName", { mandatory: true }), p.str("ResourceGroupName", { mandatory: true })],
    end(ctx, params) {
      azSession(ctx);
      const state = az(ctx);
      const nic = requireResource(ctx, "Microsoft.Network/networkInterfaces", params.NetworkInterfaceName, params.ResourceGroupName);
      const vm = getResource(state, nic.vmId) as AzVm | undefined;
      if (!vm || vm.power !== "running") azFail(ctx, "Constraint", "VMNotRunning", `Effective security rules are only available when the virtual machine is running. ${vm ? `${vm.name} is ${vm.power}.` : "The NIC isn't attached to a VM."}`);
      const net = vmNetwork(state, vm as AzVm);
      for (const [nsg, association] of [[net.subnetNsg, `Subnet ${net.subnetName ?? ""}`], [net.nicNsg, `Network interface ${nic.name}`]] as const) {
        if (!nsg) continue;
        const rules = [...nsg.rules.map((r) => ({ r, d: false })), ...DEFAULT_RULES.map((r) => ({ r, d: true }))].sort((a, b) => (a.r.direction === b.r.direction ? a.r.priority - b.r.priority : a.r.direction === "Inbound" ? -1 : 1));
        ctx.emit(
          PSObject.from(
            {
              NetworkSecurityGroup: nsg.name,
              Association: association,
              EffectiveSecurityRules: rules.map(({ r, d }) => {
                const o = ruleObject(r, d);
                o.set("Name", `${d ? "defaultSecurityRules" : "securityRules"}/${r.name}`);
                o.toStringValue = `${r.priority} ${r.access} ${r.direction} ${r.name}`;
                return o;
              }),
            },
            [T("Network.Models.PSEffectiveNetworkSecurityGroup")],
            { view: "list" },
          ),
        );
      }
    },
  }),
  command({
    name: "Test-AzNetworkWatcherIPFlow",
    module: NETWORK,
    kind: "Simulated",
    synopsis: "Network Watcher IP flow verify: would this inbound packet be allowed, and by which rule?",
    notes: "Needs Network Watcher rights (Network Contributor or above at NetworkWatcherRG), not just Reader. Recorded in the audit trail.",
    examples: [{ code: "$vm = Get-AzVM -Name vm-careers-web-01 -ResourceGroupName rg-careers-uks\nTest-AzNetworkWatcherIPFlow -Location uksouth -TargetVirtualMachineId $vm.Id -Direction Inbound -Protocol TCP -LocalPort 443 -RemoteIPAddress 192.0.2.10 -RemotePort 50000", remarks: "Would a candidate's HTTPS connection get in?" }],
    params: [
      p.str("Location"),
      p.str("NetworkWatcherName"),
      p.str("ResourceGroupName"),
      p.str("TargetVirtualMachineId", { mandatory: true }),
      p.str("Direction", { mandatory: true, validateSet: ["Inbound", "Outbound"] }),
      p.str("Protocol", { mandatory: true, validateSet: ["TCP", "UDP"] }),
      p.str("LocalIPAddress"),
      p.str("LocalPort", { mandatory: true }),
      p.str("RemoteIPAddress", { mandatory: true }),
      p.str("RemotePort"),
    ],
    end(ctx, params) {
      azSession(ctx);
      if (toStr(params.Direction) === "Outbound") ctx.terminate(ctx.error("Outbound IP flow verify isn't modelled in Northstar Labs: outbound traffic follows the default AllowInternetOutBound rule.", { category: "NotImplemented", errorId: "OutboundNotSupported" }));
      const vm = getResource(az(ctx), toStr(params.TargetVirtualMachineId));
      if (!vm || vm.type !== "Microsoft.Compute/virtualMachines") azFail(ctx, "NotFound", "ResourceNotFound", `The Resource '${toStr(params.TargetVirtualMachineId)}' was not found.`);
      const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.ipFlowVerify((vm as AzVm).id, toStr(params.Protocol).toUpperCase() === "UDP" ? "Udp" : "Tcp", Number(toStr(params.LocalPort)), toStr(params.RemoteIPAddress), PS)));
      if (r) ctx.emit(PSObject.from({ Access: r.access, RuleName: r.ruleName ? `${r.nsgName}/${r.ruleName}` : "(none)" }, [T("Network.Models.PSIPFlowVerifyResult")], { view: "table" }));
    },
  }),
];

// -------------------------------------------------------------- storage
const STORAGE_COMMANDS: CommandDef[] = [
  command({
    name: "Get-AzStorageAccount",
    module: STORAGE,
    kind: "Simulated",
    synopsis: "Gets storage accounts.",
    params: [p.str("ResourceGroupName"), p.str("Name", { position: 0, aliases: ["StorageAccountName"] })],
    end(ctx, params) {
      azSession(ctx);
      if (params.Name !== undefined) {
        ctx.emit(storageObject(requireResource(ctx, "Microsoft.Storage/storageAccounts", params.Name, params.ResourceGroupName)));
        return;
      }
      for (const s of visibleOfType(ctx, "Microsoft.Storage/storageAccounts", params.ResourceGroupName)) ctx.emit(storageObject(s));
    },
  }),
  command({
    name: "New-AzStorageAccount",
    module: STORAGE,
    kind: "Simulated",
    synopsis: "Creates a storage account (names are global across Azure: 3-24 lower-case letters and digits).",
    params: [p.str("ResourceGroupName", { mandatory: true }), p.str("Name", { mandatory: true, aliases: ["StorageAccountName"] }), p.str("Location", { mandatory: true }), p.str("SkuName", { mandatory: true, aliases: ["Sku"] }), p.str("Kind")],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      if (!ctx.shouldProcess(toStr(params.Name), "New-AzStorageAccount")) return;
      const s = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.createStorageAccount({ name: toStr(params.Name), resourceGroup: toStr(params.ResourceGroupName), location: toStr(params.Location), sku: toStr(params.SkuName), kind: params.Kind === undefined ? undefined : toStr(params.Kind) }, PS)));
      if (s) ctx.emit(storageObject(s));
    },
  }),
  command({
    name: "Set-AzStorageAccount",
    module: STORAGE,
    kind: "Simulated",
    synopsis: "Changes a storage account's public blob access or minimum TLS version.",
    params: [p.str("ResourceGroupName", { mandatory: true }), p.str("Name", { mandatory: true, aliases: ["StorageAccountName"] }), p.bool("AllowBlobPublicAccess"), p.str("MinimumTlsVersion", { validateSet: ["TLS1_0", "TLS1_1", "TLS1_2"] })],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const s0 = requireResource(ctx, "Microsoft.Storage/storageAccounts", params.Name, params.ResourceGroupName);
      if (!ctx.shouldProcess(s0.name, "Set-AzStorageAccount")) return;
      const s = done(
        cloudCall(ctx, "az", () =>
          ctx.rt.engine.azure.updateStorageAccount(s0.id, { ...(params.AllowBlobPublicAccess !== undefined ? { allowBlobPublicAccess: params.AllowBlobPublicAccess === true } : {}), ...(params.MinimumTlsVersion !== undefined ? { minimumTlsVersion: toStr(params.MinimumTlsVersion) } : {}) }, PS),
        ),
      );
      if (s) ctx.emit(storageObject(s));
    },
  }),
  command({
    name: "Remove-AzStorageAccount",
    module: STORAGE,
    kind: "Simulated",
    synopsis: "Deletes a storage account and all its data.",
    params: [p.str("ResourceGroupName", { mandatory: true }), p.str("Name", { mandatory: true, aliases: ["StorageAccountName"] }), p.sw("Force")],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const s0 = requireResource(ctx, "Microsoft.Storage/storageAccounts", params.Name, params.ResourceGroupName);
      if (!ctx.shouldProcess(s0.name, "Remove-AzStorageAccount")) return;
      cloudCall(ctx, "az", () => ctx.rt.engine.azure.deleteStorageAccount(s0.id, PS));
    },
  }),
  command({
    name: "Get-AzStorageAccountNetworkRuleSet",
    module: STORAGE,
    kind: "Simulated",
    synopsis: "Shows a storage account's firewall: default action, IP rules and virtual network rules.",
    params: [p.str("ResourceGroupName", { mandatory: true }), p.str("Name", { mandatory: true, aliases: ["AccountName"] })],
    end(ctx, params) {
      azSession(ctx);
      ctx.emit(networkRuleSetObject(requireResource(ctx, "Microsoft.Storage/storageAccounts", params.Name, params.ResourceGroupName)));
    },
  }),
  command({
    name: "Update-AzStorageAccountNetworkRuleSet",
    module: STORAGE,
    kind: "Simulated",
    synopsis: "Sets the storage firewall's default action (Allow all networks, or Deny except rules).",
    params: [p.str("ResourceGroupName", { mandatory: true }), p.str("Name", { mandatory: true, aliases: ["AccountName"] }), p.str("DefaultAction", { mandatory: true, validateSet: ["Allow", "Deny"] })],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const s0 = requireResource(ctx, "Microsoft.Storage/storageAccounts", params.Name, params.ResourceGroupName);
      if (!ctx.shouldProcess(s0.name, "Update-AzStorageAccountNetworkRuleSet")) return;
      const s = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.updateStorageAccount(s0.id, { defaultAction: toStr(params.DefaultAction) as AzStorage["defaultAction"] }, PS)));
      if (s) ctx.emit(networkRuleSetObject(s));
    },
  }),
  ...(["Add", "Remove"] as const).map((verb) =>
    command({
      name: `${verb}-AzStorageAccountNetworkRule`,
      module: STORAGE,
      kind: "Simulated",
      synopsis: `${verb === "Add" ? "Allows" : "Stops allowing"} public IP addresses or ranges through a storage account's firewall.`,
      params: [p.str("ResourceGroupName", { mandatory: true }), p.str("Name", { mandatory: true, aliases: ["AccountName"] }), p.strs("IPAddressOrRange", { mandatory: true })],
      supportsShouldProcess: true,
      end(ctx, params) {
        azSession(ctx);
        const s0 = requireResource(ctx, "Microsoft.Storage/storageAccounts", params.Name, params.ResourceGroupName);
        const values = asArray(params.IPAddressOrRange).map((v) => toStr(v).trim());
        const next = verb === "Add" ? [...s0.ipRules, ...values.filter((v) => !s0.ipRules.includes(v))] : s0.ipRules.filter((r) => !values.includes(r));
        if (!ctx.shouldProcess(s0.name, `${verb}-AzStorageAccountNetworkRule`)) return;
        const s = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.updateStorageAccount(s0.id, { ipRules: next }, PS)));
        if (s) for (const r of s.ipRules) ctx.emit(PSObject.from({ Action: "Allow", IPAddressOrRange: r }, [T("Management.Storage.Models.PSIpRule")], { view: "table" }));
      },
    }),
  ),
];

// ------------------------------------------------------------- lab tool
const LAB_AZURE_COMMANDS: CommandDef[] = [
  command({
    name: "Test-LabAzureConnection",
    module: LAB,
    kind: "Simulated",
    synopsis: "Tests a TCP connection to an Azure VM from the internet, an office, or another VM, and explains the result.",
    notes: "Lab-only, no Azure session needed. Recorded in the audit trail (tickets use it as evidence). Sources: Internet, London, Manchester, Edinburgh, or a VM name.",
    examples: [
      { code: "Test-LabAzureConnection -VMName vm-careers-web-01 -Port 443", remarks: "Can a candidate on the internet reach the careers site?" },
      { code: "Test-LabAzureConnection -VMName vm-careers-db-01 -Port 1433 -From vm-careers-web-01", remarks: "Web tier to database." },
    ],
    params: [p.str("VMName", { position: 0, mandatory: true }), p.int("Port", { position: 1, mandatory: true }), p.str("From")],
    end(ctx, params) {
      const state = az(ctx);
      const vm = Object.values(state.resources).find((r): r is AzVm => r.type === "Microsoft.Compute/virtualMachines" && r.name.toLowerCase() === toStr(params.VMName).toLowerCase());
      if (!vm) ctx.terminate(ctx.error(`There's no virtual machine named '${toStr(params.VMName)}'.`, { category: "ObjectNotFound", errorId: "VMNotFound" }));
      const from = toStr(params.From ?? "Internet");
      const office = Object.keys(OFFICE_EGRESS).find((s) => s.toLowerCase() === from.toLowerCase());
      const srcVm = Object.values(state.resources).find((r): r is AzVm => r.type === "Microsoft.Compute/virtualMachines" && r.name.toLowerCase() === from.toLowerCase());
      if (from.toLowerCase() !== "internet" && !office && !srcVm) ctx.terminate(ctx.error(`'${from}' isn't a source. Use Internet, London, Manchester, Edinburgh or a VM name.`, { category: "InvalidArgument", errorId: "BadSource" }));
      const source: ConnectionSource = srcVm ? { kind: "vm", vmId: srcVm.id } : office ? { kind: "office", site: office } : { kind: "internet" };
      const r = cloudCall(ctx, "plain", () => ctx.rt.engine.azure.testConnection(source, (vm as AzVm).id, Number(params.Port), PS));
      if (!r) return;
      ctx.emit(
        PSObject.from(
          { Source: srcVm ? srcVm.name : office ? `${office} office` : "Internet", SourceAddress: r.sourceIp, Destination: `${(vm as AzVm).name}:${Number(params.Port)}`, DestinationAddress: r.targetIp || null, Result: r.allowed ? "Connected" : "Failed", Stage: r.stage, Rule: r.ruleName ? `${r.nsgName}/${r.ruleName}` : null, Detail: r.detail },
          ["NorthstarLab.AzureConnectionResult"],
          { view: "list" },
        ),
      );
    },
  }),
];

export const AZURE_COMMANDS: CommandDef[] = [...ACCOUNT_COMMANDS, ...RESOURCE_COMMANDS, ...COMPUTE_COMMANDS, ...NETWORK_COMMANDS, ...STORAGE_COMMANDS, ...LAB_AZURE_COMMANDS];
