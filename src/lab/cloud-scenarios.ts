// Phase 3 scenarios: hybrid identity (Entra Connect scope and group-based
// licensing), Azure networking (an over-broad NSG rule) and Conditional
// Access (a country block hitting a travelling executive). Like the others,
// each plants a cause, raises a symptom-only ticket and judges the outcome
// from state plus the audit trail.

import { azureFlow, findResource, INTERNET_CLIENT_IP, rgScope } from "./azure";
import { userBySam } from "./directory";
import {
  appendSignIn,
  BASELINE_SYNC_SCOPE,
  cloudAdminUpn,
  cloudGroupByName,
  cloudGroupsOf,
  cloudUserBySource,
  evaluateCloudSignIn,
  inSyncScope,
  LICENCE_GROUP,
  licencesOf,
  servicePlansOf,
  signInEntry,
} from "./entra";
import { analystEntries, firstPerson, newTicket, plantAudit, workNoteReview, type ScenarioDefinition } from "./scenario-kit";
import type { AuditEntry, AzNsg, AzVm, CheckResult, CloudUser, NsgRule, ReviewItem, Ticket, UserObject, World } from "./types";
import { createRng, guidFrom, iso, MS_PER_HOUR, MS_PER_MINUTE } from "./util";

const at = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

function testsAfterStart(world: World, ticket: Ticket, operations: string[], match: (d: NonNullable<AuditEntry["data"]>) => boolean): AuditEntry[] {
  return analystEntries(world, ticket).filter((e) => operations.includes(e.operation) && e.outcome === "Success" && e.data !== undefined && match(e.data));
}

// ===================================================== INC-004: new starter
const CONTRACTORS_OU = "ou-staff-contractors";

function ensureContractorsOu(draft: World, nowMs: number): void {
  if (draft.containers[CONTRACTORS_OU] || !draft.containers["ou-staff"]) return;
  const rng = createRng((draft.seed ^ 0xc0c0a) >>> 0);
  draft.containers[CONTRACTORS_OU] = {
    id: CONTRACTORS_OU,
    guid: guidFrom(rng),
    kind: "ou",
    name: "Contractors",
    parentId: "ou-staff",
    description: "Contractor accounts. Not synchronised to Entra ID: contractors use their own organisation's Microsoft 365 as guests.",
    protectedFromDeletion: true,
    created: iso(nowMs - 400 * 24 * MS_PER_HOUR),
    modified: iso(nowMs - 400 * 24 * MS_PER_HOUR),
  };
}

function removeAdUser(draft: World, id: string): void {
  const user = draft.users[id];
  if (!user) return;
  const users = { ...draft.users };
  delete users[id];
  draft.users = users;
  for (const g of Object.values(draft.groups)) {
    if (g.memberIds.includes(id)) draft.groups[g.id] = { ...g, memberIds: g.memberIds.filter((m) => m !== id) };
  }
  const t = draft.entra;
  const cloud = Object.values(t.users).filter((u) => u.onPremisesObjectId === id);
  if (cloud.length) {
    const cloudUsers = { ...t.users };
    for (const u of cloud) delete cloudUsers[u.id];
    const ids = new Set(cloud.map((u) => u.id));
    const groups = Object.fromEntries(Object.entries(t.groups).map(([k, g]) => [k, g.memberIds.some((m) => ids.has(m)) ? { ...g, memberIds: g.memberIds.filter((m) => !ids.has(m)) } : g]));
    draft.entra = { ...t, users: cloudUsers, groups, signIns: t.signIns.slice() };
  }
}

function newStarter(world: World, ticket: Ticket): UserObject | undefined {
  return world.users[ticket.affectedIds[0]];
}

