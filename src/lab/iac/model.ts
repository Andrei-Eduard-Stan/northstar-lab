// The common model behind Bicep deployments and Terraform runs: a list of
// desired resources ("specs") is compared with the simulated subscription
// (what-if / plan), then applied through the same audited Azure operations
// the portal and the Az cmdlets use, so RBAC, locks, policy and quotas apply
// to infrastructure as code too.

import { findResourceGroup, getResource, rgScope, vmImage } from "../azure";
import type { LabEngine } from "../engine";
import { isWhatIf, LabError, type OpContext } from "../lab-error";
import type { AzNic, AzNsg, AzPublicIp, AzResource, AzStorage, AzVm, AzVnet, AzureState, NsgRule } from "../types";

export type Tags = Record<string, string>;

interface Base {
  /** Bicep symbolic name or Terraform address (azurerm_virtual_network.main). */
  address: string;
  dependsOn: string[];
}

export type IacSpec = Base &
  (
    | { kind: "rg"; name: string; location: string; tags: Tags }
    | { kind: "vnet"; name: string; rg: string; location: string; addressSpace: string[]; subnets: { name: string; prefix: string; nsgId: string | null }[] | null; tags: Tags }
    | { kind: "subnet"; name: string; rg: string; vnet: string; prefix: string; nsgId?: string | null }
    | { kind: "subnetNsg"; subnetId: string; nsgId: string }
    | { kind: "nsg"; name: string; rg: string; location: string; rules: NsgRule[]; tags: Tags }
    | { kind: "pip"; name: string; rg: string; location: string; sku: string; allocation: string; tags: Tags }
    | { kind: "nic"; name: string; rg: string; location: string; subnetId: string; publicIpId: string | null; nsgId: string | null; privateIp: string | null; tags: Tags }
    | { kind: "vm"; name: string; rg: string; location: string; size: string; image: string; adminUsername: string; adminPassword: string | null; nicId: string; tags: Tags }
    | { kind: "storage"; name: string; rg: string; location: string; sku: string; accountKind: string; allowBlobPublicAccess: boolean | null; minimumTlsVersion: string | null; defaultAction: "Allow" | "Deny" | null; ipRules: string[] | null; vnetSubnetIds: string[] | null; tags: Tags }
    /** A standalone NSG rule (Terraform's azurerm_network_security_rule). */
    | { kind: "nsgRule"; rg: string; nsg: string; rule: NsgRule }
    /** An NSG attached to a NIC (Terraform's azurerm_network_interface_security_group_association). */
    | { kind: "nicNsg"; nicId: string; nsgId: string }
  );

/** Lab types for association objects, used when Terraform destroys them. */
export const ASSOC_SUBNET_NSG = "Microsoft.Network/virtualNetworks/subnets/networkSecurityGroupAssociation";
export const ASSOC_NIC_NSG = "Microsoft.Network/networkInterfaces/networkSecurityGroupAssociation";
export const NSG_RULE_TYPE = "Microsoft.Network/networkSecurityGroups/securityRules";

export type IacAction = "Create" | "Modify" | "NoChange" | "Delete" | "Replace";

export interface IacChange {
  property: string;
  before: string;
  after: string;
}

export interface IacStep {
  address: string;
  type: string;
  name: string;
  id: string;
  action: IacAction;
  changes: IacChange[];
  /** Why this change can't be made (shown in the plan; the apply fails on it). */
  problem?: string;
  spec?: IacSpec;
}

export const ARM_TYPE: Record<IacSpec["kind"], string> = {
  rg: "Microsoft.Resources/resourceGroups",
  vnet: "Microsoft.Network/virtualNetworks",
  subnet: "Microsoft.Network/virtualNetworks/subnets",
  subnetNsg: "Microsoft.Network/virtualNetworks/subnets",
  nsg: "Microsoft.Network/networkSecurityGroups",
  pip: "Microsoft.Network/publicIPAddresses",
  nic: "Microsoft.Network/networkInterfaces",
  vm: "Microsoft.Compute/virtualMachines",
  storage: "Microsoft.Storage/storageAccounts",
  nsgRule: NSG_RULE_TYPE,
  nicNsg: ASSOC_NIC_NSG,
};

