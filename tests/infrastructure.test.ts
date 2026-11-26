// Phase 2: services, host firewalls, DNS, connectivity, remoting, event logs,
// device diagnostics, the domain controller dependency chain, the INC-002 and
// INC-003 scenarios, and upgrading labs saved before the infrastructure layer.

import { describe, expect, test } from "bun:test";
import { WORLD_SCHEMA } from "../src/lab/types";
import { evaluateShareAccess, evaluateSignIn } from "../src/lab/access";
import { userBySam } from "../src/lab/directory";
import { LabEngine } from "../src/lab/engine";
import { generateWorld } from "../src/lab/generate";
import { computerByName, diagnoseComputer, eventsFor, findService, resolveName, SUBNET_PROBES, testConnection } from "../src/lab/infra";
import type { PersonaId } from "../src/lab/permissions";
import { createMemoryStorage } from "../src/lab/storage";
import { makeLab, NOW, ps, SEED } from "./support";

function lab(persona: PersonaId = "support") {
  const l = makeLab();
  l.engine.setPersona(persona);
  l.session.interp.refreshIdentity();
  return l;
}

const UI = { source: "Directory UI" } as const;

describe("baseline infrastructure", () => {
  test("every computer has a unique address and servers are in DNS", () => {
    const { engine } = lab();
    const w = engine.world;
    const ips = Object.values(w.computers).map((c) => c.ipv4);
    expect(ips.every(Boolean)).toBe(true);
    expect(new Set(ips).size).toBe(ips.length);
    const admin = engine.adminEndpoint();
    expect(resolveName(w, "ns-fs01", admin).addresses).toEqual(["10.10.10.20"]);
    expect(resolveName(w, "hr.northstar.test", admin).addresses).toEqual(["10.10.10.30"]);
    expect(resolveName(w, "_ldap._tcp.northstar.test", admin, "SRV").answers.length).toBe(2);
  });

  test("the infrastructure scenarios are planted, and INC-001 still works as before", () => {
    const { engine } = lab();
    const w = engine.world;
    expect(Object.keys(w.tickets).sort()).toEqual(["INC-001", "INC-002", "INC-003", "INC-004", "INC-005", "INC-006", "INC-007", "INC-008", "INC-009", "INC-010", "INC-011", "INC-012", "INC-013"]);
    const pshah = userBySam(w, "pshah");
    expect(evaluateShareAccess(w, pshah?.id ?? "", "share-finance", NOW).level).toBe("Modify");
  });

  test("generation is deterministic, including the infrastructure", () => {
    expect(JSON.stringify(generateWorld(SEED, NOW))).toBe(JSON.stringify(generateWorld(SEED, NOW)));
  });
});

describe("4. a firewall rule change shows up in connectivity diagnostics", () => {
  test("disabling SMB-In on NS-FS01 breaks port 445 and share access; enabling restores both", () => {
    const { engine, session } = lab("infra");
    const fs = computerByName(engine.world, "NS-FS01");
    const pshah = userBySam(engine.world, "pshah");
    expect(ps(session, "(Test-NetConnection NS-FS01 -Port 445).TcpTestSucceeded").out).toEqual(["True"]);
    expect(ps(session, "Disable-NetFirewallRule -DisplayName 'File and Printer Sharing (SMB-In)' -CimSession NS-FS01").errors).toEqual([]);
    const blocked = ps(session, "Test-NetConnection NS-FS01 -Port 445");
    expect(blocked.text).toContain("TCP connect to (10.10.10.20 : 445) failed");
    expect(blocked.text).toMatch(/TcpTestSucceeded\s*:\s*False/);
    const access = evaluateShareAccess(engine.world, pshah?.id ?? "", "share-finance", NOW);
    expect(access.level).toBe("None");
    expect(access.summary).toContain("network path was not found");
    expect(diagnoseComputer(engine.world, fs?.id ?? "", NOW).status).toBe("Failed");
    ps(session, "Enable-NetFirewallRule -DisplayName 'File and Printer Sharing (SMB-In)' -CimSession NS-FS01");
    expect(ps(session, "(Test-NetConnection NS-FS01 -Port 445).TcpTestSucceeded").out).toEqual(["True"]);
    expect(evaluateShareAccess(engine.world, pshah?.id ?? "", "share-finance", NOW).level).toBe("Modify");
    const fwEvents = eventsFor(engine.world, fs?.id ?? "").filter((e) => e.id === 2005);
    expect(fwEvents.length).toBe(2);
  });

  test("a block rule beats an allow rule, and turning the firewall off opens everything", () => {
    const { engine, session } = lab("infra");
    ps(session, "New-NetFirewallRule -DisplayName 'Block SMB' -Direction Inbound -Protocol TCP -LocalPort 445 -Action Block -CimSession NS-FS01");
    expect(ps(session, "(Test-NetConnection NS-FS01 -Port 445).TcpTestSucceeded").out).toEqual(["False"]);
    ps(session, "Remove-NetFirewallRule -DisplayName 'Block SMB' -CimSession NS-FS01");
    expect(ps(session, "(Test-NetConnection NS-FS01 -Port 445).TcpTestSucceeded").out).toEqual(["True"]);
    const sql = computerByName(engine.world, "NS-SQL01");
    engine.setFirewallProfile(sql?.id ?? "", false, UI);
    expect(ps(session, "Invoke-Command NS-APP01 { (Test-NetConnection NS-SQL01 -Port 1433).TcpTestSucceeded }").out).toEqual(["True"]);
  });
});

