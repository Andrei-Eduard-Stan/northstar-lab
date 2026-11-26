// The Infrastructure page's network map, derived from the same evaluation the
// cmdlets use: client subnets on the left, domain controllers and servers in
// the middle, and the HR database behind the application server.

import {
  cidrContains,
  computerByName,
  diagnoseComputer,
  endpointOf,
  isOnline,
  ROLE_LABEL,
  hostRole,
  STAGE_TEXT,
  SUBNET_PROBES,
  testConnection,
  type FailureStage,
  type HealthStatus,
} from "@/lab/infra";
import type { World } from "@/lab/types";

export const MAP = { width: 780, height: 380, nodeW: 190, nodeH: 56, cols: [12, 295, 578] } as const;

export interface TopoNode {
  id: string;
  label: string;
  detail: string;
  x: number;
  y: number;
  computerId?: string;
  status?: HealthStatus;
  /** Client subnets: devices needing attention / offline. */
  attention?: number;
  offline?: number;
  devices?: number;
}

export interface TopoEdge {
  id: string;
  from: string;
  to: string;
  fromLabel: string;
  toLabel: string;
  service: string;
  ok: boolean;
  result: string;
  stage: FailureStage;
}

const SERVERS = ["NS-DC01", "NS-DC02", "NS-FS01", "NS-PRT01", "NS-APP01"];
const CLIENT_SUBNETS = [
  { id: "sn-lon-clients", probe: SUBNET_PROBES[0] },
  { id: "sn-man-clients", probe: SUBNET_PROBES[1] },
  { id: "sn-edi-clients", probe: SUBNET_PROBES[2] },
];

export function buildTopology(world: World, nowMs: number): { nodes: TopoNode[]; edges: TopoEdge[] } {
  const nodes: TopoNode[] = [];
  const edges: TopoEdge[] = [];
  const { nodeH, cols } = MAP;

  CLIENT_SUBNETS.forEach(({ id, probe }, i) => {
    const subnet = world.subnets.find((s) => s.id === id);
    if (!subnet) return;
    const devices = Object.values(world.computers).filter((c) => c.ipv4 && cidrContains(subnet.cidr, c.ipv4));
    const offline = devices.filter((c) => !isOnline(world, c.id)).length;
    const attention = devices.filter((c) => isOnline(world, c.id) && diagnoseComputer(world, c.id, nowMs).status !== "Healthy").length;
    nodes.push({ id, label: probe.label, detail: subnet.cidr, x: cols[0], y: 56 + i * (nodeH + 50), devices: devices.length, offline, attention });
  });

  SERVERS.forEach((name, i) => {
    const c = computerByName(world, name);
    if (!c) return;
    nodes.push({ id: c.id, computerId: c.id, label: c.cn, detail: ROLE_LABEL[hostRole(c)], x: cols[1], y: 12 + i * (nodeH + 19), status: diagnoseComputer(world, c.id, nowMs).status });
  });
  const sql = computerByName(world, "NS-SQL01");
  const app = computerByName(world, "NS-APP01");
  if (sql) nodes.push({ id: sql.id, computerId: sql.id, label: sql.cn, detail: ROLE_LABEL[hostRole(sql)], x: cols[2], y: 12 + 4 * (nodeH + 19), status: diagnoseComputer(world, sql.id, nowMs).status });

  const node = (id: string) => nodes.find((n) => n.id === id);
  const add = (fromId: string, toId: string, service: string, ok: boolean, stage: FailureStage) => {
    const f = node(fromId);
    const t = node(toId);
    if (!f || !t) return;
    edges.push({ id: `${fromId}>${toId}`, from: fromId, to: toId, fromLabel: f.label, toLabel: t.label, service, ok, stage, result: ok ? "OK" : STAGE_TEXT[stage] });
  };

  for (const { id, probe } of CLIENT_SUBNETS) {
    if (!node(id)) continue;
    for (const name of SERVERS) {
      const c = computerByName(world, name);
      if (!c) continue;
      if (c.role === "DomainController") {
        // Clients find DCs through SRV records and talk to them by address.
        const checks = [testConnection(world, probe, c.ipv4 ?? c.cn, 53, "UDP"), testConnection(world, probe, c.ipv4 ?? c.cn, 88), testConnection(world, probe, c.ipv4 ?? c.cn, 389)];
        const failed = checks.find((r) => !r.tcpSucceeded);
        add(id, c.id, "DNS, Kerberos, LDAP", !failed, failed?.stage ?? "ok");
      } else {
        const target = hostRole(c) === "app" ? "hr" : c.cn;
        const port = hostRole(c) === "app" ? 443 : 445;
        const r = testConnection(world, probe, target, port);
        add(id, c.id, hostRole(c) === "app" ? "HR web app (HTTPS 443)" : hostRole(c) === "print" ? "Printing (SMB 445)" : "File shares (SMB 445)", Boolean(r.tcpSucceeded), r.stage);
      }
    }
  }
  if (app && sql) {
    const from = endpointOf(world, app.id);
    const r = from ? testConnection(world, from, sql.cn, 1433) : null;
    add(app.id, sql.id, "HR database (SQL 1433)", Boolean(r?.tcpSucceeded), r?.stage ?? "offline");
  }
  return { nodes, edges };
}