export function armId(az: AzureState, rg: string, type: string, ...names: string[]): string {
  const segments = type.split("/");
  const provider = segments[0];
  const types = segments.slice(1);
  let path = `${rgScope(az, findResourceGroup(az, rg)?.name ?? rg)}/providers/${provider}`;
  types.forEach((t, i) => (path += `/${t}/${names[i] ?? ""}`));
  return path;
}

export function specId(az: AzureState, spec: IacSpec): string {
  switch (spec.kind) {
    case "rg":
      return rgScope(az, spec.name);
    case "subnet":
      return armId(az, spec.rg, "Microsoft.Network/virtualNetworks/subnets", spec.vnet, spec.name);
    case "subnetNsg":
      return spec.subnetId;
    case "nsgRule":
      return armId(az, spec.rg, NSG_RULE_TYPE, spec.nsg, spec.rule.name);
    case "nicNsg":
      return `${spec.nicId}|${spec.nsgId}`;
    default:
      return armId(az, spec.rg, ARM_TYPE[spec.kind], spec.name);
  }
}

export function specName(spec: IacSpec): string {
  if (spec.kind === "subnetNsg") return spec.subnetId.split("/").pop() ?? spec.subnetId;
  if (spec.kind === "nicNsg") return spec.nicId.split("/").pop() ?? spec.nicId;
  if (spec.kind === "nsgRule") return spec.rule.name;
  return spec.name;
}

const sameList = (a: string[], b: string[]) => a.length === b.length && [...a].map((x) => x.toLowerCase()).sort().join("|") === [...b].map((x) => x.toLowerCase()).sort().join("|");
const tagText = (t: Tags) => Object.entries(t).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(", ") || "(none)";
const idEq = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
const shortId = (id: string | null | undefined) => (id ? (id.split("/").pop() ?? id) : "(none)");
const ruleText = (r: NsgRule) => `${r.name}: ${r.access} ${r.direction} ${r.protocol} ${r.sourceAddressPrefix} -> ${r.destinationAddressPrefix}:${r.destinationPortRange} (${r.priority})`;

export function subnetOf(az: AzureState, subnetId: string): { vnet: AzVnet; subnet: AzVnet["subnets"][number] } | null {
  const m = /^(.*\/virtualNetworks\/[^/]+)\/subnets\/([^/]+)$/i.exec(subnetId);
  if (!m) return null;
  const vnet = getResource(az, m[1]) as AzVnet | undefined;
  const subnet = vnet?.subnets.find((s) => s.name.toLowerCase() === m[2].toLowerCase());
  return vnet && subnet ? { vnet, subnet } : null;
}

