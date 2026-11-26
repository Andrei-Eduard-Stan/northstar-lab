// Az cmdlets that build and remove Azure infrastructure (Phase 6): virtual
// networks and subnets, network security groups, public IPs, network
// interfaces, virtual machines (New-AzVM's simple parameter set), disks,
// quota usage and Remove-AzResource. They call the same audited AzureOps the
// portal uses, so RBAC, locks, Azure Policy and quotas apply.

import { getResource, LOCATION_NAMES, REGIONAL_VCPU_QUOTA, regionalVcpuUsage, VM_IMAGES } from "../../lab/azure";
import { generateTemporaryPassword } from "../../lab/entra-ops";
import type { AzGeneric, AzNic, AzPublicIp, AzResource, AzureState, AzVnet, NsgRule } from "../../lab/types";
import type { CmdContext, CommandDef, Params } from "../runtime";
import { isNull, PSObject, SecureStringValue, toStr } from "../values";
import { az, COMPUTE, done, NETWORK, nsgObject, requireResource, requireRg, RESOURCES, RULE_PARAMS, ruleFromObject, ruleFromParams, ruleObject, T, tagsFrom, tagsTable, vmObject } from "./azure";
import { azSession, cloudCall, PS } from "./cloud-common";
import { asArray, command, p } from "./helpers";

function subnetObject(vnetId: string | null, s: { name: string; prefix: string; nsgId: string | null }): PSObject {
  return PSObject.from(
    {
      Name: s.name,
      AddressPrefix: [s.prefix],
      NetworkSecurityGroup: s.nsgId ? PSObject.from({ Id: s.nsgId }, [T("Network.Models.PSNetworkSecurityGroup")], { toStringValue: s.nsgId.split("/").pop() ?? s.nsgId }) : null,
      Id: vnetId ? `${vnetId}/subnets/${s.name}` : null,
      ProvisioningState: vnetId ? "Succeeded" : null,
    },
    [T("Network.Models.PSSubnet")],
    { view: "list", display: ["Name", "AddressPrefix", "NetworkSecurityGroup", "Id"], toStringValue: `${s.name} (${s.prefix})` },
  );
}

export function vnetObject(v: AzVnet): PSObject {
  return PSObject.from(
    {
      Name: v.name,
      ResourceGroupName: v.resourceGroup,
      Location: v.location,
      Id: v.id,
      AddressSpace: PSObject.from({ AddressPrefixes: [...v.addressSpace] }, [T("Network.Models.PSAddressSpace")], { toStringValue: v.addressSpace.join(", ") }),
      Subnets: v.subnets.map((s) => subnetObject(v.id, s)),
      Tag: tagsTable(v.tags),
      ProvisioningState: "Succeeded",
    },
    [T("Network.Models.PSVirtualNetwork")],
    { view: "list", display: ["Name", "ResourceGroupName", "Location", "Id", "AddressSpace", "Subnets"] },
  );
}

function pipObject(ip: AzPublicIp): PSObject {
  return PSObject.from(
    { Name: ip.name, ResourceGroupName: ip.resourceGroup, Location: ip.location, IpAddress: ip.ip, PublicIpAllocationMethod: "Static", Sku: PSObject.from({ Name: ip.sku, Tier: "Regional" }, [T("Network.Models.PSPublicIpAddressSku")], { toStringValue: ip.sku }), Id: ip.id, ProvisioningState: "Succeeded" },
    [T("Network.Models.PSPublicIpAddress")],
    { view: "table", display: ["Name", "ResourceGroupName", "Location", "IpAddress", "PublicIpAllocationMethod"] },
  );
}