describe("5. a stopped service is detected by device diagnostics", () => {
  test("stopping the Print Spooler fails NS-PRT01's diagnostics and logs 7036", () => {
    const { engine } = lab("infra");
    const prt = computerByName(engine.world, "NS-PRT01");
    engine.controlService(prt?.id ?? "", "Spooler", "stop", UI);
    const diagnosis = engine.diagnose(prt?.id ?? "", UI);
    expect(diagnosis.status).toBe("Failed");
    expect(diagnosis.findings.some((f) => f.severity === "error" && f.detail.includes("Print Spooler (Spooler) is set to start automatically"))).toBe(true);
    expect(eventsFor(engine.world, prt?.id ?? "")[0].message).toBe("The Print Spooler service entered the stopped state.");
    expect(engine.world.audit.at(-1)?.operation).toBe("Test-LabDevice");
  });

  test("Test-LabDevice reports the failure from the console", () => {
    const { engine, session } = lab("infra");
    const prt = computerByName(engine.world, "NS-PRT01");
    engine.controlService(prt?.id ?? "", "Spooler", "stop", UI);
    const out = ps(session, "Test-LabDevice NS-PRT01");
    expect(out.host[0]).toContain("NS-PRT01: Failed");
    expect(out.text).toContain("Print Spooler (Spooler) is set to start automatically but isn't running.");
  });
});

describe("services", () => {
  test("dependents need -Force; restart brings them back", () => {
    const { session } = lab("infra");
    expect(ps(session, "Invoke-Command NS-SQL01 { Stop-Service MSSQLSERVER }").errors[0]).toContain("because it has dependent services");
    ps(session, "Invoke-Command NS-SQL01 { Restart-Service MSSQLSERVER -Force }");
    expect(ps(session, "Invoke-Command NS-SQL01 { (Get-Service SQLSERVERAGENT).Status }").out).toEqual(["Running"]);
  });

  test("a disabled service account stops the service starting, and the failure is logged", () => {
    const { engine, session } = lab("global");
    const sql = computerByName(engine.world, "NS-SQL01");
    ps(session, "Invoke-Command NS-SQL01 { Stop-Service MSSQLSERVER -Force }; Disable-ADAccount svc-sql");
    const start = ps(session, "Invoke-Command NS-SQL01 { Start-Service MSSQLSERVER }");
    expect(start.errors[0]).toContain("logon failure");
    expect(findService(engine.world, sql?.id ?? "", "MSSQLSERVER")?.status).toBe("Stopped");
    expect(eventsFor(engine.world, sql?.id ?? "")[0].id).toBe(7000);
    expect(engine.world.audit.at(-1)?.outcome).toBe("Failed");
  });

  test("Set-Service changes the startup type and a disabled service won't start", () => {
    const { session } = lab("infra");
    ps(session, "Invoke-Command NS-PRT01 { Set-Service Spooler -StartupType Disabled -Status Stopped }".replace("NS-PRT01", "10.10.10.40"));
    const start = ps(session, "Invoke-Command 10.10.10.40 { Start-Service Spooler }");
    expect(start.errors[0]).toContain("The service is disabled");
  });
});