/** Compare one desired resource with the subscription. */
export function diffSpec(az: AzureState, spec: IacSpec): IacStep {
  const id = specId(az, spec);
  const step: IacStep = { address: spec.address, type: ARM_TYPE[spec.kind], name: specName(spec), id, action: "NoChange", changes: [], spec };
  const change = (property: string, before: string, after: string) => step.changes.push({ property, before, after });
  const tags = (current: Tags, desired: Tags) => {
    if (tagText(current) !== tagText(desired)) change("tags", tagText(current), tagText(desired));
  };
  switch (spec.kind) {
    case "rg": {
      const rg = findResourceGroup(az, spec.name);
      if (!rg) return { ...step, action: "Create" };
      if (rg.location !== spec.location) {
        step.action = "Replace";
        change("location", rg.location, spec.location);
      }
      tags(rg.tags, spec.tags);
      break;
    }
    case "vnet": {
      const v = getResource(az, id) as AzVnet | undefined;
      if (!v) return { ...step, action: "Create" };
      if (v.location !== spec.location) {
        step.action = "Replace";
        step.problem = `The virtual network already exists in ${v.location}; a resource can't move region (InvalidResourceLocation).`;
        change("location", v.location, spec.location);
      }
      if (!sameList(v.addressSpace, spec.addressSpace)) change("addressSpace", v.addressSpace.join(", "), spec.addressSpace.join(", "));
      if (spec.subnets !== null) {
        const now = v.subnets.map((s) => `${s.name} ${s.prefix}${s.nsgId ? ` [${shortId(s.nsgId)}]` : ""}`);
        const want = spec.subnets.map((s) => `${s.name} ${s.prefix}${s.nsgId ? ` [${shortId(s.nsgId)}]` : ""}`);
        if (!sameList(now, want)) change("subnets", now.join("; ") || "(none)", want.join("; ") || "(none)");
      }
      tags(v.tags, spec.tags);
      break;
    }
    case "subnet": {
      const found = subnetOf(az, id);
      if (!found) return { ...step, action: "Create" };
      if (found.subnet.prefix !== spec.prefix) change("addressPrefix", found.subnet.prefix, spec.prefix);
      if (spec.nsgId !== undefined && !idEq(found.subnet.nsgId, spec.nsgId)) change("networkSecurityGroup", shortId(found.subnet.nsgId), shortId(spec.nsgId));
      break;
    }
    case "subnetNsg": {
      const found = subnetOf(az, spec.subnetId);
      if (!found) return { ...step, action: "Create" };
      if (!idEq(found.subnet.nsgId, spec.nsgId)) {
        change("networkSecurityGroup", shortId(found.subnet.nsgId), shortId(spec.nsgId));
        step.action = found.subnet.nsgId ? "Modify" : "Create";
        return step;
      }
      break;
    }
    case "nsgRule": {
      const n = getResource(az, armId(az, spec.rg, "Microsoft.Network/networkSecurityGroups", spec.nsg)) as AzNsg | undefined;
      const current = n?.rules.find((r) => r.name.toLowerCase() === spec.rule.name.toLowerCase());
      if (!current) return { ...step, action: "Create" };
      if (ruleText(current) !== ruleText(spec.rule)) change("security_rule", ruleText(current), ruleText(spec.rule));
      break;
    }
    case "nicNsg": {
      const nic = getResource(az, spec.nicId) as AzNic | undefined;
      if (!nic || !nic.nsgId) return { ...step, action: "Create" };
      if (!idEq(nic.nsgId, spec.nsgId)) change("networkSecurityGroup", shortId(nic.nsgId), shortId(spec.nsgId));
      break;
    }
    case "nsg": {
      const n = getResource(az, id) as AzNsg | undefined;
      if (!n) return { ...step, action: "Create" };
      const now = n.rules.map(ruleText);
      const want = spec.rules.map(ruleText);
      if (!sameList(now, want)) change("securityRules", now.join("; ") || "(none)", want.join("; ") || "(none)");
      tags(n.tags, spec.tags);
      break;
    }
    case "pip": {
      const ip = getResource(az, id) as AzPublicIp | undefined;
      if (!ip) return { ...step, action: "Create" };
      if (ip.sku.toLowerCase() !== spec.sku.toLowerCase()) {
        step.action = "Replace";
        change("sku", ip.sku, spec.sku);
      }
      tags(ip.tags, spec.tags);
      break;
    }
    case "nic": {
      const n = getResource(az, id) as AzNic | undefined;
      if (!n) return { ...step, action: "Create" };
      if (!idEq(n.subnetId, spec.subnetId)) {
        step.problem = "Changing a NIC to a subnet in another virtual network isn't allowed; create a new NIC instead.";
        change("subnet", shortId(n.subnetId), shortId(spec.subnetId));
      }
      if (!idEq(n.publicIpId, spec.publicIpId)) change("publicIPAddress", shortId(n.publicIpId), shortId(spec.publicIpId));
      if (!idEq(n.nsgId, spec.nsgId)) change("networkSecurityGroup", shortId(n.nsgId), shortId(spec.nsgId));
      tags(n.tags, spec.tags);
      break;
    }
    case "vm": {
      const vm = getResource(az, id) as AzVm | undefined;
      if (!vm) return { ...step, action: "Create" };
      if (vm.size !== spec.size) change("hardwareProfile.vmSize", vm.size, spec.size);
      const img = vmImage(spec.image);
      if (img && img.urn.toLowerCase() !== vm.image.toLowerCase()) {
        change("storageProfile.imageReference", vm.image, img.urn);
        step.problem = "Changing property 'imageReference' is not allowed (PropertyChangeNotAllowed): delete and recreate the VM.";
      }
      if (spec.adminUsername.toLowerCase() !== vm.adminUsername.toLowerCase()) {
        change("osProfile.adminUsername", vm.adminUsername, spec.adminUsername);
        step.problem = "Changing property 'osProfile.adminUsername' is not allowed (PropertyChangeNotAllowed).";
      }
      if (!idEq(vm.nicId, spec.nicId)) {
        change("networkProfile", shortId(vm.nicId), shortId(spec.nicId));
        step.problem = "Swapping the primary NIC isn't simulated: delete and recreate the VM.";
      }
      tags(vm.tags, spec.tags);
      break;
    }
    case "storage": {
      const st = getResource(az, id) as AzStorage | undefined;
      if (!st) return { ...step, action: "Create" };
      if (st.sku !== spec.sku) {
        change("sku", st.sku, spec.sku);
        step.problem = `Changing the SKU from ${st.sku} to ${spec.sku} isn't simulated.`;
      }
      if (spec.allowBlobPublicAccess !== null && st.allowBlobPublicAccess !== spec.allowBlobPublicAccess) change("allowBlobPublicAccess", String(st.allowBlobPublicAccess), String(spec.allowBlobPublicAccess));
      if (spec.minimumTlsVersion !== null && st.minimumTlsVersion !== spec.minimumTlsVersion) change("minimumTlsVersion", st.minimumTlsVersion, spec.minimumTlsVersion);
      if (spec.defaultAction !== null && st.defaultAction !== spec.defaultAction) change("networkAcls.defaultAction", st.defaultAction, spec.defaultAction);
      if (spec.ipRules !== null && !sameList(st.ipRules, spec.ipRules)) change("networkAcls.ipRules", st.ipRules.join(", ") || "(none)", spec.ipRules.join(", ") || "(none)");
      if (spec.vnetSubnetIds !== null && !sameList(st.vnetSubnetIds, spec.vnetSubnetIds)) change("networkAcls.virtualNetworkRules", st.vnetSubnetIds.map(shortId).join(", ") || "(none)", spec.vnetSubnetIds.map(shortId).join(", ") || "(none)");
      tags(st.tags, spec.tags);
      break;
    }
  }
  if (step.action === "NoChange" && step.changes.length) step.action = "Modify";
  return step;
}

