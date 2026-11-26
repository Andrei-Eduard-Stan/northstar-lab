// Azure operations, evaluated the way Azure Resource Manager does: RBAC on
// the request scope first, then resource locks, then Azure Policy (Deny), and
// every request lands in the subscription's activity log. Nothing here talks
// to a real subscription.

import {
  adminUsernameProblem,
  authorizationFailedMessage,
  azureAuthorize,
  azureNameProblem,
  cidrOverlaps,
  cidrProblem,
  cidrWithin,
  findResource,
  freeIpInSubnet,
  ipFromInt,
  nextPublicIp,
  nicsInSubnet,
  regionalVcpuUsage,
  REGIONAL_VCPU_QUOTA,
  TYPE_LABEL,
  VM_IMAGES,
  VM_SIZES,
  VM_VCPUS,
  vmImage,
  vmPasswordProblem,
  azureFlow,
  blockingLock,
  findResourceGroup,
  getResource,
  INTERNET_CLIENT_IP,
  ipFlowVerify,
  LOCATION_NAMES,
  locksWithin,
  nsgRuleProblem,
  policyDenial,
  policyDeniedMessage,
  resourceGroupNameProblem,
  resourceIdFor,
  rgScope,
  ROLE_DEFINITIONS,
  roleAllows,
  roleDefinition,
  scopeContains,
  scopeLabel,
  scopeLockedMessage,
  storageNameProblem,
  subscriptionScope,
  TAKEN_STORAGE_NAMES,
  type AzFlowResult,
  type AzFlowSource,
  type IpFlowResult,
  type LockOperation,
} from "./azure";
import type { CloudCheck, CloudGate } from "./cloud-gate";
import { OFFICE_EGRESS, principalName } from "./entra";
import { cloudError, LabError, type OpContext, type WhatIf } from "./lab-error";
import { cidrContains, ipToInt } from "./infra";
import type { AzDeployment, AzLock, AzNic, AzNsg, AzPublicIp, AzResource, AzResourceGroup, AzRoleAssignment, AzStorage, AzSubnet, AzVm, AzVnet, CloudGroup, CloudUser, NsgRule, World } from "./types";
import { iso, newGuid } from "./util";

function rbac(action: string, scope: string): CloudCheck {
  return (world, actor) => {
    if (azureAuthorize(world, actor.id, action, scope).allowed) return { allowed: true };
    const roles = ROLE_DEFINITIONS.filter((r) => roleAllows(r, action)).map((r) => r.name);
    const mine = world.azure.roleAssignments.filter((a) => [actor.id, ...cloudGroupIds(world, actor.id)].includes(a.principalId) && scopeContains(a.scope, scope));
    return {
      allowed: false,
      serviceCode: "AuthorizationFailed",
      message: authorizationFailedMessage(actor.userPrincipalName, actor.id, action, scope),
      hint: `${mine.length ? `Your roles here: ${mine.map((a) => `${a.role} at ${scopeLabel(world.azure, a.scope)}`).join("; ")}.` : "You have no Azure role at this scope."} This needs ${roles.join(", ")} at this scope or above.`,
    };
  };
}

/** Whether the acting cloud user may perform an action on a linked scope (subnet join). */
function rbacOk(world: World, upn: string, action: string, scope: string): boolean {
  const actor = Object.values(world.entra.users).find((u) => !u.deletedAt && u.userPrincipalName.toLowerCase() === upn.toLowerCase());
  return Boolean(actor && azureAuthorize(world, actor.id, action, scope).allowed);
}

function cloudGroupIds(world: World, userId: string): string[] {
  const out = new Set<string>();
  const queue = [userId];
  while (queue.length) {
    const id = queue.shift() as string;
    for (const g of Object.values(world.entra.groups)) {
      if (!out.has(g.id) && g.memberIds.includes(id)) {
        out.add(g.id);
        queue.push(g.id);
      }
    }
  }
  return [...out];
}

function assertNotLocked(world: World, scope: string, op: LockOperation): void {
  const lock = op === "delete" ? world.azure.locks.find((l) => scopeContains(l.scope, scope)) : blockingLock(world.azure, scope, op);
  if (lock) throw cloudError("Constraint", "ScopeLocked", scopeLockedMessage(scope, op, [lock]), scope, `Lock '${lock.name}' (${lock.level}) on ${scopeLabel(world.azure, lock.scope)}${lock.notes ? `: ${lock.notes}` : "."}`);
}

function requireResource<T extends AzResource["type"]>(world: World, id: string, type: T): Extract<AzResource, { type: T }> {
  const r = getResource(world.azure, id);
  if (!r || r.type !== type) throw cloudError("NotFound", "ResourceNotFound", `The Resource '${type}/${id.split("/").pop() ?? id}' was not found.`, id);
  return r as Extract<AzResource, { type: T }>;
}

function putResource(draft: World, r: AzResource): void {
  draft.azure.resources = { ...draft.azure.resources, [r.id.toLowerCase()]: r };
}

const ruleText = (r: NsgRule) => `${r.access} ${r.direction} ${r.protocol} from ${r.sourceAddressPrefix} to ${r.destinationAddressPrefix}:${r.destinationPortRange} (priority ${r.priority})`;

export type VmPowerAction = "start" | "stop" | "deallocate" | "restart";

const VM_ACTION: Record<VmPowerAction, { arm: string; cmdlet: string; power: AzVm["power"]; verb: string }> = {
  start: { arm: "Microsoft.Compute/virtualMachines/start/action", cmdlet: "Start-AzVM", power: "running", verb: "started" },
  stop: { arm: "Microsoft.Compute/virtualMachines/powerOff/action", cmdlet: "Stop-AzVM -StayProvisioned", power: "stopped", verb: "stopped (still allocated)" },
  deallocate: { arm: "Microsoft.Compute/virtualMachines/deallocate/action", cmdlet: "Stop-AzVM", power: "deallocated", verb: "stopped and deallocated" },
  restart: { arm: "Microsoft.Compute/virtualMachines/restart/action", cmdlet: "Restart-AzVM", power: "running", verb: "restarted" },
};

export type ConnectionSource = { kind: "internet" } | { kind: "office"; site: string } | { kind: "vm"; vmId: string };

export interface StorageChanges {
  allowBlobPublicAccess?: boolean;
  defaultAction?: "Allow" | "Deny";
  ipRules?: string[];
  vnetSubnetIds?: string[];
  minimumTlsVersion?: string;
}

export class AzureOps {
  constructor(private readonly gate: CloudGate) {}

