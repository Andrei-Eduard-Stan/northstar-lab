// Troubleshooting scenarios. A scenario plants a root cause in the shared
// world, raises a ticket that describes only the symptoms, and judges the
// outcome from resulting state plus the audit trail, never from a button.

import { evaluateShareAccess, levelRank } from "./access";
import { directGroups, groupBySam, transitiveGroups, userBySam } from "./directory";
import { appendEvent, computerByName, endpointOf, firewallEnabled, firewallRulesOf, resolveName, SUBNET_PROBES, testConnection } from "./infra";
import { ADVANCED_SCENARIO_DEFINITIONS } from "./advanced-scenarios";
import { CLOUD_SCENARIO_DEFINITIONS } from "./cloud-scenarios";
import { ENDPOINT_SCENARIO_DEFINITIONS } from "./endpoint-scenarios";
import { analystEntries, firstPerson, newTicket, plantAudit, workNoteReview, type ScenarioDefinition } from "./scenario-kit";
import type { AuditEntry, ReviewItem, Ticket, World } from "./types";

import { iso, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from "./util";

export type { ScenarioDefinition } from "./scenario-kit";
export { analystEntries } from "./scenario-kit";

const FINANCE_SHARE = "share-finance";
const OPERATIONS_SHARE = "share-operations";

function replaceGroupMembers(draft: World, sam: string, update: (ids: string[]) => string[]) {
  const group = groupBySam(draft, sam);
  if (!group) return;
  const next = update(group.memberIds);
  if (next.length === group.memberIds.length && next.every((id, i) => id === group.memberIds[i])) return;
  draft.groups[group.id] = { ...group, memberIds: next };
}

const shareAccessScenario: ScenarioDefinition = {
  id: "inc-001",
  ticketId: "INC-001",
  title: "Access denied on the Finance shared drive after a team move",
  skills: ["Group membership", "Nested groups (AGDLP)", "NTFS permissions", "Verification"],
  hints: [
    "Compare Daniel with a colleague who can open the share. Which groups give access to \\\\NS-FS01\\Finance?",
    "Read the share's NTFS permissions (Get-Acl, or the Finance node in the access map), then follow each granted group back to its members.",
    "Check Daniel's own group memberships (Get-ADPrincipalGroupMembership). Did they change when he moved team?",
  ],
  setup(draft, nowMs) {
    const daniel = userBySam(draft, "dokafor");
    const apLead = Object.values(draft.users).find(
      (u) => u.title === "Accounts Payable Lead" && u.parentId === "ou-staff-finance",
    );
    if (!daniel) throw new Error("Daniel Okafor's account (dokafor) no longer exists. Reset the lab to restore it.");
    draft.users[daniel.id] = {
      ...daniel,
      parentId: "ou-staff-finance",
      department: "Finance",
      title: "Accounts Payable Analyst",
      managerId: apLead?.id ?? daniel.managerId,
      enabled: true,
      lockoutTime: null,
      badPwdCount: 0,
      accountExpires: null,
      pwdLastSet: iso(nowMs - 21 * MS_PER_DAY),
      modified: iso(nowMs - 3 * MS_PER_DAY),
    };
    for (const sam of ["Finance-Staff", "Finance-Share-RW", "Finance-Share-RO", "Finance-Payroll", "Payroll-Share-RW"]) {
      replaceGroupMembers(draft, sam, (ids) => ids.filter((id) => id !== daniel.id));
    }
    replaceGroupMembers(draft, "Operations-Staff", (ids) => (ids.includes(daniel.id) ? ids : [...ids, daniel.id]));
    const created = iso(nowMs - 47 * MS_PER_MINUTE);
    draft.tickets["INC-001"] = {
      id: "INC-001",
      scenarioId: "inc-001",
      title: "Access denied on the Finance shared drive after team move",
      description:
        "Hi IT, I moved over to the Accounts Payable team in Finance on Monday. When I open the S: drive (\\\\NS-FS01\\Finance) I get \"Access is denied\". Priya on my team can open it without any problem. I need to get supplier invoices processed before month-end on Friday.\n\nThanks, Daniel",
      reporterId: daniel.id,
      affectedIds: [daniel.id],
      priority: "P3",
      impact: "Single user",
      urgency: "Medium",
      category: "Access / File share",
      channel: "Self-service portal",
      status: "New",
      created,
      updated: created,
      notes: [{ at: created, author: "Service desk portal", kind: "system", text: "Logged via self-service portal." }],
      hintsRevealed: 0,
      startedSeq: draft.auditSeq,
    };
  },
  verify(world, ticket, nowMs) {
    const daniel = userBySam(world, "dokafor");
    if (!daniel) {
      return [
        { id: "access", label: "Daniel can open and save files on \\\\NS-FS01\\Finance", passed: false, evidence: "Daniel's account no longer exists." },
        { id: "verified", label: "Access was verified after work started", passed: false, evidence: "Daniel's account no longer exists." },
      ];
    }
    const access = evaluateShareAccess(world, daniel.id, FINANCE_SHARE, nowMs);
    const accessOk = levelRank(access.level) >= levelRank("Modify");
    const tests = analystEntries(world, ticket).filter(
      (e) =>
        e.operation === "Test-LabShareAccess" &&
        e.data?.userId === daniel.id &&
        e.data?.shareId === FINANCE_SHARE &&
        (e.data?.level === "Modify" || e.data?.level === "FullControl"),
    );
    const lastTest = tests.at(-1);
    return [
      {
        id: "access",
        label: "Daniel can open and save files on \\\\NS-FS01\\Finance",
        passed: accessOk,
        evidence: accessOk ? access.summary : "Daniel still cannot save files on the Finance share.",
      },
      {
        id: "verified",
        label: "Access was verified after work started",
        passed: Boolean(lastTest),
        evidence: lastTest
          ? `Access test at ${new Date(lastTest.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} from ${lastTest.source} returned ${String(lastTest.data?.level)}.`
          : "No successful access test for Daniel on \\\\NS-FS01\\Finance since work started.",
      },
    ];
  },
  review(world, ticket, nowMs) {
    const items: ReviewItem[] = [];
    const daniel = userBySam(world, "dokafor");
    items.push({
      tone: "info",
      title: "Root cause",
      detail:
        "Daniel moved from Operations to Finance. The joiner-mover-leaver job updated his department, title, manager and OU, but not his groups: he was still in Operations-Staff and not in Finance-Staff. Finance-Staff is nested in Finance-Share-RW, which the Finance folder's NTFS permissions grant Modify.",
    });
    if (daniel) {
      const direct = directGroups(world, daniel.id).map((g) => g.sam);
      if (direct.includes("Finance-Staff")) {
        items.push({
          tone: "good",
          title: "Access granted through the role group",
          detail: "Daniel is in Finance-Staff, so access follows his role (account → global group → domain local group → permission).",
        });
      } else if (direct.includes("Finance-Share-RW")) {
        items.push({
          tone: "attention",
          title: "Direct membership of a resource group",
          detail:
            "Daniel was added straight to Finance-Share-RW. It works, but access granted outside the role groups is hard to review. Add people to Finance-Staff, which is already nested in Finance-Share-RW.",
        });
      }
      const all = transitiveGroups(world, daniel.id).map((g) => g.group.sam);
      if (all.includes("Operations-Staff")) {
        const ops = evaluateShareAccess(world, daniel.id, OPERATIONS_SHARE, nowMs);
        items.push({
          tone: "attention",
          title: "Previous team's access remains",
          detail: `Daniel is still in Operations-Staff, so he keeps ${ops.level} access to \\\\NS-FS01\\Operations. Remove the old role group when someone changes team.`,
        });
      } else {
        items.push({ tone: "good", title: "Previous team's access removed", detail: "Daniel is no longer in Operations-Staff." });
      }
      const payroll = evaluateShareAccess(world, daniel.id, "share-payroll", nowMs);
      if (levelRank(payroll.level) > 0) {
        items.push({
          tone: "attention",
          title: "More access than the role needs",
          detail: `Daniel can now reach \\\\NS-FS01\\Payroll (${payroll.level}). Accounts Payable doesn't need payroll data.`,
        });
      }
    }
    const notes = ticket.notes.filter((n) => n.kind === "work");
    items.push(
      notes.length > 0
        ? { tone: "good", title: "Work notes recorded", detail: `${notes.length} work note${notes.length === 1 ? "" : "s"} on the ticket.` }
        : { tone: "attention", title: "No work note", detail: "A short note of cause and fix helps the next analyst and the audit trail." },
    );
    items.push({
      tone: "info",
      title: "Hints used",
      detail: `${ticket.hintsRevealed} of ${shareAccessScenario.hints.length}.`,
    });
    return items;
  },
};

function connectionTests(world: World, ticket: Ticket, match: (data: NonNullable<AuditEntry["data"]>) => boolean): AuditEntry[] {
  return analystEntries(world, ticket).filter((e) => (e.operation === "Test-NetConnection" || e.operation === "Test-Connection") && e.outcome === "Success" && e.data !== undefined && match(e.data));
}

const SQL_RULE = "SQL-Server-TCP-In";

const sqlFirewallScenario: ScenarioDefinition = {
  id: "inc-002",
  ticketId: "INC-002",
  title: "HR system can't reach its database",
  skills: ["Connectivity testing", "Source perspective", "Host firewall rules", "Escalation"],
  hints: [
    "The site loads but its database calls fail. Which server holds the HR database, and can the HR application server reach it? Test from NS-APP01 itself: Invoke-Command -ComputerName NS-APP01 { Test-NetConnection NS-SQL01 -Port 1433 }.",
    "If SQL Server is running but the port doesn't answer, read NS-SQL01's inbound firewall rules (Infrastructure page, or Get-NetFirewallRule -CimSession NS-SQL01) and its firewall event log.",
    "Server firewall rules are delegated to Infrastructure-Admins and Security-Operations, not the service desk. Switch persona, then re-enable the rule that was changed rather than opening the port to every network.",
  ],
  setup(draft, nowMs) {
    const sql = computerByName(draft, "NS-SQL01");
    const app = computerByName(draft, "NS-APP01");
    if (!sql || !app) throw new Error("NS-SQL01 or NS-APP01 no longer exists. Reset the lab to restore them.");
    const host = { ...(draft.hosts[sql.id] ?? {}) };
    host.rules = { ...(host.rules ?? {}), [SQL_RULE]: { enabled: false } };
    host.customRules = (host.customRules ?? []).filter((r) => !/(^|,)\s*1433\s*(,|$)/.test(r.localPorts));
    delete host.firewallEnabled;
    host.online = true;
    if (host.services) {
      const services = { ...host.services };
      delete services.mssqlserver;
      delete services.sqlserveragent;
      host.services = services;
    }
    draft.hosts[sql.id] = host;
    const appHost = { ...(draft.hosts[app.id] ?? {}), online: true };
    if (appHost.services) {
      const services = { ...appHost.services };
      delete services.northstarhr;
      appHost.services = services;
    }
    draft.hosts[app.id] = appHost;

    const changeAt = nowMs - 14 * MS_PER_HOUR;
    plantAudit(draft, {
      at: iso(changeAt),
      actor: "sec-admin",
      persona: "Security Administrator",
      source: "PowerShell",
      operation: "Set-NetFirewallRule",
      target: `NS-SQL01: SQL Server (TCP-In)`,
      targetId: sql.id,
      outcome: "Success",
      message: "CHG-4471 server hardening baseline: disabled inbound rules not on the approved list.",
      changes: [{ attribute: "Enabled", before: "True", after: "False" }],
    });
    appendEvent(draft, sql.id, "fw.modify", ["SQL Server (TCP-In)", "Enabled = No", `${draft.domain.netbios}\\sec-admin`], iso(changeAt));
    for (let i = 1; i <= 3; i += 1) appendEvent(draft, app.id, "app.hr.sqlfail", ["NS-SQL01", "1433"], iso(changeAt + i * 3 * MS_PER_HOUR + 7 * MS_PER_MINUTE));

    const reporter = firstPerson(draft, "HR");
    const created = iso(nowMs - 35 * MS_PER_MINUTE);
    draft.tickets["INC-002"] = newTicket(draft, {
      id: "INC-002",
      scenarioId: "inc-002",
      title: "HR system: 'Cannot connect to the database'",
      description: `Since this morning the HR system (https://hr.northstar.test) shows "Cannot connect to the database" whenever I open an employee record. The home page loads, so the site itself is up. Payroll cut-off is tomorrow.\n\nThanks, ${reporter?.givenName ?? "HR team"}`,
      reporterId: reporter?.id ?? app.id,
      affectedIds: [app.id, sql.id],
      priority: "P2",
      impact: "Department",
      urgency: "High",
      category: "Application / Server",
      channel: "Phone",
      created,
    });
  },
  verify(world, ticket) {
    const sql = computerByName(world, "NS-SQL01");
    const app = computerByName(world, "NS-APP01");
    const from = app ? endpointOf(world, app.id) : null;
    if (!sql || !app || !from) {
      const evidence = "NS-SQL01 or NS-APP01 no longer exists.";
      return [
        { id: "reach", label: "NS-APP01 can reach SQL Server on NS-SQL01 (TCP 1433)", passed: false, evidence },
        { id: "verified", label: "Verified from the application server after work started", passed: false, evidence },
      ];
    }
    const result = testConnection(world, from, "ns-sql01", 1433);
    const tests = connectionTests(world, ticket, (d) => d.from === app.id && d.targetId === sql.id && d.port === 1433 && d.tcp === true);
    const last = tests.at(-1);
    return [
      {
        id: "reach",
        label: "NS-APP01 can reach SQL Server on NS-SQL01 (TCP 1433)",
        passed: result.tcpSucceeded === true,
        evidence: result.tcpSucceeded ? `TCP 1433 on ${result.remoteAddress} answers from ${from.ip}.` : "TCP 1433 on NS-SQL01 still doesn't answer from NS-APP01.",
      },
      {
        id: "verified",
        label: "Verified from the application server after work started",
        passed: Boolean(last),
        evidence: last
          ? `Test-NetConnection from NS-APP01 at ${new Date(last.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} (${last.source}) succeeded.`
          : "No successful connection test from NS-APP01 to NS-SQL01 port 1433 since work started. A test from your own workstation doesn't show what the application server sees.",
      },
    ];
  },
  review(world, ticket) {
    const items: ReviewItem[] = [
      {
        tone: "info",
        title: "Root cause",
        detail:
          "Change CHG-4471 applied a server hardening baseline overnight and disabled the 'SQL Server (TCP-In)' rule on NS-SQL01, which only allowed the server subnet (10.10.10.0/24). The HR application on NS-APP01 could no longer open TCP 1433. Tests from the admin workstation would have failed either way, because the rule never allowed that subnet.",
      },
    ];
    const sql = computerByName(world, "NS-SQL01");
    if (sql) {
      const rules = firewallRulesOf(world, sql.id);
      const original = rules.find((r) => r.id === SQL_RULE);
      if (!firewallEnabled(world, sql.id)) {
        items.push({ tone: "attention", title: "Firewall turned off on NS-SQL01", detail: "Turning the firewall off fixes the symptom by exposing every port on the database server. Turn it back on and re-enable the scoped rule." });
      }
      if (original?.enabled && original.action === "Allow") {
        items.push(
          original.remoteAddress === "10.10.10.0/24"
            ? { tone: "good", title: "Scoped rule restored", detail: "'SQL Server (TCP-In)' is enabled again and still only allows the server subnet." }
            : { tone: "attention", title: "Rule scope widened", detail: `'SQL Server (TCP-In)' now allows ${original.remoteAddress}. The database only needs the application server's subnet (10.10.10.0/24).` },
        );
      }
      const broad = rules.filter((r) => r.id !== SQL_RULE && r.enabled && r.action === "Allow" && r.protocol !== "ICMPv4" && /^any$/i.test(r.remoteAddress) && (/^any$/i.test(r.localPorts) || /(^|,)\s*1433\s*(,|$)/.test(r.localPorts)));
      for (const r of broad) items.push({ tone: "attention", title: "Extra rule opens SQL Server to every network", detail: `'${r.displayName}' allows ${r.localPorts === "Any" ? "every port" : `TCP ${r.localPorts}`} from any address. Remove it once the scoped rule is back.` });
    }
    items.push({ tone: "info", title: "Follow up the change", detail: "Ask the owner of CHG-4471 to add 'SQL Server (TCP-In)' to the approved list, or the next hardening run will disable it again." });
    return [...items, ...workNoteReview(ticket, sqlFirewallScenario.hints.length)];
  },
};

const OLD_PRINT_IP = "10.10.20.40";

const printDnsScenario: ScenarioDefinition = {
  id: "inc-003",
  ticketId: "INC-003",
  title: "Printing fails after the print server moved",
  skills: ["Name resolution", "DNS records", "Event logs", "Escalation"],
  hints: [
    "Can you reach NS-PRT01 at all? Compare what DNS returns (Resolve-DnsName NS-PRT01) with the address the server really has (Infrastructure page, Network tab).",
    "Read the record in the zone (Get-DnsServerResourceRecord -ZoneName northstar.test -Name ns-prt01 -ComputerName NS-DC01). Is it dynamic or static? NS-PRT01's System log may explain why it didn't update.",
    "DNS changes need the Infrastructure Administrator persona. Correct the record, or delete the stale static record so the server can register itself, then test the connection again.",
  ],
  setup(draft, nowMs) {
    const prt = computerByName(draft, "NS-PRT01");
    if (!prt?.ipv4) throw new Error("NS-PRT01 no longer exists. Reset the lab to restore it.");
    draft.dnsRecords = draft.dnsRecords.filter((r) => !(r.name === "ns-prt01" && (r.type === "A" || r.type === "CNAME")));
    draft.dnsRecords.push({ id: "rr-prt01-static", zone: draft.domain.dnsRoot, name: "ns-prt01", type: "A", data: OLD_PRINT_IP, ttl: 3600, dynamic: false, created: iso(nowMs - 410 * MS_PER_DAY) });
    const host = { ...(draft.hosts[prt.id] ?? {}), online: true };
    if (host.services) {
      const services = { ...host.services };
      delete services.spooler;
      delete services.lanmanserver;
      host.services = services;
    }
    draft.hosts[prt.id] = host;

    const moveAt = nowMs - 12 * MS_PER_HOUR;
    plantAudit(draft, {
      at: iso(moveAt),
      actor: "infra-admin",
      persona: "Infrastructure Administrator",
      source: "PowerShell",
      operation: "New-NetIPAddress",
      target: "NS-PRT01",
      targetId: prt.id,
      outcome: "Success",
      message: `CHG-4480 print server VLAN move: NS-PRT01 re-addressed from ${OLD_PRINT_IP} to ${prt.ipv4}.`,
      changes: [{ attribute: "IPv4Address", before: OLD_PRINT_IP, after: prt.ipv4 }],
    });
    appendEvent(draft, prt.id, "sys.boot", [], iso(moveAt + 6 * MS_PER_MINUTE));
    appendEvent(draft, prt.id, "dnsclient.refused", [prt.dnsHostName, prt.ipv4], iso(moveAt + 9 * MS_PER_MINUTE));

    const reporter = firstPerson(draft, "Finance", ["dokafor", "pshah"]);
    const created = iso(nowMs - 20 * MS_PER_MINUTE);
    draft.tickets["INC-003"] = newTicket(draft, {
      id: "INC-003",
      scenarioId: "inc-003",
      title: "Can't print: 'Windows can't connect to the printer'",
      description: `None of us on the Finance floor can print this morning. Adding the printer again gives "Windows can't connect to the printer" for \\\\NS-PRT01\\FIN-MFP-01. It worked yesterday evening.\n\nThanks, ${reporter?.givenName ?? "Finance team"}`,
      reporterId: reporter?.id ?? prt.id,
      affectedIds: [prt.id],
      priority: "P3",
      impact: "Multiple users",
      urgency: "Medium",
      category: "Printing",
      channel: "Self-service portal",
      created,
    });
  },
  verify(world, ticket) {
    const prt = computerByName(world, "NS-PRT01");
    if (!prt?.ipv4) {
      const evidence = "NS-PRT01 no longer exists.";
      return [
        { id: "dns", label: "ns-prt01.northstar.test resolves to the print server", passed: false, evidence },
        { id: "verified", label: "The print server was reached after work started", passed: false, evidence },
      ];
    }
    const answer = resolveName(world, "ns-prt01", SUBNET_PROBES[0]);
    const correct = answer.ok && answer.addresses.length > 0 && answer.addresses.every((a) => a === prt.ipv4);
    const tests = connectionTests(world, ticket, (d) => d.targetId === prt.id && (d.tcp === true || (d.port === null && d.ping === true)));
    const last = tests.at(-1);
    return [
      {
        id: "dns",
        label: `ns-prt01.northstar.test resolves to the print server (${prt.ipv4})`,
        passed: correct,
        evidence: answer.ok ? `Clients get ${answer.addresses.join(", ")}.` : "The name doesn't resolve for clients.",
      },
      {
        id: "verified",
        label: "The print server was reached after work started",
        passed: Boolean(last),
        evidence: last ? `Test-NetConnection to NS-PRT01 at ${new Date(last.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} (${last.source}) succeeded.` : "No successful connection test to NS-PRT01 since work started.",
      },
    ];
  },
  review(world, ticket) {
    const prt = computerByName(world, "NS-PRT01");
    const items: ReviewItem[] = [
      {
        tone: "info",
        title: "Root cause",
        detail: `NS-PRT01 moved from ${OLD_PRINT_IP} to ${prt?.ipv4 ?? "its new address"} overnight (CHG-4480). Its name had a static A record created by hand years ago, and a dynamic update can't overwrite a static record, so clients kept being sent to the old address.`,
      },
    ];
    const stored = world.dnsRecords.filter((r) => r.name === "ns-prt01" && r.type === "A");
    if (stored.length === 0) items.push({ tone: "good", title: "Stale static record removed", detail: "NS-PRT01 now registers its own address dynamically, so the next move updates DNS by itself." });
    else if (stored.every((r) => r.data === prt?.ipv4)) {
      items.push(
        stored.some((r) => !r.dynamic)
          ? { tone: "good", title: "Record corrected", detail: "The A record points at the new address. It is still static, so it won't follow a future move; deleting it and letting the server register itself avoids that." }
          : { tone: "good", title: "Record corrected", detail: "The A record points at the new address." },
      );
    } else items.push({ tone: "attention", title: "Old address still in DNS", detail: `A record for ns-prt01 still lists ${stored.map((r) => r.data).join(", ")}.` });
    return [...items, ...workNoteReview(ticket, printDnsScenario.hints.length)];
  },
};

export const SCENARIOS: ScenarioDefinition[] = [shareAccessScenario, sqlFirewallScenario, printDnsScenario, ...CLOUD_SCENARIO_DEFINITIONS, ...ENDPOINT_SCENARIO_DEFINITIONS, ...ADVANCED_SCENARIO_DEFINITIONS];

/** Scenarios added with the infrastructure layer (planted into older saved labs on upgrade). */
export const INFRA_SCENARIOS = ["inc-002", "inc-003"];

/** Phase 3 scenarios, planted after the hybrid identity and Azure layers exist. */
export const CLOUD_SCENARIOS = CLOUD_SCENARIO_DEFINITIONS.map((s) => s.id);

/** Phase 4 scenarios, planted after the endpoint management layer exists. */
export const ENDPOINT_SCENARIOS = ENDPOINT_SCENARIO_DEFINITIONS.map((s) => s.id);

/** Phase 6 scenarios (advanced troubleshooting), planted into older saved labs on upgrade. */
export const ADVANCED_SCENARIOS = ADVANCED_SCENARIO_DEFINITIONS.map((s) => s.id);

export function scenarioById(id: string | undefined): ScenarioDefinition | undefined {
  return SCENARIOS.find((s) => s.id === id);
}