const newStarterScenario: ScenarioDefinition = {
  id: "inc-004",
  ticketId: "INC-004",
  title: "New starter can't get into Teams",
  skills: ["Hybrid identity", "Entra Connect sync scope", "Group-based licensing", "Sign-in testing"],
  hints: [
    "Teams says the account doesn't exist. Look for Leon on the Identity page (Entra ID), not only in Active Directory. If he's only on-premises, the question is why Entra Connect hasn't copied him.",
    "Entra Connect only synchronises some OUs. Compare Leon's OU with the sync scope on Identity > Entra Connect. Then compare his groups with a Compliance colleague's: licences come from a group.",
    "As the service desk you can move Leon to OU=Compliance and add him to Licence-M365-E3. Then wait for the next sync (every 30 minutes; Lab Control can move the clock on) or ask an Infrastructure Administrator to run a delta sync on NS-SYNC01, and test his sign-in to Teams.",
    "If his licence shows an error (CountViolation) after the sync, every Microsoft 365 E3 seat is taken. Disabled leavers who still hold E3 are the seats to reclaim (INC-012 has the same cause).",
  ],
  setup(draft, nowMs) {
    ensureContractorsOu(draft, nowMs);
    const previous = draft.tickets["INC-004"];
    if (previous) for (const id of previous.affectedIds) if (draft.users[id]?.givenName === "Leon") removeAdUser(draft, id);
    draft.entra = { ...draft.entra, sync: { ...draft.entra.sync, scope: { include: BASELINE_SYNC_SCOPE.include.slice(), exclude: BASELINE_SYNC_SCOPE.exclude.slice() } } };

    const manager =
      Object.values(draft.users).find((u) => u.accountType === "person" && u.enabled && u.title === "Compliance Manager") ??
      Object.values(draft.users).find((u) => u.accountType === "person" && u.enabled && u.department === "Compliance");
    if (!manager || !draft.containers["ou-staff-compliance"]) throw new Error("The Compliance department no longer exists. Reset the lab to restore it.");
    let sam = "lfischer";
    for (let n = 2; userBySam(draft, sam); n += 1) sam = `lfischer${n}`;
    const usedMail = new Set(Object.values(draft.users).map((u) => u.mail?.toLowerCase()));
    let mail = "leon.fischer@northstar.test";
    for (let n = 2; usedMail.has(mail); n += 1) mail = `leon.fischer${n}@northstar.test`;
    const employeeNo = Math.max(1000, ...Object.values(draft.users).map((u) => Number(/^NS(\d+)$/.exec(u.employeeId ?? "")?.[1] ?? 0))) + 1;
    const rng = createRng((draft.seed ^ 0x1e0f15) >>> 0);
    const id = guidFrom(rng);
    const rid = draft.nextRid;
    draft.nextRid += 1;
    const createdAt = nowMs - 3 * MS_PER_HOUR;
    const leon: UserObject = {
      id,
      kind: "user",
      sid: `${draft.domain.sidPrefix}-${rid}`,
      rid,
      sam,
      upn: `${sam}@${draft.domain.dnsRoot}`,
      cn: "Leon Fischer",
      givenName: "Leon",
      surname: "Fischer",
      displayName: "Leon Fischer",
      parentId: CONTRACTORS_OU,
      department: "Compliance",
      title: "Compliance Analyst",
      office: "London",
      city: "London",
      company: "Northstar Labs",
      managerId: manager.id,
      employeeId: `NS${employeeNo}`,
      mail,
      enabled: true,
      pwdLastSet: iso(nowMs - 2 * MS_PER_HOUR),
      passwordNeverExpires: false,
      cannotChangePassword: false,
      accountExpires: null,
      lockoutTime: null,
      badPwdCount: 0,
      lastBadPassword: null,
      lastLogon: iso(nowMs - 2 * MS_PER_HOUR),
      logonCount: 3,
      adminCount: false,
      accountType: "person",
      created: iso(createdAt),
      modified: iso(nowMs - 2 * MS_PER_HOUR),
    };
    draft.users[id] = leon;
    const role = Object.values(draft.groups).find((g) => g.sam === "Compliance-Staff");
    if (role) draft.groups[role.id] = { ...role, memberIds: [...role.memberIds, id] };
    const licence = Object.values(draft.groups).find((g) => g.sam === LICENCE_GROUP);
    if (licence?.memberIds.includes(id)) draft.groups[licence.id] = { ...licence, memberIds: licence.memberIds.filter((m) => m !== id) };

    plantAudit(draft, {
      at: iso(createdAt),
      actor: "svc-jml",
      source: "JML automation",
      operation: "New-ADUser",
      target: sam,
      targetId: id,
      outcome: "Success",
      message: "Joiner JNR-5120: created from the HR record (worker type: Fixed-term contractor, so OU=Contractors and no licence group).",
      data: { objectId: id },
    });
    if (role) {
      plantAudit(draft, { at: iso(createdAt + MS_PER_MINUTE), actor: "svc-jml", source: "JML automation", operation: "Add-ADGroupMember", target: "Compliance-Staff", targetId: role.id, outcome: "Success", message: `Joiner JNR-5120: added ${sam} to Compliance-Staff.` });
    }
    const failed = evaluateCloudSignIn(draft, { upn: leon.upn, app: "teams", location: "london", clientApp: "modern", device: "hybrid" });
    appendSignIn(draft, signInEntry(failed, iso(nowMs - 50 * MS_PER_MINUTE), 0));
    appendSignIn(draft, signInEntry(evaluateCloudSignIn(draft, { upn: leon.upn, app: "exchange", location: "london", clientApp: "browser", device: "hybrid" }), iso(nowMs - 46 * MS_PER_MINUTE), 0));

    const created = iso(nowMs - 40 * MS_PER_MINUTE);
    draft.tickets["INC-004"] = newTicket(draft, {
      id: "INC-004",
      scenarioId: "inc-004",
      title: "New starter can't get into Teams or Outlook",
      description: `Leon Fischer started with us today as a Compliance Analyst (permanent role). He can log in to his laptop, but Teams and Outlook on the web both say his account doesn't exist in our organisation. He has mandatory training in Teams at 2pm.\n\nCan you sort it?\n\n${manager.givenName ?? manager.cn}, ${manager.title ?? "Compliance"}`,
      reporterId: manager.id,
      affectedIds: [id],
      priority: "P3",
      impact: "Single user",
      urgency: "High",
      category: "Accounts / Microsoft 365",
      channel: "Email",
      created,
      links: [
        { label: "Leon in Active Directory", route: "/", select: id },
        { label: "Entra Connect sync", route: "/identity?tab=sync" },
        { label: "Sign-in logs", route: "/identity?tab=signins" },
      ],
    });
  },
  verify(world, ticket) {
    const leon = newStarter(world, ticket);
    if (!leon) {
      const evidence = "Leon's Active Directory account no longer exists. Restart the scenario from Lab Control.";
      return [
        { id: "cloud", label: "Leon has an enabled account in Entra ID", passed: false, evidence },
        { id: "licence", label: "Leon has an active licence that includes Microsoft Teams", passed: false, evidence },
        { id: "tested", label: "A sign-in to Teams as Leon succeeded after work started", passed: false, evidence },
      ];
    }
    const t = world.entra;
    const cloud = cloudUserBySource(t, leon.id);
    const inScope = inSyncScope(world, leon.parentId);
    const ou = world.containers[leon.parentId]?.name ?? leon.parentId;
    const lastSync = t.sync.lastSuccessAt ? at(Date.parse(t.sync.lastSuccessAt)) : "never";
    const cloudCheck: CheckResult = cloud
      ? { id: "cloud", label: "Leon has an enabled account in Entra ID", passed: cloud.accountEnabled, evidence: cloud.accountEnabled ? `${cloud.userPrincipalName} was synchronised at ${at(Date.parse(cloud.onPremisesLastSyncDateTime ?? cloud.created))}.` : `${cloud.userPrincipalName} exists but is disabled.` }
      : {
          id: "cloud",
          label: "Leon has an enabled account in Entra ID",
          passed: false,
          evidence: inScope ? `OU=${ou} is in the sync scope, but no sync cycle has picked him up yet (last successful sync: ${lastSync}).` : `His account is in OU=${ou}, which Entra Connect doesn't synchronise.`,
        };
    const plans = cloud ? servicePlansOf(t, cloud.id) : new Set<string>();
    const licences = cloud ? licencesOf(t, cloud.id) : [];
    const licenceCheck: CheckResult = {
      id: "licence",
      label: "Leon has an active licence that includes Microsoft Teams",
      passed: plans.has("TEAMS1"),
      evidence: !cloud
        ? "He needs a cloud account before a licence can apply."
        : plans.has("TEAMS1")
          ? `Active: ${licences.filter((l) => l.active).map((l) => `${l.sku.name} (${l.direct ? "direct" : `via ${l.groupIds.map((g) => t.groups[g]?.displayName ?? g).join(", ")}`})`).join("; ")}.`
          : licences.some((l) => l.error)
            ? "A licence is assigned but in error: there are no seats left."
            : `No licence includes Teams. ${world.groups[Object.values(world.groups).find((g) => g.sam === LICENCE_GROUP)?.id ?? ""]?.memberIds.includes(leon.id) ? "He's in Licence-M365-E3 in AD; that membership reaches Entra ID on the next sync." : "He isn't in Licence-M365-E3."}`,
    };
    const tests = cloud ? testsAfterStart(world, ticket, ["Test-LabCloudSignIn"], (d) => d.userId === cloud.id && d.app === "teams" && d.access === true) : [];
    const last = tests.at(-1);
    return [
      cloudCheck,
      licenceCheck,
      {
        id: "tested",
        label: "A sign-in to Teams as Leon succeeded after work started",
        passed: Boolean(last),
        evidence: last ? `Sign-in test at ${at(Date.parse(last.at))} (${last.source}): ${last.message}` : "No successful sign-in test to Microsoft Teams as Leon since work started (Identity > Test sign-in, or Test-LabCloudSignIn).",
      },
    ];
  },
  review(world, ticket) {
    const items: ReviewItem[] = [
      {
        tone: "info",
        title: "Root cause",
        detail:
          "The joiner process read 'Fixed-term contractor' from Leon's HR record, so it created him in OU=Contractors, which Entra Connect deliberately doesn't synchronise, and skipped the Licence-M365-E3 group. With no cloud account, every Microsoft 365 sign-in failed with AADSTS50034 (the user doesn't exist).",
      },
    ];
    const leon = newStarter(world, ticket);
    if (leon) {
      if (leon.parentId === "ou-staff-compliance") items.push({ tone: "good", title: "In his department OU", detail: "Leon is in OU=Compliance with the rest of his team, so he gets the same policies and delegation." });
      else if (leon.parentId !== CONTRACTORS_OU) items.push({ tone: "attention", title: `Leon is in OU=${world.containers[leon.parentId]?.name ?? leon.parentId}`, detail: "That syncs, but department OUs drive Group Policy and delegation; Compliance staff belong in OU=Compliance." });
      const cloud = cloudUserBySource(world.entra, leon.id);
      const direct = cloud?.licences.includes("SPE_E3");
      const inGroup = Object.values(world.groups).some((g) => g.sam === LICENCE_GROUP && g.memberIds.includes(leon.id));
      if (direct) items.push({ tone: "attention", title: "Licence assigned directly", detail: "A direct assignment works, but it stays when he moves or leaves. Licence-M365-E3 keeps licensing tied to the joiner, mover and leaver process; remove the direct assignment once the group one applies." });
      else if (inGroup) items.push({ tone: "good", title: "Licensed through the group", detail: "Leon is in Licence-M365-E3, so group-based licensing assigns Microsoft 365 E3 like everyone else's." });
    }
    const scope = world.entra.sync.scope;
    const sameScope = scope.include.slice().sort().join() === BASELINE_SYNC_SCOPE.include.slice().sort().join() && scope.exclude.slice().sort().join() === BASELINE_SYNC_SCOPE.exclude.slice().sort().join();
    if (!sameScope) {
      items.push({
        tone: "attention",
        title: "Sync scope changed",
        detail: scope.exclude.includes(CONTRACTORS_OU) ? "The OU filter differs from the documented configuration; check the change was approved." : "OU=Contractors is no longer excluded, so every future contractor account gets a cloud account too. Fix the one account rather than the filter.",
      });
    }
    const manual = analystEntries(world, ticket).some((e) => e.operation === "Start-ADSyncSyncCycle" && e.outcome === "Success");
    items.push(manual ? { tone: "good", title: "Ran a delta sync", detail: "Starting a delta cycle on NS-SYNC01 got Leon working without waiting up to 30 minutes." } : { tone: "info", title: "Waited for the scheduler", detail: "Fine when it isn't urgent. With training at 2pm, asking for a delta sync (Start-ADSyncSyncCycle -PolicyType Delta) is quicker." });
    items.push({ tone: "info", title: "Follow up with HR", detail: "Ask HR to correct Leon's worker type in the HR record; otherwise the next joiner/mover run may treat him as a contractor again." });
    return [...items, ...workNoteReview(ticket, newStarterScenario.hints.length)];
  },
};