function nicObject(state: AzureState, nic: AzNic): PSObject {
  return PSObject.from(
    {
      Name: nic.name,
      ResourceGroupName: nic.resourceGroup,
      Location: nic.location,
      Id: nic.id,
      VirtualMachine: nic.vmId ? PSObject.from({ Id: nic.vmId }, [T("Network.Models.PSResourceId")], { toStringValue: nic.vmId.split("/").pop() ?? nic.vmId }) : null,
      IpConfigurations: [PSObject.from({ Name: "ipconfig1", PrivateIpAddress: nic.privateIp, Subnet: PSObject.from({ Id: nic.subnetId }, [T("Network.Models.PSSubnet")], { toStringValue: nic.subnetId.split("/").pop() ?? "" }), PublicIpAddress: nic.publicIpId ? PSObject.from({ Id: nic.publicIpId }, [T("Network.Models.PSPublicIpAddress")], { toStringValue: (getResource(state, nic.publicIpId) as AzPublicIp | undefined)?.ip ?? "" }) : null }, [T("Network.Models.PSNetworkInterfaceIPConfiguration")], { toStringValue: nic.privateIp })],
      NetworkSecurityGroup: nic.nsgId ? PSObject.from({ Id: nic.nsgId }, [T("Network.Models.PSNetworkSecurityGroup")], { toStringValue: nic.nsgId.split("/").pop() ?? nic.nsgId }) : null,
      ProvisioningState: "Succeeded",
    },
    [T("Network.Models.PSNetworkInterface")],
    { view: "list", display: ["Name", "ResourceGroupName", "Location", "VirtualMachine", "IpConfigurations", "NetworkSecurityGroup", "Id"] },
  );
}

function diskObject(d: AzGeneric): PSObject {
  return PSObject.from(
    { Name: d.name, ResourceGroupName: d.resourceGroup, Location: d.location, DiskSizeGB: Number(d.props.SizeGb), Sku: d.props.Sku, OsType: d.props.OsType, DiskState: d.props.DiskState, ManagedBy: d.props.ManagedBy || null, Id: d.id },
    [T("Compute.Automation.Models.PSDisk")],
    { view: "table", display: ["ResourceGroupName", "Name", "DiskSizeGB", "DiskState", "ManagedBy"] },
  );
}

function subnetsFrom(ctx: CmdContext, value: unknown): { name: string; prefix: string; nsgId: string | null }[] {
  return asArray(value).map((v) => {
    if (!(v instanceof PSObject)) return ctx.terminate(ctx.error("Cannot bind parameter 'Subnet': pass objects from New-AzVirtualNetworkSubnetConfig.", { category: "InvalidArgument", errorId: "ParameterBindingFailed" }));
    const prefix = asArray(v.get("AddressPrefix")).map(toStr)[0] ?? "";
    const nsg = v.get("NetworkSecurityGroup");
    return { name: toStr(v.get("Name")), prefix, nsgId: nsg instanceof PSObject && !isNull(nsg.get("Id")) ? toStr(nsg.get("Id")) : null };
  });
}

function nsgIdFrom(ctx: CmdContext, params: Params): string | null {
  if (params.NetworkSecurityGroupId !== undefined) return toStr(params.NetworkSecurityGroupId);
  const nsg = Array.isArray(params.NetworkSecurityGroup) ? params.NetworkSecurityGroup[0] : params.NetworkSecurityGroup;
  if (nsg instanceof PSObject) return toStr(nsg.get("Id"));
  if (nsg !== undefined && !isNull(nsg)) ctx.terminate(ctx.error("Cannot bind parameter 'NetworkSecurityGroup': pass the object from Get-AzNetworkSecurityGroup or New-AzNetworkSecurityGroup.", { category: "InvalidArgument", errorId: "ParameterBindingFailed" }));
  return null;
}

const newSubnetConfig = command({
  name: "New-AzVirtualNetworkSubnetConfig",
  module: NETWORK,
  kind: "Simulated",
  synopsis: "Creates a subnet configuration (in memory) for New-AzVirtualNetwork.",
  examples: [{ code: "$web = New-AzVirtualNetworkSubnetConfig -Name snet-web -AddressPrefix 10.60.1.0/24", remarks: "A subnet to pass to New-AzVirtualNetwork -Subnet." }],
  params: [p.str("Name", { mandatory: true }), p.strs("AddressPrefix", { mandatory: true }), p.obj("NetworkSecurityGroup"), p.str("NetworkSecurityGroupId")],
  end(ctx, params) {
    ctx.emit(subnetObject(null, { name: toStr(params.Name), prefix: toStr(asArray(params.AddressPrefix)[0]), nsgId: nsgIdFrom(ctx, params) }));
  },
});

