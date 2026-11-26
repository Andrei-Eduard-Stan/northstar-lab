import { useId, useState, type FormEvent, type ReactNode } from "react";
import { PlusIcon } from "lucide-react";
import { CreateVmDialog, CreateVnetDialog, DeleteResourceButton, DiskPanel, SubnetEditor } from "@/components/azure/create-dialogs";
import { AZ, AzFacts, NsgRuleDialog, RuleTable } from "@/components/azure/shared";
import { Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useConfirm } from "@/hooks/use-confirm";
import { canRead, getResource, LOCATION_NAMES, policyCompliance, rgScope, scopeContains, storageSummary, TYPE_LABEL, vmHealth, vmNetwork } from "@/lab/azure";
import type { AzNic, AzNsg, AzPublicIp, AzResource, AzResourceGroup, AzStorage, AzVm, AzVnet, NsgRule, World } from "@/lab/types";
import { formAction, labAction } from "@/lib/lab-actions";
import { formatDateTime } from "@/lib/lab-format";
import { cn } from "@/lib/utils";
import { engine } from "@/state/lab";

const POWER_TONE = { running: "success", stopped: "warning", deallocated: "neutral" } as const;
const POWER_LABEL = { running: "Running", stopped: "Stopped (allocated)", deallocated: "Stopped (deallocated)" } as const;

function Tags({ tags }: { tags: Record<string, string> }) {
  const entries = Object.entries(tags);
  if (!entries.length) return <span className="text-muted-foreground">None</span>;
  return (
    <ul className="flex flex-wrap gap-1">
      {entries.map(([k, v]) => (
        <li key={k} className="rounded border px-1.5 py-0.5 text-xs">
          {k}: {v}
        </li>
      ))}
    </ul>
  );
}

