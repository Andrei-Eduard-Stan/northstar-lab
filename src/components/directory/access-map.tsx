import { useId, useMemo } from "react";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { levelRank } from "@/lab/access";
import { layoutAccessGraph, type AccessGraph, type PlacedNode, type ShareRow } from "@/lib/access-graph";
import { ACCESS_LABEL, ACCESS_TONE } from "@/lib/tone";
import { cn } from "@/lib/utils";

const FONT = 11.5;

function fitText(label: string, width: number) {
  const estimate = label.length * FONT * 0.56;
  return estimate > width ? { textLength: width, lengthAdjust: "spacingAndGlyphs" as const } : {};
}

function edgePath(a: PlacedNode, b: PlacedNode): string {
  const y1 = a.y + a.height / 2;
  const y2 = b.y + b.height / 2;
  if (a.column === b.column) {
    const x = a.x + a.width;
    return `M ${x} ${y1} C ${x + 26} ${y1}, ${x + 26} ${y2}, ${b.x + b.width} ${y2}`;
  }
  const x1 = a.x + a.width;
  const x2 = b.x;
  const dx = (x2 - x1) / 2;
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function AccessMap({ graph, subject }: { graph: AccessGraph; subject: string }) {
  const titleId = useId();
  const descId = useId();
  const markerId = useId().replace(/:/g, "");
  const layout = useMemo(() => layoutAccessGraph(graph), [graph]);
  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  const reachable = graph.rows.filter((r) => r.evaluation.level !== "None");
  const summary = reachable.length
    ? reachable.map((r) => `${r.name}: ${ACCESS_LABEL[r.evaluation.level]}`).join("; ")
    : "No share grants access.";

  return (
    <figure className="space-y-2">
      <figcaption className="text-sm font-medium">
        {subject} reaches {reachable.length} of {graph.rows.length} shares
      </figcaption>
      <div role="region" aria-label="Access map" tabIndex={0} className="overflow-x-auto rounded-md border bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <svg
          role="img"
          aria-labelledby={`${titleId} ${descId}`}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          className="block h-auto w-full min-w-[540px]"
        >
          <title id={titleId}>{`Access map for ${subject}`}</title>
          <desc id={descId}>{`Group memberships and permissions leading from ${subject} to each file share. ${summary}`}</desc>
          <defs>
            <marker id={markerId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 8 4 0 8Z" className="fill-primary ns-map-edge" />
            </marker>
          </defs>
          <g fill="none">
            {graph.edges.map((edge) => {
              const a = byId.get(edge.from);
              const b = byId.get(edge.to);
              if (!a || !b) return null;
              return (
                <path
                  key={`${edge.from}-${edge.to}-${edge.kind}`}
                  d={edgePath(a, b)}
                  markerEnd={edge.kind === "allow" ? `url(#${markerId})` : undefined}
                  strokeDasharray={edge.kind === "deny" ? "5 4" : edge.label === "implicit" ? "2 3" : undefined}
                  className={cn(
                    "ns-map-edge",
                    edge.kind === "member" && "stroke-muted-foreground",
                    edge.kind === "allow" && "stroke-primary",
                    edge.kind === "deny" && "stroke-red-700 dark:stroke-red-400",
                  )}
                  strokeWidth={edge.kind === "member" ? 1.25 : 1.75}
                />
              );
            })}
          </g>
          {layout.nodes.map((node) => {
            const granted = node.kind === "share" && node.level !== "None";
            const muted = node.kind === "share" && !granted;
            return (
              <g key={node.id}>
                <rect
                  x={node.x}
                  y={node.y}
                  width={node.width}
                  height={node.height}
                  rx={5}
                  data-access={granted ? "granted" : undefined}
                  strokeDasharray={muted || node.kind === "identity" ? "4 3" : undefined}
                  strokeWidth={granted || node.kind === "user" ? 1.75 : 1}
                  className={cn(
                    "ns-map-node",
                    node.kind === "user" && "fill-primary stroke-primary",
                    node.kind === "group" && "fill-card stroke-foreground/45",
                    node.kind === "identity" && "fill-muted stroke-foreground/45",
                    granted && "fill-card stroke-primary",
                    muted && "fill-muted stroke-foreground/40",
                  )}
                />
                <text
                  x={node.x + 8}
                  y={node.y + 14}
                  fontSize={FONT}
                  fontWeight={600}
                  {...fitText(node.label, node.width - 16)}
                  className={cn("ns-map-text", node.kind === "user" ? "fill-primary-foreground" : "fill-foreground")}
                >
                  {node.label}
                </text>
                <text
                  x={node.x + 8}
                  y={node.y + 27}
                  fontSize={10}
                  className={cn("ns-map-text", node.kind === "user" ? "fill-primary-foreground" : "fill-muted-foreground")}
                >
                  {node.sublabel}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </figure>
  );
}

function grantSummary(row: ShareRow): string[] {
  const { evaluation } = row;
  if (!evaluation.authenticated) return [`Can't authenticate: ${evaluation.authReason}`];
  if (!evaluation.reachable) return [`Server unreachable: ${evaluation.networkDetail}`];
  const lines = row.grants
    .filter((g) => g.layer === "NTFS")
    .map((g) => `${g.type === "Deny" ? "Deny " : "NTFS "}${g.rights} via ${g.path.length ? g.path.join(" → ") : "a permission on the account itself"}`);
  if (lines.length === 0) lines.push("No NTFS permission matches the account's groups.");
  if (evaluation.level !== "None" && levelRank(evaluation.shareLevel) < levelRank(evaluation.ntfsLevel)) {
    lines.push(`Limited by the share permission (${evaluation.shareLevel}).`);
  }
  return lines;
}

export function ShareAccessTable({ graph, labelledBy, onTest }: { graph: AccessGraph; labelledBy: string; onTest: (row: ShareRow) => void }) {
  return (
    <Table aria-labelledby={labelledBy} className="text-sm">
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Share</TableHead>
          <TableHead scope="col">Access</TableHead>
          <TableHead scope="col">Granted through</TableHead>
          <TableHead scope="col">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {[...graph.rows]
          .sort((a, b) => Number(a.evaluation.level === "None") - Number(b.evaluation.level === "None") || a.name.localeCompare(b.name))
          .map((row) => (
          <TableRow key={row.shareId}>
            <TableHead scope="row" className="ns-mono h-auto py-2 align-top text-xs font-medium whitespace-normal">
              {row.unc.slice(0, row.unc.length - row.name.length)}
              <wbr />
              {row.name}
            </TableHead>
            <TableCell className="align-top">
              <StatusBadge tone={ACCESS_TONE[row.evaluation.level]}>{ACCESS_LABEL[row.evaluation.level]}</StatusBadge>
            </TableCell>
            <TableCell className="min-w-[12rem] align-top text-xs whitespace-normal">
              <ul className="space-y-0.5">
                {grantSummary(row).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </TableCell>
            <TableCell className="align-top">
              <Button variant="outline" size="sm" className="h-7" onClick={() => onTest(row)}>
                Test<span className="sr-only"> access to {row.name}</span>
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