const addSubnetConfig = command({
  name: "Add-AzVirtualNetworkSubnetConfig",
  module: NETWORK,
  kind: "Simulated",
  synopsis: "Adds a subnet to a virtual network object in memory; Set-AzVirtualNetwork saves it.",
  examples: [{ code: "Get-AzVirtualNetwork -Name vnet-lab -ResourceGroupName rg-sandbox-uks | Add-AzVirtualNetworkSubnetConfig -Name snet-db -AddressPrefix 10.60.2.0/24 | Set-AzVirtualNetwork", remarks: "Adds a subnet." }],
  params: [p.obj("VirtualNetwork", { mandatory: true, pipeline: true }), p.str("Name", { mandatory: true }), p.strs("AddressPrefix", { mandatory: true }), p.obj("NetworkSecurityGroup"), p.str("NetworkSecurityGroupId")],
  process(ctx, params, input) {
    const vnet = input.hasInput ? input.value : params.VirtualNetwork;
    if (!(vnet instanceof PSObject) || !vnet.typeNames.includes(T("Network.Models.PSVirtualNetwork"))) return ctx.terminate(ctx.error("Pass the object from Get-AzVirtualNetwork.", { category: "InvalidArgument", errorId: "ParameterBindingFailed" }));
    const subnets = asArray(vnet.get("Subnets"));
    if (subnets.some((s) => s instanceof PSObject && toStr(s.get("Name")).toLowerCase() === toStr(params.Name).toLowerCase())) return ctx.terminate(ctx.error(`Subnet with the specified name ${toStr(params.Name)} already exists`, { category: "InvalidArgument", errorId: "SubnetExists" }));
    vnet.set("Subnets", [...subnets, subnetObject(null, { name: toStr(params.Name), prefix: toStr(asArray(params.AddressPrefix)[0]), nsgId: nsgIdFrom(ctx, params) })]);
    ctx.emit(vnet);
  },
});

const removeSubnetConfig = command({
  name: "Remove-AzVirtualNetworkSubnetConfig",
  module: NETWORK,
  kind: "Simulated",
  synopsis: "Removes a subnet from a virtual network object in memory; Set-AzVirtualNetwork saves it.",
  params: [p.obj("VirtualNetwork", { mandatory: true, pipeline: true }), p.str("Name", { mandatory: true })],
  process(ctx, params, input) {
    const vnet = input.hasInput ? input.value : params.VirtualNetwork;
    if (!(vnet instanceof PSObject)) return ctx.terminate(ctx.error("Pass the object from Get-AzVirtualNetwork.", { category: "InvalidArgument", errorId: "ParameterBindingFailed" }));
    vnet.set("Subnets", asArray(vnet.get("Subnets")).filter((s) => !(s instanceof PSObject && toStr(s.get("Name")).toLowerCase() === toStr(params.Name).toLowerCase())));
    ctx.emit(vnet);
  },
});

const setVnet = command({
  name: "Set-AzVirtualNetwork",
  module: NETWORK,
  kind: "Simulated",
  synopsis: "Saves a changed virtual network object (address space and subnets).",
  params: [p.obj("VirtualNetwork", { mandatory: true, pipeline: true })],
  supportsShouldProcess: true,
  process(ctx, params, input) {
    azSession(ctx);
    const v = input.hasInput ? input.value : params.VirtualNetwork;
    if (!(v instanceof PSObject) || !v.typeNames.includes(T("Network.Models.PSVirtualNetwork"))) return ctx.terminate(ctx.error("Pass the object from Get-AzVirtualNetwork.", { category: "InvalidArgument", errorId: "ParameterBindingFailed" }));
    const space = v.get("AddressSpace");
    const prefixes = space instanceof PSObject ? asArray(space.get("AddressPrefixes")).map(toStr) : [];
    if (!ctx.shouldProcess(toStr(v.get("Name")), "Set-AzVirtualNetwork")) return;
    const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.createVnet({ name: toStr(v.get("Name")), resourceGroup: toStr(v.get("ResourceGroupName")), location: toStr(v.get("Location")), addressSpace: prefixes, subnets: subnetsFrom(ctx, v.get("Subnets")) }, { ...PS, update: true })));
    if (r) ctx.emit(vnetObject(r));
  },
});

