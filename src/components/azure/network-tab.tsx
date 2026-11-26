import { useId, useState, type FormEvent } from "react";
import { ArrowRightIcon } from "lucide-react";
import { AZ } from "@/components/azure/shared";
import { Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AZ_STAGE_TEXT, azureFlow, canRead, INTERNET_CLIENT_IP, vmNetwork, type AzFlowResult, type AzFlowSource, type IpFlowResult } from "@/lab/azure";
import type { ConnectionSource } from "@/lab/azure-ops";
import { OFFICE_EGRESS } from "@/lab/entra";
import type { AzVm, World } from "@/lab/types";
import { errorText } from "@/lib/lab-actions";
import { useUiStore } from "@/lib/store";
import { engine } from "@/state/lab";

function vms(world: World, userId: string): AzVm[] {
  return Object.values(world.azure.resources)
    .filter((r): r is AzVm => r.type === "Microsoft.Compute/virtualMachines" && canRead(world, userId, r.id))
    .sort((a, b) => Number(Boolean(vmNetwork(world.azure, b).publicIp)) - Number(Boolean(vmNetwork(world.azure, a).publicIp)) || a.name.localeCompare(b.name));
}

function FlowBadge({ r }: { r: AzFlowResult }) {
  return <StatusBadge tone={r.allowed ? "success" : "danger"}>{r.allowed ? "Allowed" : AZ_STAGE_TEXT[r.stage]}</StatusBadge>;
}