// ===================================================== INC-005: careers site
const WEB_NSG = "nsg-snet-web";
const WEB_VM = "vm-careers-web-01";
const SCANNER_IP = "192.0.2.66";
const BLOCK_RULE = "Deny-Internet-Inbound";
const NETWORK_LOCK = "lock-network-nodelete";

const BASELINE_WEB_RULES: NsgRule[] = [
  { name: "Allow-HTTPS-Inbound", priority: 110, direction: "Inbound", access: "Allow", protocol: "Tcp", sourceAddressPrefix: "Internet", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "443", description: "Careers site" },
  { name: "Allow-HTTP-Inbound", priority: 120, direction: "Inbound", access: "Allow", protocol: "Tcp", sourceAddressPrefix: "Internet", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "80", description: "Redirects to HTTPS" },
  { name: "Allow-RDP-Offices", priority: 130, direction: "Inbound", access: "Allow", protocol: "Tcp", sourceAddressPrefix: "198.51.100.0/26", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "3389", description: "Remote Desktop from the office egress addresses only" },
];

function careersParts(world: World): { nsg?: AzNsg; vm?: AzVm } {
  const nsg = findResource(world.azure, WEB_NSG, "Microsoft.Network/networkSecurityGroups") as AzNsg | undefined;
  const vm = findResource(world.azure, WEB_VM, "Microsoft.Compute/virtualMachines") as AzVm | undefined;
  return { nsg, vm };
}

