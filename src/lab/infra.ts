// Simulated Windows infrastructure: services, host firewalls, addressing, DNS,
// connectivity, domain controller location, device diagnostics and event logs.
// Effective state is each host role's defaults plus the deviations stored in
// world.hosts, so every screen and cmdlet evaluates the same model.

import { accountState, userBySam } from "./directory";
import type {
  ComputerObject,
  DeviceEvent,
  DnsRecord,
  FirewallProtocol,
  FirewallRule,
  ServiceStatus,
  StartType,
  Subnet,
  WinEventRecord,
  World,
} from "./types";
import { DEVICE_EVENT_CAP, EVENT_CAP } from "./types";

// ------------------------------------------------------------------ roles
export type HostRole = "dc" | "file" | "app" | "sql" | "print" | "sync" | "admin" | "client" | "server";

export const ROLE_LABEL: Record<HostRole, string> = {
  dc: "Domain controller",
  file: "File server",
  app: "Application server",
  sql: "Database server",
  print: "Print server",
  sync: "Entra Connect Sync server",
  admin: "Admin workstation",
  client: "Client device",
  server: "Server",
};

export function hostRole(c: ComputerObject): HostRole {
  if (c.role === "DomainController") return "dc";
  const name = c.cn.toUpperCase();
  if (name === "NS-ADM01") return "admin";
  if (c.role === "Server") {
    if (name.startsWith("NS-FS")) return "file";
    if (name.startsWith("NS-APP")) return "app";
    if (name.startsWith("NS-SQL")) return "sql";
    if (name.startsWith("NS-PRT")) return "print";
    if (name.startsWith("NS-SYNC")) return "sync";
    return "server";
  }
  return "client";
}

export function isServerRole(role: HostRole): boolean {
  return role !== "client" && role !== "admin";
}

export function computerByName(world: World, name: string): ComputerObject | undefined {
  const n = name.trim().replace(/\.$/, "").toLowerCase();
  const short = n.split(".")[0];
  return Object.values(world.computers).find((c) => c.cn.toLowerCase() === short || c.dnsHostName.toLowerCase() === n);
}

export function computerByIp(world: World, ip: string): ComputerObject | undefined {
  return Object.values(world.computers).find((c) => c.ipv4 === ip);
}

// -------------------------------------------------------------- services
export interface ServiceDef {
  name: string;
  displayName: string;
  startType: StartType;
  running: boolean;
  dependsOn?: string[];
  /** Domain account the service logs on as; otherwise LocalSystem. */
  logOnAs?: string;
  ports?: { protocol: "TCP" | "UDP"; port: number }[];
  /** Windows refuses to stop it. */
  noStop?: boolean;
}

const tcp = (...ports: number[]) => ports.map((port) => ({ protocol: "TCP" as const, port }));
const svc = (name: string, displayName: string, startType: StartType, running: boolean, extra: Partial<ServiceDef> = {}): ServiceDef => ({
  name,
  displayName,
  startType,
  running,
  ...extra,
});

const COMMON_SERVICES: ServiceDef[] = [
  svc("RpcSs", "Remote Procedure Call (RPC)", "Automatic", true, { ports: tcp(135), noStop: true }),
  svc("EventLog", "Windows Event Log", "Automatic", true),
  svc("Dnscache", "DNS Client", "Automatic", true),
  svc("LanmanWorkstation", "Workstation", "Automatic", true),
  svc("LanmanServer", "Server", "Automatic", true, { ports: tcp(445) }),
  svc("Netlogon", "Netlogon", "Automatic", true),
  svc("W32Time", "Windows Time", "Automatic", true),
  svc("WinRM", "Windows Remote Management (WS-Management)", "Automatic", true, { ports: tcp(5985) }),
  svc("mpssvc", "Windows Defender Firewall", "Automatic", true, { noStop: true }),
  svc("WinDefend", "Microsoft Defender Antivirus Service", "Automatic", true),
  svc("wuauserv", "Windows Update", "Manual", false),
];

const ROLE_SERVICES: Record<HostRole, ServiceDef[]> = {
  dc: [
    svc("NTDS", "Active Directory Domain Services", "Automatic", true, { ports: tcp(389, 636, 3268) }),
    svc("DNS", "DNS Server", "Automatic", true, { ports: [...tcp(53), { protocol: "UDP", port: 53 }] }),
    svc("Kdc", "Kerberos Key Distribution Center", "Automatic", true, { ports: [...tcp(88), { protocol: "UDP", port: 88 }] }),
    svc("ADWS", "Active Directory Web Services", "Automatic", true, { ports: tcp(9389) }),
    svc("DFSR", "DFS Replication", "Automatic", true),
    svc("IsmServ", "Intersite Messaging", "Automatic", true),
    svc("TermService", "Remote Desktop Services", "Manual", true, { ports: tcp(3389) }),
    svc("Spooler", "Print Spooler", "Disabled", false),
  ],
  file: [svc("TermService", "Remote Desktop Services", "Manual", true, { ports: tcp(3389) }), svc("Spooler", "Print Spooler", "Manual", false)],
  app: [
    svc("WAS", "Windows Process Activation Service", "Manual", true),
    svc("W3SVC", "World Wide Web Publishing Service", "Automatic", true, { dependsOn: ["WAS"], ports: tcp(80, 443) }),
    svc("NorthstarHR", "Northstar HR Integration Service", "Automatic", true, { logOnAs: "svc-hrapp" }),
    svc("TermService", "Remote Desktop Services", "Manual", true, { ports: tcp(3389) }),
    svc("Spooler", "Print Spooler", "Manual", false),
  ],
  sql: [
    svc("MSSQLSERVER", "SQL Server (MSSQLSERVER)", "Automatic", true, { logOnAs: "svc-sql", ports: tcp(1433) }),
    svc("SQLSERVERAGENT", "SQL Server Agent (MSSQLSERVER)", "Automatic", true, { logOnAs: "svc-sql", dependsOn: ["MSSQLSERVER"] }),
    svc("SQLBrowser", "SQL Server Browser", "Disabled", false),
    svc("TermService", "Remote Desktop Services", "Manual", true, { ports: tcp(3389) }),
    svc("Spooler", "Print Spooler", "Manual", false),
  ],
  print: [svc("Spooler", "Print Spooler", "Automatic", true), svc("TermService", "Remote Desktop Services", "Manual", true, { ports: tcp(3389) })],
  sync: [
    svc("ADSync", "Microsoft Azure AD Sync", "Automatic", true),
    svc("TermService", "Remote Desktop Services", "Manual", true, { ports: tcp(3389) }),
    svc("Spooler", "Print Spooler", "Manual", false),
  ],
  server: [svc("TermService", "Remote Desktop Services", "Manual", true, { ports: tcp(3389) }), svc("Spooler", "Print Spooler", "Manual", false)],
  admin: [svc("Spooler", "Print Spooler", "Automatic", true), svc("TermService", "Remote Desktop Services", "Manual", false, { ports: tcp(3389) })],
  client: [svc("Spooler", "Print Spooler", "Automatic", true), svc("TermService", "Remote Desktop Services", "Manual", false, { ports: tcp(3389) })],
};

