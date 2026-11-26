// Phase 6 troubleshooting tickets: an expired application secret (INC-011),
// licence seats used up by a leaver (INC-012) and a duplicate UPN that makes
// Entra Connect quarantine a new starter's sign-in name (INC-013). Each plants
// a realistic cause, raises a symptom-only ticket and judges the outcome from
// state plus the audit trail.

import { dnOf, invalidateIndex, userBySam } from "./directory";
import { cloudGroupByName, cloudUserBySource, guidToImmutableId, LICENCE_GROUP, licencesOf, licenceUsage, placeholderUpn, skuCounts, stableGuid } from "./entra";
import { analystEntries, firstPerson, newTicket, plantAudit, workNoteReview, type ScenarioDefinition } from "./scenario-kit";
import type { CheckResult, CloudUser, ReviewItem, Ticket, UserObject, World } from "./types";
import { createRng, guidFrom, iso, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from "./util";

const after = (world: World, ticket: Ticket) => analystEntries(world, ticket);
const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long" });

// ============================================== INC-011: expired client secret
const PAYROLL_APP = "Payroll export";

const secretScenario: ScenarioDefinition = {
  id: "inc-011",
  ticketId: "INC-011",
  title: "Payroll export failing overnight",
  skills: ["App registrations", "Client credentials", "AADSTS error codes", "Change without an outage"],
  hints: [
    "The error code in the ticket is the clue. AADSTS7000222 is about the credential the application presents, not a user's password.",
    "Identity > App registrations lists each app's client secrets and when they expire. Find the one the payroll job uses.",
    "Add a new client secret (12 months is a sensible lifetime) and give the value to the payroll system's owner. Remove the expired one afterwards.",
  ],
  setup(draft, nowMs) {
    const app = draft.entra.appRegistrations.find((a) => a.name === PAYROLL_APP);
    if (!app) throw new Error(`The ${PAYROLL_APP} app registration no longer exists. Reset the lab to restore it.`);
    const old = app.secrets[0] ?? { id: guidFrom(createRng(nowMs >>> 0)), displayName: "payroll-sftp", expires: "" };
    const expired = { ...old, displayName: "payroll-sftp", expires: iso(nowMs - 2 * MS_PER_DAY + 3 * MS_PER_HOUR) };
    draft.entra = { ...draft.entra, appRegistrations: draft.entra.appRegistrations.map((a) => (a.id === app.id ? { ...a, secrets: [expired] } : a)) };
    const fin = firstPerson(draft, "Finance");
    const reporter = firstPerson(draft, "Finance", fin ? [fin.sam] : []) ?? fin;
    const created = iso(nowMs - 35 * MS_PER_MINUTE);
    draft.tickets["INC-011"] = newTicket(draft, {
      id: "INC-011",
      scenarioId: "inc-011",
      title: "Payroll export has failed two nights running",
      description: `The overnight payroll export to the bureau failed on ${day(nowMs - MS_PER_DAY)} and again last night. The job log says:\n\n  AADSTS7000222: The provided client secret keys for app '${app.appId}' are expired.\n\nNothing has changed on our side. Payroll has to reach the bureau by Thursday.\n\n${reporter?.givenName ?? "Payroll"}, Payroll`,
      reporterId: reporter?.id ?? app.id,
      affectedIds: [app.id],
      priority: "P2",
      impact: "Department",
      urgency: "High",
      category: "Identity / Applications",
      channel: "Email",
      created,
      links: [{ label: "App registrations", route: "/identity?tab=apps" }],
    });
  },
  verify(world, ticket, nowMs) {
    const app = world.entra.appRegistrations.find((a) => a.name === PAYROLL_APP);
    if (!app) {
      const evidence = `${PAYROLL_APP} no longer exists. Restart the scenario from Lab Control.`;
      return [{ id: "credential", label: "The payroll app has a valid client secret, added during the ticket", passed: false, evidence }];
    }
    const added = after(world, ticket).filter((e) => e.operation === "Add-MgApplicationPassword" && e.targetId === app.id && e.outcome === "Success");
    const valid = app.secrets.filter((s) => Date.parse(s.expires) > nowMs + 30 * MS_PER_DAY);
    return [
      {
        id: "credential",
        label: "The payroll app has a valid client secret, added during the ticket",
        passed: valid.length > 0 && added.length > 0,
        evidence: valid.length && added.length ? `New secret valid until ${valid.map((s) => s.expires.slice(0, 10)).join(", ")}.` : valid.length ? "A valid secret exists, but none was added during this ticket." : "Every secret on the app has expired (or expires within 30 days).",
      },
    ];
  },
  review(world, ticket, nowMs) {
    const items: ReviewItem[] = [{ tone: "info", title: "Root cause", detail: `${PAYROLL_APP}'s only client secret (payroll-sftp) expired. Nobody was watching expiry dates, so the first sign was a failed run.` }];
    const app = world.entra.appRegistrations.find((a) => a.name === PAYROLL_APP);
    if (app) {
      const expired = app.secrets.filter((s) => Date.parse(s.expires) <= nowMs);
      items.push(expired.length ? { tone: "attention", title: "The expired secret is still listed", detail: "Remove it once the payroll job runs with the new one: dead credentials clutter reviews." } : { tone: "good", title: "Expired secret removed", detail: "Only the working credential remains." });
      const long = app.secrets.filter((s) => Date.parse(s.expires) > nowMs + 370 * MS_PER_DAY);
      if (long.length) items.push({ tone: "attention", title: "Long-lived secret", detail: "The new secret lasts more than 12 months. Shorter lifetimes limit the damage if it leaks; track renewals instead." });
    }
    items.push({ tone: "info", title: "Stop it recurring", detail: "Schedule a report of app credentials expiring in the next 30 days, and consider a certificate (or a managed identity, for Azure-hosted jobs) instead of a secret." });
    return [...items, ...workNoteReview(ticket, secretScenario.hints.length)];
  },
};

// ============================================ INC-012: licence seats exhausted
const SKU = "SPE_E3";

function licenceParts(world: World, ticket: Ticket | undefined) {
  const joiner = ticket ? (world.users[ticket.affectedIds[0]] as UserObject | undefined) : undefined;
  const leaver = ticket ? (world.users[ticket.affectedIds[1]] as UserObject | undefined) : undefined;
  // A second, older leaver whose seat was never reclaimed either (not named on the ticket).
  const earlier = ticket?.affectedIds[2] ? (world.users[ticket.affectedIds[2]] as UserObject | undefined) : undefined;
  return {
    joiner,
    leaver,
    earlier,
    joinerCloud: joiner ? cloudUserBySource(world.entra, joiner.id) : undefined,
    leaverCloud: leaver ? cloudUserBySource(world.entra, leaver.id) : undefined,
    earlierCloud: earlier ? cloudUserBySource(world.entra, earlier.id) : undefined,
  };
}

const licenceScenario: ScenarioDefinition = {
  id: "inc-012",
  ticketId: "INC-012",
  title: "New starter has no Office apps or Teams",
  skills: ["Group-based licensing", "Licence counts", "Offboarding hygiene"],
  hints: [
    "Teams and Outlook saying \"no licence\" is a licensing problem, not a sign-in one. Look at the starter's licences on the Identity page: is the assignment there but in an error state?",
    "Identity > Licences shows each product's seats: assigned and available. If none are available, who holds a seat that shouldn't?",
    "Look for every disabled account that still holds Microsoft 365 E3 (there may be more than one). Removing a leaver's licence frees the seat, and group-based licensing assigns it to the starter.",
  ],
  setup(draft, nowMs) {
    const previous = draft.tickets["INC-012"];
    const compliance = Object.values(draft.users)
      .filter((u) => u.accountType === "person" && u.enabled && u.department === "Compliance")
      .sort((a, b) => a.sam.localeCompare(b.sam));
    const joiner = (previous && (draft.users[previous.affectedIds[0]] as UserObject | undefined)) ?? compliance[3] ?? compliance[0];
    const finance = Object.values(draft.users)
      .filter((u) => u.accountType === "person" && u.department === "Finance" && u.sam !== "dokafor" && !/lead|director|head|controller/i.test(u.title ?? ""))
      .sort((a, b) => a.sam.localeCompare(b.sam));
    const leaver = (previous && (draft.users[previous.affectedIds[1]] as UserObject | undefined)) ?? finance[5] ?? finance[0];
    const earlier = (previous?.affectedIds[2] && (draft.users[previous.affectedIds[2]] as UserObject | undefined)) || finance.find((u, i) => i > 5 && u.id !== leaver?.id && u.enabled);
    if (!joiner || !leaver) throw new Error("The Compliance or Finance staff this scenario uses no longer exist. Reset the lab to restore them.");
    const jc = cloudUserBySource(draft.entra, joiner.id);
    const lc = cloudUserBySource(draft.entra, leaver.id);
    const ec = earlier ? cloudUserBySource(draft.entra, earlier.id) : undefined;
    const adGroup = Object.values(draft.groups).find((g) => g.sam === LICENCE_GROUP);
    const cloudGroup = cloudGroupByName(draft.entra, LICENCE_GROUP);
    if (!jc || !lc || !adGroup || !cloudGroup) throw new Error("The starter or the leaver isn't synchronised, or the licence group is missing. Reset the lab.");

    // The starter: synced yesterday, licensed through the group.
    const startMs = nowMs - 26 * MS_PER_HOUR;
    draft.users[joiner.id] = { ...joiner, enabled: true, created: iso(startMs), pwdLastSet: iso(startMs + MS_PER_HOUR), modified: iso(startMs) };
    // The leaver: disabled last week, still holding a direct E3 assignment and out of the licence group.
    draft.users[leaver.id] = { ...leaver, enabled: false, description: `Leaver ${day(nowMs - 7 * MS_PER_DAY)} (HR-2291)`, modified: iso(nowMs - 7 * MS_PER_DAY) };
    draft.groups[adGroup.id] = { ...adGroup, memberIds: [...new Set([...adGroup.memberIds.filter((m) => m !== leaver.id), joiner.id])] };
    const users: Record<string, CloudUser> = { ...draft.entra.users, [jc.id]: { ...jc, accountEnabled: true, created: iso(startMs + 20 * MS_PER_MINUTE), licences: jc.licences.filter((l) => l !== SKU) }, [lc.id]: { ...lc, accountEnabled: false, licences: [...new Set([...lc.licences, SKU])] } };
    // The earlier leaver: disabled five weeks ago in the same way. Reclaiming both seats leaves room for the next starter.
    if (earlier && ec) {
      draft.users[earlier.id] = { ...earlier, enabled: false, description: `Leaver ${day(nowMs - 35 * MS_PER_DAY)} (HR-2207)`, modified: iso(nowMs - 35 * MS_PER_DAY) };
      draft.groups[adGroup.id] = { ...draft.groups[adGroup.id], memberIds: draft.groups[adGroup.id].memberIds.filter((m) => m !== earlier.id) };
      users[ec.id] = { ...ec, accountEnabled: false, licences: [...new Set([...ec.licences, SKU])] };
    }
    const groups = { ...draft.entra.groups, [cloudGroup.id]: { ...cloudGroup, memberIds: [...new Set([...cloudGroup.memberIds.filter((m) => m !== lc.id && m !== ec?.id), jc.id])] } };
    draft.entra = { ...draft.entra, users, groups };
    const demand = licenceUsage(draft.entra).get(SKU)?.demand.size ?? 0;
    draft.entra = { ...draft.entra, skus: draft.entra.skus.map((s) => (s.skuPartNumber === SKU ? { ...s, seats: Math.max(1, demand - 1) } : s)) };
    const cut = licencesOf(draft.entra, jc.id).find((l) => l.sku.skuPartNumber === SKU);
    if (!cut || cut.active) throw new Error("Couldn't set up the licence shortage in this lab. Reset the lab and try again.");
    plantAudit(draft, { at: iso(nowMs - 7 * MS_PER_DAY), actor: "svc-jml", source: "JML automation", operation: "Disable-ADAccount", target: leaver.sam, targetId: leaver.id, outcome: "Success", message: "Leaver HR-2291: account disabled. (Licence removal step skipped: the leaver workflow failed after this step.)" });
    if (earlier) plantAudit(draft, { at: iso(nowMs - 35 * MS_PER_DAY), actor: "svc-jml", source: "JML automation", operation: "Disable-ADAccount", target: earlier.sam, targetId: earlier.id, outcome: "Success", message: "Leaver HR-2207: account disabled. (Licence removal step skipped: the leaver workflow failed after this step.)" });

    const manager = (joiner.managerId && draft.users[joiner.managerId]) || joiner;
    draft.tickets["INC-012"] = newTicket(draft, {
      id: "INC-012",
      scenarioId: "inc-012",
      title: "New starter has no Office apps or Teams",
      description: `${joiner.givenName ?? joiner.cn} started in Compliance yesterday. Her laptop is fine, but Outlook and Teams say "Your account doesn't have a licence for this product". The other two people who started in Compliance this month were fine on day one.\n\n${(manager as UserObject).givenName ?? "Compliance"}, ${(manager as UserObject).title ?? "Compliance"}`,
      reporterId: (manager as UserObject).id,
      affectedIds: earlier ? [joiner.id, leaver.id, earlier.id] : [joiner.id, leaver.id],
      priority: "P3",
      impact: "Single user",
      urgency: "High",
      category: "Identity / Licensing",
      channel: "Self-service portal",
      created: iso(nowMs - 40 * MS_PER_MINUTE),
      links: [
        { label: `${joiner.cn} in Entra ID`, route: "/identity", select: jc.id },
        { label: "Licences", route: "/identity?tab=licences" },
      ],
    });
  },
  verify(world, ticket) {
    const { joinerCloud } = licenceParts(world, ticket);
    const sku = world.entra.skus.find((s) => s.skuPartNumber === SKU);
    if (!joinerCloud || !sku) {
      const evidence = "The starter's cloud account or the Microsoft 365 E3 product no longer exists. Restart the scenario from Lab Control.";
      return [
        { id: "licensed", label: "The starter has an active Microsoft 365 E3 licence", passed: false, evidence },
        { id: "no-errors", label: "No one is left with a licence error", passed: false, evidence },
      ];
    }
    const mine = licencesOf(world.entra, joinerCloud.id).find((l) => l.sku.skuPartNumber === SKU);
    const counts = skuCounts(world.entra, sku);
    return [
      { id: "licensed", label: "The starter has an active Microsoft 365 E3 licence", passed: Boolean(mine?.active), evidence: mine?.active ? `${joinerCloud.userPrincipalName}: E3 active (${mine.direct ? "direct" : "via group"}).` : mine ? `${joinerCloud.userPrincipalName}: E3 assigned but in error (${mine.error}).` : `${joinerCloud.userPrincipalName} has no E3 assignment.` },
      { id: "no-errors", label: "No one is left with a licence error", passed: counts.errors === 0, evidence: counts.errors === 0 ? `${counts.assigned} of ${sku.seats} seats in use, no errors.` : `${counts.errors === 1 ? "1 user still has" : `${counts.errors} users still have`} E3 in an error state (all ${sku.seats} seats used).` },
    ];
  },
  review(world, ticket) {
    const { leaver, leaverCloud, earlier, earlierCloud } = licenceParts(world, ticket);
    const items: ReviewItem[] = [{ tone: "info", title: "Root cause", detail: `Every Microsoft 365 E3 seat was in use. ${leaver?.cn ?? "A leaver"}'s account was disabled a week ago, but the leaver workflow failed before removing the licence, so a disabled account kept a seat.` }];
    if (leaverCloud) items.push(licencesOf(world.entra, leaverCloud.id).some((l) => l.sku.skuPartNumber === SKU) ? { tone: "attention", title: "The leaver still holds a seat", detail: "Remove Microsoft 365 E3 from the disabled account: that's the seat that should have been freed." } : { tone: "good", title: "The leaver's seat was freed", detail: "Group-based licensing then gave the seat to the starter automatically." });
    if (earlierCloud) {
      const holds = licencesOf(world.entra, earlierCloud.id).some((l) => l.sku.skuPartNumber === SKU);
      items.push(holds ? { tone: "attention", title: "Another leaver still holds a seat", detail: `${earlier?.cn ?? "An earlier leaver"} was disabled five weeks ago and still has Microsoft 365 E3. The next starter will hit the same error: reclaim it too.` } : { tone: "good", title: "Every leaver's seat was reclaimed", detail: `You found ${earlier?.cn ?? "the earlier leaver"}'s seat as well, so the next starter won't hit this.` });
    }
    const taken = after(world, ticket).filter((e) => e.operation === "Set-MgUserLicense" && e.outcome === "Success" && e.target.includes(`-${SKU}`) && e.targetId && world.entra.users[e.targetId]?.accountEnabled);
    if (taken.length) items.push({ tone: "attention", title: "A licence was taken from someone working", detail: `${taken.map((e) => e.target.split(":")[0]).join(", ")} lost E3 during the fix. Take seats from leavers, not colleagues.` });
    items.push({ tone: "info", title: "Stop it recurring", detail: "Make licence removal part of offboarding (the JML assistant's leaver run does it) and watch available seats on the Licences page." });
    return [...items, ...workNoteReview(ticket, licenceScenario.hints.length)];
  },
};

// ============================================ INC-013: duplicate UPN on sync
const NEW_SAM = "smarin";

function syncParts(world: World, ticket: Ticket | undefined) {
  const user = ticket ? (world.users[ticket.affectedIds[0]] as UserObject | undefined) : userBySam(world, NEW_SAM);
  const cloud = user ? cloudUserBySource(world.entra, user.id) : undefined;
  return { user, cloud };
}

const upnScenario: ScenarioDefinition = {
  id: "inc-013",
  ticketId: "INC-013",
  title: "New HR advisor can't sign in to Microsoft 365",
  skills: ["Entra Connect", "Sync errors", "UPN uniqueness", "Cloud-only vs synced accounts"],
  hints: [
    "She can sign in to her PC, so Active Directory is fine. Look at her account in Entra ID: what's her user principal name there?",
    "Identity > Entra Connect shows synchronisation errors. AttributeValueMustBeUnique means another object already has the value.",
    "Find the object that already uses her UPN. A cloud-only test account nobody uses can be deleted; then run a delta sync so her synced account gets the right UPN.",
  ],
  setup(draft, nowMs) {
    const domain = draft.domain.dnsRoot;
    const upn = `${NEW_SAM}@${domain}`;
    // Remove what an earlier run left behind.
    const existing = userBySam(draft, NEW_SAM);
    if (existing) {
      for (const g of Object.values(draft.groups)) if (g.memberIds.includes(existing.id)) draft.groups[g.id] = { ...g, memberIds: g.memberIds.filter((m) => m !== existing.id) };
      const users = { ...draft.users };
      delete users[existing.id];
      draft.users = users;
    }
    const cloudUsers = Object.fromEntries(Object.entries(draft.entra.users).filter(([, u]) => !(u.userPrincipalName.toLowerCase() === upn || (existing && u.onPremisesObjectId === existing.id) || /^smarin\d*@/i.test(u.userPrincipalName))));
    draft.entra = { ...draft.entra, users: cloudUsers, sync: { ...draft.entra.sync, errors: draft.entra.sync.errors.filter((e) => !existing || e.adObjectId !== existing.id) } };

    const hrManager = Object.values(draft.users).find((u) => u.accountType === "person" && u.enabled && u.department === "HR" && /manager|head|lead/i.test(u.title ?? ""));
    if (!hrManager || !draft.containers["ou-staff-hr"]) throw new Error("The HR department no longer exists. Reset the lab to restore it.");
    // A cloud-only test account the service desk made for a recruitment system trial last year.
    const testId = stableGuid(`inc-013-test:${draft.seed}`);
    draft.entra = {
      ...draft.entra,
      users: {
        ...draft.entra.users,
        [testId]: { id: testId, userPrincipalName: upn, displayName: "Sofia Marin (test)", givenName: "Sofia", surname: "Marin", mail: null, department: "HR", accountEnabled: true, userType: "Member", source: "cloud", usageLocation: "GB", licences: [], authMethods: [], created: iso(nowMs - 410 * MS_PER_DAY) },
      },
    };
    const rng = createRng((draft.seed ^ 0x13013) >>> 0);
    const id = guidFrom(rng);
    const rid = draft.nextRid;
    draft.nextRid += 1;
    const createdAt = nowMs - 3 * MS_PER_DAY;
    draft.users[id] = {
      id,
      kind: "user",
      sid: `${draft.domain.sidPrefix}-${rid}`,
      rid,
      sam: NEW_SAM,
      upn,
      cn: "Sofia Marin",
      givenName: "Sofia",
      surname: "Marin",
      displayName: "Sofia Marin",
      parentId: "ou-staff-hr",
      department: "HR",
      title: "HR Advisor",
      office: "London",
      city: "London",
      company: "Northstar Labs",
      managerId: hrManager.id,
      mail: `sofia.marin@${domain}`,
      enabled: true,
      pwdLastSet: iso(createdAt + MS_PER_DAY),
      passwordNeverExpires: false,
      cannotChangePassword: false,
      accountExpires: null,
      lockoutTime: null,
      badPwdCount: 0,
      lastBadPassword: null,
      lastLogon: iso(nowMs - 2 * MS_PER_HOUR),
      logonCount: 4,
      adminCount: false,
      accountType: "person",
      created: iso(createdAt),
      modified: iso(createdAt),
    };
    const role = Object.values(draft.groups).find((g) => g.sam === "HR-Staff");
    if (role) draft.groups[role.id] = { ...role, memberIds: [...role.memberIds, id] };
    const lic = Object.values(draft.groups).find((g) => g.sam === LICENCE_GROUP);
    if (lic) draft.groups[lic.id] = { ...lic, memberIds: [...lic.memberIds, id] };
    plantAudit(draft, { at: iso(createdAt), actor: "svc-jml", source: "JML automation", operation: "New-ADUser", target: NEW_SAM, targetId: id, outcome: "Success", message: "Joiner JNR-5131: created from the HR record.", data: { objectId: id } });
    // The scheduler's next delta sync met the duplicate: her object was created with a
    // temporary UPN and the error was logged (as Entra Connect records it).
    invalidateIndex(draft);
    const syncedAt = iso(createdAt + 25 * MS_PER_MINUTE);
    const cloudId = stableGuid(`user:${id}`);
    const placeholder = placeholderUpn(draft.entra, `${NEW_SAM}@${domain}`, id);
    const synced: CloudUser = {
      id: cloudId,
      userPrincipalName: placeholder,
      displayName: "Sofia Marin",
      givenName: "Sofia",
      surname: "Marin",
      mail: `sofia.marin@${domain}`,
      department: "HR",
      jobTitle: "HR Advisor",
      officeLocation: "London",
      city: "London",
      companyName: "Northstar Labs",
      usageLocation: "GB",
      accountEnabled: true,
      userType: "Member",
      source: "synced",
      onPremisesObjectId: id,
      onPremisesImmutableId: guidToImmutableId(id),
      onPremisesSamAccountName: NEW_SAM,
      onPremisesDistinguishedName: dnOf(draft, id),
      onPremisesUserPrincipalName: upn,
      onPremisesLastSyncDateTime: syncedAt,
      licences: [],
      authMethods: [],
      created: syncedAt,
    };
    const cloudGroups = { ...draft.entra.groups };
    for (const name of ["HR-Staff", LICENCE_GROUP]) {
      const g = cloudGroupByName(draft.entra, name);
      if (g) cloudGroups[g.id] = { ...g, memberIds: [...new Set([...g.memberIds, cloudId])] };
    }
    draft.entra = {
      ...draft.entra,
      users: { ...draft.entra.users, [cloudId]: synced },
      groups: cloudGroups,
      sync: {
        ...draft.entra.sync,
        errors: [
          ...draft.entra.sync.errors.filter((e) => e.adObjectId !== id),
          {
            adObjectId: id,
            cloudObjectId: cloudId,
            objectName: "Sofia Marin",
            type: "AttributeValueMustBeUnique",
            attribute: "UserPrincipalName",
            value: upn,
            conflictingObjectId: testId,
            message: `Unable to update this object because the following attributes associated with this object have values that may already be associated with another object in your local directory services: [UserPrincipalName ${upn};]. Correct or remove the duplicate values in your local directory. The UPN conflicts with Sofia Marin (test) (cloud-only), so it was given the temporary UPN ${placeholder}.`,
            firstSeen: syncedAt,
          },
        ],
      },
    };
    draft.tickets["INC-013"] = newTicket(draft, {
      id: "INC-013",
      scenarioId: "inc-013",
      title: "New HR advisor can't sign in to Microsoft 365",
      description: `Sofia Marin started in HR on Monday. She signs in to her laptop fine, but office.com says "We couldn't find an account with that username" when she types ${upn}, and her Teams invite went nowhere. The JML process ran as normal.\n\n${hrManager.givenName ?? "HR"}, ${hrManager.title ?? "HR"}`,
      reporterId: hrManager.id,
      affectedIds: [id, testId],
      priority: "P3",
      impact: "Single user",
      urgency: "Medium",
      category: "Identity / Hybrid",
      channel: "Phone",
      created: iso(nowMs - 30 * MS_PER_MINUTE),
      links: [
        { label: "Entra Connect", route: "/identity?tab=sync" },
        { label: "Sofia Marin in Active Directory", route: "/directory", select: id },
      ],
    });
  },
  verify(world, ticket) {
    const { user, cloud } = syncParts(world, ticket);
    if (!user) {
      const evidence = "Sofia Marin's account no longer exists. Restart the scenario from Lab Control.";
      return [
        { id: "upn", label: "Her Microsoft 365 account uses her real UPN", passed: false, evidence },
        { id: "errors", label: "Entra Connect reports no sync error for her", passed: false, evidence },
      ];
    }
    const errors = world.entra.sync.errors.filter((e) => e.adObjectId === user.id);
    const tests = after(world, ticket).filter((e) => e.operation === "Test-LabCloudSignIn" && e.data?.userId === cloud?.id && e.data?.access === true);
    const checks: CheckResult[] = [
      { id: "upn", label: "Her Microsoft 365 account uses her real UPN", passed: Boolean(cloud && cloud.userPrincipalName.toLowerCase() === user.upn.toLowerCase()), evidence: cloud ? `Entra ID UPN: ${cloud.userPrincipalName} (Active Directory: ${user.upn}).` : "She has no account in Entra ID." },
      { id: "errors", label: "Entra Connect reports no sync error for her", passed: errors.length === 0, evidence: errors.length ? `${errors[0].type} on ${errors[0].attribute} (${errors[0].value}).` : "No sync errors for her object." },
      { id: "verified", label: "A sign-in test succeeded after the fix", passed: tests.length > 0, evidence: tests.length ? `Test-LabCloudSignIn at ${tests.at(-1)?.at.slice(11, 16)} succeeded.` : "Test her sign-in (Identity > What If, or Test-LabCloudSignIn) after fixing it." },
    ];
    return checks;
  },
  review(world, ticket) {
    const { user } = syncParts(world, ticket);
    const testId = ticket.affectedIds[1];
    const items: ReviewItem[] = [{ tone: "info", title: "Root cause", detail: "A cloud-only test account created last year already used smarin@northstar.test. Entra Connect can't give two objects the same UPN, so it synchronised Sofia with a temporary onmicrosoft.com UPN and logged AttributeValueMustBeUnique." }];
    const test = world.entra.users[testId];
    if (!test || test.deletedAt) items.push({ tone: "good", title: "The stale test account is gone", detail: "Deleted cloud users stay in Deleted users for 30 days, then are removed for good." });
    else if (test.userPrincipalName.toLowerCase() !== `${NEW_SAM}@${world.domain.dnsRoot}`) items.push({ tone: "info", title: "The test account was renamed", detail: "That frees the UPN. If nobody needs the test account, delete it rather than keeping an unused sign-in." });
    if (user && user.upn.toLowerCase() !== `${NEW_SAM}@${world.domain.dnsRoot}`) items.push({ tone: "attention", title: "Her on-premises UPN was changed", detail: "HR announced smarin@northstar.test. Changing the new starter's name works around the problem but leaves the stale account holding hers." });
    items.push({ tone: "info", title: "Stop it recurring", detail: "Create test accounts with a test- prefix or in a separate domain, and check Entra Connect's sync errors as part of the joiner checklist." });
    return [...items, ...workNoteReview(ticket, upnScenario.hints.length)];
  },
};

// INC-012 sizes the E3 seats from the demand it finds, so it's planted after
// INC-013 (whose synced starter also takes a seat): only its own starter is cut.
export const ADVANCED_SCENARIO_DEFINITIONS: ScenarioDefinition[] = [secretScenario, upnScenario, licenceScenario];