const newVnet = command({
  name: "New-AzVirtualNetwork",
  module: NETWORK,
  kind: "Simulated",
  synopsis: "Creates a virtual network with an address space and subnets.",
  notes: "Subnets must sit inside the address space and can't overlap; host bits must be zero (10.60.0.0/16, not 10.60.0.5/16). The Allowed locations policy limits regions to UK South and UK West.",
  examples: [
    {
      code: "$web = New-AzVirtualNetworkSubnetConfig -Name snet-web -AddressPrefix 10.60.1.0/24\nNew-AzVirtualNetwork -Name vnet-lab-uks -ResourceGroupName rg-sandbox-uks -Location uksouth -AddressPrefix 10.60.0.0/16 -Subnet $web",
      remarks: "A /16 with one /24 subnet.",
    },
  ],
  params: [p.str("Name", { mandatory: true }), p.str("ResourceGroupName", { mandatory: true }), p.str("Location", { mandatory: true }), p.strs("AddressPrefix", { mandatory: true }), p.objs("Subnet"), p.hash("Tag"), p.sw("Force")],
  supportsShouldProcess: true,
  end(ctx, params) {
    azSession(ctx);
    const rg = requireRg(ctx, params.ResourceGroupName);
    if (!ctx.shouldProcess(toStr(params.Name), "New-AzVirtualNetwork")) return;
    const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.createVnet({ name: toStr(params.Name), resourceGroup: rg.name, location: toStr(params.Location), addressSpace: asArray(params.AddressPrefix).map(toStr), subnets: subnetsFrom(ctx, params.Subnet ?? []), tags: tagsFrom(params.Tag) }, PS)));
    if (r) ctx.emit(vnetObject(r));
  },
});

const newRuleConfig = command({
  name: "New-AzNetworkSecurityRuleConfig",
  module: NETWORK,
  kind: "Simulated",
  synopsis: "Creates a security rule configuration (in memory) for New-AzNetworkSecurityGroup.",
  examples: [{ code: "$https = New-AzNetworkSecurityRuleConfig -Name Allow-HTTPS -Priority 100 -Direction Inbound -Access Allow -Protocol Tcp -SourceAddressPrefix Internet -SourcePortRange * -DestinationAddressPrefix * -DestinationPortRange 443", remarks: "A rule to pass to -SecurityRules." }],
  params: RULE_PARAMS,
  end(ctx, params) {
    ctx.emit(ruleObject(ruleFromParams(params)));
  },
});

const newNsg = command({
  name: "New-AzNetworkSecurityGroup",
  module: NETWORK,
  kind: "Simulated",
  synopsis: "Creates a network security group with optional rules.",
  params: [p.str("Name", { mandatory: true }), p.str("ResourceGroupName", { mandatory: true }), p.str("Location", { mandatory: true }), p.objs("SecurityRules"), p.hash("Tag"), p.sw("Force")],
  supportsShouldProcess: true,
  end(ctx, params) {
    azSession(ctx);
    const rg = requireRg(ctx, params.ResourceGroupName);
    const rules: NsgRule[] = asArray(params.SecurityRules ?? []).map((o) => (o instanceof PSObject ? ruleFromObject(o) : ctx.terminate(ctx.error("Pass rules from New-AzNetworkSecurityRuleConfig.", { category: "InvalidArgument", errorId: "ParameterBindingFailed" }))));
    if (!ctx.shouldProcess(toStr(params.Name), "New-AzNetworkSecurityGroup")) return;
    const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.createNsg({ name: toStr(params.Name), resourceGroup: rg.name, location: toStr(params.Location), rules, tags: tagsFrom(params.Tag) }, PS)));
    if (r) ctx.emit(nsgObject(az(ctx), r));
  },
});

const newPip = command({
  name: "New-AzPublicIpAddress",
  module: NETWORK,
  kind: "Simulated",
  synopsis: "Creates a Standard public IP address (static).",
  notes: "Basic SKU public IPs were retired in September 2025, so -Sku Basic fails. A Standard public IP denies inbound traffic until an NSG allows it.",
  params: [p.str("Name", { mandatory: true }), p.str("ResourceGroupName", { mandatory: true }), p.str("Location", { mandatory: true }), p.str("Sku", { validateSet: ["Standard", "Basic"] }), p.str("AllocationMethod", { validateSet: ["Static", "Dynamic"] }), p.hash("Tag")],
  supportsShouldProcess: true,
  end(ctx, params) {
    azSession(ctx);
    const rg = requireRg(ctx, params.ResourceGroupName);
    if (params.AllocationMethod !== undefined && toStr(params.AllocationMethod).toLowerCase() === "dynamic" && toStr(params.Sku ?? "Standard").toLowerCase() === "standard") {
      return ctx.terminate(ctx.error("Standard sku publicIp /subscriptions/.../publicIPAddresses/" + toStr(params.Name) + " must have AllocationMethod set to Static.", { category: "InvalidArgument", errorId: "StandardSkuPublicIPAddressesMustBeStatic" }));
    }
    if (!ctx.shouldProcess(toStr(params.Name), "New-AzPublicIpAddress")) return;
    const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.createPublicIp({ name: toStr(params.Name), resourceGroup: rg.name, location: toStr(params.Location), sku: toStr(params.Sku ?? "Standard") === "Basic" ? "Basic" : "Standard", tags: tagsFrom(params.Tag) }, PS)));
    if (r) ctx.emit(pipObject(r));
  },
});