describe("permissions for infrastructure", () => {
  test("the service desk manages client services but not servers, and a denial changes nothing", () => {
    const { engine } = lab("support");
    const prt = computerByName(engine.world, "NS-PRT01");
    const ws = Object.values(engine.world.computers).find((c) => c.role === "Workstation" && c.enabled && c.cn !== "NS-ADM01");
    expect(() => engine.controlService(prt?.id ?? "", "Spooler", "stop", UI)).toThrow("Insufficient access rights");
    expect(findService(engine.world, prt?.id ?? "", "Spooler")?.status).toBe("Running");
    expect(engine.world.audit.at(-1)?.outcome).toBe("Denied");
    expect(engine.controlService(ws?.id ?? "", "W32Time", "restart", UI)).toBeTruthy();
  });

  test("domain controllers need Domain Admins; DNS needs Infrastructure-Admins", () => {
    const { engine } = lab("infra");
    const dc = computerByName(engine.world, "NS-DC01");
    expect(() => engine.controlService(dc?.id ?? "", "DNS", "stop", UI)).toThrow("Insufficient access rights");
    expect(engine.addDnsRecord({ name: "intranet", type: "CNAME", data: "ns-app01" }, UI)).toBeTruthy();
    engine.setPersona("support");
    expect(() => engine.addDnsRecord({ name: "wiki", type: "CNAME", data: "ns-app01" }, UI)).toThrow("Manage DNS records");
  });

  test("remoting needs rights on the target", () => {
    const { session } = lab("support");
    expect(ps(session, "Invoke-Command NS-SQL01 { hostname }").errors[0]).toContain("Access is denied");
  });
});

describe("the domain controller dependency chain", () => {
  test("AD cmdlets need AD Web Services on a reachable DC", () => {
    const { session } = lab("global");
    ps(session, "Invoke-Command NS-DC01, NS-DC02 { Stop-Service ADWS }");
    expect(ps(session, "Get-ADUser pshah").errors[0]).toContain("Active Directory Web Services running");
    ps(session, "Invoke-Command NS-DC02 { Start-Service ADWS }");
    expect(ps(session, "(Get-ADUser pshah).SamAccountName").out).toEqual(["pshah"]);
  });

  test("no KDC means no logon servers; no NTDS means directory changes fail without changing anything", () => {
    const { engine, session } = lab("global");
    ps(session, "Invoke-Command NS-DC01, NS-DC02 { Stop-Service Kdc }");
    const pshah = userBySam(engine.world, "pshah");
    expect(evaluateSignIn(engine.world, pshah?.id ?? "", NOW).status).toBe("0xC000005E");
    ps(session, "Invoke-Command NS-DC01, NS-DC02 { Start-Service Kdc; Stop-Service NTDS -Force }");
    expect(() => engine.setAccountEnabled(pshah?.id ?? "", false, UI)).toThrow("The server is not operational");
    expect(userBySam(engine.world, "pshah")?.enabled).toBe(true);
  });

  test("with DNS down on both DCs names stop resolving", () => {
    const { session } = lab("global");
    ps(session, "Invoke-Command NS-DC01, NS-DC02 { Stop-Service DNS }");
    expect(ps(session, "Resolve-DnsName NS-FS01").errors[0]).toContain("timeout period expired");
    expect(ps(session, "Test-LabShareAccess pshah \\\\NS-FS01\\Finance | Select-Object -ExpandProperty EffectiveAccess").out).toEqual(["None"]);
  });
});

describe("DNS", () => {
  test("records can be added, resolved through CNAMEs and removed (with -Force)", () => {
    const { session } = lab("infra");
    ps(session, "Add-DnsServerResourceRecordCName -ZoneName northstar.test -Name intranet -HostNameAlias ns-app01.northstar.test -ComputerName NS-DC01");
    const answer = ps(session, "Resolve-DnsName intranet | Select-Object -ExpandProperty Type");
    expect(answer.out).toEqual(["CNAME", "A"]);
    expect(ps(session, "Add-DnsServerResourceRecordA -ZoneName northstar.test -Name intranet -IPv4Address 10.10.10.99 -ComputerName NS-DC01").errors[0]).toContain("CNAME");
    expect(ps(session, "Remove-DnsServerResourceRecord -ZoneName northstar.test -Name intranet -RRType CNAME -ComputerName NS-DC01").errors[0]).toContain("Confirmation needed");
    ps(session, "Remove-DnsServerResourceRecord -ZoneName northstar.test -Name intranet -RRType CNAME -ComputerName NS-DC01 -Force");
    expect(ps(session, "Resolve-DnsName intranet").errors[0]).toContain("DNS name does not exist");
  });

  test("DnsServer cmdlets need a DNS server, and client records are dynamic", () => {
    const { engine, session } = lab("infra");
    expect(ps(session, "Get-DnsServerZone").errors[0]).toContain("doesn't run the DNS Server service");
    const ws = Object.values(engine.world.computers).find((c) => c.role === "Workstation" && c.cn !== "NS-ADM01");
    expect(() => engine.removeDnsRecord(`dyn-${ws?.id}`, UI)).toThrow("registered by the computer itself");
  });
});