const careersScenario: ScenarioDefinition = {
  id: "inc-005",
  ticketId: "INC-005",
  title: "Careers site unreachable from the internet",
  skills: ["Azure networking", "Network security groups", "Rule priority", "Resource locks", "Activity log"],
  hints: [
    "Test the site the way a candidate would: from the internet to the careers VM on TCP 443 (Azure > Network > Test connectivity, or Test-NetConnection 203.0.113.25 -Port 443 from the office). Is the VM running?",
    "Use IP flow verify or read nsg-snet-web, the NSG on the web subnet. Rules are processed by priority, lowest number first, and the first match wins. The activity log shows who changed what, and when.",
    "Network changes in rg-network-uks need Network Contributor (Infrastructure Administrator persona) or Contributor (Azure Administrator). The resource group has a delete lock, so edit the rule rather than deleting it: scope the Deny to the scanner's address instead of the whole internet.",
  ],
  setup(draft, nowMs) {
    const { nsg, vm } = careersParts(draft);
    if (!nsg || !vm) throw new Error("The careers network or virtual machine no longer exists. Reset the lab to restore it.");
    const block: NsgRule = { name: BLOCK_RULE, priority: 100, direction: "Inbound", access: "Deny", protocol: "*", sourceAddressPrefix: "Internet", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "*", description: `SEC-2207: block the scanner hitting the careers site` };
    const az = draft.azure;
    az.resources = { ...az.resources, [nsg.id.toLowerCase()]: { ...nsg, rules: [block, ...BASELINE_WEB_RULES.map((r) => ({ ...r }))] }, [vm.id.toLowerCase()]: { ...vm, power: "running" } };
    const lockScope = rgScope(az, "rg-network-uks");
    if (!az.locks.some((l) => l.name === NETWORK_LOCK)) {
      az.locks = [...az.locks, { id: `${lockScope}/providers/Microsoft.Authorization/locks/${NETWORK_LOCK}`, name: NETWORK_LOCK, level: "CanNotDelete", scope: lockScope, notes: "Core network: raise a change before deleting anything here.", created: iso(nowMs - 370 * 24 * MS_PER_HOUR) }];
    }
    const changedAt = nowMs - 27 * MS_PER_MINUTE;
    const caller = cloudAdminUpn("az-admin");
    az.activitySeq += 1;
    az.activity = [...az.activity, { seq: az.activitySeq, at: iso(changedAt), caller, operation: "Microsoft.Network/networkSecurityGroups/securityRules/write", status: "Succeeded", resourceId: `${nsg.id}/securityRules/${BLOCK_RULE}`, resourceGroup: nsg.resourceGroup }];
    plantAudit(draft, {
      at: iso(changedAt),
      actor: caller,
      persona: "Azure Administrator",
      source: "Azure portal",
      operation: "Set-AzNetworkSecurityRuleConfig",
      target: `${WEB_NSG}/${BLOCK_RULE}`,
      targetId: nsg.id,
      outcome: "Success",
      message: `SEC-2207: a vulnerability scanner (${SCANNER_IP}) is hammering the careers site; added a deny rule.`,
      changes: [{ attribute: `securityRules/${BLOCK_RULE}`, before: "", after: "Deny Inbound * from Internet to *:* (priority 100)" }],
    });
    const hr = firstPerson(draft, "HR");
    const reporter = firstPerson(draft, "HR", hr ? [hr.sam] : []) ?? hr;
    const created = iso(nowMs - 12 * MS_PER_MINUTE);
    draft.tickets["INC-005"] = newTicket(draft, {
      id: "INC-005",
      scenarioId: "inc-005",
      title: "Careers website timing out for candidates",
      description: `Candidates are emailing us to say the careers site (careers.example.com, 203.0.113.25 according to the IT wiki) just times out. It was fine this morning and stopped about half an hour ago, in the middle of our graduate campaign. Nothing has changed on our side.\n\n${reporter?.givenName ?? "Recruitment"}, Recruitment`,
      reporterId: reporter?.id ?? vm.id,
      affectedIds: [vm.id, nsg.id],
      priority: "P2",
      impact: "External customers",
      urgency: "High",
      category: "Cloud / Azure",
      channel: "Phone",
      created,
      links: [
        { label: "vm-careers-web-01 in Azure", route: "/azure", select: vm.id },
        { label: "Network view", route: "/azure?tab=network" },
        { label: "Activity log", route: "/azure?tab=activity" },
      ],
    });
  },
  verify(world, ticket) {
    const { vm } = careersParts(world);
    if (!vm) {
      const evidence = `${WEB_VM} no longer exists. Restart the scenario from Lab Control.`;
      return [
        { id: "reach", label: "Internet clients can reach the careers site (TCP 443)", passed: false, evidence },
        { id: "verified", label: "Verified with a connectivity test after work started", passed: false, evidence },
      ];
    }
    const flow = azureFlow(world, { kind: "internet", ip: INTERNET_CLIENT_IP, label: "Internet" }, vm, 443);
    const tests = [
      ...testsAfterStart(world, ticket, ["Test-LabAzureConnection"], (d) => d.targetId === vm.id && d.port === 443 && d.allowed === true),
      ...testsAfterStart(world, ticket, ["Test-AzNetworkWatcherIPFlow"], (d) => d.targetId === vm.id && d.port === 443 && d.access === "Allow"),
      ...testsAfterStart(world, ticket, ["Test-NetConnection"], (d) => d.targetId === vm.id && d.port === 443 && d.tcp === true),
    ].sort((a, b) => a.seq - b.seq);
    const last = tests.at(-1);
    return [
      {
        id: "reach",
        label: "Internet clients can reach the careers site (TCP 443)",
        passed: flow.allowed,
        evidence: flow.allowed ? `TCP 443 from ${INTERNET_CLIENT_IP} reaches ${vm.name}: ${flow.detail}` : `TCP 443 from the internet still fails: ${flow.detail}`,
      },
      {
        id: "verified",
        label: "Verified with a connectivity test after work started",
        passed: Boolean(last),
        evidence: last ? `${last.operation} at ${at(Date.parse(last.at))} (${last.source}): ${last.message}` : "No successful test of TCP 443 to the careers VM since work started (connectivity test, IP flow verify, or Test-NetConnection from the office).",
      },
    ];
  },
  review(world, ticket) {
    const items: ReviewItem[] = [
      {
        tone: "info",
        title: "Root cause",
        detail: `To stop a vulnerability scanner (SEC-2207), az-admin added '${BLOCK_RULE}' to ${WEB_NSG} at priority 100, denying every protocol from the Internet service tag. Priority 100 is processed before Allow-HTTPS-Inbound (110), so it blocked every candidate, not just the scanner.`,
      },
    ];
    const { vm, nsg } = careersParts(world);
    if (vm) {
      const scanner = azureFlow(world, { kind: "internet", ip: SCANNER_IP, label: "Scanner" }, vm, 443);
      items.push(
        scanner.allowed
          ? { tone: "attention", title: "The scanner can reach the site again", detail: `${SCANNER_IP} is allowed in. A Deny for ${SCANNER_IP} at priority 100 would have kept SEC-2207's protection while letting candidates through.` }
          : { tone: "good", title: "The scanner is still blocked", detail: `${SCANNER_IP} is still denied, so the security fix stands while candidates get in.` },
      );
      const rdp = azureFlow(world, { kind: "internet", ip: INTERNET_CLIENT_IP, label: "Internet" }, vm, 3389);
      if (rdp.allowed) items.push({ tone: "attention", title: "Remote Desktop is open to the internet", detail: `TCP 3389 on ${vm.name} answers from any internet address. Keep RDP limited to the office ranges (Allow-RDP-Offices).` });
      if (vm.power !== "running") items.push({ tone: "attention", title: `${vm.name} isn't running`, detail: "Start the VM again." });
    }
    if (nsg && nsg.rules.some((r) => r.access === "Allow" && r.sourceAddressPrefix === "*" && r.destinationPortRange === "*")) {
      items.push({ tone: "attention", title: "An allow-everything rule exists", detail: `${WEB_NSG} has a rule allowing every port from any source. Remove it; the existing HTTPS and HTTP rules are enough.` });
    }
    const lock = world.azure.locks.find((l) => l.name === NETWORK_LOCK);
    items.push(lock ? { tone: "good", title: "Delete lock left in place", detail: "lock-network-nodelete still protects the core network." } : { tone: "attention", title: "The network delete lock was removed", detail: "Put lock-network-nodelete (CanNotDelete) back on rg-network-uks. Editing a rule never needed it removed." });
    if (analystEntries(world, ticket).some((e) => e.data?.serviceCode === "ScopeLocked")) {
      items.push({ tone: "info", title: "You met the resource lock", detail: "Deleting a rule is a DELETE request, which a CanNotDelete lock blocks. Editing the rule (a PUT) isn't blocked, and keeps the change history clearer." });
    }
    items.push({ tone: "info", title: "Tell security", detail: "Update SEC-2207 so its owner knows the rule was changed, and why." });
    return [...items, ...workNoteReview(ticket, careersScenario.hints.length)];
  },
};