export function ResourcesTab({ world, userId, selected, onSelect }: { world: World; userId: string; selected: string | null; onSelect: (id: string) => void }) {
  const id = useId();
  const az = world.azure;
  const [creatingRg, setCreatingRg] = useState(false);
  const groups = az.resourceGroups.filter((g) => canRead(world, userId, rgScope(az, g.name))).sort((a, b) => a.name.localeCompare(b.name));
  const resource = selected ? getResource(az, selected) : undefined;
  const rg = !resource && selected ? groups.find((g) => rgScope(az, g.name).toLowerCase() === selected.toLowerCase()) : undefined;
  const currentRg = resource ? undefined : (rg ?? groups[0]);

  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside aria-labelledby={`${id}-tree`} className="space-y-3 lg:w-80 lg:shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-tree`} className="mr-auto text-sm font-semibold">
            Resource groups
          </h2>
          <Button size="sm" variant="outline" onClick={() => setCreatingRg(true)}>
            <PlusIcon aria-hidden="true" />
            Resource group
          </Button>
        </div>
        <ul className="space-y-2">
          {groups.map((g) => {
            const scope = rgScope(az, g.name);
            const items = Object.values(az.resources)
              .filter((r) => r.resourceGroup === g.name && canRead(world, userId, r.id))
              .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
            const isRg = currentRg?.name === g.name;
            return (
              <li key={g.name}>
                <button
                  type="button"
                  aria-current={isRg ? "true" : undefined}
                  onClick={() => onSelect(scope)}
                  className={cn("flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring", isRg ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                >
                  <span className="min-w-0 flex-1 break-words">{g.name}</span>
                  {az.locks.some((l) => scopeContains(l.scope, scope)) && <span className="text-xs">Locked</span>}
                </button>
                <ul className="ml-3 border-l pl-2">
                  {items.map((r) => {
                    const sel = resource?.id === r.id;
                    return (
                      <li key={r.id}>
                        <button
                          type="button"
                          aria-current={sel ? "true" : undefined}
                          onClick={() => onSelect(r.id)}
                          className={cn("flex w-full flex-wrap items-baseline gap-x-2 rounded px-2 py-0.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", sel ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                        >
                          <span className="break-all">{r.name}</span>
                          <span className="text-xs">{TYPE_LABEL[r.type]}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      </aside>
      <div className="min-w-0 flex-1">
        {resource ? (
          <ResourceDetail key={resource.id} world={world} r={resource} onSelect={onSelect} />
        ) : currentRg ? (
          <ResourceGroupDetail key={currentRg.name} world={world} rg={currentRg} onSelect={onSelect} />
        ) : (
          <p className="text-sm">No resource groups are visible to you.</p>
        )}
      </div>
      <CreateRgDialog open={creatingRg} onOpenChange={setCreatingRg} onCreated={(name) => onSelect(rgScope(az, name))} />
    </div>
  );
}

function Header({ title, kind, extra }: { title: string; kind: string; extra?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="mr-auto text-lg font-semibold break-all">{title}</h2>
      <span className="text-sm">{kind}</span>
      {extra}
    </div>
  );
}

function ResourceGroupDetail({ world, rg, onSelect }: { world: World; rg: AzResourceGroup; onSelect: (id: string) => void }) {
  const az = world.azure;
  const scope = rgScope(az, rg.name);
  const confirm = useConfirm();
  const [storage, setStorage] = useState(false);
  const [vmOpen, setVmOpen] = useState(false);
  const [vnetOpen, setVnetOpen] = useState(false);
  const [tagKey, setTagKey] = useState("");
  const [tagValue, setTagValue] = useState("");
  const locks = az.locks.filter((l) => scopeContains(l.scope, scope) || scopeContains(scope, l.scope));
  const count = Object.values(az.resources).filter((r) => r.resourceGroup === rg.name).length;
  const compliance = policyCompliance(az).filter((r) => r.resourceId === scope);
  const setTags = (tags: Record<string, string>, message: string) => labAction(() => engine.azure.setResourceGroupTags(rg.name, tags, AZ), { message, command: `Set-AzResourceGroup -Name ${rg.name} -Tag @{ ${Object.entries(tags).map(([k, v]) => `${k} = '${v}'`).join("; ")} }` });
  const remove = async () => {
    const ok = await confirm({ title: `Delete ${rg.name} and its ${count} resources?`, description: "Everything in the resource group is deleted. Resource locks block this.", confirmLabel: "Delete resource group", destructive: true });
    if (ok && labAction(() => engine.azure.deleteResourceGroup(rg.name, AZ), { message: `Resource group ${rg.name} deleted.`, command: `Remove-AzResourceGroup -Name ${rg.name} -Force` })) onSelect("");
  };
  return (
    <article className="space-y-5">
      <Header title={rg.name} kind="Resource group" />
      <AzFacts
        rows={[
          ["Location", LOCATION_NAMES[rg.location] ?? rg.location],
          ["Resources", String(count)],
          ["Created", formatDateTime(rg.created)],
          ["Resource ID", <span className="ns-mono text-xs break-all">{scope}</span>],
          ["Tags", <Tags tags={rg.tags} />],
          ["Locks", locks.length ? locks.map((l) => `${l.name} (${l.level})`).join(", ") : "None"],
          ["Policy", compliance.length ? compliance.map((c) => `${c.compliant ? "Compliant" : "Non-compliant"}: ${c.reason}`).join(" ") : "No resource group policies"],
        ]}
      />
      <Section title="Tags">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!tagKey.trim()) return;
            if (setTags({ ...rg.tags, [tagKey.trim()]: tagValue.trim() }, `Tag ${tagKey.trim()} set on ${rg.name}.`)) {
              setTagKey("");
              setTagValue("");
            }
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="rg-tag-key">Name</Label>
            <Input id="rg-tag-key" value={tagKey} onChange={(e) => setTagKey(e.target.value)} className="w-40" autoComplete="off" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="rg-tag-value">Value</Label>
            <Input id="rg-tag-value" value={tagValue} onChange={(e) => setTagValue(e.target.value)} className="w-40" autoComplete="off" />
          </div>
          <Button type="submit" size="sm" variant="outline">
            Set tag
          </Button>
        </form>
        {Object.keys(rg.tags).length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {Object.keys(rg.tags).map((k) => (
              <li key={k}>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const next = { ...rg.tags };
                    delete next[k];
                    setTags(next, `Tag ${k} removed from ${rg.name}.`);
                  }}
                >
                  Remove tag {k}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setVmOpen(true)}>
          Create virtual machine
        </Button>
        <Button size="sm" variant="outline" onClick={() => setVnetOpen(true)}>
          Create virtual network
        </Button>
        <Button size="sm" variant="outline" onClick={() => setStorage(true)}>
          Create storage account here
        </Button>
        <Button size="sm" variant="ghost" className="text-red-800 dark:text-red-300" onClick={() => void remove()}>
          Delete resource group
        </Button>
      </div>
      <CreateStorageDialog open={storage} onOpenChange={setStorage} rg={rg} onCreated={onSelect} />
      <CreateVmDialog open={vmOpen} onOpenChange={setVmOpen} world={world} rg={rg} onCreated={onSelect} />
      <CreateVnetDialog open={vnetOpen} onOpenChange={setVnetOpen} rg={rg} onCreated={onSelect} />
    </article>
  );
}

function ResourceDetail({ world, r, onSelect }: { world: World; r: AzResource; onSelect: (id: string) => void }) {
  const az = world.azure;
  const compliance = policyCompliance(az).filter((c) => c.resourceId === r.id);
  return (
    <article className="space-y-5">
      <Header title={r.name} kind={TYPE_LABEL[r.type]} />
      <AzFacts
        rows={[
          ["Resource group", r.resourceGroup],
          ["Location", LOCATION_NAMES[r.location] ?? r.location],
          ["Created", formatDateTime(r.created)],
          ["Tags", <Tags tags={r.tags} />],
          ["Resource ID", <span className="ns-mono text-xs break-all">{r.id}</span>],
          ...(compliance.length ? ([["Policy", compliance.map((c) => `${c.assignment.displayName}: ${c.compliant ? "compliant" : "non-compliant"} (${c.reason})`).join(" ")]] as [string, ReactNode][]) : []),
        ]}
      />
      {r.type === "Microsoft.Compute/virtualMachines" && <VmPanel world={world} vm={r} onSelect={onSelect} />}
      {r.type === "Microsoft.Network/networkSecurityGroups" && <NsgPanel world={world} nsg={r} />}
      {r.type === "Microsoft.Storage/storageAccounts" && <StoragePanel world={world} s={r} onSelect={onSelect} />}
      {r.type === "Microsoft.Network/virtualNetworks" && <VnetPanel world={world} v={r} onSelect={onSelect} />}
      {r.type === "Microsoft.Network/publicIPAddresses" && <PipPanel world={world} ip={r} />}
      {r.type === "Microsoft.Network/networkInterfaces" && <NicPanel world={world} nic={r} />}
      {r.type === "Microsoft.Network/virtualNetworks" && <SubnetEditor world={world} v={r} />}
      {r.type === "Microsoft.Compute/disks" && <DiskPanel world={world} disk={r} />}
      <div className="flex flex-wrap gap-2">
        <DeleteResourceButton r={r} onDeleted={() => onSelect(rgScope(az, r.resourceGroup))} />
      </div>
    </article>
  );
}

function ResourceLink({ world, id, onSelect }: { world: World; id: string | null | undefined; onSelect: (id: string) => void }) {
  const r = getResource(world.azure, id);
  if (!r) return <span className="text-muted-foreground">None</span>;
  return (
    <button type="button" className="rounded text-left text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onSelect(r.id)}>
      {r.name}
    </button>
  );
}

function VmPanel({ world, vm, onSelect }: { world: World; vm: AzVm; onSelect: (id: string) => void }) {
  const net = vmNetwork(world.azure, vm);
  const health = vmHealth(vm);
  const power = (action: "start" | "stop" | "deallocate" | "restart") => {
    const verb = { start: "Started", stop: "Stopped", deallocate: "Stopped and deallocated", restart: "Restarted" }[action];
    const cmd = { start: "Start-AzVM", stop: "Stop-AzVM -StayProvisioned", deallocate: "Stop-AzVM", restart: "Restart-AzVM" }[action];
    labAction(() => engine.azure.setVmPower(vm.id, action, AZ), { message: `${verb} ${vm.name}.`, command: `${cmd} -ResourceGroupName ${vm.resourceGroup} -Name ${vm.name}` });
  };
  return (
    <div className="space-y-5">
      <Section title="Overview">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={POWER_TONE[vm.power]}>{POWER_LABEL[vm.power]}</StatusBadge>
          <Button size="sm" variant="outline" disabled={vm.power === "running"} onClick={() => power("start")}>
            Start
          </Button>
          <Button size="sm" variant="outline" disabled={vm.power !== "running"} onClick={() => power("restart")}>
            Restart
          </Button>
          <Button size="sm" variant="outline" disabled={vm.power === "deallocated"} onClick={() => power("deallocate")}>
            Stop
          </Button>
        </div>
        <AzFacts
          rows={[
            ["Health", `${health.status}: ${health.detail}`],
            ["Size", vm.size],
            ["Image", vm.image],
            ["Operating system", vm.osType],
            ["Administrator", vm.adminUsername],
            ["Network interface", <ResourceLink world={world} id={net.nic?.id} onSelect={onSelect} />],
            ["Private IP", net.nic?.privateIp],
            ["Public IP", net.publicIp ? `${net.publicIp.ip} (${net.publicIp.sku})` : "None"],
            ["Virtual network / subnet", net.vnet ? `${net.vnet.name} / ${net.subnetName}` : "None"],
            ["Subnet NSG", <ResourceLink world={world} id={net.subnetNsg?.id} onSelect={onSelect} />],
            ["NIC NSG", <ResourceLink world={world} id={net.nicNsg?.id} onSelect={onSelect} />],
            ["Listening in the guest", vm.ports.map((p) => `TCP ${p}`).join(", ")],
          ]}
        />
      </Section>
    </div>
  );
}

function NsgPanel({ world, nsg }: { world: World; nsg: AzNsg }) {
  const confirm = useConfirm();
  const [editing, setEditing] = useState<NsgRule | "new" | null>(null);
  const [showDefault, setShowDefault] = useState(false);
  const subnets = Object.values(world.azure.resources).flatMap((r) => (r.type === "Microsoft.Network/virtualNetworks" ? r.subnets.filter((s) => s.nsgId?.toLowerCase() === nsg.id.toLowerCase()).map((s) => `${r.name}/${s.name} (${s.prefix})`) : []));
  const remove = async (rule: NsgRule) => {
    const ok = await confirm({ title: `Delete rule ${rule.name}?`, description: `${rule.access} ${rule.direction} ${rule.protocol} from ${rule.sourceAddressPrefix} to port ${rule.destinationPortRange}.`, confirmLabel: "Delete rule", destructive: true });
    if (ok) labAction(() => engine.azure.deleteNsgRule(nsg.id, rule.name, AZ), { message: `Rule ${rule.name} deleted from ${nsg.name}.` });
  };
  return (
    <div className="space-y-5">
      <AzFacts rows={[["Associated with", subnets.length ? subnets.join(", ") : "Nothing"]]} />
      <Section
        title="Security rules"
        actions={
          <>
            <div className="flex items-center gap-2">
              <Switch id="nsg-defaults" checked={showDefault} onCheckedChange={setShowDefault} />
              <Label htmlFor="nsg-defaults" className="font-normal">
                Show default rules
              </Label>
            </div>
            <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
              <PlusIcon aria-hidden="true" />
              Add rule
            </Button>
          </>
        }
      >
        <p className="text-sm">Rules are processed in priority order, lowest number first; the first rule that matches decides.</p>
        <RuleTable nsg={nsg} showDefault={showDefault} onEdit={(r) => setEditing(r)} onDelete={(r) => void remove(r)} />
      </Section>
      {editing && <NsgRuleDialog nsg={nsg} rule={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function StoragePanel({ world, s, onSelect }: { world: World; s: AzStorage; onSelect: (id: string) => void }) {
  const confirm = useConfirm();
  const [ip, setIp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const update = (changes: Parameters<typeof engine.azure.updateStorageAccount>[1], message: string, command?: string) => labAction(() => engine.azure.updateStorageAccount(s.id, changes, AZ), { message, command });
  const addIp = (event: FormEvent) => {
    event.preventDefault();
    const value = ip.trim();
    if (!value) return;
    const problem = formAction(() => engine.azure.updateStorageAccount(s.id, { ipRules: [...s.ipRules, value] }, AZ), { message: `${value} allowed through ${s.name}'s firewall.`, command: `Add-AzStorageAccountNetworkRule -ResourceGroupName ${s.resourceGroup} -Name ${s.name} -IPAddressOrRange ${value}` });
    setError(problem);
    if (!problem) setIp("");
  };
  const remove = async () => {
    const ok = await confirm({ title: `Delete ${s.name}?`, description: `The account and its ${s.containers.length} containers are deleted.`, confirmLabel: "Delete storage account", destructive: true });
    if (ok && labAction(() => engine.azure.deleteStorageAccount(s.id, AZ), { message: `${s.name} deleted.`, command: `Remove-AzStorageAccount -ResourceGroupName ${s.resourceGroup} -Name ${s.name} -Force` })) onSelect(rgScope(world.azure, s.resourceGroup));
  };
  return (
    <div className="space-y-5">
      <AzFacts
        rows={[
          ["Performance / redundancy", s.sku],
          ["Kind", s.kind],
          ["Minimum TLS version", s.minimumTlsVersion],
          ["Containers", s.containers.length ? s.containers.map((c) => `${c.name} (${c.publicAccess === "None" ? "private" : `public ${c.publicAccess.toLowerCase()}`})`).join(", ") : "None"],
        ]}
      />
      <Section title="Configuration">
        <div className="flex items-center gap-2">
          <Switch id="blob-public" checked={s.allowBlobPublicAccess} onCheckedChange={(v) => update({ allowBlobPublicAccess: v }, `Blob public access ${v ? "allowed" : "disabled"} on ${s.name}.`, `Set-AzStorageAccount -ResourceGroupName ${s.resourceGroup} -Name ${s.name} -AllowBlobPublicAccess $${v}`)} />
          <Label htmlFor="blob-public" className="font-normal">
            Allow blob anonymous (public) access
          </Label>
        </div>
      </Section>
      <Section title="Networking (storage firewall)">
        <p className="text-sm">Currently: {storageSummary(s)}.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="sa-default" className="font-normal">
            Public network access
          </Label>
          <Select value={s.defaultAction} onValueChange={(v) => update({ defaultAction: v as AzStorage["defaultAction"] }, `${s.name}: ${v === "Allow" ? "all networks" : "selected networks only"}.`, `Update-AzStorageAccountNetworkRuleSet -ResourceGroupName ${s.resourceGroup} -Name ${s.name} -DefaultAction ${v}`)}>
            <SelectTrigger id="sa-default" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Allow">Enabled from all networks</SelectItem>
              <SelectItem value="Deny">Enabled from selected networks</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <ul className="divide-y rounded-md border text-sm">
          {s.ipRules.map((r) => (
            <li key={r} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
              <span className="ns-mono mr-auto">{r}</span>
              <Button size="sm" variant="ghost" onClick={() => update({ ipRules: s.ipRules.filter((x) => x !== r) }, `${r} removed from ${s.name}'s firewall.`, `Remove-AzStorageAccountNetworkRule -ResourceGroupName ${s.resourceGroup} -Name ${s.name} -IPAddressOrRange ${r}`)}>
                Remove
              </Button>
            </li>
          ))}
          {s.vnetSubnetIds.map((v) => (
            <li key={v} className="px-3 py-1.5">
              Virtual network rule: {v.split("/").slice(-3).join("/").replace("/subnets", "")}
            </li>
          ))}
          {s.ipRules.length + s.vnetSubnetIds.length === 0 && <li className="px-3 py-1.5">No IP or virtual network rules.</li>}
        </ul>
        <form onSubmit={addIp} className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="sa-ip">Allow a public IP address or range</Label>
            <Input id="sa-ip" value={ip} onChange={(e) => setIp(e.target.value)} className="w-56" autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={error ? "sa-ip-error" : undefined} />
          </div>
          <Button type="submit" size="sm" variant="outline">
            Add
          </Button>
        </form>
        {error && (
          <p id="sa-ip-error" className="text-sm text-red-800 dark:text-red-300">
            {error}
          </p>
        )}
      </Section>
      <Button size="sm" variant="ghost" className="text-red-800 dark:text-red-300" onClick={() => void remove()}>
        Delete storage account
      </Button>
    </div>
  );
}

function VnetPanel({ world, v, onSelect }: { world: World; v: AzVnet; onSelect: (id: string) => void }) {
  return (
    <Section title="Address space and subnets">
      <p className="text-sm">Address space: {v.addressSpace.join(", ")}. Not connected to the offices: there's no VPN gateway or ExpressRoute.</p>
      <ul className="divide-y rounded-md border text-sm">
        {v.subnets.map((s) => (
          <li key={s.name} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
            <span className="mr-auto font-medium">
              {s.name} <span className="ns-mono text-xs">{s.prefix}</span>
            </span>
            NSG: <ResourceLink world={world} id={s.nsgId} onSelect={onSelect} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

function PipPanel({ world, ip }: { world: World; ip: AzPublicIp }) {
  const nic = getResource(world.azure, ip.nicId) as AzNic | undefined;
  const vm = nic ? getResource(world.azure, nic.vmId) : undefined;
  return <AzFacts rows={[["IP address", <span className="ns-mono">{ip.ip}</span>], ["SKU", `${ip.sku} (inbound traffic is denied unless an NSG allows it)`], ["Attached to", vm ? `${vm.name} (${nic?.name})` : "Nothing"]]} />;
}

function NicPanel({ world, nic }: { world: World; nic: AzNic }) {
  const vm = getResource(world.azure, nic.vmId);
  const pip = getResource(world.azure, nic.publicIpId) as AzPublicIp | undefined;
  return (
    <AzFacts
      rows={[
        ["Attached to", vm?.name ?? "Nothing"],
        ["Private IP", <span className="ns-mono">{nic.privateIp}</span>],
        ["Subnet", nic.subnetId.split("/").slice(-3).join("/").replace("/subnets", "")],
        ["Public IP", pip ? `${pip.name} (${pip.ip})` : "None"],
        ["NIC NSG", nic.nsgId ? (getResource(world.azure, nic.nsgId)?.name ?? nic.nsgId) : "None (the subnet's NSG applies)"],
      ]}
    />
  );
}

const LOCATIONS = Object.entries(LOCATION_NAMES);

function CreateRgDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (name: string) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [location, setLocation] = useState("uksouth");
  const [cost, setCost] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const tags: Record<string, string> = cost.trim() ? { CostCentre: cost.trim() } : {};
    const problem = formAction(() => engine.azure.createResourceGroup(name, location, tags, AZ), { message: `Resource group ${name.trim()} created.`, command: `New-AzResourceGroup -Name ${name.trim()} -Location ${location}${cost.trim() ? ` -Tag @{ CostCentre = '${cost.trim()}' }` : ""}` });
    setError(problem);
    if (!problem) {
      onCreated(name.trim());
      onOpenChange(false);
      setName("");
      setCost("");
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create a resource group</DialogTitle>
          <DialogDescription>Azure Policy in this subscription requires a CostCentre tag on resource groups and allows UK regions only.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" spellCheck={false} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-loc`}>Region</Label>
            <Select value={location} onValueChange={setLocation}>
              <SelectTrigger id={`${id}-loc`} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LOCATIONS.map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-cost`}>CostCentre tag</Label>
            <Input id={`${id}-cost`} value={cost} onChange={(e) => setCost(e.target.value)} className="w-56" autoComplete="off" />
          </div>
          {error && (
            <p role="alert" className="text-sm break-words text-red-800 dark:text-red-300">
              {error}
            </p>
          )}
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

function CreateStorageDialog({ open, onOpenChange, rg, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; rg: AzResourceGroup; onCreated: (id: string) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [location, setLocation] = useState(rg.location);
  const [sku, setSku] = useState("Standard_LRS");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    let created = "";
    const problem = formAction(
      () => {
        const r = engine.azure.createStorageAccount({ name, resourceGroup: rg.name, location, sku }, AZ);
        if ("id" in r) created = r.id;
      },
      { message: `Storage account ${name.trim()} created.`, command: `New-AzStorageAccount -ResourceGroupName ${rg.name} -Name ${name.trim()} -Location ${location} -SkuName ${sku}` },
    );
    setError(problem);
    if (!problem) {
      onOpenChange(false);
      setName("");
      if (created) onCreated(created);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create a storage account in {rg.name}</DialogTitle>
          <DialogDescription>Names are global across every Azure customer: 3 to 24 lower-case letters and digits.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>Storage account name</Label>
            <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" spellCheck={false} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-loc`}>Region</Label>
            <Select value={location} onValueChange={setLocation}>
              <SelectTrigger id={`${id}-loc`} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LOCATIONS.map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-sku`}>Redundancy</Label>
            <Select value={sku} onValueChange={setSku}>
              <SelectTrigger id={`${id}-sku`} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["Standard_LRS", "Standard_ZRS", "Standard_GRS", "Standard_RAGRS", "Premium_LRS"].map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {error && (
            <p role="alert" className="text-sm break-words text-red-800 dark:text-red-300">
              {error}
            </p>
          )}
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
