import { useId, useState, type FormEvent } from "react";
import { Trash2Icon } from "lucide-react";
import { AZ } from "@/components/azure/shared";
import { Section } from "@/components/identity/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useConfirm } from "@/hooks/use-confirm";
import { getResource, LOCATION_NAMES, REGIONAL_VCPU_QUOTA, regionalVcpuUsage, resourcesIn, VM_IMAGES, VM_SIZES, VM_VCPUS } from "@/lab/azure";
import { generateTemporaryPassword } from "@/lab/entra-ops";
import type { AzGeneric, AzNsg, AzResource, AzResourceGroup, AzVnet, World } from "@/lab/types";
import { formAction, labAction } from "@/lib/lab-actions";
import { engine } from "@/state/lab";

const NONE = "__none__";

function ErrorText({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-sm break-words text-red-800 dark:text-red-300">
      {error}
    </p>
  );
}

function LocationSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper">
        {Object.entries(LOCATION_NAMES).map(([key, label]) => (
          <SelectItem key={key} value={key}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The portal's "Create a virtual machine" (basics + networking), as New-AzVM's simple parameter set. */
export function CreateVmDialog({ open, onOpenChange, world, rg, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; world: World; rg: AzResourceGroup; onCreated: (id: string) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [location, setLocation] = useState(rg.location);
  const [image, setImage] = useState(VM_IMAGES[0].alias);
  const [size, setSize] = useState("Standard_B2s");
  const [username, setUsername] = useState("labadmin");
  const [password, setPassword] = useState("");
  const [vnet, setVnet] = useState(NONE);
  const [subnet, setSubnet] = useState("");
  const [publicIp, setPublicIp] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string[]>([]);
  const vnets = Object.values(world.azure.resources).filter((r): r is AzVnet => r.type === "Microsoft.Network/virtualNetworks" && r.location === location);
  const chosen = vnets.find((v) => v.id === vnet);
  const used = regionalVcpuUsage(world.azure, location);
  const osType = VM_IMAGES.find((i) => i.alias === image)?.osType ?? "Windows";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    let vmId = "";
    let steps: string[] = [];
    const problem = formAction(
      () =>
        engine.batch(() => {
          const r = engine.azure.quickCreateVm({ name: name.trim(), resourceGroup: rg.name, location, size, image, adminUsername: username.trim(), adminPassword: password, vnetName: chosen?.name, subnetName: chosen ? subnet || chosen.subnets[0]?.name : undefined, publicIpName: publicIp ? undefined : null }, AZ);
          steps = r.created;
          if ("id" in r.vm) vmId = r.vm.id;
        }),
      { message: `Virtual machine ${name.trim()} created.`, command: `New-AzVM -ResourceGroupName ${rg.name} -Name ${name.trim()} -Location ${location} -Image ${image} -Size ${size} -Credential $cred${chosen ? ` -VirtualNetworkName ${chosen.name}` : ""}` },
    );
    setError(problem);
    setCreated(steps);
    if (!problem) {
      setPassword("");
      onOpenChange(false);
      if (vmId) onCreated(vmId);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle>Create a virtual machine in {rg.name}</DialogTitle>
            <DialogDescription>
              Missing networking is created for you, as New-AzVM does: a virtual network, a network security group opening the image's management ports, and a Standard public IP. The password is checked against Azure's rules and never stored.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-n`}>Virtual machine name</Label>
              <Input id={`${id}-n`} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" spellCheck={false} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-loc`}>Region</Label>
              <LocationSelect id={`${id}-loc`} value={location} onChange={setLocation} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-img`}>Image</Label>
              <Select value={image} onValueChange={setImage}>
                <SelectTrigger id={`${id}-img`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {VM_IMAGES.map((i) => (
                    <SelectItem key={i.alias} value={i.alias}>
                      {i.alias} ({i.osType})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-size`}>Size</Label>
              <Select value={size} onValueChange={setSize}>
                <SelectTrigger id={`${id}-size`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {VM_SIZES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s} ({VM_VCPUS[s]} vCPU)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs">
                vCPU quota in {LOCATION_NAMES[location]}: {used} of {REGIONAL_VCPU_QUOTA} used.
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-u`}>Administrator user name</Label>
              <Input id={`${id}-u`} value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="off" spellCheck={false} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-p`}>Administrator password</Label>
              <div className="flex gap-2">
                <Input id={`${id}-p`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" className="min-w-0" />
                <Button type="button" variant="outline" onClick={() => setPassword(generateTemporaryPassword())}>
                  Generate
                </Button>
              </div>
              <p className="text-xs">{osType === "Windows" ? "12 to 123 characters" : "6 to 72 characters"}, with 3 of: upper case, lower case, digit, symbol.</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-vnet`}>Virtual network</Label>
              <Select value={vnet} onValueChange={(v) => { setVnet(v); setSubnet(""); }}>
                <SelectTrigger id={`${id}-vnet`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value={NONE}>Create new (192.168.0.0/16)</SelectItem>
                  {vnets.map((v) => (
                    <SelectItem key={v.id} value={v.id}>
                      {v.name} ({v.resourceGroup})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {chosen && (
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-sub`}>Subnet</Label>
                <Select value={subnet || chosen.subnets[0]?.name || ""} onValueChange={setSubnet}>
                  <SelectTrigger id={`${id}-sub`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {chosen.subnets.map((sn) => (
                      <SelectItem key={sn.name} value={sn.name}>
                        {sn.name} ({sn.prefix})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="flex items-center gap-2 sm:col-span-2">
              <Switch id={`${id}-pip`} checked={publicIp} onCheckedChange={setPublicIp} />
              <Label htmlFor={`${id}-pip`} className="font-normal">
                Public IP address (Standard): inbound traffic is still denied unless an NSG allows it
              </Label>
            </div>
          </div>
          <ErrorText error={error} />
          {error && created.length > 0 && (
            <div className="text-sm">
              <p className="font-medium">Created before the failure (they stay, as in Azure):</p>
              <ul className="list-disc pl-5">
                {created.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Review and create</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CreateVnetDialog({ open, onOpenChange, rg, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; rg: AzResourceGroup; onCreated: (id: string) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [location, setLocation] = useState(rg.location);
  const [space, setSpace] = useState("10.60.0.0/16");
  const [subnetName, setSubnetName] = useState("snet-app");
  const [subnetPrefix, setSubnetPrefix] = useState("10.60.1.0/24");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    let createdId = "";
    const problem = formAction(
      () => {
        const r = engine.azure.createVnet({ name: name.trim(), resourceGroup: rg.name, location, addressSpace: space.split(",").map((x) => x.trim()).filter(Boolean), subnets: subnetName.trim() ? [{ name: subnetName.trim(), prefix: subnetPrefix.trim() }] : [] }, AZ);
        if ("id" in r) createdId = r.id;
      },
      { message: `Virtual network ${name.trim()} created.`, command: `New-AzVirtualNetwork -Name ${name.trim()} -ResourceGroupName ${rg.name} -Location ${location} -AddressPrefix ${space.trim()} -Subnet (New-AzVirtualNetworkSubnetConfig -Name ${subnetName.trim()} -AddressPrefix ${subnetPrefix.trim()})` },
    );
    setError(problem);
    if (!problem) {
      onOpenChange(false);
      setName("");
      if (createdId) onCreated(createdId);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle>Create a virtual network in {rg.name}</DialogTitle>
            <DialogDescription>Subnets must sit inside the address space and can't overlap. Azure keeps the first four and the last address of every subnet.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-n`}>Name</Label>
              <Input id={`${id}-n`} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" spellCheck={false} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-loc`}>Region</Label>
              <LocationSelect id={`${id}-loc`} value={location} onChange={setLocation} />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor={`${id}-space`}>Address space (comma-separated CIDR prefixes)</Label>
              <Input id={`${id}-space`} value={space} onChange={(e) => setSpace(e.target.value)} required className="ns-mono" spellCheck={false} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-sn`}>First subnet name</Label>
              <Input id={`${id}-sn`} value={subnetName} onChange={(e) => setSubnetName(e.target.value)} spellCheck={false} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-sp`}>Subnet prefix</Label>
              <Input id={`${id}-sp`} value={subnetPrefix} onChange={(e) => setSubnetPrefix(e.target.value)} className="ns-mono" spellCheck={false} />
            </div>
          </div>
          <ErrorText error={error} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Create</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Subnets of a VNet with add, NSG association and remove. */
export function SubnetEditor({ world, v }: { world: World; v: AzVnet }) {
  const id = useId();
  const [name, setName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [error, setError] = useState<string | null>(null);
  const nsgs = resourcesIn(world.azure, v.resourceGroup).concat(Object.values(world.azure.resources)).filter((r, i, all): r is AzNsg => r.type === "Microsoft.Network/networkSecurityGroups" && r.location === v.location && all.indexOf(r) === i);
  const add = (event: FormEvent) => {
    event.preventDefault();
    const problem = formAction(() => engine.azure.setSubnet(v.id, { name: name.trim(), prefix: prefix.trim() }, AZ), { message: `Subnet ${name.trim()} added to ${v.name}.`, command: `Add-AzVirtualNetworkSubnetConfig -VirtualNetwork $vnet -Name ${name.trim()} -AddressPrefix ${prefix.trim()} | Set-AzVirtualNetwork` });
    setError(problem);
    if (!problem) {
      setName("");
      setPrefix("");
    }
  };
  return (
    <Section title="Change subnets">
      <ul className="divide-y rounded-md border text-sm">
        {v.subnets.map((sn) => (
          <li key={sn.name} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
            <span className="mr-auto font-medium">
              {sn.name} <span className="ns-mono text-xs">{sn.prefix}</span>
            </span>
            <Select value={sn.nsgId ?? NONE} onValueChange={(nsgId) => labAction(() => engine.azure.setSubnet(v.id, { name: sn.name, prefix: sn.prefix, nsgId: nsgId === NONE ? null : nsgId }, AZ), { message: `Subnet ${sn.name}: NSG ${nsgId === NONE ? "removed" : `set to ${getResource(world.azure, nsgId)?.name}`}.` })}>
              <SelectTrigger className="w-56 max-w-full" aria-label={`NSG for subnet ${sn.name}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value={NONE}>No NSG</SelectItem>
                {nsgs.map((n) => (
                  <SelectItem key={n.id} value={n.id}>
                    {n.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" variant="ghost" onClick={() => labAction(() => engine.azure.removeSubnet(v.id, sn.name, AZ), { message: `Subnet ${sn.name} removed from ${v.name}.`, command: `Remove-AzVirtualNetworkSubnetConfig -VirtualNetwork $vnet -Name ${sn.name} | Set-AzVirtualNetwork` })}>
              Remove<span className="sr-only"> subnet {sn.name}</span>
            </Button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-n`}>Subnet name</Label>
          <Input id={`${id}-n`} value={name} onChange={(e) => setName(e.target.value)} className="w-40" required spellCheck={false} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-p`}>Prefix</Label>
          <Input id={`${id}-p`} value={prefix} onChange={(e) => setPrefix(e.target.value)} className="ns-mono w-40" placeholder={v.addressSpace[0]} required spellCheck={false} />
        </div>
        <Button type="submit" size="sm" variant="outline">
          Add subnet
        </Button>
      </form>
      <ErrorText error={error} />
    </Section>
  );
}

export function DiskPanel({ world, disk }: { world: World; disk: AzGeneric }) {
  const vm = disk.props.ManagedBy ? getResource(world.azure, disk.props.ManagedBy) : undefined;
  return (
    <ul className="grid gap-1 text-sm">
      <li>Size: {disk.props.SizeGb} GiB, {disk.props.Sku}</li>
      <li>OS: {disk.props.OsType}</li>
      <li>State: {disk.props.DiskState}{vm ? ` (attached to ${vm.name})` : " (not attached: you're still billed for it)"}</li>
    </ul>
  );
}

const DELETABLE: AzResource["type"][] = ["Microsoft.Compute/virtualMachines", "Microsoft.Network/networkInterfaces", "Microsoft.Network/publicIPAddresses", "Microsoft.Network/networkSecurityGroups", "Microsoft.Network/virtualNetworks", "Microsoft.Compute/disks", "Microsoft.Storage/storageAccounts"];

export function DeleteResourceButton({ r, onDeleted }: { r: AzResource; onDeleted: () => void }) {
  const confirm = useConfirm();
  if (!DELETABLE.includes(r.type)) return null;
  const remove = async () => {
    const ok = await confirm({
      title: `Delete ${r.name}?`,
      description: r.type === "Microsoft.Compute/virtualMachines" ? "Its network interface, OS disk and public IP stay behind, as in Azure: delete them separately." : "Azure refuses while something still uses it, and resource locks block deletes.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (ok && labAction(() => engine.azure.deleteResource(r.id, AZ), { message: `${r.name} deleted.`, command: `Remove-AzResource -ResourceId '${r.id}' -Force` })) onDeleted();
  };
  return (
    <Button size="sm" variant="ghost" className="text-red-800 dark:text-red-300" onClick={() => void remove()}>
      <Trash2Icon aria-hidden="true" /> Delete {r.name}
    </Button>
  );
}