// ===================================================== INC-006: CFO abroad
const TRAVEL_GROUP = "CA-Exclusion-Travel";

function cfoOf(world: World): UserObject | undefined {
  return Object.values(world.users).find((u) => u.accountType === "person" && u.title === "Chief Financial Officer");
}

function countryPolicy(world: World) {
  return world.entra.policies.find((p) => p.name.startsWith("CA004"));
}

function controlUser(world: World, exclude: string[]): CloudUser | undefined {
  const t = world.entra;
  const travel = cloudGroupByName(t, TRAVEL_GROUP);
  return Object.values(t.users)
    .filter((u) => u.source === "synced" && !u.deletedAt && u.accountEnabled && !exclude.includes(u.id) && !(travel && cloudGroupsOf(t, u.id).some((g) => g.id === travel.id)))
    .sort((a, b) => a.userPrincipalName.localeCompare(b.userPrincipalName))[0];
}

const travelScenario: ScenarioDefinition = {
  id: "inc-006",
  ticketId: "INC-006",
  title: "Executive blocked while travelling",
  skills: ["Sign-in logs", "Conditional Access", "What If", "Least-privilege exceptions"],
  hints: [
    "Find the CFO's failed sign-ins in Identity > Sign-in logs. Note the error code and which Conditional Access policy failed.",
    "Run the Conditional Access What If tool with her account, Exchange Online and the France location. CA004 has exclusions for exactly this situation: read its conditions.",
    "Add her to CA-Exclusion-Travel (a cloud group: the Systems Administrator persona holds Groups Administrator), then test a sign-in from France again. Don't switch CA004 off or to report-only; that removes the protection for everyone.",
  ],
  setup(draft, nowMs) {
    const cfo = cfoOf(draft);
    const t = draft.entra;
    const cloud = cfo ? cloudUserBySource(t, cfo.id) : undefined;
    const travel = cloudGroupByName(t, TRAVEL_GROUP);
    const policy = countryPolicy(draft);
    const breakGlass = cloudGroupByName(t, "CA-Exclusion-BreakGlass");
    if (!cfo || !cloud || !travel || !policy) throw new Error("The CFO's cloud account, the travel group or CA004 no longer exists. Reset the lab to restore them.");
    const users = { ...t.users, [cloud.id]: { ...cloud, authMethods: cloud.authMethods.length ? cloud.authMethods : ["microsoftAuthenticator" as const, "phone" as const] } };
    const groups = { ...t.groups, [travel.id]: { ...travel, memberIds: travel.memberIds.filter((m) => m !== cloud.id) } };
    const policies = t.policies.map((p) => (p.id === policy.id ? { ...p, state: "enabled" as const, excludeGroupIds: [breakGlass?.id, travel.id].filter((x): x is string => Boolean(x)) } : p));
    draft.entra = { ...t, users, groups, policies, signIns: t.signIns.slice() };
    for (const [app, clientApp, minutes] of [["exchange", "modern", 55], ["teams", "modern", 52], ["exchange", "browser", 24]] as const) {
      const e = evaluateCloudSignIn(draft, { upn: cloud.userPrincipalName, app, location: "france", clientApp, device: "hybrid" });
      appendSignIn(draft, signInEntry(e, iso(nowMs - minutes * MS_PER_MINUTE), 0));
    }
    const assistant = Object.values(draft.users).find((u) => u.accountType === "person" && u.enabled && u.title === "Executive Assistant");
    const first = cfo.givenName ?? cfo.cn;
    const created = iso(nowMs - 18 * MS_PER_MINUTE);
    draft.tickets["INC-006"] = newTicket(draft, {
      id: "INC-006",
      scenarioId: "inc-006",
      title: "CFO can't get email or Teams while abroad",
      description: `${first} ${cfo.surname ?? ""} is in Paris for the investor roadshow until Friday and can't get into email or Teams on her laptop or phone: it just says "You cannot access this right now". She has to approve the quarter-end payments today.\n\nThe trip was approved by the CEO last week. Please help urgently.\n\n${assistant?.givenName ?? "Executive office"}, Executive Assistant`.replace(/ {2,}/g, " "),
      reporterId: assistant?.id ?? cfo.id,
      affectedIds: [cfo.id],
      priority: "P2",
      impact: "Single user (VIP)",
      urgency: "High",
      category: "Access / Conditional Access",
      channel: "Phone",
      created,
      links: [
        { label: "Sign-in logs", route: "/identity?tab=signins", select: cloud.id },
        { label: "Conditional Access", route: "/identity?tab=ca" },
      ],
    });
  },
  verify(world, ticket) {
    const cfo = world.users[ticket.affectedIds[0]] ?? cfoOf(world);
    const cloud = cfo ? cloudUserBySource(world.entra, cfo.id) : undefined;
    if (!cfo || !cloud) {
      const evidence = "The CFO's account no longer exists in Entra ID. Restart the scenario from Lab Control.";
      return [
        { id: "access", label: "The CFO can sign in to Exchange Online from France", passed: false, evidence },
        { id: "others", label: "Conditional Access still blocks other users outside the UK", passed: false, evidence },
        { id: "tested", label: "Tested as the CFO from France after work started", passed: false, evidence },
      ];
    }
    const e = evaluateCloudSignIn(world, { upn: cloud.userPrincipalName, app: "exchange", location: "france", clientApp: "modern", device: "hybrid" });
    const other = controlUser(world, [cloud.id]);
    const o = other ? evaluateCloudSignIn(world, { upn: other.userPrincipalName, app: "exchange", location: "france", clientApp: "modern", device: "hybrid" }) : undefined;
    const ca004 = o?.policies.find((p) => p.name.startsWith("CA004"));
    const othersBlocked = Boolean(o && o.errorCode === 53003 && ca004?.outcome === "failure");
    const tests = testsAfterStart(world, ticket, ["Test-LabCloudSignIn", "Invoke-LabCaWhatIf"], (d) => d.userId === cloud.id && d.location === "france" && d.access === true);
    const last = tests.at(-1);
    return [
      {
        id: "access",
        label: "The CFO can sign in to Exchange Online from France",
        passed: e.access,
        evidence: e.access ? `${cloud.userPrincipalName} from France: ${e.reason}` : `Still failing: ${e.reason}`,
      },
      {
        id: "others",
        label: "Conditional Access still blocks other users outside the UK",
        passed: othersBlocked,
        evidence: !o ? "No other synced user to compare with." : othersBlocked ? `${other?.userPrincipalName} from France is still blocked by ${ca004?.name}.` : `${other?.userPrincipalName} from France: ${o.reason} CA004 no longer protects everyone else.`,
      },
      {
        id: "tested",
        label: "Tested as the CFO from France after work started",
        passed: Boolean(last),
        evidence: last ? `${last.operation === "Invoke-LabCaWhatIf" ? "What If" : "Sign-in test"} at ${at(Date.parse(last.at))}: ${last.message}` : "No successful sign-in test or What If evaluation for the CFO from France since work started.",
      },
    ];
  },
  review(world, ticket) {
    const items: ReviewItem[] = [
      {
        tone: "info",
        title: "Root cause",
        detail: "CA004 blocks sign-ins from outside the United Kingdom named location. The CFO's trip wasn't put through the travel-exception process before she left, so every sign-in from France failed with AADSTS53003.",
      },
    ];
    const t = world.entra;
    const policy = countryPolicy(world);
    if (policy && policy.state !== "enabled") items.push({ tone: "attention", title: `CA004 is ${policy.state === "disabled" ? "off" : "report-only"}`, detail: "That lifts the country block for every user, not just the CFO. Turn it back on and use the travel exclusion group." });
    const travel = cloudGroupByName(t, TRAVEL_GROUP);
    const cfo = world.users[ticket.affectedIds[0]] ?? cfoOf(world);
    const cloud = cfo ? cloudUserBySource(t, cfo.id) : undefined;
    if (travel) {
      const extra = travel.memberIds.filter((m) => m !== cloud?.id);
      if (cloud && travel.memberIds.includes(cloud.id)) items.push({ tone: "good", title: "Used the travel exclusion", detail: `The exception is limited to the CFO through ${TRAVEL_GROUP}; CA004 still protects everyone else.` });
      if (extra.length) items.push({ tone: "attention", title: `${extra.length} other member${extra.length === 1 ? "" : "s"} in ${TRAVEL_GROUP}`, detail: "Only approved travellers belong in the exclusion group. Remove anyone who isn't travelling." });
    }
    if (policy && travel) {
      const breakGlass = cloudGroupByName(t, "CA-Exclusion-BreakGlass");
      const expected = [breakGlass?.id, travel.id].filter(Boolean).sort().join();
      if (policy.excludeGroupIds.slice().sort().join() !== expected) items.push({ tone: "attention", title: "CA004's exclusions changed", detail: "Exclusions on a block policy are powerful; keep them to break-glass accounts and the travel group." });
    }
    const notes = ticket.notes.filter((n) => n.kind === "work").map((n) => n.text.toLowerCase()).join(" ");
    items.push(
      /remove|return|friday|expir|until/.test(notes)
        ? { tone: "good", title: "Exception has an end date", detail: "Your notes say when the exclusion should be removed." }
        : { tone: "attention", title: "Record when the exception ends", detail: "Note her return date and remove her from the travel group then (or set a reminder); forgotten exclusions are a common audit finding." },
    );
    return [...items, ...workNoteReview(ticket, travelScenario.hints.length)];
  },
};

export const CLOUD_SCENARIO_DEFINITIONS: ScenarioDefinition[] = [newStarterScenario, careersScenario, travelScenario];
