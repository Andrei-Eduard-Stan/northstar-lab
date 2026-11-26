// Builds the Phase 2 infrastructure for a world: subnets and addresses, the
// northstar.test DNS zone, and a short seeded event history. Deterministic:
// the same world and time always produce the same infrastructure, whether the
// world is new or an older saved lab being upgraded.

import { accountState } from "./directory";
import { appendEvent, assignAddresses, BASE_SUBNETS, computerByName, domainControllers, isServerRole, hostRole, pdc } from "./infra";
import type { DnsRecord, World } from "./types";
import { iso, MS_PER_DAY, MS_PER_HOUR } from "./util";

function baselineRecords(world: World, nowMs: number): DnsRecord[] {
  const zone = world.domain.dnsRoot;
  const records: DnsRecord[] = [];
  const add = (name: string, type: DnsRecord["type"], data: string, dynamic: boolean, ttl: number, ageDays: number) => {
    records.push({ id: `rr-${records.length + 1}`, zone, name, type, data, ttl, dynamic, created: iso(nowMs - ageDays * MS_PER_DAY) });
  };
  const dcs = domainControllers(world);
  for (const dc of dcs) add("@", "NS", dc.dnsHostName, false, 3600, 1400);
  for (const c of Object.values(world.computers).sort((a, b) => a.cn.localeCompare(b.cn))) {
    if (c.ipv4 && isServerRole(hostRole(c))) add(c.cn.toLowerCase(), "A", c.ipv4, true, 1200, 9);
  }
  for (const dc of dcs) add("_ldap._tcp", "SRV", `0 100 389 ${dc.dnsHostName}`, true, 600, 9);
  for (const dc of dcs) add("_kerberos._tcp", "SRV", `0 100 88 ${dc.dnsHostName}`, true, 600, 9);
  const alias = (name: string, cn: string) => {
    const target = computerByName(world, cn);
    if (target) add(name, "CNAME", target.dnsHostName, false, 3600, 700);
  };
  alias("files", "NS-FS01");
  alias("hr", "NS-APP01");
  alias("print", "NS-PRT01");
  return records;
}

/** Adds (or rebuilds) subnets, addresses, the DNS zone and seed events. */
export function addInfrastructure(world: World, nowMs: number): void {
  world.subnets = BASE_SUBNETS.map((s) => ({ ...s }));
  world.hosts = world.hosts ?? {};
  assignAddresses(world);
  world.dnsZones = [{ name: world.domain.dnsRoot, adIntegrated: true, dynamicUpdate: "Secure" }];
  world.dnsRecords = baselineRecords(world, nowMs);
  world.events = [];
  world.eventSeq = 0;

  const pending: { at: number; computerId: string; key: string; params: string[] }[] = [];
  const bootAt = nowMs - 9 * MS_PER_DAY - 2 * MS_PER_HOUR;
  for (const c of Object.values(world.computers).sort((a, b) => a.cn.localeCompare(b.cn))) {
    if (!isServerRole(hostRole(c))) continue;
    pending.push({ at: bootAt + pending.length * 4 * 60_000, computerId: c.id, key: "sys.boot", params: [] });
  }
  const dc = pdc(world);
  if (dc) {
    for (const user of Object.values(world.users)) {
      if (!user.lockoutTime || !accountState(world, user, nowMs).lockedOut) continue;
      const device = Object.values(world.computers).find((c) => c.managedById === user.id);
      pending.push({ at: Date.parse(user.lockoutTime), computerId: dc.id, key: "sec.4740", params: ["NT AUTHORITY\\SYSTEM", `${world.domain.netbios}\\${user.sam}`, `Caller computer: ${device?.cn ?? "unknown"}.`] });
    }
    for (const entry of world.audit) {
      if (entry.source !== "JML automation" || entry.operation !== "Set-ADUser" || entry.outcome !== "Success") continue;
      pending.push({ at: Date.parse(entry.at), computerId: dc.id, key: "sec.4738", params: [`${world.domain.netbios}\\${entry.actor}`, `${world.domain.netbios}\\${entry.target}`] });
    }
  }
  pending.sort((a, b) => a.at - b.at || a.computerId.localeCompare(b.computerId));
  for (const e of pending) appendEvent(world, e.computerId, e.key, e.params, iso(e.at));
}