  // ------------------------------------------------------------- compute
  setVmPower(vmId: string, action: VmPowerAction, ctx: OpContext): AzVm | WhatIf {
    const vm0 = getResource(this.gate.world().azure, vmId);
    const spec = VM_ACTION[action];
    return this.gate.cloudMutate(
      { operation: spec.cmdlet, target: vm0?.name ?? vmId, targetId: vm0?.id ?? vmId, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: spec.arm, resourceId: vm0?.id ?? vmId } },
      rbac(spec.arm, vm0?.id ?? vmId),
      (draft) => {
        const vm = requireResource(draft, vmId, "Microsoft.Compute/virtualMachines");
        assertNotLocked(draft, vm.id, "action");
        if (action === "restart" && vm.power !== "running") throw cloudError("Constraint", "OperationNotAllowed", `Operation 'restart' is not allowed on VM '${vm.name}' since the VM is ${vm.power}.`, vm.name, "Start it instead.");
        const next: AzVm = { ...vm, power: spec.power };
        putResource(draft, next);
        return { result: next, message: `${vm.name} ${spec.verb}.`, changes: vm.power === next.power ? [] : [{ attribute: "PowerState", before: vm.power, after: next.power }] };
      },
    );
  }

  // ------------------------------------------------------------- network
  /** Portal add or edit of one rule (PUT on the rule). */
  upsertNsgRule(nsgId: string, rule: NsgRule, ctx: OpContext & { originalName?: string }): AzNsg | WhatIf {
    const nsg0 = getResource(this.gate.world().azure, nsgId);
    const armOp = "Microsoft.Network/networkSecurityGroups/securityRules/write";
    const ruleId = `${nsg0?.id ?? nsgId}/securityRules/${rule.name}`;
    return this.gate.cloudMutate(
      { operation: "Set-AzNetworkSecurityRuleConfig", target: `${nsg0?.name ?? nsgId}/${rule.name}`, targetId: nsg0?.id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: ruleId } },
      rbac(armOp, nsg0?.id ?? nsgId),
      (draft) => {
        const nsg = requireResource(draft, nsgId, "Microsoft.Network/networkSecurityGroups");
        assertNotLocked(draft, nsg.id, "write");
        const oldName = (ctx.originalName ?? rule.name).toLowerCase();
        const existing = nsg.rules.find((r) => r.name.toLowerCase() === oldName);
        if (!ctx.originalName && nsg.rules.some((r) => r.name.toLowerCase() === rule.name.toLowerCase()) && !existing) throw cloudError("AlreadyExists", "InvalidResourceName", `A rule named '${rule.name}' already exists.`, nsg.name);
        if (ctx.originalName && !existing) throw cloudError("NotFound", "NotFound", `Rule '${ctx.originalName}' wasn't found in ${nsg.name}.`, nsg.name);
        const others = nsg.rules.filter((r) => r !== existing);
        if (others.some((r) => r.name.toLowerCase() === rule.name.toLowerCase())) throw cloudError("AlreadyExists", "InvalidResourceName", `A rule named '${rule.name}' already exists.`, nsg.name);
        const problem = nsgRuleProblem(rule, others);
        if (problem) throw cloudError("InvalidArgument", problem.includes("SecurityRuleConflict") ? "SecurityRuleConflict" : "InvalidRequestFormat", problem, nsg.name);
        const clean: NsgRule = { ...rule, description: rule.description?.trim() || undefined };
        const next: AzNsg = { ...nsg, rules: existing ? nsg.rules.map((r) => (r === existing ? clean : r)) : [...nsg.rules, clean] };
        putResource(draft, next);
        return {
          result: next,
          message: `${existing ? "Updated" : "Added"} rule '${rule.name}' on ${nsg.name}.`,
          changes: [{ attribute: `securityRules/${rule.name}`, before: existing ? ruleText(existing) : "", after: ruleText(clean) }],
          data: { nsgId: nsg.id, rule: rule.name },
        };
      },
    );
  }

  /** Portal delete of one rule: a DELETE request, so a CanNotDelete lock blocks it. */
  deleteNsgRule(nsgId: string, ruleName: string, ctx: OpContext): AzNsg | WhatIf {
    const nsg0 = getResource(this.gate.world().azure, nsgId);
    const armOp = "Microsoft.Network/networkSecurityGroups/securityRules/delete";
    const ruleId = `${nsg0?.id ?? nsgId}/securityRules/${ruleName}`;
    return this.gate.cloudMutate(
      { operation: "Delete security rule", target: `${nsg0?.name ?? nsgId}/${ruleName}`, targetId: nsg0?.id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: ruleId } },
      rbac(armOp, nsg0?.id ?? nsgId),
      (draft) => {
        const nsg = requireResource(draft, nsgId, "Microsoft.Network/networkSecurityGroups");
        const rule = nsg.rules.find((r) => r.name.toLowerCase() === ruleName.toLowerCase());
        if (!rule) throw cloudError("NotFound", "NotFound", `Rule '${ruleName}' wasn't found in ${nsg.name}.`, nsg.name);
        assertNotLocked(draft, ruleId, "delete");
        const next: AzNsg = { ...nsg, rules: nsg.rules.filter((r) => r !== rule) };
        putResource(draft, next);
        return { result: next, message: `Deleted rule '${rule.name}' from ${nsg.name}.`, changes: [{ attribute: `securityRules/${rule.name}`, before: ruleText(rule), after: "" }], data: { nsgId: nsg.id, rule: rule.name } };
      },
    );
  }

  /** Set-AzNetworkSecurityGroup: PUT the whole NSG with its edited rule list. */
  setNsgRules(nsgId: string, rules: NsgRule[], ctx: OpContext): AzNsg | WhatIf {
    const nsg0 = getResource(this.gate.world().azure, nsgId);
    const armOp = "Microsoft.Network/networkSecurityGroups/write";
    return this.gate.cloudMutate(
      { operation: "Set-AzNetworkSecurityGroup", target: nsg0?.name ?? nsgId, targetId: nsg0?.id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: nsg0?.id ?? nsgId } },
      rbac(armOp, nsg0?.id ?? nsgId),
      (draft) => {
        const nsg = requireResource(draft, nsgId, "Microsoft.Network/networkSecurityGroups");
        assertNotLocked(draft, nsg.id, "write");
        const names = new Set<string>();
        for (const r of rules) {
          if (names.has(r.name.toLowerCase())) throw cloudError("InvalidArgument", "InvalidResourceName", `The rule name '${r.name}' is used twice.`, nsg.name);
          names.add(r.name.toLowerCase());
          const problem = nsgRuleProblem(r, rules.filter((o) => o !== r));
          if (problem) throw cloudError("InvalidArgument", problem.includes("SecurityRuleConflict") ? "SecurityRuleConflict" : "InvalidRequestFormat", problem, nsg.name);
        }
        const changes: { attribute: string; before: string; after: string }[] = [];
        for (const r of nsg.rules) {
          const n = rules.find((x) => x.name.toLowerCase() === r.name.toLowerCase());
          if (!n) changes.push({ attribute: `securityRules/${r.name}`, before: ruleText(r), after: "" });
          else if (ruleText(n) !== ruleText(r)) changes.push({ attribute: `securityRules/${r.name}`, before: ruleText(r), after: ruleText(n) });
        }
        for (const n of rules) if (!nsg.rules.some((r) => r.name.toLowerCase() === n.name.toLowerCase())) changes.push({ attribute: `securityRules/${n.name}`, before: "", after: ruleText(n) });
        const next: AzNsg = { ...nsg, rules: rules.map((r) => ({ ...r })) };
        putResource(draft, next);
        return { result: next, message: changes.length ? `${nsg.name} updated (${changes.length} rule change${changes.length === 1 ? "" : "s"}).` : `${nsg.name} saved with no rule changes.`, changes, data: { nsgId: nsg.id } };
      },
    );
  }

  // ------------------------------------------------------- resource groups
  createResourceGroup(name: string, location: string, tags: Record<string, string>, ctx: OpContext): AzResourceGroup | WhatIf {
    const az = this.gate.world().azure;
    const scope = rgScope(az, name.trim());
    const armOp = "Microsoft.Resources/subscriptions/resourceGroups/write";
    return this.gate.cloudMutate({ operation: "New-AzResourceGroup", target: name, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: scope } }, rbac(armOp, scope), (draft, now) => {
      const clean = name.trim();
      const problem = resourceGroupNameProblem(clean);
      if (problem) throw cloudError("InvalidArgument", "InvalidResourceGroupName", problem, clean);
      if (findResourceGroup(draft.azure, clean)) throw cloudError("AlreadyExists", "ResourceGroupExists", `Resource group '${clean}' already exists.`, clean, "Use Set-AzResourceGroup to change its tags.");
      const loc = location.trim().toLowerCase().replace(/\s+/g, "");
      if (!LOCATION_NAMES[loc]) throw cloudError("InvalidArgument", "LocationNotAvailableForResourceGroup", `The provided location '${location}' is not available for resource group.`, clean, `Locations in this lab: ${Object.keys(LOCATION_NAMES).join(", ")}.`);
      const cleanTags = Object.fromEntries(Object.entries(tags).filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), String(v).trim()]));
      const denial = policyDenial(draft.azure, { kind: "resourceGroup", scope, name: clean, location: loc, tags: cleanTags });
      if (denial) throw cloudError("Constraint", "RequestDisallowedByPolicy", policyDeniedMessage(denial, clean), clean);
      const rg: AzResourceGroup = { name: clean, location: loc, tags: cleanTags, created: iso(now) };
      draft.azure.resourceGroups = [...draft.azure.resourceGroups, rg];
      return { result: rg, message: `Resource group ${clean} created in ${LOCATION_NAMES[loc]}.` };
    });
  }

  setResourceGroupTags(name: string, tags: Record<string, string>, ctx: OpContext): AzResourceGroup | WhatIf {
    const az = this.gate.world().azure;
    const scope = rgScope(az, findResourceGroup(az, name)?.name ?? name);
    const armOp = "Microsoft.Resources/subscriptions/resourceGroups/write";
    return this.gate.cloudMutate({ operation: "Set-AzResourceGroup", target: name, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: scope } }, rbac(armOp, scope), (draft) => {
      const rg = findResourceGroup(draft.azure, name);
      if (!rg) throw cloudError("NotFound", "ResourceGroupNotFound", `Resource group '${name}' could not be found.`, name);
      assertNotLocked(draft, scope, "write");
      const cleanTags = Object.fromEntries(Object.entries(tags).filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), String(v).trim()]));
      const denial = policyDenial(draft.azure, { kind: "resourceGroup", scope, name: rg.name, location: rg.location, tags: cleanTags });
      if (denial) throw cloudError("Constraint", "RequestDisallowedByPolicy", policyDeniedMessage(denial, rg.name), rg.name);
      const next: AzResourceGroup = { ...rg, tags: cleanTags };
      draft.azure.resourceGroups = draft.azure.resourceGroups.map((g) => (g === rg ? next : g));
      const fmt = (t: Record<string, string>) => Object.entries(t).map(([k, v]) => `${k}=${v}`).join("; ");
      return { result: next, message: `Tags on ${rg.name} updated.`, changes: [{ attribute: "Tags", before: fmt(rg.tags), after: fmt(cleanTags) }] };
    });
  }

  deleteResourceGroup(name: string, ctx: OpContext): AzResourceGroup | WhatIf {
    const az = this.gate.world().azure;
    const scope = rgScope(az, findResourceGroup(az, name)?.name ?? name);
    const armOp = "Microsoft.Resources/subscriptions/resourceGroups/delete";
    return this.gate.cloudMutate({ operation: "Remove-AzResourceGroup", target: name, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: scope } }, rbac(armOp, scope), (draft) => {
      const rg = findResourceGroup(draft.azure, name);
      if (!rg) throw cloudError("NotFound", "ResourceGroupNotFound", `Resource group '${name}' could not be found.`, name);
      const locks = locksWithin(draft.azure, scope);
      if (locks.length) throw cloudError("Constraint", "ScopeLocked", scopeLockedMessage(scope, "delete", locks), rg.name, `Locks: ${locks.map((l) => `${l.name} (${l.level}) on ${scopeLabel(draft.azure, l.scope)}`).join("; ")}.`);
      const gone = Object.values(draft.azure.resources).filter((r) => scopeContains(scope, r.id));
      const resources = { ...draft.azure.resources };
      for (const r of gone) delete resources[r.id.toLowerCase()];
      draft.azure.resources = resources;
      draft.azure.roleAssignments = draft.azure.roleAssignments.filter((a) => !scopeContains(scope, a.scope));
      draft.azure.resourceGroups = draft.azure.resourceGroups.filter((g) => g !== rg);
      return { result: rg, message: `Resource group ${rg.name} and its ${gone.length} resource${gone.length === 1 ? "" : "s"} deleted.`, data: { resources: gone.length } };
    });
  }

  // ------------------------------------------------------------- storage
  createStorageAccount(input: { name: string; resourceGroup: string; location: string; sku: string; kind?: string }, ctx: OpContext): AzStorage | WhatIf {
    const az = this.gate.world().azure;
    const rgName = findResourceGroup(az, input.resourceGroup)?.name ?? input.resourceGroup;
    const id = resourceIdFor(az, rgName, "Microsoft.Storage/storageAccounts", input.name.trim());
    const armOp = "Microsoft.Storage/storageAccounts/write";
    return this.gate.cloudMutate({ operation: "New-AzStorageAccount", target: input.name, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: id } }, rbac(armOp, id), (draft, now) => {
      const rg = findResourceGroup(draft.azure, input.resourceGroup);
      if (!rg) throw cloudError("NotFound", "ResourceGroupNotFound", `Resource group '${input.resourceGroup}' could not be found.`, input.name);
      const name = input.name.trim();
      const problem = storageNameProblem(name);
      if (problem) throw cloudError("InvalidArgument", "AccountNameInvalid", problem, name);
      if (TAKEN_STORAGE_NAMES.includes(name) || Object.values(draft.azure.resources).some((r) => r.type === "Microsoft.Storage/storageAccounts" && r.name === name)) {
        throw cloudError("AlreadyExists", "StorageAccountAlreadyTaken", `The storage account named ${name} is already taken.`, name, "Storage account names are global across every Azure customer; add something specific such as your organisation and purpose.");
      }
      const loc = input.location.trim().toLowerCase().replace(/\s+/g, "");
      if (!LOCATION_NAMES[loc]) throw cloudError("InvalidArgument", "LocationNotAvailableForResourceType", `The provided location '${input.location}' is not available for resource type 'Microsoft.Storage/storageAccounts'.`, name);
      if (!["Standard_LRS", "Standard_ZRS", "Standard_GRS", "Standard_RAGRS", "Premium_LRS"].includes(input.sku)) throw cloudError("InvalidArgument", "InvalidRequestContent", `'${input.sku}' isn't a storage SKU. Use Standard_LRS, Standard_ZRS, Standard_GRS, Standard_RAGRS or Premium_LRS.`, name);
      assertNotLocked(draft, rgScope(draft.azure, rg.name), "write");
      const denial = policyDenial(draft.azure, { kind: "resource", scope: id, name, location: loc, tags: {}, type: "Microsoft.Storage/storageAccounts" });
      if (denial) throw cloudError("Constraint", "RequestDisallowedByPolicy", policyDeniedMessage(denial, name), name);
      const account: AzStorage = {
        id: resourceIdFor(draft.azure, rg.name, "Microsoft.Storage/storageAccounts", name),
        type: "Microsoft.Storage/storageAccounts",
        name,
        resourceGroup: rg.name,
        location: loc,
        tags: {},
        created: iso(now),
        sku: input.sku,
        kind: input.kind ?? "StorageV2",
        allowBlobPublicAccess: false,
        defaultAction: "Allow",
        ipRules: [],
        vnetSubnetIds: [],
        minimumTlsVersion: "TLS1_2",
        containers: [],
      };
      putResource(draft, account);
      return { result: account, message: `Storage account ${name} created in ${rg.name} (${LOCATION_NAMES[loc]}).` };
    });
  }

  updateStorageAccount(id: string, changes: StorageChanges, ctx: OpContext): AzStorage | WhatIf {
    const s0 = getResource(this.gate.world().azure, id);
    const armOp = "Microsoft.Storage/storageAccounts/write";
    return this.gate.cloudMutate({ operation: "Set-AzStorageAccount", target: s0?.name ?? id, targetId: s0?.id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: s0?.id ?? id } }, rbac(armOp, s0?.id ?? id), (draft) => {
      const s = requireResource(draft, id, "Microsoft.Storage/storageAccounts");
      assertNotLocked(draft, s.id, "write");
      const next: AzStorage = { ...s };
      const audit: { attribute: string; before: string; after: string }[] = [];
      if (changes.allowBlobPublicAccess !== undefined && changes.allowBlobPublicAccess !== s.allowBlobPublicAccess) {
        audit.push({ attribute: "AllowBlobPublicAccess", before: String(s.allowBlobPublicAccess), after: String(changes.allowBlobPublicAccess) });
        next.allowBlobPublicAccess = changes.allowBlobPublicAccess;
        if (!changes.allowBlobPublicAccess) next.containers = s.containers.map((c) => ({ ...c }));
      }
      if (changes.defaultAction && changes.defaultAction !== s.defaultAction) {
        audit.push({ attribute: "NetworkRuleSet.DefaultAction", before: s.defaultAction, after: changes.defaultAction });
        next.defaultAction = changes.defaultAction;
      }
      if (changes.ipRules) {
        const rules = [...new Set(changes.ipRules.map((r) => r.trim()).filter(Boolean))];
        const bad = rules.find((r) => !/^\d{1,3}(\.\d{1,3}){3}(\/(\d|[12]\d|3[0-2]))?$/.test(r));
        if (bad) throw cloudError("InvalidArgument", "NetworkAclsValidationFailure", `'${bad}' isn't a valid IPv4 address or CIDR range.`, s.name);
        const priv = rules.find((r) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(r));
        if (priv) throw cloudError("InvalidArgument", "NetworkAclsValidationFailure", `Values for request parameters are invalid: networkAcls.ipRule[*].value. Private address ${priv} can't be used in an IP rule.`, s.name, "Storage firewall IP rules are for public addresses; allow private networks through virtual network rules instead.");
        if (rules.join() !== s.ipRules.join()) audit.push({ attribute: "NetworkRuleSet.IpRules", before: s.ipRules.join(", "), after: rules.join(", ") });
        next.ipRules = rules;
      }
      if (changes.vnetSubnetIds) {
        if (changes.vnetSubnetIds.join() !== s.vnetSubnetIds.join()) audit.push({ attribute: "NetworkRuleSet.VirtualNetworkRules", before: s.vnetSubnetIds.map(short).join(", "), after: changes.vnetSubnetIds.map(short).join(", ") });
        next.vnetSubnetIds = [...changes.vnetSubnetIds];
      }
      if (changes.minimumTlsVersion && changes.minimumTlsVersion !== s.minimumTlsVersion) {
        if (!["TLS1_0", "TLS1_1", "TLS1_2"].includes(changes.minimumTlsVersion)) throw cloudError("InvalidArgument", "InvalidValuesForRequestParameters", "Use TLS1_0, TLS1_1 or TLS1_2.", s.name);
        audit.push({ attribute: "MinimumTlsVersion", before: s.minimumTlsVersion, after: changes.minimumTlsVersion });
        next.minimumTlsVersion = changes.minimumTlsVersion;
      }
      if (audit.length === 0) throw cloudError("InvalidArgument", "InvalidRequestContent", "Nothing to change.", s.name);
      putResource(draft, next);
      return { result: next, message: `Storage account ${s.name} updated.`, changes: audit };
    });
  }

  deleteStorageAccount(id: string, ctx: OpContext): AzStorage | WhatIf {
    const s0 = getResource(this.gate.world().azure, id);
    const armOp = "Microsoft.Storage/storageAccounts/delete";
    return this.gate.cloudMutate({ operation: "Remove-AzStorageAccount", target: s0?.name ?? id, targetId: s0?.id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: s0?.id ?? id } }, rbac(armOp, s0?.id ?? id), (draft) => {
      const s = requireResource(draft, id, "Microsoft.Storage/storageAccounts");
      assertNotLocked(draft, s.id, "delete");
      const resources = { ...draft.azure.resources };
      delete resources[s.id.toLowerCase()];
      draft.azure.resources = resources;
      draft.azure.roleAssignments = draft.azure.roleAssignments.filter((a) => !scopeContains(s.id, a.scope));
      return { result: s, message: `Storage account ${s.name} deleted, with its ${s.containers.length} container${s.containers.length === 1 ? "" : "s"}.` };
    });
  }

  // ---------------------------------------------------------- build (Phase 6)
  private preflight(draft: World, input: { resourceGroup: string; location: string; name: string }, type: AzResource["type"], id: string): { rgName: string; loc: string } {
    const rg = findResourceGroup(draft.azure, input.resourceGroup);
    if (!rg) throw cloudError("NotFound", "ResourceGroupNotFound", `Resource group '${input.resourceGroup}' could not be found.`, input.name);
    const loc = input.location.trim().toLowerCase().replace(/\s+/g, "");
    if (!LOCATION_NAMES[loc]) throw cloudError("InvalidArgument", "LocationNotAvailableForResourceType", `The provided location '${input.location}' is not available for resource type '${type}'. List of available regions for the resource type is '${Object.keys(LOCATION_NAMES).join(",")}'.`, input.name);
    assertNotLocked(draft, rgScope(draft.azure, rg.name), "write");
    const denial = policyDenial(draft.azure, { kind: "resource", scope: id, name: input.name, location: loc, tags: {}, type });
    if (denial) throw cloudError("Constraint", "RequestDisallowedByPolicy", policyDeniedMessage(denial, input.name), input.name);
    return { rgName: rg.name, loc };
  }

  private exists(draft: World, id: string): boolean {
    return Boolean(getResource(draft.azure, id));
  }

  /** New-AzVirtualNetwork / a Bicep or Terraform VNet: address space and subnets, validated like ARM. */
  createVnet(input: { name: string; resourceGroup: string; location: string; addressSpace: string[]; subnets: { name: string; prefix: string; nsgId?: string | null }[]; tags?: Record<string, string> }, ctx: OpContext & { update?: boolean }): AzVnet | WhatIf {
    const az = this.gate.world().azure;
    const name = input.name.trim();
    const id = resourceIdFor(az, findResourceGroup(az, input.resourceGroup)?.name ?? input.resourceGroup, "Microsoft.Network/virtualNetworks", name);
    const armOp = "Microsoft.Network/virtualNetworks/write";
    return this.gate.cloudMutate({ operation: ctx.update ? "Set-AzVirtualNetwork" : "New-AzVirtualNetwork", target: name, targetId: id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: id } }, rbac(armOp, id), (draft, now) => {
      const problem = azureNameProblem("Microsoft.Network/virtualNetworks", name);
      if (problem) throw cloudError("InvalidArgument", "InvalidResourceName", problem, name);
      const { rgName, loc } = this.preflight(draft, { ...input, name }, "Microsoft.Network/virtualNetworks", id);
      const existing = getResource(draft.azure, id) as AzVnet | undefined;
      if (existing && !ctx.update) throw cloudError("AlreadyExists", "ResourceExists", `Virtual network '${name}' already exists in ${rgName}. Use Set-AzVirtualNetwork to change it.`, name);
      if (!input.addressSpace.length) throw cloudError("InvalidArgument", "InvalidRequestFormat", "A virtual network needs at least one address prefix.", name);
      for (const prefix of input.addressSpace) {
        const p = cidrProblem(prefix, 8, 29);
        if (p) throw cloudError("InvalidArgument", "InvalidAddressPrefixFormat", p, name);
      }
      for (let i = 0; i < input.addressSpace.length; i++) for (let j = i + 1; j < input.addressSpace.length; j++) if (cidrOverlaps(input.addressSpace[i], input.addressSpace[j])) throw cloudError("InvalidArgument", "NetcfgOverlappingAddressSpace", `Address prefixes ${input.addressSpace[i]} and ${input.addressSpace[j]} overlap.`, name);
      const subnets: AzSubnet[] = [];
      for (const sub of input.subnets) {
        const subProblem = azureNameProblem("subnet", sub.name.trim());
        if (subProblem) throw cloudError("InvalidArgument", "InvalidResourceName", subProblem, name);
        const p = cidrProblem(sub.prefix, 8, 29);
        if (p) throw cloudError("InvalidArgument", "InvalidAddressPrefixFormat", `Subnet '${sub.name}': ${p}`, name);
        if (!input.addressSpace.some((space) => cidrWithin(sub.prefix, space))) throw cloudError("InvalidArgument", "NetcfgSubnetRangeOutsideVnet", `Subnet '${sub.name}' is not valid because its IP address range is outside the IP address range of virtual network '${name}' (${input.addressSpace.join(", ")}).`, name);
        const clash = subnets.find((o) => cidrOverlaps(o.prefix, sub.prefix));
        if (clash) throw cloudError("InvalidArgument", "NetcfgSubnetRangesOverlap", `Subnet '${sub.name}' (${sub.prefix}) overlaps subnet '${clash.name}' (${clash.prefix}) in virtual network '${name}'.`, name);
        if (subnets.some((o) => o.name.toLowerCase() === sub.name.trim().toLowerCase())) throw cloudError("InvalidArgument", "DuplicateResourceName", `Subnet name '${sub.name}' is used twice.`, name);
        if (sub.nsgId) {
          const nsg = getResource(draft.azure, sub.nsgId);
          if (!nsg || nsg.type !== "Microsoft.Network/networkSecurityGroups") throw cloudError("NotFound", "InvalidResourceReference", `Network security group '${sub.nsgId}' referenced by subnet '${sub.name}' was not found.`, name);
          if (nsg.location !== loc) throw cloudError("InvalidArgument", "InvalidResourceReference", `Network security group '${nsg.name}' is in ${nsg.location}, but virtual network '${name}' is in ${loc}. Resources must be in the same region.`, name);
        }
        subnets.push({ name: sub.name.trim(), prefix: sub.prefix.trim(), nsgId: sub.nsgId ? (getResource(draft.azure, sub.nsgId)?.id ?? null) : null });
      }
      if (existing) {
        for (const old of existing.subnets) {
          const used = nicsInSubnet(draft.azure, existing.id, old.name);
          const next = subnets.find((x) => x.name.toLowerCase() === old.name.toLowerCase());
          if (used.length && (!next || next.prefix !== old.prefix)) throw cloudError("Constraint", "InUseSubnetCannotBeDeleted", `Subnet ${old.name} is in use by ${used.map((n) => n.name).join(", ")} and cannot be ${next ? "changed" : "deleted"}. In order to delete the subnet, delete all the resources within the subnet.`, name);
        }
        if (existing.location !== loc) throw cloudError("InvalidArgument", "InvalidResourceLocation", `The resource '${name}' already exists in location '${existing.location}' in resource group '${rgName}'. A resource with the same name cannot be created in location '${loc}'.`, name);
      }
      const vnet: AzVnet = { id: resourceIdFor(draft.azure, rgName, "Microsoft.Network/virtualNetworks", name), type: "Microsoft.Network/virtualNetworks", name, resourceGroup: rgName, location: loc, tags: input.tags ?? existing?.tags ?? {}, created: existing?.created ?? iso(now), addressSpace: input.addressSpace.map((x) => x.trim()), subnets };
      putResource(draft, vnet);
      const text = (v: AzVnet | undefined) => (v ? `${v.addressSpace.join(", ")}; ${v.subnets.map((x) => `${x.name} ${x.prefix}`).join(", ")}` : "");
      return { result: vnet, message: existing ? `Virtual network ${name} updated.` : `Virtual network ${name} created (${vnet.addressSpace.join(", ")}) with ${subnets.length} subnet${subnets.length === 1 ? "" : "s"}.`, changes: existing ? [{ attribute: "AddressSpace; Subnets", before: text(existing), after: text(vnet) }] : [] };
    });
  }

  /** Add or change one subnet (Add-AzVirtualNetworkSubnetConfig + Set-AzVirtualNetwork, the portal's + Subnet). */
  setSubnet(vnetId: string, subnet: { name: string; prefix: string; nsgId?: string | null }, ctx: OpContext): AzVnet | WhatIf {
    const v = getResource(this.gate.world().azure, vnetId) as AzVnet | undefined;
    if (!v || v.type !== "Microsoft.Network/virtualNetworks") throw cloudError("NotFound", "ResourceNotFound", `The Resource 'Microsoft.Network/virtualNetworks/${vnetId.split("/").pop()}' was not found.`, vnetId);
    const others = v.subnets.filter((x) => x.name.toLowerCase() !== subnet.name.trim().toLowerCase());
    return this.createVnet({ name: v.name, resourceGroup: v.resourceGroup, location: v.location, addressSpace: v.addressSpace, tags: v.tags, subnets: [...others, { name: subnet.name, prefix: subnet.prefix, nsgId: subnet.nsgId === undefined ? (v.subnets.find((x) => x.name.toLowerCase() === subnet.name.trim().toLowerCase())?.nsgId ?? null) : subnet.nsgId }] }, { ...ctx, update: true });
  }

  removeSubnet(vnetId: string, name: string, ctx: OpContext): AzVnet | WhatIf {
    const v = getResource(this.gate.world().azure, vnetId) as AzVnet | undefined;
    if (!v || v.type !== "Microsoft.Network/virtualNetworks") throw cloudError("NotFound", "ResourceNotFound", `Virtual network '${vnetId}' was not found.`, vnetId);
    if (!v.subnets.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw cloudError("NotFound", "NotFound", `Subnet '${name}' was not found in virtual network '${v.name}'.`, v.name);
    return this.createVnet({ name: v.name, resourceGroup: v.resourceGroup, location: v.location, addressSpace: v.addressSpace, tags: v.tags, subnets: v.subnets.filter((x) => x.name.toLowerCase() !== name.toLowerCase()) }, { ...ctx, update: true });
  }

  createNsg(input: { name: string; resourceGroup: string; location: string; rules: NsgRule[]; tags?: Record<string, string> }, ctx: OpContext): AzNsg | WhatIf {
    const az = this.gate.world().azure;
    const name = input.name.trim();
    const id = resourceIdFor(az, findResourceGroup(az, input.resourceGroup)?.name ?? input.resourceGroup, "Microsoft.Network/networkSecurityGroups", name);
    const armOp = "Microsoft.Network/networkSecurityGroups/write";
    return this.gate.cloudMutate({ operation: "New-AzNetworkSecurityGroup", target: name, targetId: id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: id } }, rbac(armOp, id), (draft, now) => {
      const problem = azureNameProblem("Microsoft.Network/networkSecurityGroups", name);
      if (problem) throw cloudError("InvalidArgument", "InvalidResourceName", problem, name);
      const { rgName, loc } = this.preflight(draft, { ...input, name }, "Microsoft.Network/networkSecurityGroups", id);
      if (this.exists(draft, id)) throw cloudError("AlreadyExists", "ResourceExists", `Network security group '${name}' already exists in ${rgName}.`, name, "Change its rules with Set-AzNetworkSecurityGroup or the portal.");
      for (const r of input.rules) {
        const ruleProblem = nsgRuleProblem(r, input.rules.filter((o) => o !== r));
        if (ruleProblem) throw cloudError("InvalidArgument", "SecurityRuleInvalid", ruleProblem, name);
      }
      const nsg: AzNsg = { id: resourceIdFor(draft.azure, rgName, "Microsoft.Network/networkSecurityGroups", name), type: "Microsoft.Network/networkSecurityGroups", name, resourceGroup: rgName, location: loc, tags: input.tags ?? {}, created: iso(now), rules: input.rules.map((r) => ({ ...r })) };
      putResource(draft, nsg);
      return { result: nsg, message: `Network security group ${name} created with ${nsg.rules.length} rule${nsg.rules.length === 1 ? "" : "s"}.` };
    });
  }

  createPublicIp(input: { name: string; resourceGroup: string; location: string; sku?: "Standard" | "Basic"; tags?: Record<string, string> }, ctx: OpContext): AzPublicIp | WhatIf {
    const az = this.gate.world().azure;
    const name = input.name.trim();
    const id = resourceIdFor(az, findResourceGroup(az, input.resourceGroup)?.name ?? input.resourceGroup, "Microsoft.Network/publicIPAddresses", name);
    const armOp = "Microsoft.Network/publicIPAddresses/write";
    return this.gate.cloudMutate({ operation: "New-AzPublicIpAddress", target: name, targetId: id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: id } }, rbac(armOp, id), (draft, now) => {
      const problem = azureNameProblem("Microsoft.Network/publicIPAddresses", name);
      if (problem) throw cloudError("InvalidArgument", "InvalidResourceName", problem, name);
      const { rgName, loc } = this.preflight(draft, { ...input, name }, "Microsoft.Network/publicIPAddresses", id);
      if (this.exists(draft, id)) throw cloudError("AlreadyExists", "ResourceExists", `Public IP address '${name}' already exists in ${rgName}.`, name);
      if ((input.sku ?? "Standard") === "Basic") throw cloudError("InvalidArgument", "BasicSkuPublicIpRetired", "Basic SKU public IP addresses were retired on 30 September 2025. Use the Standard SKU.", name);
      const pip: AzPublicIp = { id: resourceIdFor(draft.azure, rgName, "Microsoft.Network/publicIPAddresses", name), type: "Microsoft.Network/publicIPAddresses", name, resourceGroup: rgName, location: loc, tags: input.tags ?? {}, created: iso(now), ip: nextPublicIp(draft.azure), sku: "Standard", nicId: null };
      putResource(draft, pip);
      return { result: pip, message: `Public IP address ${name} created: ${pip.ip} (Standard, static).` };
    });
  }

  createNic(input: { name: string; resourceGroup: string; location: string; subnetId: string; publicIpId?: string | null; nsgId?: string | null; privateIp?: string | null; tags?: Record<string, string> }, ctx: OpContext): AzNic | WhatIf {
    const az = this.gate.world().azure;
    const name = input.name.trim();
    const id = resourceIdFor(az, findResourceGroup(az, input.resourceGroup)?.name ?? input.resourceGroup, "Microsoft.Network/networkInterfaces", name);
    const armOp = "Microsoft.Network/networkInterfaces/write";
    return this.gate.cloudMutate({ operation: "New-AzNetworkInterface", target: name, targetId: id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: id } }, rbac(armOp, id), (draft, now) => {
      const problem = azureNameProblem("Microsoft.Network/networkInterfaces", name);
      if (problem) throw cloudError("InvalidArgument", "InvalidResourceName", problem, name);
      const { rgName, loc } = this.preflight(draft, { ...input, name }, "Microsoft.Network/networkInterfaces", id);
      if (this.exists(draft, id)) throw cloudError("AlreadyExists", "ResourceExists", `Network interface '${name}' already exists in ${rgName}.`, name);
      const m = /^(.*\/virtualNetworks\/[^/]+)\/subnets\/([^/]+)$/i.exec(input.subnetId.trim());
      const vnet = m ? (getResource(draft.azure, m[1]) as AzVnet | undefined) : undefined;
      const subnet = vnet?.subnets.find((x) => x.name.toLowerCase() === m?.[2].toLowerCase());
      if (!vnet || !subnet) throw cloudError("NotFound", "InvalidResourceReference", `Resource ${input.subnetId} referenced by resource ${id} was not found. Please make sure that the referenced resource exists, and that both resources are in the same region.`, name);
      if (vnet.location !== loc) throw cloudError("InvalidArgument", "InvalidResourceReference", `Subnet ${subnet.name} is in ${vnet.location}, but network interface '${name}' is in ${loc}. A NIC must be in the same region as its virtual network.`, name);
      if (!rbacOk(draft, this.gate.actorUpn(), "Microsoft.Network/virtualNetworks/subnets/join/action", vnet.id)) throw cloudError("AccessDenied", "LinkedAuthorizationFailed", `The client has permission to perform action 'Microsoft.Network/networkInterfaces/write' on scope '${id}', however it does not have permission to perform action 'Microsoft.Network/virtualNetworks/subnets/join/action' on the linked scope(s) '${vnet.id}/subnets/${subnet.name}'.`, name, "Joining a subnet needs Network Contributor (or Contributor) on the virtual network too.");
      let pip: AzPublicIp | undefined;
      if (input.publicIpId) {
        pip = getResource(draft.azure, input.publicIpId) as AzPublicIp | undefined;
        if (!pip || pip.type !== "Microsoft.Network/publicIPAddresses") throw cloudError("NotFound", "InvalidResourceReference", `Public IP address ${input.publicIpId} was not found.`, name);
        if (pip.nicId) throw cloudError("Constraint", "PublicIPAddressInUse", `Public IP address ${pip.name} is already in use by ${getResource(draft.azure, pip.nicId)?.name ?? pip.nicId}.`, name);
        if (pip.location !== loc) throw cloudError("InvalidArgument", "InvalidResourceReference", `Public IP address ${pip.name} is in ${pip.location}; the NIC is in ${loc}.`, name);
      }
      if (input.nsgId && getResource(draft.azure, input.nsgId)?.type !== "Microsoft.Network/networkSecurityGroups") throw cloudError("NotFound", "InvalidResourceReference", `Network security group ${input.nsgId} was not found.`, name);
      let ip = input.privateIp?.trim() || null;
      if (ip) {
        if (!cidrContains(subnet.prefix, ip)) throw cloudError("InvalidArgument", "PrivateIPAddressNotInSubnet", `IP address ${ip} does not belong to subnet ${subnet.name} (${subnet.prefix}).`, name);
        if (nicsInSubnet(draft.azure, vnet.id).some((n) => n.privateIp === ip)) throw cloudError("Constraint", "PrivateIPAddressInUse", `IP address ${ip} is already used by another network interface in ${vnet.name}.`, name);
      } else {
        ip = freeIpInSubnet(draft.azure, subnet.prefix);
        if (!ip) throw cloudError("Constraint", "SubnetIsFull", `Subnet ${subnet.name} with address prefix ${subnet.prefix} does not have enough capacity for 1 IP addresses.`, name);
      }
      const nic: AzNic = { id: resourceIdFor(draft.azure, rgName, "Microsoft.Network/networkInterfaces", name), type: "Microsoft.Network/networkInterfaces", name, resourceGroup: rgName, location: loc, tags: input.tags ?? {}, created: iso(now), vmId: null, subnetId: `${vnet.id}/subnets/${subnet.name}`, privateIp: ip, publicIpId: pip?.id ?? null, nsgId: input.nsgId ? (getResource(draft.azure, input.nsgId)?.id ?? null) : null };
      putResource(draft, nic);
      if (pip) putResource(draft, { ...pip, nicId: nic.id });
      return { result: nic, message: `Network interface ${name} created in ${vnet.name}/${subnet.name} with ${ip}${pip ? ` and public IP ${pip.ip}` : ""}.` };
    });
  }

  /** A VM on an existing NIC (the ARM/Bicep/Terraform model). The admin password is validated and discarded. */
  createVm(input: { name: string; resourceGroup: string; location: string; size: string; image: string; adminUsername: string; adminPassword: string; nicId: string; tags?: Record<string, string> }, ctx: OpContext): AzVm | WhatIf {
    const az = this.gate.world().azure;
    const name = input.name.trim();
    const rg0 = findResourceGroup(az, input.resourceGroup)?.name ?? input.resourceGroup;
    const id = resourceIdFor(az, rg0, "Microsoft.Compute/virtualMachines", name);
    const armOp = "Microsoft.Compute/virtualMachines/write";
    return this.gate.cloudMutate({ operation: "New-AzVM", target: name, targetId: id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: id } }, rbac(armOp, id), (draft, now) => {
      const image = vmImage(input.image);
      if (!image) throw cloudError("InvalidArgument", "InvalidParameter", `The image '${input.image}' isn't available in the lab. Use ${VM_IMAGES.map((i) => i.alias).join(", ")}.`, name);
      const problem = azureNameProblem("Microsoft.Compute/virtualMachines", name, image.osType);
      if (problem) throw cloudError("InvalidArgument", "InvalidParameter", problem, name);
      const { rgName, loc } = this.preflight(draft, { ...input, name }, "Microsoft.Compute/virtualMachines", id);
      if (this.exists(draft, id)) throw cloudError("AlreadyExists", "ResourceExists", `Virtual machine '${name}' already exists in ${rgName}.`, name);
      if (!VM_SIZES.includes(input.size)) throw cloudError("InvalidArgument", "InvalidParameter", `The VM size '${input.size}' isn't available in ${LOCATION_NAMES[loc]}. Sizes in the lab: ${VM_SIZES.join(", ")}.`, name);
      const userProblem = adminUsernameProblem(input.adminUsername);
      if (userProblem) throw cloudError("InvalidArgument", "InvalidParameter", userProblem, name);
      const pwdProblem = vmPasswordProblem(input.adminPassword, input.adminUsername, image.osType);
      if (pwdProblem) throw cloudError("InvalidArgument", "InvalidParameter", pwdProblem, name);
      const nic = getResource(draft.azure, input.nicId) as AzNic | undefined;
      if (!nic || nic.type !== "Microsoft.Network/networkInterfaces") throw cloudError("NotFound", "InvalidResourceReference", `Network interface ${input.nicId} referenced by virtual machine ${name} was not found.`, name);
      if (nic.vmId) throw cloudError("Constraint", "NicInUse", `Network Interface ${nic.name} is used by existing resource ${getResource(draft.azure, nic.vmId)?.name ?? nic.vmId}. In order to delete the network interface, it must be dissociated from the resource.`, name);
      if (nic.location !== loc) throw cloudError("InvalidArgument", "InvalidResourceReference", `Network interface ${nic.name} is in ${nic.location}; the VM is in ${loc}. They must be in the same region.`, name);
      const used = regionalVcpuUsage(draft.azure, loc);
      const need = VM_VCPUS[input.size] ?? 2;
      if (used + need > REGIONAL_VCPU_QUOTA) throw cloudError("Constraint", "OperationNotAllowed", `Operation could not be completed as it results in exceeding approved Total Regional Cores quota. Additional details - Deployment Model: Resource Manager, Location: ${loc}, Current Limit: ${REGIONAL_VCPU_QUOTA}, Current Usage: ${used}, Additional Required: ${need}, (Minimum) New Limit Required: ${used + need}.`, name, "Deallocate or delete a VM in this region, pick a smaller size, or request a quota increase. Get-AzVMUsage -Location shows usage.");
      const diskName = `${name}_OsDisk_1`;
      const diskId = resourceIdFor(draft.azure, rgName, "Microsoft.Compute/disks", diskName);
      const vm: AzVm = { id: resourceIdFor(draft.azure, rgName, "Microsoft.Compute/virtualMachines", name), type: "Microsoft.Compute/virtualMachines", name, resourceGroup: rgName, location: loc, tags: input.tags ?? {}, created: iso(now), size: input.size, osType: image.osType, image: image.urn, power: "running", nicId: nic.id, ports: [...image.ports], adminUsername: input.adminUsername, osDiskId: diskId };
      putResource(draft, vm);
      putResource(draft, { ...nic, vmId: vm.id });
      putResource(draft, { id: diskId, type: "Microsoft.Compute/disks", name: diskName, resourceGroup: rgName, location: loc, tags: {}, created: iso(now), props: { SizeGb: String(image.diskGb), Sku: "Premium_LRS", OsType: image.osType, DiskState: "Attached", ManagedBy: vm.id } });
      return { result: vm, message: `Virtual machine ${name} (${input.size}, ${image.alias}) created and running on ${nic.privateIp}. vCPU quota in ${LOCATION_NAMES[loc]}: ${used + need} of ${REGIONAL_VCPU_QUOTA}.` };
    });
  }

  /**
   * New-AzVM's simple parameter set and the portal's Create a VM: creates the
   * VNet, subnet, NSG (with the open ports) and public IP if they don't exist,
   * then the NIC and VM. Each step is its own audited ARM request, as in Azure.
   */
  quickCreateVm(input: { name: string; resourceGroup: string; location: string; size: string; image: string; adminUsername: string; adminPassword: string; vnetName?: string; subnetName?: string; nsgName?: string; publicIpName?: string | null; openPorts?: number[] }, ctx: OpContext): { vm: AzVm | WhatIf; created: string[] } {
    const created: string[] = [];
    const image = vmImage(input.image);
    if (!image) throw cloudError("InvalidArgument", "InvalidParameter", `The image '${input.image}' isn't available in the lab. Use ${VM_IMAGES.map((i) => i.alias).join(", ")}.`, input.name);
    const pwdProblem = vmPasswordProblem(input.adminPassword, input.adminUsername, image.osType);
    if (pwdProblem) throw cloudError("InvalidArgument", "InvalidParameter", pwdProblem, input.name);
    const userProblem = adminUsernameProblem(input.adminUsername);
    if (userProblem) throw cloudError("InvalidArgument", "InvalidParameter", userProblem, input.name);
    const az = () => this.gate.world().azure;
    const rg = findResourceGroup(az(), input.resourceGroup);
    if (!rg) throw cloudError("NotFound", "ResourceGroupNotFound", `Resource group '${input.resourceGroup}' could not be found.`, input.name);
    if (ctx.whatIf) return { vm: { whatIf: true, operation: "New-AzVM", target: input.name }, created };
    const vnetName = input.vnetName?.trim() || input.name;
    const subnetName = input.subnetName?.trim() || input.name;
    let vnet = findResource(az(), vnetName, "Microsoft.Network/virtualNetworks", rg.name) as AzVnet | undefined;
    if (!vnet) {
      vnet = this.createVnet({ name: vnetName, resourceGroup: rg.name, location: input.location, addressSpace: ["192.168.0.0/16"], subnets: [{ name: subnetName, prefix: "192.168.1.0/24" }] }, ctx) as AzVnet;
      created.push(`Virtual network ${vnet.name} (192.168.0.0/16) with subnet ${subnetName} (192.168.1.0/24)`);
    } else if (!vnet.subnets.some((x) => x.name.toLowerCase() === subnetName.toLowerCase())) {
      const taken = vnet.subnets.map((x) => x.prefix);
      const space = vnet.addressSpace[0];
      const base = ipToInt(space.split("/")[0]) ?? 0;
      let prefix: string | null = null;
      for (let i = 0; i < 256 && !prefix; i++) {
        const candidate = `${ipFromInt(base + i * 256)}/24`;
        if (cidrWithin(candidate, space) && !taken.some((t) => cidrOverlaps(t, candidate))) prefix = candidate;
      }
      if (!prefix) throw cloudError("Constraint", "NetcfgSubnetRangesOverlap", `There's no free /24 left in ${vnet.name} (${space}) for subnet ${subnetName}.`, input.name);
      vnet = this.setSubnet(vnet.id, { name: subnetName, prefix }, ctx) as AzVnet;
      created.push(`Subnet ${subnetName} (${prefix}) in ${vnet.name}`);
    }
    const subnet = vnet.subnets.find((x) => x.name.toLowerCase() === subnetName.toLowerCase()) as AzSubnet;
    const ports = input.openPorts ?? image.ports;
    const nsgName = input.nsgName?.trim() || input.name;
    let nsg = findResource(az(), nsgName, "Microsoft.Network/networkSecurityGroups", rg.name) as AzNsg | undefined;
    if (!nsg && !subnet.nsgId) {
      nsg = this.createNsg({ name: nsgName, resourceGroup: rg.name, location: input.location, rules: ports.map((port, i) => ({ name: `${input.name}${port}`, priority: 1000 + i, direction: "Inbound", access: "Allow", protocol: "Tcp", sourceAddressPrefix: "*", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: String(port) })) }, ctx) as AzNsg;
      created.push(`Network security group ${nsg.name} allowing ${ports.length ? ports.join(", ") : "nothing"} from any source`);
    }
    let pip: AzPublicIp | undefined;
    if (input.publicIpName !== null) {
      const pipName = input.publicIpName?.trim() || input.name;
      pip = findResource(az(), pipName, "Microsoft.Network/publicIPAddresses", rg.name) as AzPublicIp | undefined;
      if (!pip) {
        pip = this.createPublicIp({ name: pipName, resourceGroup: rg.name, location: input.location }, ctx) as AzPublicIp;
        created.push(`Public IP address ${pip.name} (${pip.ip})`);
      }
    }
    const nic = this.createNic({ name: input.name, resourceGroup: rg.name, location: input.location, subnetId: `${vnet.id}/subnets/${subnet.name}`, publicIpId: pip?.id ?? null, nsgId: nsg && !subnet.nsgId ? nsg.id : null }, ctx) as AzNic;
    created.push(`Network interface ${nic.name} (${nic.privateIp})`);
    const vm = this.createVm({ name: input.name, resourceGroup: rg.name, location: input.location, size: input.size, image: input.image, adminUsername: input.adminUsername, adminPassword: input.adminPassword, nicId: nic.id }, ctx);
    if (!("whatIf" in vm)) created.push(`Virtual machine ${vm.name} and its OS disk`);
    return { vm, created };
  }

  /** Record an ARM deployment (Bicep/ARM template or Terraform run) in its resource group's deployment history. */
  recordDeployment(dep: AzDeployment, ctx: OpContext): AzDeployment | WhatIf {
    const az = this.gate.world().azure;
    const scope = rgScope(az, findResourceGroup(az, dep.resourceGroup)?.name ?? dep.resourceGroup);
    const armOp = "Microsoft.Resources/deployments/write";
    return this.gate.cloudMutate({ operation: dep.source === "Terraform" ? "terraform apply" : "New-AzResourceGroupDeployment", target: dep.name, targetId: dep.id, source: ctx.source, arm: { operation: armOp, resourceId: dep.id } }, rbac(armOp, scope), (draft) => {
      draft.azure.deployments = [dep, ...(draft.azure.deployments ?? [])].slice(0, 25);
      const failed = dep.resources.filter((r) => r.status === "Failed").length;
      return { result: dep, message: `Deployment ${dep.name} to ${dep.resourceGroup}: ${dep.state}${failed ? ` (${failed} resource${failed === 1 ? "" : "s"} failed)` : ""}.`, data: { deployment: dep.name, state: dep.state } };
    });
  }

  /** A deployment what-if (deployments/whatIf/action): recorded in the activity log, changes nothing. */
  recordWhatIf(resourceGroup: string, name: string, ctx: OpContext): void | WhatIf {
    const az = this.gate.world().azure;
    const scope = rgScope(az, findResourceGroup(az, resourceGroup)?.name ?? resourceGroup);
    const id = `${scope}/providers/Microsoft.Resources/deployments/${name}`;
    const armOp = "Microsoft.Resources/deployments/whatIf/action";
    return this.gate.cloudMutate({ operation: "Get-AzResourceGroupDeploymentWhatIfResult", target: name, targetId: id, source: ctx.source, arm: { operation: armOp, resourceId: id } }, rbac(armOp, scope), () => ({ result: undefined, message: `What-if for deployment ${name} in ${resourceGroup}: nothing was changed.` }));
  }

  /** Can the acting persona start a deployment in this resource group? (ARM checks deployments/write first.) */
  canDeploy(resourceGroup: string): { allowed: boolean; message: string } {
    const w = this.gate.world();
    const rg = findResourceGroup(w.azure, resourceGroup);
    if (!rg) return { allowed: false, message: `Resource group '${resourceGroup}' could not be found. (ResourceGroupNotFound)` };
    const upn = this.gate.actorUpn();
    const actor = Object.values(w.entra.users).find((u) => !u.deletedAt && u.userPrincipalName.toLowerCase() === upn.toLowerCase());
    const scope = rgScope(w.azure, rg.name);
    if (!actor) return { allowed: false, message: "The persona has no cloud account." };
    if (azureAuthorize(w, actor.id, "Microsoft.Resources/deployments/write", scope).allowed) return { allowed: true, message: "" };
    return { allowed: false, message: `AuthorizationFailed: ${authorizationFailedMessage(actor.userPrincipalName, actor.id, "Microsoft.Resources/deployments/write", scope)}` };
  }

  /** Update-AzTag / a deployment changing only tags. */
  setResourceTags(id: string, tags: Record<string, string>, ctx: OpContext): AzResource | WhatIf {
    const r0 = getResource(this.gate.world().azure, id);
    const armOp = `${r0?.type ?? "Microsoft.Resources/resources"}/write`;
    return this.gate.cloudMutate({ operation: "Update-AzTag", target: r0?.name ?? id, targetId: r0?.id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: r0?.id ?? id } }, rbac(armOp, r0?.id ?? id), (draft) => {
      const r = getResource(draft.azure, id);
      if (!r) throw cloudError("NotFound", "ResourceNotFound", `Resource '${id}' was not found.`, id);
      assertNotLocked(draft, r.id, "write");
      const next = { ...r, tags: { ...tags } } as AzResource;
      putResource(draft, next);
      const fmt = (t: Record<string, string>) => Object.entries(t).map(([k, v]) => `${k}=${v}`).join("; ");
      return { result: next, message: `Tags on ${r.name} updated.`, changes: [{ attribute: "Tags", before: fmt(r.tags), after: fmt(tags) }] };
    });
  }

  /** Resize a VM (Update-AzVM with a new size), within the regional vCPU quota. */
  resizeVm(vmId: string, size: string, ctx: OpContext): AzVm | WhatIf {
    const vm0 = getResource(this.gate.world().azure, vmId);
    const armOp = "Microsoft.Compute/virtualMachines/write";
    return this.gate.cloudMutate({ operation: "Update-AzVM", target: vm0?.name ?? vmId, targetId: vm0?.id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: vm0?.id ?? vmId } }, rbac(armOp, vm0?.id ?? vmId), (draft) => {
      const vm = requireResource(draft, vmId, "Microsoft.Compute/virtualMachines");
      assertNotLocked(draft, vm.id, "write");
      if (!VM_SIZES.includes(size)) throw cloudError("InvalidArgument", "InvalidParameter", `The VM size '${size}' isn't available. Sizes in the lab: ${VM_SIZES.join(", ")}.`, vm.name);
      if (vm.power !== "deallocated") {
        const used = regionalVcpuUsage(draft.azure, vm.location) - (VM_VCPUS[vm.size] ?? 2);
        const need = VM_VCPUS[size] ?? 2;
        if (used + need > REGIONAL_VCPU_QUOTA) throw cloudError("Constraint", "OperationNotAllowed", `Operation could not be completed as it results in exceeding approved Total Regional Cores quota. Location: ${vm.location}, Current Limit: ${REGIONAL_VCPU_QUOTA}, Current Usage: ${used + (VM_VCPUS[vm.size] ?? 2)}, Additional Required: ${need - (VM_VCPUS[vm.size] ?? 2)}.`, vm.name);
      }
      const next: AzVm = { ...vm, size };
      putResource(draft, next);
      return { result: next, message: `${vm.name} resized from ${vm.size} to ${size}${vm.power === "running" ? " (the VM restarted)" : ""}.`, changes: [{ attribute: "VmSize", before: vm.size, after: size }] };
    });
  }

  /** Change a NIC's public IP or NSG (Set-AzNetworkInterface). */
  updateNic(nicId: string, changes: { publicIpId?: string | null; nsgId?: string | null }, ctx: OpContext): AzNic | WhatIf {
    const n0 = getResource(this.gate.world().azure, nicId);
    const armOp = "Microsoft.Network/networkInterfaces/write";
    return this.gate.cloudMutate({ operation: "Set-AzNetworkInterface", target: n0?.name ?? nicId, targetId: n0?.id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: n0?.id ?? nicId } }, rbac(armOp, n0?.id ?? nicId), (draft) => {
      const nic = requireResource(draft, nicId, "Microsoft.Network/networkInterfaces");
      assertNotLocked(draft, nic.id, "write");
      const next: AzNic = { ...nic };
      if (changes.publicIpId !== undefined && (changes.publicIpId ?? null) !== nic.publicIpId) {
        if (nic.publicIpId) {
          const old = getResource(draft.azure, nic.publicIpId) as AzPublicIp | undefined;
          if (old) putResource(draft, { ...old, nicId: null });
        }
        if (changes.publicIpId) {
          const pip = getResource(draft.azure, changes.publicIpId) as AzPublicIp | undefined;
          if (!pip || pip.type !== "Microsoft.Network/publicIPAddresses") throw cloudError("NotFound", "InvalidResourceReference", `Public IP address ${changes.publicIpId} was not found.`, nic.name);
          if (pip.nicId && pip.nicId.toLowerCase() !== nic.id.toLowerCase()) throw cloudError("Constraint", "PublicIPAddressInUse", `Public IP address ${pip.name} is already in use.`, nic.name);
          putResource(draft, { ...pip, nicId: nic.id });
          next.publicIpId = pip.id;
        } else next.publicIpId = null;
      }
      if (changes.nsgId !== undefined) {
        if (changes.nsgId && getResource(draft.azure, changes.nsgId)?.type !== "Microsoft.Network/networkSecurityGroups") throw cloudError("NotFound", "InvalidResourceReference", `Network security group ${changes.nsgId} was not found.`, nic.name);
        next.nsgId = changes.nsgId ? (getResource(draft.azure, changes.nsgId)?.id ?? null) : null;
      }
      putResource(draft, next);
      return { result: next, message: `Network interface ${nic.name} updated.`, changes: [{ attribute: "PublicIp; Nsg", before: `${nic.publicIpId ?? "none"}; ${nic.nsgId ?? "none"}`, after: `${next.publicIpId ?? "none"}; ${next.nsgId ?? "none"}` }] };
    });
  }

  /** Remove-AzResource and the portal's Delete: ARM refuses while something depends on the resource. */
  deleteResource(id: string, ctx: OpContext): AzResource | WhatIf {
    const r0 = getResource(this.gate.world().azure, id);
    if (r0?.type === "Microsoft.Storage/storageAccounts") return this.deleteStorageAccount(r0.id, ctx);
    const type = r0?.type ?? "Microsoft.Resources/resources";
    const armOp = `${type}/delete`;
    const cmdlet: Record<string, string> = { "Microsoft.Compute/virtualMachines": "Remove-AzVM", "Microsoft.Network/virtualNetworks": "Remove-AzVirtualNetwork", "Microsoft.Network/networkInterfaces": "Remove-AzNetworkInterface", "Microsoft.Network/publicIPAddresses": "Remove-AzPublicIpAddress", "Microsoft.Network/networkSecurityGroups": "Remove-AzNetworkSecurityGroup", "Microsoft.Compute/disks": "Remove-AzDisk" };
    return this.gate.cloudMutate({ operation: cmdlet[type] ?? "Remove-AzResource", target: r0?.name ?? id, targetId: r0?.id, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: r0?.id ?? id } }, rbac(armOp, r0?.id ?? id), (draft) => {
      const r = getResource(draft.azure, id);
      if (!r) throw cloudError("NotFound", "ResourceNotFound", `The Resource '${id.split("/").slice(-2).join("/")}' under resource group was not found.`, id);
      assertNotLocked(draft, r.id, "delete");
      const all = Object.values(draft.azure.resources);
      const resources = { ...draft.azure.resources };
      const extra: string[] = [];
      if (r.type === "Microsoft.Compute/virtualMachines") {
        const nic = getResource(draft.azure, r.nicId) as AzNic | undefined;
        if (nic) resources[nic.id.toLowerCase()] = { ...nic, vmId: null };
        const disk = getResource(draft.azure, r.osDiskId);
        if (disk && disk.type === "Microsoft.Compute/disks") resources[disk.id.toLowerCase()] = { ...disk, props: { ...disk.props, DiskState: "Unattached", ManagedBy: "" } };
        extra.push(`The NIC${nic ? ` (${nic.name})` : ""}${disk ? `, OS disk (${disk.name})` : ""} and any public IP stay, as in Azure: delete them separately.`);
      } else if (r.type === "Microsoft.Network/networkInterfaces") {
        if (r.vmId) throw cloudError("Constraint", "NicInUse", `Network Interface ${r.id} is used by existing resource ${r.vmId}. In order to delete the network interface, it must be dissociated from the resource.`, r.name, "Delete the VM first.");
        const pip = getResource(draft.azure, r.publicIpId) as AzPublicIp | undefined;
        if (pip) resources[pip.id.toLowerCase()] = { ...pip, nicId: null };
      } else if (r.type === "Microsoft.Network/publicIPAddresses") {
        if (r.nicId) throw cloudError("Constraint", "PublicIPAddressCannotBeDeleted", `Public IP address ${r.id} can not be deleted since it is still allocated to resource ${r.nicId}. In order to delete the public IP, disassociate/detach the Public IP address from the resource.`, r.name);
      } else if (r.type === "Microsoft.Network/networkSecurityGroups") {
        const users = [...all.filter((x): x is AzNic => x.type === "Microsoft.Network/networkInterfaces" && x.nsgId?.toLowerCase() === r.id.toLowerCase()).map((n) => n.name), ...all.flatMap((x) => (x.type === "Microsoft.Network/virtualNetworks" ? x.subnets.filter((sn) => sn.nsgId?.toLowerCase() === r.id.toLowerCase()).map((sn) => `${x.name}/${sn.name}`) : []))];
        if (users.length) throw cloudError("Constraint", "InUseNetworkSecurityGroupCannotBeDeleted", `Network security group ${r.id} cannot be deleted because it is in use by the following resources: ${users.join(", ")}. In order to delete the Network security group, remove the association with the resource(s).`, r.name);
      } else if (r.type === "Microsoft.Network/virtualNetworks") {
        const used = nicsInSubnet(draft.azure, r.id);
        if (used.length) throw cloudError("Constraint", "InUseSubnetCannotBeDeleted", `Subnet ${used[0].subnetId.split("/").pop()} is in use by ${used.map((n) => n.name).join(", ")} and cannot be deleted. In order to delete the subnet, delete all the resources within the subnet.`, r.name);
      } else if (r.type === "Microsoft.Compute/disks") {
        if (r.props.ManagedBy) throw cloudError("Constraint", "OperationNotAllowed", `Disk ${r.name} is attached to VM ${r.props.ManagedBy}.`, r.name, "Delete the VM first; the disk stays unattached afterwards.");
      }
      delete resources[r.id.toLowerCase()];
      draft.azure.resources = resources;
      draft.azure.roleAssignments = draft.azure.roleAssignments.filter((a) => !scopeContains(r.id, a.scope));
      return { result: r, message: `${TYPE_LABEL[r.type]} ${r.name} deleted.${extra.length ? ` ${extra.join(" ")}` : ""}` };
    });
  }

  // ---------------------------------------------------------- access control
  private validScope(world: World, scope: string): boolean {
    const az = world.azure;
    if (scope.toLowerCase() === subscriptionScope(az).toLowerCase()) return true;
    const rg = /^\/subscriptions\/[^/]+\/resourceGroups\/([^/]+)$/i.exec(scope);
    if (rg) return Boolean(findResourceGroup(az, rg[1]));
    return Boolean(getResource(az, scope));
  }

  createRoleAssignment(principalId: string, role: string, scope: string, ctx: OpContext): AzRoleAssignment | WhatIf {
    const w = this.gate.world();
    const pName = principalName(w.entra, principalId);
    const armOp = "Microsoft.Authorization/roleAssignments/write";
    return this.gate.cloudMutate(
      { operation: "New-AzRoleAssignment", target: `${pName}: ${role} at ${scopeLabel(w.azure, scope)}`, targetId: principalId, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: `${scope}/providers/Microsoft.Authorization/roleAssignments` } },
      rbac(armOp, scope),
      (draft, now) => {
        const user = draft.entra.users[principalId] as CloudUser | undefined;
        const group = draft.entra.groups[principalId] as CloudGroup | undefined;
        if ((!user || user.deletedAt) && !group) throw cloudError("NotFound", "PrincipalNotFound", `Principal ${principalId} does not exist in the directory ${draft.entra.tenantId}.`, pName);
        const def = roleDefinition(role);
        if (!def) throw cloudError("NotFound", "RoleDefinitionDoesNotExist", `The specified role definition with ID '${role}' does not exist.`, role, `Roles in this lab: ${ROLE_DEFINITIONS.map((r) => r.name).join(", ")}.`);
        if (!this.validScope(draft, scope)) throw cloudError("InvalidArgument", "InvalidScope", `The scope '${scope}' is not valid.`, scope);
        if (draft.azure.roleAssignments.some((a) => a.principalId === principalId && a.role === def.name && a.scope.toLowerCase() === scope.toLowerCase())) throw cloudError("AlreadyExists", "RoleAssignmentExists", "The role assignment already exists.", pName);
        const a: AzRoleAssignment = { id: `${scope}/providers/Microsoft.Authorization/roleAssignments/${newGuid()}`, principalId, role: def.name, scope, created: iso(now) };
        draft.azure.roleAssignments = [...draft.azure.roleAssignments, a];
        return { result: a, message: `${def.name} assigned to ${pName} at ${scopeLabel(draft.azure, scope)}.`, data: { principalId, role: def.name, scope } };
      },
    );
  }

  removeRoleAssignment(assignmentId: string, ctx: OpContext): AzRoleAssignment | WhatIf {
    const w = this.gate.world();
    const a0 = w.azure.roleAssignments.find((a) => a.id === assignmentId);
    const scope = a0?.scope ?? subscriptionScope(w.azure);
    const armOp = "Microsoft.Authorization/roleAssignments/delete";
    return this.gate.cloudMutate(
      { operation: "Remove-AzRoleAssignment", target: a0 ? `${a0.role} at ${scopeLabel(w.azure, a0.scope)}` : assignmentId, targetId: a0?.principalId, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: assignmentId } },
      rbac(armOp, scope),
      (draft) => {
        const a = draft.azure.roleAssignments.find((x) => x.id === assignmentId);
        if (!a) throw cloudError("NotFound", "RoleAssignmentNotFound", "The role assignment doesn't exist.", assignmentId);
        draft.azure.roleAssignments = draft.azure.roleAssignments.filter((x) => x !== a);
        return { result: a, message: `${a.role} at ${scopeLabel(draft.azure, a.scope)} removed.`, data: { principalId: a.principalId, role: a.role, scope: a.scope } };
      },
    );
  }

  createLock(input: { name: string; level: AzLock["level"]; scope: string; notes?: string }, ctx: OpContext): AzLock | WhatIf {
    const w = this.gate.world();
    const armOp = "Microsoft.Authorization/locks/write";
    const id = `${input.scope}/providers/Microsoft.Authorization/locks/${input.name.trim()}`;
    return this.gate.cloudMutate({ operation: "New-AzResourceLock", target: `${input.name} on ${scopeLabel(w.azure, input.scope)}`, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: id } }, rbac(armOp, input.scope), (draft, now) => {
      const name = input.name.trim();
      if (!/^[^<>%&:\\?/]{1,90}$/.test(name)) throw cloudError("InvalidArgument", "LockNameInvalid", "Lock names are 1 to 90 characters and can't contain < > % & : \\ ? /.", name);
      if (!this.validScope(draft, input.scope)) throw cloudError("InvalidArgument", "InvalidScope", `The scope '${input.scope}' is not valid.`, input.scope);
      if (input.level !== "CanNotDelete" && input.level !== "ReadOnly") throw cloudError("InvalidArgument", "InvalidLockLevel", "Use CanNotDelete or ReadOnly.", name);
      const existing = draft.azure.locks.find((l) => l.scope.toLowerCase() === input.scope.toLowerCase() && l.name.toLowerCase() === name.toLowerCase());
      const lock: AzLock = { id: existing?.id ?? id, name, level: input.level, scope: input.scope, notes: input.notes?.trim() ?? "", created: existing?.created ?? iso(now) };
      draft.azure.locks = existing ? draft.azure.locks.map((l) => (l === existing ? lock : l)) : [...draft.azure.locks, lock];
      return { result: lock, message: `${existing ? "Updated" : "Created"} ${lock.level} lock '${name}' on ${scopeLabel(draft.azure, input.scope)}.`, data: { lockId: lock.id, level: lock.level, scope: lock.scope } };
    });
  }

  removeLock(lockId: string, ctx: OpContext): AzLock | WhatIf {
    const w = this.gate.world();
    const l0 = w.azure.locks.find((l) => l.id.toLowerCase() === lockId.toLowerCase());
    const armOp = "Microsoft.Authorization/locks/delete";
    return this.gate.cloudMutate(
      { operation: "Remove-AzResourceLock", target: l0 ? `${l0.name} on ${scopeLabel(w.azure, l0.scope)}` : lockId, source: ctx.source, whatIf: ctx.whatIf, arm: { operation: armOp, resourceId: lockId } },
      rbac(armOp, l0?.scope ?? subscriptionScope(w.azure)),
      (draft) => {
        const lock = draft.azure.locks.find((l) => l.id.toLowerCase() === lockId.toLowerCase());
        if (!lock) throw cloudError("NotFound", "LockNotFound", "The lock doesn't exist.", lockId);
        draft.azure.locks = draft.azure.locks.filter((l) => l !== lock);
        return { result: lock, message: `Removed ${lock.level} lock '${lock.name}' from ${scopeLabel(draft.azure, lock.scope)}.`, data: { lockId: lock.id, level: lock.level, scope: lock.scope } };
      },
    );
  }

  // ------------------------------------------------------------- testing
  /** Lab connectivity test into Azure (recorded, so tickets can see the evidence). */
  testConnection(source: ConnectionSource, vmId: string, port: number, ctx: OpContext): AzFlowResult {
    const world = this.gate.world();
    const vm = getResource(world.azure, vmId);
    if (!vm || vm.type !== "Microsoft.Compute/virtualMachines") throw new LabError("NotFound", `Virtual machine '${vmId}' wasn't found.`, vmId);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new LabError("InvalidArgument", "Use a port from 1 to 65535.");
    let from: AzFlowSource;
    if (source.kind === "vm") {
      const src = getResource(world.azure, source.vmId);
      if (!src || src.type !== "Microsoft.Compute/virtualMachines") throw new LabError("NotFound", `Virtual machine '${source.vmId}' wasn't found.`, source.vmId);
      from = { kind: "vm", vm: src };
    } else if (source.kind === "office") {
      const ip = OFFICE_EGRESS[source.site] ?? OFFICE_EGRESS.London;
      from = { kind: "office", ip, label: `${source.site} office (${ip})` };
    } else {
      from = { kind: "internet", ip: INTERNET_CLIENT_IP, label: `Internet client (${INTERNET_CLIENT_IP})` };
    }
    const result = azureFlow(world, from, vm, port);
    const label = from.kind === "vm" ? from.vm.name : from.label;
    this.gate.cloudRecord(
      { operation: "Test-LabAzureConnection", target: `${label} -> ${vm.name}:${port}`, targetId: vm.id, source: ctx.source },
      "Success",
      `TCP ${port} ${result.allowed ? "connected" : `failed (${result.detail})`}`,
      { targetId: vm.id, port, allowed: result.allowed, from: from.kind, sourceIp: result.sourceIp, stage: result.stage, rule: result.ruleName ?? null },
    );
    return result;
  }

  /** Network Watcher IP flow verify (needs Network Watcher rights, not just Reader). */
  ipFlowVerify(vmId: string, protocol: "Tcp" | "Udp", localPort: number, remoteIp: string, ctx: OpContext): IpFlowResult & { localIp: string } {
    const world = this.gate.world();
    const vm = getResource(world.azure, vmId);
    if (!vm || vm.type !== "Microsoft.Compute/virtualMachines") throw new LabError("NotFound", `Virtual machine '${vmId}' wasn't found.`, vmId);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(remoteIp.trim())) throw new LabError("InvalidArgument", `'${remoteIp}' isn't an IPv4 address.`);
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) throw new LabError("InvalidArgument", "Use a port from 1 to 65535.");
    const watcher = Object.values(world.azure.resources).find((r) => r.type === "Microsoft.Network/networkWatchers" && r.location === vm.location);
    const armOp = "Microsoft.Network/networkWatchers/ipFlowVerify/action";
    const scope = watcher?.id ?? resourceIdFor(world.azure, "NetworkWatcherRG", "Microsoft.Network/networkWatchers", `NetworkWatcher_${vm.location}`);
    return this.gate.cloudMutate(
      { operation: "Test-AzNetworkWatcherIPFlow", target: `${vm.name} ${protocol} ${localPort} <- ${remoteIp}`, targetId: vm.id, source: ctx.source, arm: { operation: armOp, resourceId: scope } },
      (w, actor) => {
        const first = rbac(armOp, scope)(w, actor);
        if (!first.allowed) return first;
        return rbac("Microsoft.Compute/virtualMachines/read", vm.id)(w, actor);
      },
      (draft) => {
        if (!watcher) throw cloudError("NotFound", "NetworkWatcherNotFound", `No Network Watcher is enabled in ${vm.location}.`, vm.name);
        const r = ipFlowVerify(draft.azure, vm, protocol, localPort, remoteIp.trim());
        const net = Object.values(draft.azure.resources).find((x) => x.type === "Microsoft.Network/networkInterfaces" && x.vmId === vm.id);
        const localIp = net && net.type === "Microsoft.Network/networkInterfaces" ? net.privateIp : "";
        return {
          result: { ...r, localIp },
          message: `IP flow verify: ${protocol} ${remoteIp}:* -> ${vm.name}:${localPort} is ${r.access === "Allow" ? "allowed" : "denied"}${r.ruleName ? ` by ${r.nsgName}/${r.ruleName}` : ""}.`,
          data: { targetId: vm.id, port: localPort, remoteIp: remoteIp.trim(), access: r.access, rule: r.ruleName },
        };
      },
    ) as IpFlowResult & { localIp: string };
  }

  // ------------------------------------------------------------- lab control
  injectAzureFault(kind: "deallocateWeb"): string {
    return this.gate.labAction("Invoke-LabFault", "vm-careers-web-01", (draft) => {
      const vm = Object.values(draft.azure.resources).find((r): r is AzVm => r.type === "Microsoft.Compute/virtualMachines" && r.name === "vm-careers-web-01");
      if (!vm) throw new LabError("NotFound", "vm-careers-web-01 no longer exists.");
      if (kind === "deallocateWeb" && vm.power === "deallocated") throw new LabError("Constraint", "vm-careers-web-01 is already deallocated.");
      putResource(draft, { ...vm, power: "deallocated" });
      draft.azure.activitySeq += 1;
      draft.azure.activity = [...draft.azure.activity, { seq: draft.azure.activitySeq, at: iso(this.gate.now()), caller: "Azure Automation (auto-shutdown)", operation: "Microsoft.Compute/virtualMachines/deallocate/action", status: "Succeeded", resourceId: vm.id, resourceGroup: vm.resourceGroup }];
      return "An auto-shutdown schedule deallocated vm-careers-web-01.";
    });
  }
}

function short(subnetId: string): string {
  const m = /virtualNetworks\/([^/]+)\/subnets\/([^/]+)$/i.exec(subnetId);
  return m ? `${m[1]}/${m[2]}` : subnetId;
}