const newNic = command({
  name: "New-AzNetworkInterface",
  module: NETWORK,
  kind: "Simulated",
  synopsis: "Creates a network interface in a subnet, optionally with a public IP and its own NSG.",
  examples: [{ code: "$vnet = Get-AzVirtualNetwork -Name vnet-lab-uks -ResourceGroupName rg-sandbox-uks\nNew-AzNetworkInterface -Name nic-app-01 -ResourceGroupName rg-sandbox-uks -Location uksouth -SubnetId $vnet.Subnets[0].Id", remarks: "The NIC gets the subnet's next free address (Azure keeps .0 to .3)." }],
  params: [p.str("Name", { mandatory: true }), p.str("ResourceGroupName", { mandatory: true }), p.str("Location", { mandatory: true }), p.str("SubnetId", { mandatory: true }), p.str("PublicIpAddressId"), p.str("NetworkSecurityGroupId"), p.str("PrivateIpAddress"), p.hash("Tag")],
  supportsShouldProcess: true,
  end(ctx, params) {
    azSession(ctx);
    const rg = requireRg(ctx, params.ResourceGroupName);
    if (!ctx.shouldProcess(toStr(params.Name), "New-AzNetworkInterface")) return;
    const r = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.createNic({ name: toStr(params.Name), resourceGroup: rg.name, location: toStr(params.Location), subnetId: toStr(params.SubnetId), publicIpId: params.PublicIpAddressId === undefined ? null : toStr(params.PublicIpAddressId), nsgId: params.NetworkSecurityGroupId === undefined ? null : toStr(params.NetworkSecurityGroupId), privateIp: params.PrivateIpAddress === undefined ? null : toStr(params.PrivateIpAddress), tags: tagsFrom(params.Tag) }, PS)));
    if (r) ctx.emit(nicObject(az(ctx), r));
  },
});