export function NetworkTab({ world, userId, onOpen }: { world: World; userId: string; onOpen: (id: string) => void }) {
  const list = vms(world, userId);
  const rows: { from: string; to: AzVm; port: number; r: AzFlowResult }[] = [];
  for (const vm of list) {
    const net = vmNetwork(world.azure, vm);
    const sources: AzFlowSource[] = [];
    if (net.publicIp) {
      sources.push({ kind: "internet", ip: INTERNET_CLIENT_IP, label: `Internet (${INTERNET_CLIENT_IP})` });
      sources.push({ kind: "office", ip: OFFICE_EGRESS.London, label: `London office (${OFFICE_EGRESS.London})` });
    }
    for (const other of list) if (other.id !== vm.id && vmNetwork(world.azure, other).vnet?.id === net.vnet?.id) sources.push({ kind: "vm", vm: other });
    for (const s of sources) for (const port of vm.ports) rows.push({ from: s.kind === "vm" ? s.vm.name : s.label, to: vm, port, r: azureFlow(world, s, vm, port) });
  }
  return (
    <div className="space-y-6">
      <section aria-label="Careers site architecture" className="space-y-2">
        <h2 className="text-sm font-semibold">How traffic reaches the virtual machines</h2>
        <ol className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
          {list.map((vm, i) => {
            const net = vmNetwork(world.azure, vm);
            return (
              <li key={vm.id} className="flex flex-col gap-2 md:flex-row md:items-center">
                {i > 0 && <ArrowRightIcon aria-hidden="true" className="mx-auto size-4 rotate-90 md:rotate-0" />}
                <div className="rounded-md border p-3 text-sm">
                  <button type="button" className="rounded font-medium text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onOpen(vm.id)}>
                    {vm.name}
                  </button>
                  <p className="text-xs">
                    {net.vnet?.name}/{net.subnetName} · {net.nic?.privateIp}
                    {net.publicIp ? ` · public ${net.publicIp.ip}` : ""}
                  </p>
                  <p className="text-xs">Subnet NSG: {net.subnetNsg?.name ?? "none"}</p>
                  <StatusBadge tone={vm.power === "running" ? "success" : "neutral"}>{vm.power === "running" ? "Running" : vm.power === "stopped" ? "Stopped" : "Deallocated"}</StatusBadge>
                </div>
              </li>
            );
          })}
        </ol>
        <p className="text-xs">The offices reach Azure over the internet through their egress addresses (198.51.100.0/26). There's no VPN, so private 10.50.x.x addresses aren't reachable from on-premises.</p>
      </section>

      <Section title="Reachability now">
        {rows.length === 0 ? (
          <p className="text-sm">No virtual machines are visible to you.</p>
        ) : (
          <Table aria-label="Reachability of virtual machine ports" className="text-sm">
            <TableHeader>
              <TableRow>
                <TableHead>From</TableHead>
                <TableHead>To</TableHead>
                <TableHead>Port</TableHead>
                <TableHead>Result</TableHead>
                <TableHead>Why</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={`${row.from}-${row.to.id}-${row.port}`}>
                  <TableCell className="whitespace-normal">{row.from}</TableCell>
                  <TableCell>{row.to.name}</TableCell>
                  <TableCell>TCP {row.port}</TableCell>
                  <TableCell>
                    <FlowBadge r={row.r} />
                  </TableCell>
                  <TableCell className="whitespace-normal">{row.r.detail}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>

      <div className="grid gap-6 xl:grid-cols-2">
        <ConnectivityTest list={list} />
        <IpFlowTool list={list} />
      </div>
    </div>
  );
}

function ConnectivityTest({ list }: { list: AzVm[] }) {
  const id = useId();
  const [source, setSource] = useState("internet");
  const [target, setTarget] = useState(list[0]?.id ?? "");
  const [port, setPort] = useState("443");
  const [result, setResult] = useState<AzFlowResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (event: FormEvent) => {
    event.preventDefault();
    const src: ConnectionSource = source === "internet" ? { kind: "internet" } : source.startsWith("office:") ? { kind: "office", site: source.slice(7) } : { kind: "vm", vmId: source };
    try {
      const r = engine.azure.testConnection(src, target, Number(port), AZ);
      setResult(r);
      setError(null);
      useUiStore.getState().announce(`Connectivity test: ${r.allowed ? "connected" : r.detail}`);
    } catch (err) {
      setError(errorText(err));
      setResult(null);
    }
  };
  return (
    <section aria-labelledby={`${id}-t`} className="space-y-3 rounded-md border p-3">
      <h3 id={`${id}-t`} className="text-sm font-semibold">
        Test connectivity
      </h3>
      <form onSubmit={run} className="grid gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-src`}>From</Label>
          <Select value={source} onValueChange={setSource}>
            <SelectTrigger id={`${id}-src`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="internet">Internet</SelectItem>
              {Object.keys(OFFICE_EGRESS).map((site) => (
                <SelectItem key={site} value={`office:${site}`}>
                  {site} office
                </SelectItem>
              ))}
              {list.map((vm) => (
                <SelectItem key={vm.id} value={vm.id}>
                  {vm.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-dst`}>To</Label>
          <Select value={target} onValueChange={setTarget}>
            <SelectTrigger id={`${id}-dst`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {list.map((vm) => (
                <SelectItem key={vm.id} value={vm.id}>
                  {vm.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-port`}>TCP port</Label>
          <Input id={`${id}-port`} inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} autoComplete="off" />
        </div>
        <div className="sm:col-span-3">
          <Button type="submit" disabled={!target || !port}>
            Run test
          </Button>
        </div>
      </form>
      {error && <p className="text-sm text-red-800 dark:text-red-300">{error}</p>}
      {result && (
        <div className="space-y-1 text-sm" aria-live="polite">
          <FlowBadge r={result} />
          <p className="break-words">{result.detail}</p>
          <p className="text-xs">
            {result.sourceIp} → {result.targetIp || "(no address)"} · recorded in the audit log
          </p>
        </div>
      )}
    </section>
  );
}

function IpFlowTool({ list }: { list: AzVm[] }) {
  const id = useId();
  const [vm, setVm] = useState(list[0]?.id ?? "");
  const [port, setPort] = useState("443");
  const [remote, setRemote] = useState(INTERNET_CLIENT_IP);
  const [result, setResult] = useState<(IpFlowResult & { localIp: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (event: FormEvent) => {
    event.preventDefault();
    try {
      const r = engine.azure.ipFlowVerify(vm, "Tcp", Number(port), remote, AZ);
      setResult(r);
      setError(null);
      useUiStore.getState().announce(`IP flow verify: ${r.access}${r.ruleName ? ` by ${r.ruleName}` : ""}`);
    } catch (err) {
      setError(errorText(err));
      setResult(null);
    }
  };
  return (
    <section aria-labelledby={`${id}-t`} className="space-y-3 rounded-md border p-3">
      <h3 id={`${id}-t`} className="text-sm font-semibold">
        IP flow verify (Network Watcher)
      </h3>
      <p className="text-xs">Checks one inbound packet against the subnet and NIC NSGs and names the rule that decides. Needs Network Watcher rights (Network Contributor or above), not just Reader.</p>
      <form onSubmit={run} className="grid gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-vm`}>Virtual machine</Label>
          <Select value={vm} onValueChange={setVm}>
            <SelectTrigger id={`${id}-vm`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {list.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-port`}>Local TCP port</Label>
          <Input id={`${id}-port`} inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} autoComplete="off" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-remote`}>Remote IP address</Label>
          <Input id={`${id}-remote`} value={remote} onChange={(e) => setRemote(e.target.value)} autoComplete="off" spellCheck={false} />
        </div>
        <div className="sm:col-span-3">
          <Button type="submit" variant="outline" disabled={!vm || !port}>
            Verify
          </Button>
        </div>
      </form>
      {error && <p className="text-sm break-words text-red-800 dark:text-red-300">{error}</p>}
      {result && (
        <div className="space-y-1 text-sm" aria-live="polite">
          <StatusBadge tone={result.access === "Allow" ? "success" : "danger"}>{result.access}</StatusBadge>
          <p>{result.ruleName ? `Decided by ${result.nsgName} / ${result.ruleName}.` : "No NSG applies; a Standard public IP denies inbound traffic by default."}</p>
          <p className="text-xs">
            {remote}:* → {result.localIp}:{port}
          </p>
        </div>
      )}
    </section>
  );
}
