// Builds the access map for one user: user -> direct groups -> nested groups
// (or implicit identities) -> shares, from the same token and ACL evaluation
// that Test-LabShareAccess uses. Pure, so the map can never disagree with it.

import { accessToken, evaluateShareAccess, principalName, shareUnc, type ShareAccessEvaluation } from "@/lab/access";
import { transitiveGroups } from "@/lab/directory";
import type { AccessLevel, World } from "@/lab/types";

export interface GraphNode {
  id: string;
  label: string;
  sublabel: string;
  column: 0 | 1 | 2 | 3;
  kind: "user" | "group" | "identity" | "share";
  level?: AccessLevel;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: "member" | "allow" | "deny";
  label?: string;
}

export interface Grant {
  layer: "Share" | "NTFS";
  principal: string;
  type: "Allow" | "Deny";
  rights: string;
  /** How the user holds the principal, e.g. ["Finance-Staff", "Finance-Share-RW"]; empty for the user itself. */
  path: string[];
}

export interface ShareRow {
  shareId: string;
  name: string;
  unc: string;
  evaluation: ShareAccessEvaluation;
  grants: Grant[];
}

export interface AccessGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  rows: ShareRow[];
}

const SCOPE_LABEL = { Global: "Global group", DomainLocal: "Domain local group", Universal: "Universal group" } as const;

export function buildAccessGraph(world: World, userId: string, nowMs: number): AccessGraph | null {
  const user = world.users[userId];
  if (!user) return null;
  const paths = transitiveGroups(world, userId);
  const token = accessToken(world, userId);
  const pathById = new Map(paths.map((p) => [p.group.id, p]));
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const addEdge = (edge: GraphEdge) => edges.set(`${edge.from}>${edge.to}>${edge.kind}`, edge);

  nodes.set(user.id, { id: user.id, label: user.sam, sublabel: "User", column: 0, kind: "user" });

  const addGroupPath = (groupId: string) => {
    const gp = pathById.get(groupId);
    if (!gp) return;
    gp.path.forEach((id, index) => {
      const group = world.groups[id];
      if (!group) return;
      if (!nodes.has(id)) nodes.set(id, { id, label: group.sam, sublabel: SCOPE_LABEL[group.scope], column: index === 0 ? 1 : 2, kind: "group" });
      if (index === 0) addEdge({ from: user.id, to: id, kind: "member", label: gp.viaPrimary ? "primary group" : undefined });
      else addEdge({ from: gp.path[index - 1], to: id, kind: "member" });
    });
  };

  // Every direct membership is shown, so leftover groups stay visible.
  for (const gp of paths) if (gp.path.length === 1 && !gp.viaPrimary) addGroupPath(gp.group.id);

  const shares = Object.values(world.shares).sort((a, b) => a.name.localeCompare(b.name));
  const rows: ShareRow[] = [];
  for (const share of shares) {
    const evaluation = evaluateShareAccess(world, userId, share.id, nowMs);
    const grants: Grant[] = [];
    for (const [layer, acl] of [
      ["Share", share.shareAcl],
      ["NTFS", share.ntfsAcl],
    ] as const) {
      for (const ace of acl) {
        if (ace.principal.kind === "wellknown") {
          // Only identities in the user's token (Everyone, Authenticated Users) apply; SYSTEM never does.
          if (!token.has(`sid:${ace.principal.sid}`)) continue;
          grants.push({ layer, principal: ace.principal.name, type: ace.type, rights: ace.rights, path: [ace.principal.name] });
          if (layer === "NTFS") {
            const id = `wk:${ace.principal.sid}`;
            if (!nodes.has(id)) nodes.set(id, { id, label: ace.principal.name, sublabel: "Implicit identity", column: 2, kind: "identity" });
            addEdge({ from: user.id, to: id, kind: "member", label: "implicit" });
            addEdge({ from: id, to: share.id, kind: ace.type === "Allow" ? "allow" : "deny", label: ace.rights });
          }
          continue;
        }
        const isUser = ace.principal.id === user.id;
        const gp = pathById.get(ace.principal.id);
        if (!isUser && !gp) continue;
        grants.push({
          layer,
          principal: principalName(world, ace),
          type: ace.type,
          rights: ace.rights,
          path: gp ? gp.path.map((id) => world.groups[id]?.sam ?? id) : [],
        });
        if (layer !== "NTFS") continue;
        if (gp) addGroupPath(gp.group.id);
        addEdge({ from: isUser ? user.id : ace.principal.id, to: share.id, kind: ace.type === "Allow" ? "allow" : "deny", label: ace.rights });
      }
    }
    nodes.set(share.id, { id: share.id, label: share.name, sublabel: evaluation.level === "None" ? "No access" : evaluation.level === "FullControl" ? "Full control" : evaluation.level, column: 3, kind: "share", level: evaluation.level });
    rows.push({ shareId: share.id, name: share.name, unc: shareUnc(world, share), evaluation, grants });
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], rows };
}

export interface PlacedNode extends GraphNode {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MAP_LAYOUT = { columnX: [0, 150, 316, 482], width: [128, 140, 140, 118], nodeHeight: 34, gap: 10, pad: 8 } as const;

/** Column layout with a barycentre pass so edges cross as little as possible. */
export function layoutAccessGraph(graph: AccessGraph): { nodes: PlacedNode[]; width: number; height: number } {
  const byColumn: GraphNode[][] = [[], [], [], []];
  for (const node of graph.nodes) byColumn[node.column].push(node);
  // Shares: reachable first, then by name.
  byColumn[3].sort((a, b) => Number(a.level === "None") - Number(b.level === "None") || a.label.localeCompare(b.label));
  const position = new Map<string, number>();
  const setPositions = (column: GraphNode[]) => column.forEach((n, i) => position.set(n.id, column.length > 1 ? i / (column.length - 1) : 0.5));
  setPositions(byColumn[3]);
  const targetsOf = (id: string) => graph.edges.filter((e) => e.from === id).map((e) => position.get(e.to)).filter((v): v is number => v !== undefined);
  for (const column of [2, 1] as const) {
    const score = new Map(byColumn[column].map((n) => {
      const targets = targetsOf(n.id);
      return [n.id, targets.length ? targets.reduce((a, b) => a + b, 0) / targets.length : 2] as const;
    }));
    byColumn[column].sort((a, b) => (score.get(a.id) ?? 2) - (score.get(b.id) ?? 2) || a.label.localeCompare(b.label));
    setPositions(byColumn[column]);
  }
  const { columnX, width, nodeHeight, gap, pad } = MAP_LAYOUT;
  const tallest = Math.max(...byColumn.map((c) => c.length), 1);
  const height = pad * 2 + tallest * nodeHeight + (tallest - 1) * gap;
  const placed: PlacedNode[] = [];
  byColumn.forEach((column, c) => {
    const columnHeight = column.length * nodeHeight + Math.max(0, column.length - 1) * gap;
    const top = pad + (height - pad * 2 - columnHeight) / 2;
    column.forEach((node, i) => placed.push({ ...node, x: columnX[c] + pad, y: top + i * (nodeHeight + gap), width: width[c], height: nodeHeight }));
  });
  return { nodes: placed, width: columnX[3] + width[3] + pad * 2, height };
}