export interface ServiceState extends ServiceDef {
  status: ServiceStatus;
  /** Running services that depend on this one. */
  dependents: string[];
}

export function serviceDefs(c: ComputerObject): ServiceDef[] {
  return [...COMMON_SERVICES, ...ROLE_SERVICES[hostRole(c)]];
}

export function servicesOf(world: World, computerId: string): ServiceState[] {
  const c = world.computers[computerId];
  if (!c) return [];
  const overrides = world.hosts?.[computerId]?.services ?? {};
  const states = serviceDefs(c).map((def) => {
    const o = overrides[def.name.toLowerCase()] ?? {};
    return { ...def, startType: o.startType ?? def.startType, status: o.status ?? (def.running ? "Running" : "Stopped"), dependents: [] as string[] } as ServiceState;
  });
  for (const s of states) {
    for (const dep of s.dependsOn ?? []) {
      const parent = states.find((x) => x.name.toLowerCase() === dep.toLowerCase());
      if (parent) parent.dependents.push(s.name);
    }
  }
  return states.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

export function findService(world: World, computerId: string, name: string): ServiceState | undefined {
  const n = name.toLowerCase();
  return servicesOf(world, computerId).find((s) => s.name.toLowerCase() === n || s.displayName.toLowerCase() === n);
}

export function serviceRunning(world: World, computerId: string, name: string): boolean {
  return findService(world, computerId, name)?.status === "Running";
}

/** Why a service account can't log on, or null if it can. */
export function serviceLogonProblem(world: World, sam: string, nowMs: number): string | null {
  const user = userBySam(world, sam);
  if (!user) return `the account ${world.domain.netbios}\\${sam} doesn't exist`;
  if (!user.enabled) return `${world.domain.netbios}\\${sam} is disabled`;
  const state = accountState(world, user, nowMs);
  if (state.lockedOut) return `${world.domain.netbios}\\${sam} is locked out`;
  if (state.accountExpired) return `${world.domain.netbios}\\${sam} has expired`;
  if (state.passwordExpired) return `the password for ${world.domain.netbios}\\${sam} has expired`;
  return null;
}

// -------------------------------------------------------------- firewall
const ADMIN_NET = "10.10.5.0/24";
const SERVER_SOURCES = "10.10.0.0/16,10.30.10.0/24";

const fw = (
  id: string,
  displayName: string,
  group: string,
  protocol: FirewallProtocol,
  localPorts: string,
  enabled: boolean,
  remoteAddress = "Any",
  extra: Partial<FirewallRule> = {},
): FirewallRule => ({ id, displayName, group, direction: "Inbound", protocol, localPorts, remoteAddress, action: "Allow", enabled, ...extra });

function templateRules(c: ComputerObject): FirewallRule[] {
  const role = hostRole(c);
  const server = isServerRole(role);
  const rules: FirewallRule[] = [
    fw("FPS-ICMP4-ERQ-In", "File and Printer Sharing (Echo Request - ICMPv4-In)", "File and Printer Sharing", "ICMPv4", "Any", true),
    fw("FPS-SMB-In-TCP", "File and Printer Sharing (SMB-In)", "File and Printer Sharing", "TCP", "445", server),
    fw("WINRM-HTTP-In-TCP", "Windows Remote Management (HTTP-In)", "Windows Remote Management", "TCP", "5985", true, server ? SERVER_SOURCES : ADMIN_NET),
    fw("RemoteDesktop-UserMode-In-TCP", "Remote Desktop - User Mode (TCP-In)", "Remote Desktop", "TCP", "3389", server, ADMIN_NET),
  ];
  if (role === "dc") {
    rules.push(
      fw("ADDS-LDAP-TCP-In", "Active Directory Domain Controller - LDAP (TCP-In)", "Active Directory Domain Services", "TCP", "389", true),
      fw("ADDS-LDAPGC-TCP-In", "Active Directory Domain Controller - LDAP for Global Catalog (TCP-In)", "Active Directory Domain Services", "TCP", "3268", true),
      fw("KDC-TCP-In", "Kerberos Key Distribution Center (TCP-In)", "Kerberos Key Distribution Center", "TCP", "88", true),
      fw("KDC-UDP-In", "Kerberos Key Distribution Center (UDP-In)", "Kerberos Key Distribution Center", "UDP", "88", true),
      fw("DNSSrv-TCP-In", "DNS (TCP, Incoming)", "DNS Service", "TCP", "53", true),
      fw("DNSSrv-UDP-In", "DNS (UDP, Incoming)", "DNS Service", "UDP", "53", true),
      fw("ADWS-TCP-In", "Active Directory Web Services (TCP-In)", "Active Directory Web Services", "TCP", "9389", true),
    );
  }
  if (role === "app") {
    rules.push(
      fw("IIS-WebServerRole-HTTP-In-TCP", "World Wide Web Services (HTTP Traffic-In)", "World Wide Web Services (HTTP)", "TCP", "80", true),
      fw("IIS-WebServerRole-HTTPS-In-TCP", "World Wide Web Services (HTTPS Traffic-In)", "Secure World Wide Web Services (HTTPS)", "TCP", "443", true),
    );
  }
  if (role === "sql") rules.push(fw("SQL-Server-TCP-In", "SQL Server (TCP-In)", "SQL Server", "TCP", "1433", true, "10.10.10.0/24", { custom: true }));
  return rules;
}

export interface EffectiveRule extends FirewallRule {
  builtIn: boolean;
}

export function firewallRulesOf(world: World, computerId: string): EffectiveRule[] {
  const c = world.computers[computerId];
  if (!c) return [];
  const host = world.hosts?.[computerId] ?? {};
  const rules: EffectiveRule[] = [];
  for (const rule of templateRules(c)) {
    const o = host.rules?.[rule.id];
    if (o?.removed) continue;
    rules.push({ ...rule, enabled: o?.enabled ?? rule.enabled, action: o?.action ?? rule.action, remoteAddress: o?.remoteAddress ?? rule.remoteAddress, builtIn: true });
  }
  for (const rule of host.customRules ?? []) rules.push({ ...rule, builtIn: false });
  return rules;
}

export function firewallEnabled(world: World, computerId: string): boolean {
  return world.hosts?.[computerId]?.firewallEnabled ?? true;
}

// ------------------------------------------------------------ addressing
export const BASE_SUBNETS: Subnet[] = [
  { id: "sn-servers", name: "London datacentre servers", cidr: "10.10.10.0/24", gateway: "10.10.10.1", site: "London" },
  { id: "sn-admin", name: "London admin workstations", cidr: "10.10.5.0/24", gateway: "10.10.5.1", site: "London" },
  { id: "sn-lon-clients", name: "London clients", cidr: "10.20.0.0/22", gateway: "10.20.0.1", site: "London" },
  { id: "sn-man-servers", name: "Manchester servers", cidr: "10.30.10.0/24", gateway: "10.30.10.1", site: "Manchester" },
  { id: "sn-man-clients", name: "Manchester clients", cidr: "10.30.0.0/23", gateway: "10.30.0.1", site: "Manchester" },
  { id: "sn-edi-clients", name: "Edinburgh clients", cidr: "10.40.0.0/23", gateway: "10.40.0.1", site: "Edinburgh" },
];

export const SERVER_ADDRESSES: Record<string, string> = {
  "NS-DC01": "10.10.10.10",
  "NS-FS01": "10.10.10.20",
  "NS-APP01": "10.10.10.30",
  "NS-SQL01": "10.10.10.31",
  "NS-PRT01": "10.10.10.40",
  "NS-SYNC01": "10.10.10.50",
  "NS-DC02": "10.30.10.10",
  "NS-ADM01": "10.10.5.10",
};

const CLIENT_SUBNET: Record<string, string> = { London: "sn-lon-clients", Manchester: "sn-man-clients", Edinburgh: "sn-edi-clients" };

export function ipToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function intToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

export function isIpv4(text: string): boolean {
  return ipToInt(text) !== null;
}

export function cidrContains(cidr: string, ip: string): boolean {
  const [base, bitsText] = cidr.split("/");
  const b = ipToInt(base);
  const a = ipToInt(ip);
  const bits = bitsText === undefined ? 32 : Number(bitsText);
  if (a === null || b === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

export function validAddressList(text: string): boolean {
  const t = text.trim();
  if (/^(any|localsubnet)$/i.test(t)) return true;
  return t.split(",").every((part) => {
    const p = part.trim();
    if (p.includes("-")) return p.split("-").every((x) => isIpv4(x.trim()));
    const [ip, bits] = p.split("/");
    return isIpv4(ip) && (bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= 32));
  });
}

export function validPortList(text: string): boolean {
  const t = text.trim();
  if (/^any$/i.test(t)) return true;
  return t.split(",").every((part) => {
    const range = part.trim().split("-").map((x) => Number(x.trim()));
    return range.length <= 2 && range.every((n) => Number.isInteger(n) && n >= 1 && n <= 65535);
  });
}

export function subnetOf(world: World, ip: string | undefined): Subnet | undefined {
  if (!ip) return undefined;
  return (world.subnets ?? BASE_SUBNETS).find((s) => cidrContains(s.cidr, ip));
}

/** Give every computer without an address one from its site's subnet (deterministic by name). */
export function assignAddresses(world: World): void {
  const used = new Set(Object.values(world.computers).map((c) => c.ipv4).filter(Boolean) as string[]);
  const next: Record<string, number> = {};
  const sorted = Object.values(world.computers).sort((a, b) => a.cn.localeCompare(b.cn));
  for (const c of sorted) {
    if (c.ipv4) continue;
    const fixed = SERVER_ADDRESSES[c.cn.toUpperCase()];
    if (fixed && !used.has(fixed)) {
      world.computers[c.id] = { ...c, ipv4: fixed };
      used.add(fixed);
      continue;
    }
    const subnetId = c.role === "Server" || c.role === "DomainController" ? (c.location === "Manchester" ? "sn-man-servers" : "sn-servers") : (CLIENT_SUBNET[c.location ?? "London"] ?? "sn-lon-clients");
    const subnet = (world.subnets ?? BASE_SUBNETS).find((s) => s.id === subnetId) ?? BASE_SUBNETS[2];
    const base = ipToInt(subnet.cidr.split("/")[0]) ?? 0;
    let offset = next[subnet.id] ?? (subnet.id.includes("servers") ? 100 : 11);
    let ip = intToIp(base + offset);
    while (used.has(ip)) ip = intToIp(base + ++offset);
    next[subnet.id] = offset + 1;
    used.add(ip);
    world.computers[c.id] = { ...c, ipv4: ip };
  }
}

export function nameHash(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

/** Disabled computers and about one laptop in five are off the network by default. */
export function defaultOnline(c: ComputerObject): boolean {
  if (!c.enabled) return false;
  return !(c.role === "Laptop" && nameHash(c.cn) % 5 === 0);
}

export function isOnline(world: World, computerId: string): boolean {
  const c = world.computers[computerId];
  if (!c || !c.ipv4) return false;
  return world.hosts?.[computerId]?.online ?? defaultOnline(c);
}

export interface Endpoint {
  ip: string;
  label: string;
  computerId?: string;
}

export function endpointOf(world: World, computerId: string): Endpoint | null {
  const c = world.computers[computerId];
  if (!c?.ipv4) return null;
  return { ip: c.ipv4, label: c.cn, computerId: c.id };
}

/** Where a user's traffic comes from: their assigned device, else a client in their office. */
export function userEndpoint(world: World, userId: string): Endpoint {
  const user = world.users[userId];
  const device = Object.values(world.computers).find((c) => c.managedById === userId && c.ipv4 && c.role !== "Server" && c.role !== "DomainController");
  if (device?.ipv4) return { ip: device.ipv4, label: device.cn, computerId: device.id };
  const subnet = BASE_SUBNETS.find((s) => s.id === (CLIENT_SUBNET[user?.office ?? "London"] ?? "sn-lon-clients")) ?? BASE_SUBNETS[2];
  return { ip: intToIp((ipToInt(subnet.cidr.split("/")[0]) ?? 0) + 250), label: subnet.name };
}

export const SUBNET_PROBES: Endpoint[] = [
  { ip: "10.20.0.250", label: "London clients" },
  { ip: "10.30.0.250", label: "Manchester clients" },
  { ip: "10.40.0.250", label: "Edinburgh clients" },
];

// ------------------------------------------------------------------ DNS
export function zoneName(world: World): string {
  return world.dnsZones?.[0]?.name ?? world.domain.dnsRoot;
}

export function fqdn(world: World, relative: string): string {
  return relative === "@" ? zoneName(world) : `${relative}.${zoneName(world)}`;
}

/** Stored records plus the A records client computers register for themselves. */
export function dnsRecords(world: World, options: { includeDynamicClients?: boolean } = {}): DnsRecord[] {
  const stored = world.dnsRecords ?? [];
  if (options.includeDynamicClients === false) return stored;
  const zone = zoneName(world);
  const named = new Set(stored.filter((r) => r.type === "A" || r.type === "CNAME").map((r) => r.name));
  const derived: DnsRecord[] = [];
  for (const c of Object.values(world.computers)) {
    const name = c.cn.toLowerCase();
    if (!c.ipv4 || named.has(name)) continue;
    derived.push({ id: `dyn-${c.id}`, zone, name, type: "A", data: c.ipv4, ttl: 1200, dynamic: true, created: c.created });
  }
  return [...stored, ...derived];
}

export interface Resolution {
  query: string;
  ok: boolean;
  error?: "nxdomain" | "timeout";
  /** Records in answer order (CNAMEs then the final records). */
  answers: DnsRecord[];
  addresses: string[];
  server?: string;
}

/** The relative name in the lab zone, or null for names outside it. */
export function relativeName(world: World, name: string): string | null {
  const zone = zoneName(world);
  const n = name.trim().replace(/\.$/, "").toLowerCase();
  if (n === zone) return "@";
  if (n.endsWith(`.${zone}`)) return n.slice(0, -(zone.length + 1));
  if (!n.includes(".")) return n;
  return null;
}

export function domainControllers(world: World): ComputerObject[] {
  return Object.values(world.computers)
    .filter((c) => c.role === "DomainController")
    .sort((a, b) => a.cn.localeCompare(b.cn));
}

/** DNS servers a source would query, nearest site first. */
function dnsServerOrder(world: World, source: Endpoint): ComputerObject[] {
  const site = subnetOf(world, source.ip)?.site;
  return domainControllers(world).sort((a, b) => Number(subnetOf(world, b.ipv4)?.site === site) - Number(subnetOf(world, a.ipv4)?.site === site));
}

export function dnsServerAnswers(world: World, dc: ComputerObject, source: Endpoint): boolean {
  if (!dc.ipv4 || !isOnline(world, dc.id) || !serviceRunning(world, dc.id, "DNS")) return false;
  return firewallAllows(world, dc, "UDP", 53, source.ip).allowed;
}

export function resolveName(world: World, name: string, source: Endpoint, type: "A" | "CNAME" | "SRV" | "NS" | "ANY" = "A"): Resolution {
  const query = name.trim().replace(/\.$/, "");
  if (isIpv4(query)) return { query, ok: true, answers: [], addresses: [query] };
  if (/^(localhost|\.)$/i.test(query)) return { query, ok: true, answers: [], addresses: [source.ip] };
  const server = dnsServerOrder(world, source).find((dc) => dnsServerAnswers(world, dc, source));
  if (!server) return { query, ok: false, error: "timeout", answers: [], addresses: [] };
  const rel = relativeName(world, query);
  if (rel === null) return { query, ok: false, error: "nxdomain", answers: [], addresses: [], server: server.cn };
  const records = dnsRecords(world);
  const answers: DnsRecord[] = [];
  let current = rel;
  for (let hop = 0; hop < 8; hop += 1) {
    const here = records.filter((r) => r.name === current);
    if (here.length === 0) break;
    const wanted = type === "ANY" ? here : here.filter((r) => r.type === type);
    const cname = here.find((r) => r.type === "CNAME");
    if (wanted.length > 0 && (type !== "A" || !cname)) {
      answers.push(...wanted);
      break;
    }
    if (!cname) break;
    answers.push(cname);
    const next = relativeName(world, cname.data);
    if (next === null) break;
    current = next;
  }
  const addresses = answers.filter((r) => r.type === "A").map((r) => r.data);
  if (answers.length === 0 || (type === "A" && addresses.length === 0)) {
    return { query, ok: false, error: "nxdomain", answers, addresses: [], server: server.cn };
  }
  return { query, ok: true, answers, addresses, server: server.cn };
}

// --------------------------------------------------------- connectivity
function portMatches(spec: string, port: number | null): boolean {
  if (/^any$/i.test(spec.trim())) return true;
  if (port === null) return false;
  return spec.split(",").some((part) => {
    const [lo, hi] = part.trim().split("-").map((x) => Number(x.trim()));
    return hi === undefined ? port === lo : port >= lo && port <= hi;
  });
}

function addressMatches(spec: string, sourceIp: string, target: ComputerObject, world: World): boolean {
  const t = spec.trim();
  if (/^any$/i.test(t)) return true;
  if (/^localsubnet$/i.test(t)) {
    const s = subnetOf(world, target.ipv4);
    return Boolean(s && cidrContains(s.cidr, sourceIp));
  }
  return t.split(",").some((part) => {
    const p = part.trim();
    if (p.includes("-")) {
      const [lo, hi] = p.split("-").map((x) => ipToInt(x.trim()) ?? -1);
      const v = ipToInt(sourceIp) ?? -2;
      return v >= lo && v <= hi;
    }
    return cidrContains(p.includes("/") ? p : `${p}/32`, sourceIp);
  });
}

export interface FirewallDecision {
  allowed: boolean;
  rule?: EffectiveRule;
  reason: string;
}

/** Windows Defender Firewall inbound evaluation: an enabled Block rule wins, then any enabled Allow, else the default block. */
export function firewallAllows(world: World, target: ComputerObject, protocol: "TCP" | "UDP" | "ICMPv4", port: number | null, sourceIp: string): FirewallDecision {
  if (!firewallEnabled(world, target.id)) return { allowed: true, reason: "The firewall is turned off." };
  const matching = firewallRulesOf(world, target.id).filter(
    (r) =>
      r.enabled &&
      r.direction === "Inbound" &&
      (r.protocol === "Any" || r.protocol === protocol) &&
      (protocol === "ICMPv4" || portMatches(r.localPorts, port)) &&
      addressMatches(r.remoteAddress, sourceIp, target, world),
  );
  const block = matching.find((r) => r.action === "Block");
  if (block) return { allowed: false, rule: block, reason: `Blocked by the rule '${block.displayName}'.` };
  const allow = matching.find((r) => r.action === "Allow");
  if (allow) return { allowed: true, rule: allow, reason: `Allowed by '${allow.displayName}'.` };
  return { allowed: false, reason: "No enabled inbound rule allows it, so the default inbound action (block) applies." };
}

export function listeningService(world: World, computerId: string, protocol: "TCP" | "UDP", port: number): ServiceState | undefined {
  return servicesOf(world, computerId).find((s) => s.status === "Running" && (s.ports ?? []).some((p) => p.protocol === protocol && p.port === port));
}

export type FailureStage = "ok" | "dns" | "no-host" | "offline" | "firewall" | "not-listening";

export const STAGE_TEXT: Record<FailureStage, string> = {
  ok: "Connected",
  dns: "Name not resolved",
  "no-host": "No device at that address",
  offline: "No response (timed out)",
  firewall: "No response (timed out)",
  "not-listening": "Connection refused",
};

export interface ConnectionResult {
  target: string;
  sourceAddress: string;
  remoteAddress: string | null;
  targetId?: string;
  port: number | null;
  nameError?: "nxdomain" | "timeout";
  pingSucceeded: boolean;
  tcpSucceeded: boolean | null;
  stage: FailureStage;
  /** Why, in lab terms (shown by diagnostics, not by the network cmdlets). */
  detail: string;
}

export function testConnection(world: World, source: Endpoint, target: string, port: number | null, protocol: "TCP" | "UDP" = "TCP"): ConnectionResult {
  const base = { target, sourceAddress: source.ip, port };
  const resolution = resolveName(world, target, source);
  if (!resolution.ok) {
    return {
      ...base,
      remoteAddress: null,
      nameError: resolution.error,
      pingSucceeded: false,
      tcpSucceeded: port === null ? null : false,
      stage: "dns",
      detail: resolution.error === "timeout" ? "No DNS server answered the query." : `${target} doesn't exist in DNS.`,
    };
  }
  const ip = resolution.addresses[0];
  const host = computerByIp(world, ip);
  const fail = (stage: FailureStage, detail: string, ping = false) => ({ ...base, remoteAddress: ip, targetId: host?.id, pingSucceeded: ping, tcpSucceeded: port === null ? null : false, stage, detail });
  if (!host) return fail("no-host", `Nothing answers at ${ip}${resolution.answers.length ? ` (${target} resolves there)` : ""}.`);
  if (!isOnline(world, host.id)) return fail("offline", `${host.cn} (${ip}) is off the network.`);
  const ping = firewallAllows(world, host, "ICMPv4", null, source.ip).allowed;
  if (port === null) {
    return { ...base, remoteAddress: ip, targetId: host.id, pingSucceeded: ping, tcpSucceeded: null, stage: ping ? "ok" : "firewall", detail: ping ? `${host.cn} replied.` : `${host.cn} doesn't answer ping from ${source.ip}.` };
  }
  const decision = firewallAllows(world, host, protocol, port, source.ip);
  if (!decision.allowed) return fail("firewall", `${host.cn}'s firewall drops ${protocol} ${port} from ${source.ip}. ${decision.reason}`, ping);
  const listener = listeningService(world, host.id, protocol, port);
  if (!listener) return fail("not-listening", `Nothing is listening on ${protocol} ${port} on ${host.cn}.`, ping);
  return { ...base, remoteAddress: ip, targetId: host.id, pingSucceeded: ping, tcpSucceeded: true, stage: "ok", detail: `${listener.displayName} on ${host.cn} accepted the connection.` };
}

// ------------------------------------------------- domain controller location
export type DcPurpose = "ldap" | "adws" | "kerberos";

const PURPOSE: Record<DcPurpose, { services: string[]; port: number; srv: string; label: string }> = {
  ldap: { services: ["NTDS"], port: 389, srv: "_ldap._tcp", label: "LDAP" },
  adws: { services: ["NTDS", "ADWS"], port: 9389, srv: "_ldap._tcp", label: "Active Directory Web Services" },
  kerberos: { services: ["NTDS", "Kdc", "Netlogon"], port: 88, srv: "_kerberos._tcp", label: "Kerberos" },
};

export interface DcLocation {
  dc: ComputerObject | null;
  reason: string;
  tried: { name: string; problem: string }[];
}

/** DC locator: SRV lookup, then the first domain controller that answers on the purpose's port. */
export function locateDomainController(world: World, source: Endpoint, purpose: DcPurpose, server?: string): DcLocation {
  const spec = PURPOSE[purpose];
  let candidates: string[];
  if (server && !/^(northstar|northstar\.test)$/i.test(server.trim())) {
    candidates = [server];
  } else {
    const srv = resolveName(world, `${spec.srv}.${zoneName(world)}`, source, "SRV");
    if (!srv.ok) {
      return { dc: null, tried: [], reason: srv.error === "timeout" ? "No DNS server answered, so no domain controller could be located." : `No domain controller is registered in DNS (${spec.srv}).` };
    }
    const site = subnetOf(world, source.ip)?.site;
    candidates = srv.answers
      .map((r) => r.data.split(/\s+/)[3] ?? "")
      .filter(Boolean)
      .sort((a, b) => Number(subnetOf(world, computerByName(world, b)?.ipv4)?.site === site) - Number(subnetOf(world, computerByName(world, a)?.ipv4)?.site === site));
  }
  const tried: DcLocation["tried"] = [];
  for (const name of candidates) {
    const probe = testConnection(world, source, name, spec.port);
    const host = probe.targetId ? world.computers[probe.targetId] : undefined;
    if (!host || host.role !== "DomainController") {
      tried.push({ name, problem: probe.stage === "dns" ? "name not resolved" : "not a domain controller" });
      continue;
    }
    const stopped = spec.services.filter((s) => !serviceRunning(world, host.id, s));
    if (!isOnline(world, host.id)) tried.push({ name: host.cn, problem: "offline" });
    else if (stopped.length) tried.push({ name: host.cn, problem: `${stopped.join(", ")} not running` });
    else if (!probe.tcpSucceeded) tried.push({ name: host.cn, problem: `${spec.label} port ${spec.port} unreachable` });
    else return { dc: host, tried, reason: `${host.cn} answered.` };
  }
  return { dc: null, tried, reason: tried.length ? `No domain controller answered (${tried.map((t) => `${t.name}: ${t.problem}`).join("; ")}).` : "No domain controller answered." };
}

// ------------------------------------------------------------ diagnostics
export interface Finding {
  severity: "error" | "warning" | "ok";
  check: string;
  detail: string;
}

export type HealthStatus = "Healthy" | "Degraded" | "Failed" | "Offline";

export interface Diagnosis {
  computerId: string;
  status: HealthStatus;
  findings: Finding[];
}

export interface RoleEndpoint {
  protocol: "TCP" | "UDP";
  port: number;
  label: string;
  from: "clients" | "admin" | "app";
}

export function roleEndpoints(c: ComputerObject): RoleEndpoint[] {
  const role = hostRole(c);
  const list: RoleEndpoint[] = [];
  if (role === "dc") {
    list.push(
      { protocol: "UDP", port: 53, label: "DNS", from: "clients" },
      { protocol: "TCP", port: 88, label: "Kerberos", from: "clients" },
      { protocol: "TCP", port: 389, label: "LDAP", from: "clients" },
      { protocol: "TCP", port: 9389, label: "AD Web Services", from: "admin" },
    );
  }
  if (role === "file") list.push({ protocol: "TCP", port: 445, label: "File sharing (SMB)", from: "clients" });
  if (role === "print") list.push({ protocol: "TCP", port: 445, label: "Printing (SMB)", from: "clients" });
  if (role === "app") list.push({ protocol: "TCP", port: 443, label: "HR web app (HTTPS)", from: "clients" });
  if (role === "sql") list.push({ protocol: "TCP", port: 1433, label: "HR database (SQL)", from: "app" });
  if (isServerRole(role)) list.push({ protocol: "TCP", port: 5985, label: "Remote management (WinRM)", from: "admin" });
  return list;
}

export interface AppDependency {
  from: string;
  service: string;
  target: string;
  port: number;
  label: string;
}

export const APP_DEPENDENCIES: AppDependency[] = [{ from: "NS-APP01", service: "NorthstarHR", target: "NS-SQL01", port: 1433, label: "HR database" }];

function sourceFor(world: World, kind: RoleEndpoint["from"]): Endpoint {
  if (kind === "admin") return endpointOf(world, computerByName(world, "NS-ADM01")?.id ?? "") ?? { ip: "10.10.5.10", label: "NS-ADM01" };
  if (kind === "app") return endpointOf(world, computerByName(world, "NS-APP01")?.id ?? "") ?? { ip: "10.10.10.30", label: "NS-APP01" };
  return SUBNET_PROBES[0];
}

export function diagnoseComputer(world: World, computerId: string, nowMs: number): Diagnosis {
  const c = world.computers[computerId];
  const findings: Finding[] = [];
  if (!c) return { computerId, status: "Offline", findings: [{ severity: "error", check: "Computer", detail: "The computer no longer exists." }] };
  if (!c.ipv4 || !isOnline(world, c.id)) {
    return { computerId, status: "Offline", findings: [{ severity: "error", check: "Network", detail: `${c.cn} isn't responding on the network${c.ipv4 ? ` (${c.ipv4})` : ""}.` }] };
  }
  const admin = sourceFor(world, "admin");
  const dns = resolveName(world, c.cn, admin);
  if (!dns.ok) findings.push({ severity: "error", check: "DNS registration", detail: dns.error === "timeout" ? "No DNS server answered." : `${c.dnsHostName} has no DNS record.` });
  else if (!dns.addresses.includes(c.ipv4)) findings.push({ severity: "error", check: "DNS registration", detail: `${c.dnsHostName} resolves to ${dns.addresses.join(", ")}, but the computer's address is ${c.ipv4}.` });
  else findings.push({ severity: "ok", check: "DNS registration", detail: `${c.dnsHostName} resolves to ${c.ipv4}.` });

  const services = servicesOf(world, c.id);
  const stoppedAuto = services.filter((s) => s.startType === "Automatic" && s.status === "Stopped");
  for (const s of stoppedAuto) findings.push({ severity: "error", check: "Services", detail: `${s.displayName} (${s.name}) is set to start automatically but isn't running.` });
  if (stoppedAuto.length === 0) findings.push({ severity: "ok", check: "Services", detail: "Every automatic service is running." });
  for (const s of services) {
    if (!s.logOnAs || s.startType === "Disabled") continue;
    const problem = serviceLogonProblem(world, s.logOnAs, nowMs);
    if (problem) findings.push({ severity: s.status === "Running" ? "warning" : "error", check: "Service accounts", detail: `${s.displayName} logs on as ${world.domain.netbios}\\${s.logOnAs}, but ${problem}.${s.status === "Running" ? " It will fail the next time it starts." : ""}` });
  }

  if (!firewallEnabled(world, c.id)) findings.push({ severity: "warning", check: "Firewall", detail: "Windows Defender Firewall is turned off." });
  for (const ep of roleEndpoints(c)) {
    const source = sourceFor(world, ep.from);
    const decision = firewallAllows(world, c, ep.protocol, ep.port, source.ip);
    const listener = listeningService(world, c.id, ep.protocol, ep.port);
    const label = `${ep.label}, ${ep.protocol} ${ep.port}`;
    if (!decision.allowed) findings.push({ severity: "error", check: "Inbound access", detail: `${label} from ${source.label} (${source.ip}) is blocked by the host firewall.` });
    else if (!listener) findings.push({ severity: "error", check: "Inbound access", detail: `${label}: nothing is listening.` });
    else findings.push({ severity: "ok", check: "Inbound access", detail: `${label} from ${source.label} is reachable.` });
  }
  for (const dep of APP_DEPENDENCIES.filter((d) => d.from.toLowerCase() === c.cn.toLowerCase())) {
    if (!serviceRunning(world, c.id, dep.service)) continue;
    const result = testConnection(world, { ip: c.ipv4, label: c.cn, computerId: c.id }, dep.target, dep.port);
    findings.push(
      result.tcpSucceeded
        ? { severity: "ok", check: "Dependencies", detail: `${dep.label} (${dep.target}, TCP ${dep.port}) is reachable.` }
        : { severity: "error", check: "Dependencies", detail: `${dep.label} (${dep.target}, TCP ${dep.port}) can't be reached from ${c.cn}: ${STAGE_TEXT[result.stage].toLowerCase()}.` },
    );
  }
  if (hostRole(c) === "sync" && world.entra) {
    const s = world.entra.sync;
    const last = s.runs[0];
    const ageMin = s.lastSuccessAt ? Math.round((nowMs - Date.parse(s.lastSuccessAt)) / 60_000) : null;
    if (last && (last.status.startsWith("stopped") || last.status === "no-start-credentials")) {
      findings.push({ severity: "error", check: "Directory synchronisation", detail: `The last sync run stopped (${last.status}): ${last.message}` });
    } else if (!s.schedulerEnabled) {
      findings.push({ severity: "warning", check: "Directory synchronisation", detail: "The sync scheduler is disabled, so changes only reach Entra ID when someone starts a cycle." });
    } else if (ageMin !== null && ageMin > 3 * s.intervalMinutes) {
      findings.push({ severity: "warning", check: "Directory synchronisation", detail: `No successful sync for ${ageMin} minutes (it runs every ${s.intervalMinutes}).` });
    } else {
      findings.push({ severity: "ok", check: "Directory synchronisation", detail: ageMin === null ? "No sync has run yet." : `Last successful sync ${ageMin} minute${ageMin === 1 ? "" : "s"} ago.` });
    }
    if (s.errors.length) findings.push({ severity: "warning", check: "Directory synchronisation", detail: `${s.errors.length} object${s.errors.length === 1 ? " has" : "s have"} sync errors (Identity, Entra Connect).` });
  }
  if (c.role === "DomainController") {
    const srv = dnsRecords(world).some((r) => r.type === "SRV" && r.name === "_ldap._tcp" && r.data.toLowerCase().endsWith(c.dnsHostName.toLowerCase()));
    if (!srv) findings.push({ severity: "warning", check: "DC locator", detail: `${c.cn} isn't registered in DNS as a domain controller (_ldap._tcp).` });
  }
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  return { computerId, status: errors ? "Failed" : warnings ? "Degraded" : "Healthy", findings };
}

// ------------------------------------------------------------- events
export type EventLevel = "Information" | "Warning" | "Error";

interface EventTemplate {
  log: string;
  provider: string;
  id: number;
  level: EventLevel;
  text: (p: string[]) => string;
}

export const FIREWALL_LOG = "Microsoft-Windows-Windows Firewall With Advanced Security/Firewall";
export const DNS_AUDIT_LOG = "Microsoft-Windows-DNSServer/Audit";
export const EVENT_LOGS = ["System", "Application", "Security", FIREWALL_LOG, DNS_AUDIT_LOG];

const SCM = "Service Control Manager";
const FW = "Microsoft-Windows-Windows Firewall With Advanced Security";
const SEC = "Microsoft-Windows-Security-Auditing";

const sec = (id: number, phrase: string, label: string): EventTemplate => ({
  log: "Security",
  provider: SEC,
  id,
  level: "Information",
  text: ([subject, target, extra]) => `${phrase} Subject: ${subject}. ${label}: ${target}.${extra ? ` ${extra}` : ""}`,
});

export const EVENT_TEMPLATES: Record<string, EventTemplate> = {
  "svc.state": { log: "System", provider: SCM, id: 7036, level: "Information", text: ([s, state]) => `The ${s} service entered the ${state} state.` },
  "svc.crash": { log: "System", provider: SCM, id: 7034, level: "Error", text: ([s]) => `The ${s} service terminated unexpectedly. It has done this 1 time(s).` },
  "svc.starttype": { log: "System", provider: SCM, id: 7040, level: "Information", text: ([s, from, to]) => `The start type of the ${s} service was changed from ${from} to ${to}.` },
  "svc.logonfail": { log: "System", provider: SCM, id: 7000, level: "Error", text: ([s]) => `The ${s} service failed to start due to the following error: The service did not start due to a logon failure.` },
  "sys.boot": { log: "System", provider: "EventLog", id: 6005, level: "Information", text: () => "The Event log service was started." },
  "fw.add": { log: FIREWALL_LOG, provider: FW, id: 2004, level: "Information", text: ([rule, user]) => `A rule has been added to the Windows Defender Firewall exception list. Rule Name: ${rule}. Modifying User: ${user}.` },
  "fw.modify": { log: FIREWALL_LOG, provider: FW, id: 2005, level: "Information", text: ([rule, change, user]) => `A rule has been modified in the Windows Defender Firewall exception list. Rule Name: ${rule}. Change: ${change}. Modifying User: ${user}.` },
  "fw.delete": { log: FIREWALL_LOG, provider: FW, id: 2006, level: "Information", text: ([rule, user]) => `A rule has been deleted in the Windows Defender Firewall exception list. Rule Name: ${rule}. Modifying User: ${user}.` },
  "fw.profile": { log: FIREWALL_LOG, provider: FW, id: 2003, level: "Warning", text: ([value, user]) => `A Windows Defender Firewall setting in the Domain profile has changed. Setting: Enable Windows Defender Firewall. New value: ${value}. Modifying User: ${user}.` },
  "dns.add": { log: DNS_AUDIT_LOG, provider: "Microsoft-Windows-DNSServer", id: 515, level: "Information", text: ([type, name, data, zone, user]) => `A resource record of type ${type}, name ${name} and RDATA ${data} was created in zone ${zone} by ${user}.` },
  "dns.delete": { log: DNS_AUDIT_LOG, provider: "Microsoft-Windows-DNSServer", id: 516, level: "Information", text: ([type, name, data, zone, user]) => `A resource record of type ${type}, name ${name} and RDATA ${data} was deleted from zone ${zone} by ${user}.` },
  "dnsclient.refused": { log: "System", provider: "Microsoft-Windows-DNS-Client", id: 8018, level: "Warning", text: ([name, ip]) => `The system failed to register host (A) resource records for ${name} with IP address ${ip}. The DNS server refused the dynamic update request.` },
  "app.hr.sqlfail": { log: "Application", provider: "NorthstarHR", id: 1001, level: "Error", text: ([server, port]) => `Cannot open a connection to the HR database on ${server}:${port}. A network-related error occurred: the server was not found or was not accessible.` },
  "adsync.runfail": { log: "Application", provider: "ADSync", id: 6100, level: "Error", text: ([profile, status, msg]) => `The management agent "northstar.test" failed on run profile "${profile}" with status "${status}". ${msg}` },
  "adsync.run": { log: "Application", provider: "Directory Synchronization", id: 904, level: "Information", text: ([kind, msg]) => `Scheduler::SchedulerThreadMain : Completed configured scheduler operations. ${kind} sync cycle: ${msg}` },
  "app.hr.sqlok": { log: "Application", provider: "NorthstarHR", id: 1000, level: "Information", text: ([server, port]) => `Connected to the HR database on ${server}:${port}.` },
  "ime.appfail": { log: "Application", provider: "IntuneManagementExtension", id: 1006, level: "Error", text: ([app, code, detail]) => `Win32 app ${app} failed to install. Error code ${code}. ${detail}` },
  "ime.appok": { log: "Application", provider: "IntuneManagementExtension", id: 1005, level: "Information", text: ([app, version]) => `Win32 app ${app} ${version} installed and detected successfully.` },
  "ime.script": { log: "Application", provider: "IntuneManagementExtension", id: 1010, level: "Information", text: ([name, status]) => `Script "${name}" ran as SYSTEM. Result: ${status}.` },
  "mdm.sync": { log: "Application", provider: "DeviceManagement-Enterprise-Diagnostics-Provider", id: 208, level: "Information", text: ([reason]) => `MDM session: check-in with Microsoft Intune completed (${reason}).` },
  "mdm.policy": { log: "Application", provider: "DeviceManagement-Enterprise-Diagnostics-Provider", id: 814, level: "Information", text: ([profile, setting, value]) => `MDM PolicyManager: profile "${profile}" set ${setting} to ${value}.` },
  "mdm.conflict": { log: "Application", provider: "DeviceManagement-Enterprise-Diagnostics-Provider", id: 404, level: "Error", text: ([setting, profiles]) => `MDM ConfigurationManager: the setting ${setting} is set differently by ${profiles}; it wasn't applied (conflict).` },
  "bitlocker.suspend": { log: "System", provider: "Microsoft-Windows-BitLocker-API", id: 24620, level: "Warning", text: ([drive, reason]) => `BitLocker protection was suspended for volume ${drive}. ${reason}` },
  "bitlocker.resume": { log: "System", provider: "Microsoft-Windows-BitLocker-API", id: 24577, level: "Information", text: ([drive]) => `BitLocker protection was resumed for volume ${drive}.` },
  "hrclient.fail": { log: "Application", provider: "Northstar HR Client", id: 2002, level: "Error", text: ([url, reason]) => `Cannot reach the HR server at ${url}: ${reason}` },
  "hrclient.ok": { log: "Application", provider: "Northstar HR Client", id: 2000, level: "Information", text: ([url]) => `Connected to the HR server at ${url}.` },
  "print.fail": { log: "Application", provider: "Microsoft-Windows-PrintService", id: 372, level: "Error", text: ([printer, reason]) => `The document couldn't be printed on ${printer}. ${reason}` },
  "sys.restart": { log: "System", provider: "User32", id: 1074, level: "Information", text: ([by]) => `The computer restarted on behalf of ${by}.` },
  "mdm.compliance": { log: "Application", provider: "DeviceManagement-Enterprise-Diagnostics-Provider", id: 2545, level: "Warning", text: ([state, why]) => `Device compliance evaluated: ${state}. ${why}` },
  "wu.staged": { log: "System", provider: "Microsoft-Windows-WindowsUpdateClient", id: 19, level: "Information", text: ([kb, build]) => `Installation Successful: Windows successfully installed the following update: ${kb} (OS build ${build}). A restart is required to complete it.` },
  "wu.installed": { log: "System", provider: "Microsoft-Windows-Servicing", id: 2, level: "Information", text: ([build]) => `The update finished installing after the restart. Windows is now at OS build ${build}.` },
  "defender.scan": { log: "Application", provider: "Microsoft Defender Antivirus", id: 1001, level: "Information", text: ([kind, by]) => `Microsoft Defender Antivirus scan has finished. Scan type: ${kind}. Threats found: none. Requested by: ${by}.` },
  "defender.signature": { log: "Application", provider: "Microsoft Defender Antivirus", id: 2000, level: "Information", text: ([version]) => `Microsoft Defender Antivirus security intelligence version updated to ${version}.` },
  "defender.rtp": { log: "Application", provider: "Microsoft Defender Antivirus", id: 5001, level: "Warning", text: ([by]) => `Microsoft Defender Antivirus Real-time Protection scanning for malware and other potentially unwanted software was disabled. Changed by: ${by}.` },
  "defender.rtpon": { log: "Application", provider: "Microsoft Defender Antivirus", id: 5000, level: "Information", text: ([by]) => `Microsoft Defender Antivirus Real-time Protection scanning for malware and other potentially unwanted software was enabled. Changed by: ${by}.` },
  "reg.change": { log: "Application", provider: "Northstar Lab audit", id: 4657, level: "Information", text: ([key, name, value, by]) => `A registry value was modified. Key: ${key}. Value: ${name} = ${value}. Changed by: ${by}.` },
  "print.queue": { log: "Application", provider: "Microsoft-Windows-PrintService", id: 300, level: "Information", text: ([printer, by]) => `Printer ${printer} was ${by}.` },
  "disk.low": { log: "System", provider: "srv", id: 2013, level: "Warning", text: ([drive]) => `The ${drive} disk is at or near capacity. You may need to delete some files.` },
  "disk.cleanup": { log: "Application", provider: "Microsoft-Windows-DeliveryOptimization", id: 1, level: "Information", text: ([gb]) => `Cleared ${gb} GB from the Delivery Optimization cache.` },
  "sec.4720": sec(4720, "A user account was created.", "New account"),
  "sec.4722": sec(4722, "A user account was enabled.", "Target account"),
  "sec.4725": sec(4725, "A user account was disabled.", "Target account"),
  "sec.4726": sec(4726, "A user account was deleted.", "Target account"),
  "sec.4724": sec(4724, "An attempt was made to reset an account's password.", "Target account"),
  "sec.4738": sec(4738, "A user account was changed.", "Target account"),
  "sec.4740": sec(4740, "A user account was locked out.", "Account"),
  "sec.4767": sec(4767, "A user account was unlocked.", "Target account"),
  "sec.4728": sec(4728, "A member was added to a security-enabled global group.", "Member"),
  "sec.4729": sec(4729, "A member was removed from a security-enabled global group.", "Member"),
  "sec.4732": sec(4732, "A member was added to a security-enabled local group.", "Member"),
  "sec.4733": sec(4733, "A member was removed from a security-enabled local group.", "Member"),
  "sec.4756": sec(4756, "A member was added to a security-enabled universal group.", "Member"),
  "sec.4757": sec(4757, "A member was removed from a security-enabled universal group.", "Member"),
};

export interface RenderedEvent {
  seq: number;
  at: string;
  computerId: string;
  machineName: string;
  logName: string;
  providerName: string;
  id: number;
  level: EventLevel;
  levelValue: number;
  message: string;
}

const LEVEL_VALUE: Record<EventLevel, number> = { Error: 2, Warning: 3, Information: 4 };

export function renderEvent(world: World, e: WinEventRecord): RenderedEvent {
  const t = EVENT_TEMPLATES[e.key];
  const c = world.computers[e.computerId];
  const machineName = c?.dnsHostName ?? e.computerId;
  if (!t) return { seq: e.seq, at: e.at, computerId: e.computerId, machineName, logName: "Application", providerName: "Unknown", id: 0, level: "Information", levelValue: 4, message: e.params.join(" ") };
  return { seq: e.seq, at: e.at, computerId: e.computerId, machineName, logName: t.log, providerName: t.provider, id: t.id, level: t.level, levelValue: LEVEL_VALUE[t.level], message: t.text(e.params) };
}

export function eventsFor(world: World, computerId: string): RenderedEvent[] {
  const own = (world.events ?? []).filter((e) => e.computerId === computerId);
  const device = (world.endpoints?.events?.[computerId] ?? []).map(([seq, at, key, ...params]): WinEventRecord => ({ seq, at: new Date(at * 1000).toISOString(), computerId, key, params }));
  return [...own, ...device].sort((a, b) => a.seq - b.seq).map((e) => renderEvent(world, e)).reverse();
}

function isClientDevice(c: ComputerObject): boolean {
  return c.role === "Workstation" || c.role === "Laptop";
}

/** Append an event to a draft world (the caller owns draft.events), trimming the oldest past the cap. */
export function appendEvent(draft: World, computerId: string, key: string, params: string[], at: string): void {
  const c = draft.computers[computerId];
  if (!c) return;
  draft.eventSeq = (draft.eventSeq ?? 0) + 1;
  const record = { seq: draft.eventSeq, at, computerId, key, params };
  // Workstations and laptops log to their own per-device store (copy-on-write), so a policy
  // change that touches every device can't push server and domain controller events out.
  const store = draft.endpoints?.events;
  if (isClientDevice(c) && store && typeof store === "object" && !Array.isArray(store)) {
    const list = [...(store[computerId] ?? []), [record.seq, Math.floor(Date.parse(at) / 1000), key, ...params] as DeviceEvent];
    draft.endpoints = { ...draft.endpoints, events: { ...store, [computerId]: list.length > DEVICE_EVENT_CAP ? list.slice(list.length - DEVICE_EVENT_CAP) : list } };
    return;
  }
  draft.events.push(record);
  if (draft.events.length > EVENT_CAP) draft.events.splice(0, draft.events.length - EVENT_CAP);
}

export function pdc(world: World): ComputerObject | undefined {
  return computerByName(world, world.domain.pdcEmulator) ?? domainControllers(world)[0];
}

export const START_TYPE_TEXT: Record<StartType, string> = { Automatic: "auto start", Manual: "demand start", Disabled: "disabled" };
