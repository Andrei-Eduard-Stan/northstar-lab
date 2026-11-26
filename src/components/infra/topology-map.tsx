import { useId, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { MAP, type TopoEdge, type TopoNode } from "@/lib/topology";
import { HEALTH_TONE } from "@/lib/tone";
import { cn } from "@/lib/utils";

const pct = (v: number, of: number) => `${(v / of) * 100}%`;

function edgePath(a: TopoNode, b: TopoNode): string {
  const x1 = a.x + MAP.nodeW;
  const y1 = a.y + MAP.nodeH / 2;
  const x2 = b.x;
  const y2 = b.y + MAP.nodeH / 2;
  const dx = (x2 - x1) / 2;
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function TopologyMap({ nodes, edges, selectedId, onSelect }: { nodes: TopoNode[]; edges: TopoEdge[]; selectedId: string | null; onSelect: (computerId: string) => void }) {
  const titleId = useId();
  const descId = useId();
  const tableId = useId();
  const failing = edges.filter((e) => !e.ok);
  const [open, setOpen] = useState(failing.length > 0);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const summary = failing.length ? `${failing.length} of ${edges.length} connection checks fail: ${failing.map((e) => `${e.fromLabel} to ${e.toLabel} (${e.service}): ${e.result}`).join("; ")}.` : `All ${edges.length} connection checks pass.`;

  return (
    <section aria-labelledby={titleId} className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={titleId} className="text-base font-semibold">
          Network map
        </h2>
        <p className="text-sm">{failing.length ? `${failing.length} of ${edges.length} connections failing` : `All ${edges.length} connections OK`}</p>
      </div>
      <div role="region" aria-label="Network map" tabIndex={0} className="overflow-x-auto rounded-md border bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <div className="relative min-w-[700px]" style={{ aspectRatio: `${MAP.width} / ${MAP.height}` }}>
          <svg role="img" aria-labelledby={`${titleId} ${descId}`} viewBox={`0 0 ${MAP.width} ${MAP.height}`} className="absolute inset-0 h-full w-full" fill="none">
            <desc id={descId}>{summary}</desc>
            {edges.map((e) => {
              const a = byId.get(e.from);
              const b = byId.get(e.to);
              if (!a || !b) return null;
              return (
                <path
                  key={e.id}
                  d={edgePath(a, b)}
                  strokeWidth={e.ok ? 1.25 : 2}
                  strokeDasharray={e.ok ? undefined : "6 4"}
                  className={cn("ns-map-edge", e.ok ? "stroke-muted-foreground/50" : "stroke-red-700 dark:stroke-red-400")}
                />
              );
            })}
          </svg>
          {nodes.map((n) => {
            const style = { left: pct(n.x, MAP.width), top: pct(n.y, MAP.height), width: pct(MAP.nodeW, MAP.width), minHeight: pct(MAP.nodeH, MAP.height) };
            const body = (
              <>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 text-sm font-semibold break-words">{n.label}</span>
                  {n.status && (
                    <StatusBadge tone={HEALTH_TONE[n.status]} className="ml-auto">
                      {n.status}
                    </StatusBadge>
                  )}
                </span>
                <span className="block text-xs break-words">
                  {n.devices !== undefined ? `${n.detail} · ${n.devices} devices${n.offline ? `, ${n.offline} offline` : ""}${n.attention ? `, ${n.attention} need attention` : ""}` : n.detail}
                </span>
              </>
            );
            if (!n.computerId) {
              return (
                <div key={n.id} style={style} className="ns-map-node absolute flex flex-col justify-center gap-0.5 rounded-md border border-dashed bg-muted px-2.5 py-1">
                  {body}
                </div>
              );
            }
            const selected = n.computerId === selectedId;
            return (
              <button
                key={n.id}
                type="button"
                style={style}
                aria-pressed={selected}
                aria-label={`${n.label}, ${n.detail}, ${n.status}`}
                onClick={() => onSelect(n.computerId as string)}
                className={cn(
                  "absolute flex flex-col justify-center gap-0.5 rounded-md border bg-card px-2.5 py-1 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                  selected ? "border-primary ring-2 ring-primary/40" : "border-foreground/30",
                )}
              >
                {body}
              </button>
            );
          })}
        </div>
      </div>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="h-7 px-1.5" aria-controls={tableId}>
            <ChevronDownIcon aria-hidden="true" className={cn("transition-transform", !open && "-rotate-90")} />
            Connection checks
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent id={tableId}>
          <Table aria-label="Connection checks" className="text-xs">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">From</TableHead>
                <TableHead scope="col">To</TableHead>
                <TableHead scope="col">Service</TableHead>
                <TableHead scope="col">Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {edges.map((e) => (
                <TableRow key={e.id}>
                  <TableHead scope="row" className="h-auto py-1 font-normal whitespace-normal">
                    {e.fromLabel}
                  </TableHead>
                  <TableCell className="py-1 whitespace-normal">{e.toLabel}</TableCell>
                  <TableCell className="py-1 whitespace-normal">{e.service}</TableCell>
                  <TableCell className="py-1">
                    <StatusBadge tone={e.ok ? "success" : "danger"}>{e.result}</StatusBadge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