const newVm = command({
  name: "New-AzVM",
  module: COMPUTE,
  kind: "Simulated",
  synopsis: "Creates a virtual machine with the simple parameter set, creating missing networking (VNet, subnet, NSG, public IP) as Azure does.",
  notes: `Images: ${VM_IMAGES.map((i) => i.alias).join(", ")}. The credential's password must meet Azure's rules; it is checked and discarded. Each region has a ${REGIONAL_VCPU_QUOTA}-vCPU quota (Get-AzVMUsage). The -VM (New-AzVMConfig) parameter set isn't simulated: use this set, or a Bicep or Terraform deployment.`,
  examples: [
    {
      code: "$cred = New-Object System.Management.Automation.PSCredential ('labadmin', (Read-LabSecret))\nNew-AzVM -ResourceGroupName rg-sandbox-uks -Name vm-app-01 -Location uksouth -Image Win2022Datacenter -Size Standard_B2s -Credential $cred -VirtualNetworkName vnet-lab-uks -SubnetName snet-web -OpenPorts 3389",
      remarks: "Read-LabSecret generates a policy-compliant password in memory, so none appears in your script or history.",
    },
  ],
  params: [p.str("Name", { mandatory: true }), p.str("ResourceGroupName", { mandatory: true }), p.str("Location"), p.str("Image"), p.str("Size"), p.obj("Credential", { mandatory: true }), p.str("VirtualNetworkName"), p.str("SubnetName"), p.str("SecurityGroupName"), p.str("PublicIpAddressName"), p.objs("OpenPorts"), p.obj("VM")],
  supportsShouldProcess: true,
  end(ctx, params) {
    azSession(ctx);
    if (params.VM !== undefined) return ctx.terminate(ctx.error("The -VM (New-AzVMConfig) parameter set isn't simulated. Use New-AzVM's simple parameter set (-Name -Image -Size -Credential ...) or deploy a Bicep or Terraform file.", { category: "NotImplemented", errorId: "ParameterSetNotSimulated" }));
    const rg = requireRg(ctx, params.ResourceGroupName);
    const cred = params.Credential;
    if (!(cred instanceof PSObject) || !cred.typeNames.includes("System.Management.Automation.PSCredential")) return ctx.terminate(ctx.error("Cannot bind parameter 'Credential': pass a PSCredential (New-Object System.Management.Automation.PSCredential ('user', $secureString)).", { category: "InvalidArgument", errorId: "ParameterBindingFailed" }));
    const secret = cred.get("Password");
    if (!(secret instanceof SecureStringValue)) return ctx.terminate(ctx.error("The credential's password must be a SecureString.", { category: "InvalidArgument", errorId: "ParameterBindingFailed" }));
    if (!ctx.shouldProcess(toStr(params.Name), "New-AzVM")) return;
    const ports = params.OpenPorts === undefined ? undefined : asArray(params.OpenPorts).map((x) => Number(x));
    const result = cloudCall(ctx, "az", () =>
      ctx.rt.engine.azure.quickCreateVm(
        {
          name: toStr(params.Name),
          resourceGroup: rg.name,
          location: toStr(params.Location ?? rg.location),
          size: toStr(params.Size ?? "Standard_D2s_v5"),
          image: toStr(params.Image ?? "Win2022Datacenter"),
          adminUsername: toStr(cred.get("UserName")),
          adminPassword: secret.reveal(),
          vnetName: params.VirtualNetworkName === undefined ? undefined : toStr(params.VirtualNetworkName),
          subnetName: params.SubnetName === undefined ? undefined : toStr(params.SubnetName),
          nsgName: params.SecurityGroupName === undefined ? undefined : toStr(params.SecurityGroupName),
          publicIpName: params.PublicIpAddressName === undefined ? undefined : toStr(params.PublicIpAddressName),
          openPorts: ports,
        },
        PS,
      ),
    );
    if (!result) return;
    for (const c of result.created) ctx.writeVerbose(`Created ${c}`);
    const vm = done(result.vm);
    if (vm) ctx.emit(vmObject(az(ctx), vm, false));
  },
});

function remover(name: string, module: string, type: AzResource["type"], noun: string): CommandDef {
  return command({
    name,
    module,
    kind: "Simulated",
    synopsis: `Deletes a ${noun}. Azure refuses while something still uses it.`,
    params: [p.str("Name", { mandatory: true, position: 0 }), p.str("ResourceGroupName", { mandatory: true }), p.sw("Force")],
    supportsShouldProcess: true,
    end(ctx, params) {
      azSession(ctx);
      const r = requireResource(ctx, type, params.Name, params.ResourceGroupName);
      if (!ctx.shouldProcess(r.name, name)) return;
      const removed = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.deleteResource(r.id, PS)));
      if (removed && type === "Microsoft.Compute/virtualMachines") {
        ctx.emit(PSObject.from({ OperationId: crypto.randomUUID(), Status: "Succeeded", StartTime: new Date(ctx.rt.engine.now()), EndTime: new Date(ctx.rt.engine.now()), Error: null }, [T("Compute.Models.PSComputeLongRunningOperation")], { view: "table" }));
        ctx.writeWarning(`The NIC, OS disk and public IP of ${r.name} were not deleted. Remove them with Remove-AzNetworkInterface, Remove-AzDisk and Remove-AzPublicIpAddress.`);
      }
    },
  });
}

const getDisk = command({
  name: "Get-AzDisk",
  module: COMPUTE,
  kind: "Simulated",
  synopsis: "Gets managed disks, attached or not.",
  params: [p.str("ResourceGroupName", { position: 0 }), p.str("DiskName", { position: 1 })],
  end(ctx, params) {
    azSession(ctx);
    const rg = params.ResourceGroupName === undefined ? undefined : requireRg(ctx, params.ResourceGroupName).name.toLowerCase();
    const disks = Object.values(az(ctx).resources).filter((r): r is AzGeneric => r.type === "Microsoft.Compute/disks" && (!rg || r.resourceGroup.toLowerCase() === rg));
    for (const d of disks) {
      if (params.DiskName !== undefined && d.name.toLowerCase() !== toStr(params.DiskName).toLowerCase()) continue;
      ctx.emit(diskObject(d));
    }
  },
});

