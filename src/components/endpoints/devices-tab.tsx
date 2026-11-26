import { useId, useState } from "react";
import { DeviceInspector } from "@/components/endpoints/device-inspector";
import { StatusBadge } from "@/components/status-badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { appStatuses, complianceOf, deviceRecord, managedComputers, primaryUser, updateStatus } from "@/lab/endpoints";
import { isOnline } from "@/lab/infra";
import type { ComputerObject, World } from "@/lab/types";
import { COMPLIANCE_LABEL, COMPLIANCE_TONE } from "@/lib/endpoints-ui";
import { cn } from "@/lib/utils";
import { engine } from "@/state/lab";

type Filter = "all" | "noncompliant" | "appfail" | "restart" | "offline" | "eos";

const FILTER_LABEL: Record<Filter, string> = {
  all: "All devices",
  noncompliant: "Not compliant",
  appfail: "App install failures",
  restart: "Restart required",
  offline: "Offline",
  eos: "End of servicing",
};

function matches(world: World, c: ComputerObject, filter: Filter, q: string, now: number): boolean {
  if (filter === "noncompliant" && complianceOf(world, c).state === "Compliant") return false;
  if (filter === "appfail" && !appStatuses(world, c).some((a) => a.state === "Failed")) return false;
  if (filter === "restart" && !deviceRecord(world, c.id)?.pendingRestart) return false;
  if (filter === "offline" && isOnline(world, c.id)) return false;
  if (filter === "eos" && updateStatus(world, c, now).state !== "End of servicing") return false;
  if (!q) return true;
  const user = primaryUser(world, c);
  return [c.cn, user?.displayName ?? "", user?.sam ?? "", user?.department ?? ""].some((v) => v.toLowerCase().includes(q));
}

export function DevicesTab({ world, selectedId, onSelect }: { world: World; selectedId: string | null; onSelect: (id: string) => void }) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const now = engine.now();
  const q = query.trim().toLowerCase();
  const list = managedComputers(world).filter((c) => matches(world, c, filter, q, now));
  const selected = selectedId ? world.computers[selectedId] : undefined;
  const shown = selected && !list.includes(selected) ? [selected, ...list] : list;
  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside aria-labelledby={`${id}-list`} className="space-y-3 lg:w-80 lg:shrink-0">
        <h2 id={`${id}-list`} className="text-sm font-semibold">
          Managed devices
        </h2>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-q`}>Search devices or users</Label>
            <Input id={`${id}-q`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-f`}>Show</Label>
            <Select value={filter} onValueChange={(v) => setFilter(v as Filter)}>
              <SelectTrigger id={`${id}-f`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => (
                  <SelectItem key={f} value={f}>
                    {FILTER_LABEL[f]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <ul className="space-y-px" aria-label="Matching devices">
          {shown.slice(0, 50).map((c) => {
            const user = primaryUser(world, c);
            const comp = complianceOf(world, c).state;
            const failed = appStatuses(world, c).some((a) => a.state === "Failed");
            const current = c.id === selected?.id;
            return (
              <li key={c.id}>
                <button
                  type="button"
                  aria-current={current ? "true" : undefined}
                  onClick={() => onSelect(c.id)}
                  className={cn("flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", current ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{c.cn}</span>
                    <span className="block text-xs break-words">{user ? `${user.displayName ?? user.cn}, ${user.department ?? ""}` : "No primary user"}</span>
                  </span>
                  {comp !== "Compliant" && <StatusBadge tone={COMPLIANCE_TONE[comp]}>{COMPLIANCE_LABEL[comp]}</StatusBadge>}
                  {failed && <StatusBadge tone="danger">App failed</StatusBadge>}
                  {!isOnline(world, c.id) && <StatusBadge tone="neutral">Offline</StatusBadge>}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="px-1 text-xs">{list.length > 50 ? `Showing 50 of ${list.length}; search to narrow the list.` : `${list.length} ${list.length === 1 ? "device" : "devices"}`}</p>
      </aside>
      <div className="min-w-0 flex-1">
        {selected && deviceRecord(world, selected.id) ? <DeviceInspector key={selected.id} world={world} computer={selected} /> : <p className="text-sm">Select a device to see its hardware, compliance, profiles, apps, scripts, services, registry, printers and logs.</p>}
      </div>
    </div>
  );
}