describe("remoting", () => {
  test("remote blocks don't see local variables; $using: and -ArgumentList pass values", () => {
    const { session } = lab("infra");
    const out = ps(session, "$svc = 'W32Time'; Invoke-Command NS-SQL01 { \"[$svc]\"; $using:svc; $env:COMPUTERNAME; $args[0] } -ArgumentList 42");
    expect(out.out).toEqual(["[]", "W32Time", "NS-SQL01", "42"]);
    expect(ps(session, "$env:COMPUTERNAME").out).toEqual(["NS-ADM01"]);
  });

  test("remote output carries PSComputerName", () => {
    const { session } = lab("infra");
    expect(ps(session, "Invoke-Command NS-SQL01, NS-FS01 { Get-Service W32Time } | Select-Object -ExpandProperty PSComputerName").out).toEqual(["NS-SQL01", "NS-FS01"]);
  });
});

describe("event logs", () => {
  test("directory changes write Windows security events on the PDC emulator", () => {
    const { engine, session } = lab("support");
    ps(session, "Add-ADGroupMember -Identity Finance-Staff -Members dokafor; Disable-ADAccount gphillips");
    const dc = computerByName(engine.world, "NS-DC01");
    const ids = eventsFor(engine.world, dc?.id ?? "").slice(0, 2).map((e) => e.id);
    expect(ids).toEqual([4725, 4728]);
    expect(ps(session, "Get-WinEvent -FilterHashtable @{ LogName = 'Security'; Id = 4728 } -ComputerName NS-DC01").errors[0]).toContain("Access is denied");
  });
});

describe("INC-002: HR system can't reach its database", () => {
  test("only a fix verified from the application server resolves it", () => {
    const { engine, session } = lab("support");
    engine.startTicket("INC-002", { source: "Service Desk" });
    expect(engine.resolveTicket("INC-002", "Checked", { source: "Service Desk" }).resolved).toBe(false);
    expect(ps(session, "Enable-NetFirewallRule -DisplayName 'SQL Server (TCP-In)' -CimSession NS-SQL01").errors[0]).toContain("Access is denied");
    engine.setPersona("infra");
    session.interp.refreshIdentity();
    ps(session, "Enable-NetFirewallRule -DisplayName 'SQL Server (TCP-In)' -CimSession NS-SQL01");
    expect(ps(session, "(Test-NetConnection NS-SQL01 -Port 1433).TcpTestSucceeded").out).toEqual(["False"]);
    const early = engine.resolveTicket("INC-002", "Rule enabled", { source: "Service Desk" });
    expect(early.checks.map((c) => c.passed)).toEqual([true, false]);
    expect(ps(session, "Invoke-Command NS-APP01 { (Test-NetConnection NS-SQL01 -Port 1433).TcpTestSucceeded }").out).toEqual(["True"]);
    engine.addTicketNote("INC-002", "Re-enabled the scoped SQL rule disabled by CHG-4471.", { source: "Service Desk" });
    const done = engine.resolveTicket("INC-002", "Re-enabled SQL Server (TCP-In) on NS-SQL01.", { source: "Service Desk" });
    expect(done.resolved).toBe(true);
    expect(done.ticket.resolution?.review.some((r) => r.title === "Scoped rule restored")).toBe(true);
  });

  test("turning the firewall off is flagged in the review", () => {
    const { engine, session } = lab("infra");
    engine.startTicket("INC-002", { source: "Service Desk" });
    ps(session, "Set-NetFirewallProfile -Enabled False -CimSession NS-SQL01 -Confirm:$false");
    ps(session, "Invoke-Command NS-APP01 { Test-NetConnection NS-SQL01 -Port 1433 }");
    const done = engine.resolveTicket("INC-002", "Firewall off", { source: "Service Desk" });
    expect(done.resolved).toBe(true);
    expect(done.ticket.resolution?.review.some((r) => r.title === "Firewall turned off on NS-SQL01")).toBe(true);
  });
});

