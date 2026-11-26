import { useMemo, useState } from "react";
import { ComputerPanel } from "@/components/infra/computer-panel";
import { DnsPanel } from "@/components/infra/dns-panel";
import { TopologyMap } from "@/components/infra/topology-map";
import { StatusBadge } from "@/components/status-badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { computerByName, diagnoseComputer, hostRole, isServerRole, ROLE_LABEL } from "@/lab/infra";
import type { ComputerObject, World } from "@/lab/types";
import { useUiStore } from "@/lib/store";
import { HEALTH_TONE } from "@/lib/tone";
import { buildTopology } from "@/lib/topology";
import { cn } from "@/lib/utils";
import { engine, useWorld } from "@/state/lab";

function ComputerButton({ world, computer, selected, onSelect, nowMs }: { world: World; computer: ComputerObject; selected: boolean; onSelect: (id: string) => void; nowMs: number }) {
  const status = diagnoseComputer(world, computer.id, nowMs).status;
  return (
    <button
      type="button"
      aria-current={selected ? "true" : undefined}
      onClick={() => onSelect(computer.id)}
      className={cn("flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", selected ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
    >
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{computer.cn}</span>
        <span className="block text-xs">{ROLE_LABEL[hostRole(computer)]}</span>
      </span>
      <StatusBadge tone={HEALTH_TONE[status]}>{status}</StatusBadge>
    </button>
  );
}

export function InfrastructurePage() {
  const world = useWorld();
  const storeId = useUiStore((s) => s.infraComputerId);
  const select = useUiStore((s) => s.showInInfrastructure);
  const [query, setQuery] = useState("");
  const nowMs = Math.floor(engine.now() / 60_000) * 60_000;
  const topology = useMemo(() => buildTopology(world, nowMs), [world, nowMs]);
  const servers = useMemo(
    () =>
      Object.values(world.computers)
        .filter((c) => isServerRole(hostRole(c)))
        .sort((a, b) => Number(b.role === "DomainController") - Number(a.role === "DomainController") || a.cn.localeCompare(b.cn)),
    [world],
  );
  const q = query.trim().toLowerCase();
  const clients = Object.values(world.computers)
    .filter((c) => !isServerRole(hostRole(c)) && (!q || c.cn.toLowerCase().includes(q) || (c.description ?? "").toLowerCase().includes(q)))
    .sort((a, b) => Number(b.cn === "NS-ADM01") - Number(a.cn === "NS-ADM01") || a.cn.localeCompare(b.cn));
  const fallback = servers.find((c) => diagnoseComputer(world, c.id, nowMs).status !== "Healthy") ?? computerByName(world, "NS-DC01") ?? servers[0];
  const selected = (storeId && world.computers[storeId]) || fallback;

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <aside aria-labelledby="computers-title" className="space-y-4 border-b p-3 lg:w-72 lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-b-0">
        <h2 id="computers-title" className="px-1 text-sm font-semibold">
          Computers
        </h2>
        <div className="space-y-1">
          <h3 className="px-1 text-xs font-semibold">Domain controllers and servers</h3>
          <ul className="space-y-px">
            {servers.map((c) => (
              <li key={c.id}>
                <ComputerButton world={world} computer={c} selected={c.id === selected?.id} onSelect={select} nowMs={nowMs} />
              </li>
            ))}
          </ul>
        </div>
        <div className="space-y-2">
          <h3 className="px-1 text-xs font-semibold">Admin and client devices</h3>
          <div className="grid gap-1.5 px-1">
            <Label htmlFor="client-search" className="text-xs">
              Find a device (name or assigned user)
            </Label>
            <Input id="client-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
          </div>
          <ul className="space-y-px">
            {clients.slice(0, 20).map((c) => (
              <li key={c.id}>
                <ComputerButton world={world} computer={c} selected={c.id === selected?.id} onSelect={select} nowMs={nowMs} />
              </li>
            ))}
          </ul>
          <p className="px-1 text-xs">{clients.length > 20 ? `Showing 20 of ${clients.length}; search to narrow the list.` : `${clients.length} ${clients.length === 1 ? "device" : "devices"}`}</p>
        </div>
      </aside>
      <div className="min-w-0 flex-1 p-4 md:p-6 lg:overflow-y-auto">
        <Tabs defaultValue="servers" className="gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="mr-auto text-xl font-semibold">Infrastructure</h1>
            <TabsList>
              <TabsTrigger value="servers">Servers and network</TabsTrigger>
              <TabsTrigger value="dns">DNS</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="servers" className="space-y-6">
            <TopologyMap nodes={topology.nodes} edges={topology.edges} selectedId={selected?.id ?? null} onSelect={select} />
            {selected && <ComputerPanel key={selected.id} world={world} computer={selected} />}
          </TabsContent>
          <TabsContent value="dns">
            <DnsPanel world={world} />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