/** Order specs so every dependency comes first (a cycle is an error, as in ARM). */
export function orderSpecs(specs: IacSpec[]): IacSpec[] {
  const byAddress = new Map(specs.map((s) => [s.address, s]));
  const out: IacSpec[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (s: IacSpec, path: string[]) => {
    const st = state.get(s.address);
    if (st === "done") return;
    if (st === "visiting") throw new LabError("InvalidArgument", `Circular dependency detected: ${[...path, s.address].join(" -> ")}. (InvalidTemplate)`);
    state.set(s.address, "visiting");
    for (const d of s.dependsOn) {
      const dep = byAddress.get(d);
      if (dep) visit(dep, [...path, s.address]);
    }
    state.set(s.address, "done");
    out.push(s);
  };
  for (const s of specs) visit(s, []);
  return out;
}

export function plan(az: AzureState, specs: IacSpec[]): IacStep[] {
  return orderSpecs(specs).map((s) => diffSpec(az, s));
}

export interface ApplyResult {
  address: string;
  id: string;
  action: IacAction;
  status: "Succeeded" | "Failed" | "Skipped";
  message: string;
}

export function errorText(error: unknown): string {
  if (error instanceof LabError) return `${error.serviceCode ? `${error.serviceCode}: ` : ""}${error.message}${error.detail ? ` ${error.detail}` : ""}`;
  return error instanceof Error ? error.message : String(error);
}

/** Run one create or modify through the Azure operations. */
function execute(engine: LabEngine, step: IacStep, ctx: OpContext): string {
  const spec = step.spec as IacSpec;
  const ops = engine.azure;
  const az = engine.world.azure;
  const check = <T>(r: T): T => {
    if (isWhatIf(r)) throw new LabError("Constraint", "The deployment ran in WhatIf mode.");
    return r;
  };
  const tagsOnly = () => step.changes.length > 0 && step.changes.every((c) => c.property === "tags");
  switch (spec.kind) {
    case "rg": {
      if (step.action === "Create") check(ops.createResourceGroup(spec.name, spec.location, spec.tags, ctx));
      else if (step.action === "Replace") throw new LabError("InvalidArgument", `Invalid resource group location '${spec.location}'. The Resource group already exists in location '${findResourceGroup(az, spec.name)?.location}'. (InvalidResourceGroupLocation)`);
      else check(ops.setResourceGroupTags(spec.name, spec.tags, ctx));
      return step.action === "Create" ? `Resource group ${spec.name} created.` : `Resource group ${spec.name} updated.`;
    }
    case "vnet": {
      const existing = getResource(az, step.id) as AzVnet | undefined;
      const subnets = spec.subnets ?? existing?.subnets ?? [];
      check(ops.createVnet({ name: spec.name, resourceGroup: spec.rg, location: spec.location, addressSpace: spec.addressSpace, subnets, tags: spec.tags }, { ...ctx, update: Boolean(existing) }));
      return existing ? `Virtual network ${spec.name} updated.` : `Virtual network ${spec.name} created.`;
    }
    case "subnet": {
      const vnet = getResource(az, armId(az, spec.rg, "Microsoft.Network/virtualNetworks", spec.vnet)) as AzVnet | undefined;
      if (!vnet) throw new LabError("NotFound", `Virtual network '${spec.vnet}' was not found for subnet '${spec.name}'. (ParentResourceNotFound)`);
      check(ops.setSubnet(vnet.id, { name: spec.name, prefix: spec.prefix, nsgId: spec.nsgId }, ctx));
      return `Subnet ${spec.vnet}/${spec.name} (${spec.prefix}) ${step.action === "Create" ? "created" : "updated"}.`;
    }
    case "subnetNsg": {
      const found = subnetOf(az, spec.subnetId);
      if (!found) throw new LabError("NotFound", `Subnet ${spec.subnetId} was not found.`);
      check(ops.setSubnet(found.vnet.id, { name: found.subnet.name, prefix: found.subnet.prefix, nsgId: spec.nsgId }, ctx));
      return `NSG ${shortId(spec.nsgId)} associated with subnet ${found.subnet.name}.`;
    }
    case "nsg": {
      if (step.action === "Create") check(ops.createNsg({ name: spec.name, resourceGroup: spec.rg, location: spec.location, rules: spec.rules, tags: spec.tags }, ctx));
      else {
        if (step.changes.some((c) => c.property === "securityRules")) check(ops.setNsgRules(step.id, spec.rules, ctx));
        if (step.changes.some((c) => c.property === "tags")) check(ops.setResourceTags(step.id, spec.tags, ctx));
      }
      return `Network security group ${spec.name} ${step.action === "Create" ? "created" : "updated"}.`;
    }
    case "nsgRule": {
      const nsg = getResource(az, armId(az, spec.rg, "Microsoft.Network/networkSecurityGroups", spec.nsg)) as AzNsg | undefined;
      if (!nsg) throw new LabError("NotFound", `Network security group '${spec.nsg}' was not found in ${spec.rg}. (ParentResourceNotFound)`);
      check(ops.setNsgRules(nsg.id, [...nsg.rules.filter((r) => r.name.toLowerCase() !== spec.rule.name.toLowerCase()), spec.rule], ctx));
      return `Security rule ${spec.rule.name} ${step.action === "Create" ? "added to" : "updated in"} ${nsg.name}.`;
    }
    case "nicNsg": {
      const nic = getResource(az, spec.nicId) as AzNic | undefined;
      if (!nic) throw new LabError("NotFound", `Network interface ${spec.nicId} was not found.`);
      check(ops.updateNic(nic.id, { publicIpId: nic.publicIpId, nsgId: spec.nsgId }, ctx));
      return `NSG ${shortId(spec.nsgId)} associated with network interface ${nic.name}.`;
    }
    case "pip": {
      if (step.action === "Create") check(ops.createPublicIp({ name: spec.name, resourceGroup: spec.rg, location: spec.location, sku: spec.sku === "Basic" ? "Basic" : "Standard", tags: spec.tags }, ctx));
      else if (step.action === "Replace") throw new LabError("InvalidArgument", `Changing a public IP's SKU isn't allowed in place: delete ${spec.name} and create it again.`);
      else check(ops.setResourceTags(step.id, spec.tags, ctx));
      return `Public IP address ${spec.name} ${step.action === "Create" ? "created" : "updated"}.`;
    }
    case "nic": {
      if (step.action === "Create") check(ops.createNic({ name: spec.name, resourceGroup: spec.rg, location: spec.location, subnetId: spec.subnetId, publicIpId: spec.publicIpId, nsgId: spec.nsgId, privateIp: spec.privateIp, tags: spec.tags }, ctx));
      else {
        if (step.changes.some((c) => c.property === "publicIPAddress" || c.property === "networkSecurityGroup")) check(ops.updateNic(step.id, { publicIpId: spec.publicIpId, nsgId: spec.nsgId }, ctx));
        if (step.changes.some((c) => c.property === "tags")) check(ops.setResourceTags(step.id, spec.tags, ctx));
      }
      return `Network interface ${spec.name} ${step.action === "Create" ? "created" : "updated"}.`;
    }
    case "vm": {
      if (step.action === "Create") {
        if (!spec.adminPassword) throw new LabError("InvalidArgument", "Required parameter 'adminPassword' is missing (null). (InvalidParameter)");
        check(ops.createVm({ name: spec.name, resourceGroup: spec.rg, location: spec.location, size: spec.size, image: spec.image, adminUsername: spec.adminUsername, adminPassword: spec.adminPassword, nicId: spec.nicId, tags: spec.tags }, ctx));
      } else {
        if (step.changes.some((c) => c.property === "hardwareProfile.vmSize")) check(ops.resizeVm(step.id, spec.size, ctx));
        if (step.changes.some((c) => c.property === "tags")) check(ops.setResourceTags(step.id, spec.tags, ctx));
      }
      return `Virtual machine ${spec.name} ${step.action === "Create" ? "created" : "updated"}.`;
    }
    case "storage": {
      if (step.action === "Create") {
        const created = check(ops.createStorageAccount({ name: spec.name, resourceGroup: spec.rg, location: spec.location, sku: spec.sku, kind: spec.accountKind }, ctx)) as AzStorage;
        // Only settings that differ from the new account's defaults need a second write.
        const differs = <T>(want: T | null, have: T) => (want !== null && JSON.stringify(want) !== JSON.stringify(have) ? want : undefined);
        const changes = {
          allowBlobPublicAccess: differs(spec.allowBlobPublicAccess, created.allowBlobPublicAccess),
          minimumTlsVersion: differs(spec.minimumTlsVersion, created.minimumTlsVersion),
          defaultAction: differs(spec.defaultAction, created.defaultAction),
          ipRules: differs(spec.ipRules, created.ipRules),
          vnetSubnetIds: differs(spec.vnetSubnetIds, created.vnetSubnetIds),
        };
        if (Object.values(changes).some((v) => v !== undefined)) check(ops.updateStorageAccount(created.id, changes, ctx));
        if (Object.keys(spec.tags).length) check(ops.setResourceTags(created.id, spec.tags, ctx));
      } else if (!tagsOnly() || step.changes.some((c) => c.property !== "tags")) {
        check(ops.updateStorageAccount(step.id, { allowBlobPublicAccess: spec.allowBlobPublicAccess ?? undefined, minimumTlsVersion: spec.minimumTlsVersion ?? undefined, defaultAction: spec.defaultAction ?? undefined, ipRules: spec.ipRules ?? undefined, vnetSubnetIds: spec.vnetSubnetIds ?? undefined }, ctx));
        if (step.changes.some((c) => c.property === "tags")) check(ops.setResourceTags(step.id, spec.tags, ctx));
      } else check(ops.setResourceTags(step.id, spec.tags, ctx));
      return `Storage account ${spec.name} ${step.action === "Create" ? "created" : "updated"}.`;
    }
  }
}

/**
 * Apply a plan in dependency order. A failure stops only the resources that
 * depend on it; independent resources still deploy (as ARM does), so a
 * deployment can partly succeed.
 */
export function applySteps(engine: LabEngine, steps: IacStep[], ctx: OpContext): ApplyResult[] {
  const results: ApplyResult[] = [];
  const failed = new Set<string>();
  engine.batch(() => {
    for (const step of steps) {
      const spec = step.spec;
      const blocked = spec?.dependsOn.find((d) => failed.has(d));
      if (blocked) {
        failed.add(step.address);
        results.push({ address: step.address, id: step.id, action: step.action, status: "Skipped", message: `Not deployed: it depends on ${blocked}, which failed.` });
        continue;
      }
      if (step.action === "NoChange") {
        results.push({ address: step.address, id: step.id, action: step.action, status: "Succeeded", message: "No change." });
        continue;
      }
      if (step.problem) {
        failed.add(step.address);
        results.push({ address: step.address, id: step.id, action: step.action, status: "Failed", message: step.problem });
        continue;
      }
      try {
        const message = execute(engine, step, ctx);
        results.push({ address: step.address, id: step.id, action: step.action, status: "Succeeded", message });
      } catch (error) {
        failed.add(step.address);
        results.push({ address: step.address, id: step.id, action: step.action, status: "Failed", message: errorText(error) });
      }
    }
  });
  return results;
}

/** Delete resources (Terraform destroy, or resources removed from a configuration), reverse dependency order. */
export function destroyIds(engine: LabEngine, items: { address: string; id: string; type: string }[], ctx: OpContext): ApplyResult[] {
  const results: ApplyResult[] = [];
  engine.batch(() => {
    for (const item of items) {
      try {
        if (item.type === "Microsoft.Resources/resourceGroups") {
          const az = engine.world.azure;
          const rgName = item.id.split("/").pop() ?? "";
          const inside = Object.values(az.resources).filter((r: AzResource) => r.resourceGroup.toLowerCase() === rgName.toLowerCase());
          if (inside.length) throw new LabError("Constraint", `deleting Resource Group "${rgName}": the Resource Group still contains Resources. Terraform is configured to check for Resources within the Resource Group when deleting the Resource Group - and won't delete it while it contains resources it doesn't manage: ${inside.map((r) => r.name).join(", ")}.`);
          const r = engine.azure.deleteResourceGroup(rgName, ctx);
          if (isWhatIf(r)) throw new LabError("Constraint", "WhatIf");
        } else if (item.type === ASSOC_SUBNET_NSG) {
          const found = subnetOf(engine.world.azure, item.id);
          if (found?.subnet.nsgId) {
            const r = engine.azure.setSubnet(found.vnet.id, { name: found.subnet.name, prefix: found.subnet.prefix, nsgId: null }, ctx);
            if (isWhatIf(r)) throw new LabError("Constraint", "WhatIf");
          }
        } else if (item.type === ASSOC_NIC_NSG) {
          const nic = getResource(engine.world.azure, item.id.split("|")[0]) as AzNic | undefined;
          if (nic?.nsgId) {
            const r = engine.azure.updateNic(nic.id, { publicIpId: nic.publicIpId, nsgId: null }, ctx);
            if (isWhatIf(r)) throw new LabError("Constraint", "WhatIf");
          }
        } else if (item.type === NSG_RULE_TYPE) {
          const nsgId = item.id.replace(/\/securityRules\/[^/]+$/i, "");
          const ruleName = item.id.split("/").pop() ?? "";
          const nsg = getResource(engine.world.azure, nsgId) as AzNsg | undefined;
          if (nsg?.rules.some((r) => r.name.toLowerCase() === ruleName.toLowerCase())) {
            const r = engine.azure.setNsgRules(nsg.id, nsg.rules.filter((x) => x.name.toLowerCase() !== ruleName.toLowerCase()), ctx);
            if (isWhatIf(r)) throw new LabError("Constraint", "WhatIf");
          }
        } else if (item.type === "Microsoft.Network/virtualNetworks/subnets") {
          const found = subnetOf(engine.world.azure, item.id);
          if (found) {
            const r = engine.azure.removeSubnet(found.vnet.id, found.subnet.name, ctx);
            if (isWhatIf(r)) throw new LabError("Constraint", "WhatIf");
          }
        } else if (getResource(engine.world.azure, item.id)) {
          const r = engine.azure.deleteResource(item.id, ctx);
          if (isWhatIf(r)) throw new LabError("Constraint", "WhatIf");
        }
        results.push({ address: item.address, id: item.id, action: "Delete", status: "Succeeded", message: "Destroyed." });
      } catch (error) {
        results.push({ address: item.address, id: item.id, action: "Delete", status: "Failed", message: errorText(error) });
      }
    }
  });
  return results;
}

/** A resource as ARM JSON, for Bicep outputs and Terraform attributes after apply. */
export function armJson(az: AzureState, id: string): Record<string, unknown> | null {
  const rgMatch = /^\/subscriptions\/[^/]+\/resourceGroups\/([^/]+)$/i.exec(id);
  if (rgMatch) {
    const rg = findResourceGroup(az, rgMatch[1]);
    return rg ? { id: rgScope(az, rg.name), name: rg.name, location: rg.location, tags: rg.tags } : null;
  }
  const sub = /\/subnets\/[^/]+$/i.test(id) ? subnetOf(az, id) : null;
  if (sub) return { id, name: sub.subnet.name, properties: { addressPrefix: sub.subnet.prefix, networkSecurityGroup: sub.subnet.nsgId ? { id: sub.subnet.nsgId } : null } };
  const r = getResource(az, id);
  if (!r) return null;
  const base = { id: r.id, name: r.name, type: r.type, location: r.location, tags: r.tags };
  switch (r.type) {
    case "Microsoft.Network/virtualNetworks":
      return { ...base, properties: { addressSpace: { addressPrefixes: r.addressSpace }, subnets: r.subnets.map((s) => ({ id: `${r.id}/subnets/${s.name}`, name: s.name, properties: { addressPrefix: s.prefix } })) } };
    case "Microsoft.Network/publicIPAddresses":
      return { ...base, sku: { name: r.sku }, properties: { ipAddress: r.ip, publicIPAllocationMethod: "Static" } };
    case "Microsoft.Network/networkInterfaces":
      return { ...base, properties: { ipConfigurations: [{ name: "ipconfig1", properties: { privateIPAddress: r.privateIp, subnet: { id: r.subnetId }, publicIPAddress: r.publicIpId ? { id: r.publicIpId } : null } }] } };
    case "Microsoft.Compute/virtualMachines":
      return { ...base, properties: { hardwareProfile: { vmSize: r.size }, osProfile: { adminUsername: r.adminUsername, computerName: r.name }, provisioningState: "Succeeded" } };
    case "Microsoft.Storage/storageAccounts":
      return { ...base, sku: { name: r.sku }, kind: r.kind, properties: { primaryEndpoints: { blob: `https://${r.name}.blob.core.windows.net/` }, minimumTlsVersion: r.minimumTlsVersion } };
    case "Microsoft.Network/networkSecurityGroups":
      return { ...base, properties: { securityRules: r.rules.map((x) => ({ name: x.name, properties: { ...x } })) } };
    default:
      return base;
  }
}