describe("INC-003: printing fails after the print server moved", () => {
  test("removing the stale static record lets NS-PRT01 register itself", () => {
    const { engine, session } = lab("support");
    engine.startTicket("INC-003", { source: "Service Desk" });
    expect(resolveName(engine.world, "ns-prt01", SUBNET_PROBES[0]).addresses).toEqual(["10.10.20.40"]);
    expect(ps(session, "Test-NetConnection NS-PRT01 -Port 445 -InformationLevel Quiet").out).toEqual(["False"]);
    engine.setPersona("infra");
    session.interp.refreshIdentity();
    ps(session, "Remove-DnsServerResourceRecord -ZoneName northstar.test -Name ns-prt01 -RRType A -ComputerName NS-DC01 -Force");
    expect(resolveName(engine.world, "ns-prt01", SUBNET_PROBES[0]).addresses).toEqual(["10.10.10.40"]);
    ps(session, "Test-NetConnection NS-PRT01 -Port 445");
    const done = engine.resolveTicket("INC-003", "Removed the stale static A record.", { source: "Service Desk" });
    expect(done.resolved).toBe(true);
    expect(done.ticket.resolution?.review.some((r) => r.title === "Stale static record removed")).toBe(true);
  });

  test("correcting the record in the UI also works", () => {
    const { engine } = lab("infra");
    engine.startTicket("INC-003", { source: "Service Desk" });
    const record = engine.world.dnsRecords.find((r) => r.name === "ns-prt01" && r.type === "A");
    engine.updateDnsRecord(record?.id ?? "", { data: "10.10.10.40" }, UI);
    const prt = computerByName(engine.world, "NS-PRT01");
    expect(testConnection(engine.world, SUBNET_PROBES[0], "ns-prt01", 445).tcpSucceeded).toBe(true);
    engine.testNetConnection(null, "NS-PRT01", 445, { source: "Infrastructure" });
    expect(engine.resolveTicket("INC-003", "Fixed the record.", { source: "Service Desk" }).resolved).toBe(true);
    expect(prt?.ipv4).toBe("10.10.10.40");
  });
});

describe("lab faults and upgrades", () => {
  test("a crashed service logs 7034 and stops its dependents", () => {
    const { engine } = lab();
    const sql = computerByName(engine.world, "NS-SQL01");
    engine.injectInfraFault("crashService", sql?.id ?? "", "MSSQLSERVER");
    expect(findService(engine.world, sql?.id ?? "", "SQLSERVERAGENT")?.status).toBe("Stopped");
    expect(eventsFor(engine.world, sql?.id ?? "").some((e) => e.id === 7034)).toBe(true);
    expect(engine.world.audit.at(-1)?.source).toBe("Lab Control");
  });

  test("a lab saved before the infrastructure layer is upgraded in place and re-saved", () => {
    const legacy = JSON.parse(JSON.stringify(generateWorld(SEED, NOW)));
    for (const key of ["subnets", "hosts", "dnsZones", "dnsRecords", "events", "eventSeq", "entra", "azure"]) delete legacy[key];
    for (const c of Object.values(legacy.computers) as { ipv4?: string }[]) delete c.ipv4;
    for (const id of ["INC-002", "INC-003", "INC-004", "INC-005", "INC-006"]) delete legacy.tickets[id];
    legacy.schema = 1;
    legacy.users[Object.keys(legacy.users)[0]].description = "kept from the old save";
    const storage = createMemoryStorage();
    storage.data.set("test:records", JSON.stringify({ schema: 1, rev: 3, savedAt: new Date(NOW).toISOString(), world: legacy }));
    storage.data.set("test:records:rev", "3");
    const engine = new LabEngine({ storage, clock: () => NOW, seed: SEED });
    expect(engine.loadIssue).toBeNull();
    expect(engine.world.schema).toBe(WORLD_SCHEMA);
    expect(Object.values(engine.world.computers).every((c) => c.ipv4)).toBe(true);
    expect(Object.keys(engine.world.tickets).sort()).toEqual(["INC-001", "INC-002", "INC-003", "INC-004", "INC-005", "INC-006", "INC-007", "INC-008", "INC-009", "INC-010", "INC-011", "INC-012", "INC-013"]);
    expect(engine.world.users[Object.keys(legacy.users)[0]].description).toBe("kept from the old save");
    expect(engine.world.entra.sync.runs[0]?.status).toBe("success");
    expect(JSON.parse(storage.data.get("test:records") ?? "{}").schema).toBe(WORLD_SCHEMA);
  });
});