const getUsage = command({
  name: "Get-AzVMUsage",
  module: COMPUTE,
  kind: "Simulated",
  synopsis: "Shows compute quota usage in a region (Total Regional vCPUs).",
  params: [p.str("Location", { mandatory: true, position: 0 })],
  end(ctx, params) {
    azSession(ctx);
    const loc = toStr(params.Location).toLowerCase().replace(/\s+/g, "");
    if (!LOCATION_NAMES[loc]) return ctx.terminate(ctx.error(`'${toStr(params.Location)}' isn't a region. Use ${Object.keys(LOCATION_NAMES).join(", ")}.`, { category: "InvalidArgument", errorId: "InvalidLocation" }));
    const used = regionalVcpuUsage(az(ctx), loc);
    const vms = Object.values(az(ctx).resources).filter((r) => r.type === "Microsoft.Compute/virtualMachines" && r.location === loc).length;
    const row = (name: string, current: number, limit: number) => PSObject.from({ Name: PSObject.from({ Value: name.replace(/\s/g, ""), LocalizedValue: name }, [T("Compute.Models.PSUsageName")], { toStringValue: name }), CurrentValue: current, Limit: limit, Unit: "Count" }, [T("Compute.Models.PSUsage")], { view: "table", display: ["Name", "CurrentValue", "Limit", "Unit"] });
    ctx.emit(row("Total Regional vCPUs", used, REGIONAL_VCPU_QUOTA));
    ctx.emit(row("Virtual Machines", vms, 25000));
  },
});

const removeResource = command({
  name: "Remove-AzResource",
  module: RESOURCES,
  kind: "Simulated",
  synopsis: "Deletes a resource by ID. Dependencies and locks are enforced as in Azure.",
  params: [p.str("ResourceId", { mandatory: true, position: 0 }), p.sw("Force")],
  supportsShouldProcess: true,
  end(ctx, params) {
    azSession(ctx);
    const r = getResource(az(ctx), toStr(params.ResourceId));
    if (!r) return ctx.terminate(ctx.error(`Resource '${toStr(params.ResourceId)}' not found.`, { category: "ObjectNotFound", errorId: "ResourceNotFound" }));
    if (!ctx.shouldProcess(r.name, "Remove-AzResource")) return;
    const removed = done(cloudCall(ctx, "az", () => ctx.rt.engine.azure.deleteResource(r.id, PS)));
    if (removed) ctx.emit(true);
  },
});

const readSecret = command({
  name: "Read-LabSecret",
  module: "Northstar.Lab",
  kind: "Simulated",
  synopsis: "Generates a random password that meets the lab's and Azure's complexity rules, as a SecureString you never see.",
  notes: "Use it wherever a cmdlet needs a new password or a credential, so no password appears in scripts, history or the audit log.",
  examples: [{ code: "$cred = New-Object System.Management.Automation.PSCredential ('labadmin', (Read-LabSecret))", remarks: "A credential for New-AzVM." }],
  params: [],
  end(ctx) {
    ctx.emit(new SecureStringValue(generateTemporaryPassword()));
  },
});

export const AZURE_BUILD_COMMANDS: CommandDef[] = [
  newSubnetConfig,
  addSubnetConfig,
  removeSubnetConfig,
  setVnet,
  newVnet,
  newRuleConfig,
  newNsg,
  newPip,
  newNic,
  newVm,
  remover("Remove-AzVM", COMPUTE, "Microsoft.Compute/virtualMachines", "virtual machine (its NIC, disk and public IP stay)"),
  remover("Remove-AzVirtualNetwork", NETWORK, "Microsoft.Network/virtualNetworks", "virtual network"),
  remover("Remove-AzNetworkSecurityGroup", NETWORK, "Microsoft.Network/networkSecurityGroups", "network security group"),
  remover("Remove-AzPublicIpAddress", NETWORK, "Microsoft.Network/publicIPAddresses", "public IP address"),
  remover("Remove-AzNetworkInterface", NETWORK, "Microsoft.Network/networkInterfaces", "network interface"),
  remover("Remove-AzDisk", COMPUTE, "Microsoft.Compute/disks", "managed disk"),
  getDisk,
  getUsage,
  removeResource,
  readSecret,
];
