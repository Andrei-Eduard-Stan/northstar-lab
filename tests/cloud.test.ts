// Phase 3: the hybrid identity layer (Entra Connect sync, group-based
// licensing, Conditional Access, sign-in logs), Azure (RBAC, locks, policy,
// NSGs, storage, activity log), the INC-004 to INC-006 scenarios, and
// upgrading labs saved before the cloud layers existed.

import { describe, expect, test } from "bun:test";
import { azureFlow, findResource, INTERNET_CLIENT_IP, policyCompliance, rgScope } from "../src/lab/azure";
import { userBySam } from "../src/lab/directory";
import { isWhatIf, LabError } from "../src/lab/engine";
import {
  cloudGroupByName,
  cloudUserBySource,
  cloudUserByUpn,
  evaluateCloudSignIn,
  licencesOf,
  planSync,
  servicePlansOf,
  syncHealth,
} from "../src/lab/entra";
import { generateTemporaryPassword } from "../src/lab/entra-ops";
import { generateWorld } from "../src/lab/generate";
import { computerByName } from "../src/lab/infra";
import type { PersonaId } from "../src/lab/permissions";
import { createMemoryStorage } from "../src/lab/storage";
import type { AzNsg, AzVm, World } from "../src/lab/types";
import { WORLD_SCHEMA } from "../src/lab/types";
import { LabEngine } from "../src/lab/engine";
import { makeLab, NOW, ps, SEED } from "./support";

function lab(persona: PersonaId = "support") {
  const l = makeLab();
  l.engine.setPersona(persona);
  l.session.interp.refreshIdentity();
  return l;
}

const UI = { source: "Entra admin center" } as const;
const PORTAL = { source: "Azure portal" } as const;
const AD = { source: "Directory UI" } as const;

function caught(fn: () => unknown): LabError {
  try {
    fn();
  } catch (error) {
    if (error instanceof LabError) return error;
    throw error;
  }
  throw new Error("Expected a LabError");
}

const leonOf = (w: World) => w.users[w.tickets["INC-004"].affectedIds[0]];
const cfoOf = (w: World) => w.users[w.tickets["INC-006"].affectedIds[0]];
const careers = (w: World) => ({
  nsg: findResource(w.azure, "nsg-snet-web", "Microsoft.Network/networkSecurityGroups") as AzNsg,
  vm: findResource(w.azure, "vm-careers-web-01", "Microsoft.Compute/virtualMachines") as AzVm,
});

describe("hybrid baseline", () => {
  test("the initial sync copied in-scope staff and groups, and nobody else", () => {
    const { engine } = lab();
    const w = engine.world;
    const t = w.entra;
    expect(t.sync.runs[0]).toMatchObject({ kind: "Initial", status: "success" });
    const pshah = userBySam(w, "pshah");
    const cloud = cloudUserBySource(t, pshah?.id ?? "");
    expect(cloud?.userPrincipalName).toBe("pshah@northstar.test");
    expect(cloud?.onPremisesImmutableId).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(cloudUserBySource(t, userBySam(w, "svc-jml")?.id ?? "")).toBeUndefined();
    expect(cloudUserBySource(t, leonOf(w).id)).toBeUndefined();
    expect(cloudGroupByName(t, "Licence-M365-E3")?.licences).toEqual(["SPE_E3"]);
    // INC-013 plants one export error (a duplicate UPN); nothing else is out of step.
    expect(syncHealth(w, NOW).status).toBe("Warning");
    expect(t.sync.errors.map((e) => `${e.type}:${e.attribute}`)).toEqual(["AttributeValueMustBeUnique:UserPrincipalName"]);
    expect(planSync(w, NOW).changes.filter((c) => !t.sync.errors.some((e) => e.adObjectId === c.adObjectId))).toEqual([]);
  });

  test("synced staff are licensed through the group and the sync server exists on-premises", () => {
    const { engine } = lab();
    const w = engine.world;
    const pshah = cloudUserByUpn(w.entra, "pshah@northstar.test");
    const lic = licencesOf(w.entra, pshah?.id ?? "");
    expect(lic.map((l) => [l.sku.skuPartNumber, l.direct, l.active])).toEqual([["SPE_E3", false, true]]);
    expect(servicePlansOf(w.entra, pshah?.id ?? "").has("TEAMS1")).toBe(true);
    const sync = computerByName(w, "NS-SYNC01");
    expect(sync?.ipv4).toBe("10.10.10.50");
  });

  test("generation stays deterministic with the cloud layers and fits browser storage", () => {
    const a = JSON.stringify(generateWorld(SEED, NOW));
    expect(a).toBe(JSON.stringify(generateWorld(SEED, NOW)));
    expect(a.length).toBeLessThan(900_000);
  });

  test("every persona maps to a cloud account with the documented roles", () => {
    const { engine } = lab();
    const names: Record<string, string> = {};
    for (const p of ["employee", "support", "sysadmin", "infra", "azure", "security", "global"] as PersonaId[]) {
      engine.setPersona(p);
      names[p] = engine.cloudActorName();
    }
    expect(names.employee).toBe("pshah@northstar.test");
    expect(names.support).toBe("sd-analyst@northstarlabs.onmicrosoft.com");
    expect(names.global).toBe("ga-admin@northstarlabs.onmicrosoft.com");
  });
});

describe("Entra ID operations", () => {
  test("synced users are mastered on-premises; cloud-mastered usage location can change", () => {
    const { engine } = lab("sysadmin");
    const pshah = cloudUserByUpn(engine.world.entra, "pshah@northstar.test");
    const err = caught(() => engine.entra.updateUser(pshah?.id ?? "", { jobTitle: "Team Lead" }, UI));
    expect(err.message).toContain("on-premises mastered Directory Sync objects");
    expect(err.serviceCode).toBe("Request_BadRequest");
    const updated = engine.entra.updateUser(pshah?.id ?? "", { usageLocation: "IE" }, UI);
    expect(isWhatIf(updated) ? null : updated.usageLocation).toBe("IE");
  });

  test("role checks: the service desk can't manage groups, a Groups Administrator can", () => {
    const { engine } = lab("support");
    const travel = cloudGroupByName(engine.world.entra, "CA-Exclusion-Travel");
    const pshah = cloudUserByUpn(engine.world.entra, "pshah@northstar.test");
    const denied = caught(() => engine.entra.addGroupMember(travel?.id ?? "", pshah?.id ?? "", UI));
    expect(denied.message).toBe("Insufficient privileges to complete the operation.");
    expect(denied.detail).toContain("Groups Administrator");
    expect(engine.world.audit.at(-1)).toMatchObject({ outcome: "Denied", actor: "sd-analyst@northstarlabs.onmicrosoft.com" });
    engine.setPersona("sysadmin");
    engine.entra.addGroupMember(travel?.id ?? "", pshah?.id ?? "", UI);
    expect(cloudGroupByName(engine.world.entra, "CA-Exclusion-Travel")?.memberIds).toContain(pshah?.id);
  });

  test("synced groups can't be changed in the cloud", () => {
    const { engine } = lab("global");
    const lic = cloudGroupByName(engine.world.entra, "Licence-M365-E3");
    const pshah = cloudUserByUpn(engine.world.entra, "pshah@northstar.test");
    const err = caught(() => engine.entra.removeGroupMember(lic?.id ?? "", pshah?.id ?? "", UI));
    expect(err.message).toContain("on-premises mastered");
  });

  test("licences: usage location is required, and group-inherited licences can't be removed directly", () => {
    const { engine } = lab("support");
    const created = engine.entra;
    engine.setPersona("sysadmin");
    const pw = generateTemporaryPassword();
    const user = created.createUser({ displayName: "Lab Tester", userPrincipalName: "lab.tester@northstarlabs.onmicrosoft.com", password: pw, usageLocation: null }, UI);
    if (isWhatIf(user)) throw new Error("unexpected WhatIf");
    engine.setPersona("support");
    expect(caught(() => engine.entra.setLicence(user.id, "SPE_E3", true, UI)).message).toBe("License assignment cannot be done for user with invalid usage location.");
    const pshah = cloudUserByUpn(engine.world.entra, "pshah@northstar.test");
    expect(caught(() => engine.entra.setLicence(pshah?.id ?? "", "SPE_E3", false, UI)).message).toBe(
      "User license is inherited from a group membership and it cannot be removed directly from the user.",
    );
  });

  test("weak cloud passwords are refused; reset revokes sessions; synced users reset on-premises", () => {
    const { engine } = lab("sysadmin");
    const weak = caught(() => engine.entra.createUser({ displayName: "Weak", userPrincipalName: "weak@northstarlabs.onmicrosoft.com", password: "x".repeat(5) }, UI));
    expect(weak.code).toBe("PasswordPolicy");
    const pshah = cloudUserByUpn(engine.world.entra, "pshah@northstar.test");
    expect(caught(() => engine.entra.resetPassword(pshah?.id ?? "", generateTemporaryPassword(), UI)).detail).toContain("Password writeback");
    const revoked = engine.entra.revokeSessions(pshah?.id ?? "", UI);
    expect(isWhatIf(revoked) ? null : revoked.sessionsRevokedAt).toBe(new Date(NOW).toISOString());
  });

  test("Conditional Access: legacy clients are blocked, MFA is required off-site, breakglass is excluded", () => {
    const { engine } = lab();
    const w = engine.world;
    const legacy = evaluateCloudSignIn(w, { upn: "pshah@northstar.test", app: "exchange", location: "london", clientApp: "legacy", device: "hybrid" });
    expect(legacy.errorCode).toBe(53003);
    const home = evaluateCloudSignIn(w, { upn: "pshah@northstar.test", app: "exchange", location: "home", clientApp: "browser", device: "hybrid" });
    expect(home.access).toBe(true);
    expect(home.mfaRequired).toBe(true);
    // Finance needs a compliant device (CA007): a personal device is blocked even with MFA.
    const personal = evaluateCloudSignIn(w, { upn: "pshah@northstar.test", app: "exchange", location: "home", clientApp: "browser", device: "unmanaged" });
    expect(personal.errorCode).toBe(53000);
    const bg = evaluateCloudSignIn(w, { upn: "breakglass01@northstarlabs.onmicrosoft.com", app: "azure", location: "us", clientApp: "browser", device: "unmanaged" });
    expect(bg.policies.filter((p) => p.outcome === "failure")).toEqual([]);
  });

  test("a sign-in test is audited and lands in the sign-in log", () => {
    const { engine } = lab();
    const before = engine.world.entra.signIns.length;
    const e = engine.entra.testSignIn({ upn: "pshah@northstar.test", app: "teams", location: "london", clientApp: "modern", device: "hybrid" }, UI);
    expect(e.access).toBe(true);
    expect(engine.world.entra.signIns.length).toBe(before + 1);
    expect(engine.world.audit.at(-1)).toMatchObject({ operation: "Test-LabCloudSignIn", data: { app: "teams", access: true } });
  });
});

describe("Entra Connect sync", () => {
  test("a change in AD reaches Entra ID only after a sync cycle", () => {
    const { engine } = lab("sysadmin");
    const pshah = userBySam(engine.world, "pshah");
    engine.updateUser(pshah?.id ?? "", { title: "Senior Accounts Payable Analyst" }, AD);
    expect(cloudUserBySource(engine.world.entra, pshah?.id ?? "")?.jobTitle).toBe("Accounts Payable Analyst");
    expect(planSync(engine.world, engine.now()).changes.map((c) => c.attributes.map((a) => a.name)).flat()).toContain("jobTitle");
    engine.advanceClock(31 * 60_000);
    expect(cloudUserBySource(engine.world.entra, pshah?.id ?? "")?.jobTitle).toBe("Senior Accounts Payable Analyst");
    // INC-013's duplicate UPN is still open, so every run also reports that one export error.
    expect(engine.world.entra.sync.runs[0]).toMatchObject({ trigger: "Scheduler", status: "completed-export-errors", updates: 1 });
  });

  test("manual sync needs on-premises rights and a running ADSync service", () => {
    const { engine } = lab("support");
    expect(caught(() => engine.entra.runSync("Delta", AD)).code).toBe("AccessDenied");
    engine.setPersona("infra");
    const server = computerByName(engine.world, "NS-SYNC01");
    engine.controlService(server?.id ?? "", "ADSync", "stop", AD);
    expect(caught(() => engine.entra.runSync("Delta", AD)).message).toContain("Connection to the ADSync service failed");
    engine.controlService(server?.id ?? "", "ADSync", "start", AD);
    const run = engine.entra.runSync("Delta", AD);
    expect(isWhatIf(run) ? null : run.status).toBe("completed-export-errors");
  });

  test("a disabled connector account stops the cycle and logs an ADSync error", () => {
    const { engine } = lab("infra");
    engine.entra.injectCloudFault("disableConnector");
    const run = engine.entra.runSync("Delta", AD);
    expect(isWhatIf(run) ? null : run.status).toBe("no-start-credentials");
    expect(syncHealth(engine.world, engine.now()).status).toBe("Error");
    expect(engine.world.events.at(-1)?.key).toBe("adsync.runfail");
  });

  test("the deletion threshold stops a run that would delete too much", () => {
    const { engine } = lab("infra");
    const s = engine.world.entra.sync;
    engine.entra.setSyncScope(s.scope.include.filter((id) => id !== "ou-staff"), s.scope.exclude, AD);
    const run = engine.entra.runSync("Delta", AD);
    expect(isWhatIf(run) ? null : run.status).toBe("stopped-deletion-threshold-exceeded");
    expect(cloudUserByUpn(engine.world.entra, "pshah@northstar.test")).toBeDefined();
  });

  test("a UPN conflict gets a placeholder name and a sync error", () => {
    const { engine } = lab("sysadmin");
    const pw = generateTemporaryPassword();
    engine.entra.createUser({ displayName: "Clash", userPrincipalName: "clash@northstar.test", password: pw }, UI);
    const pshah = userBySam(engine.world, "pshah");
    engine.updateUser(pshah?.id ?? "", { upn: "clash@northstar.test" }, AD);
    engine.setPersona("infra");
    engine.entra.runSync("Delta", AD);
    const cloud = cloudUserBySource(engine.world.entra, pshah?.id ?? "");
    expect(cloud?.userPrincipalName).toMatch(/^clash\+\d{4}@northstarlabs\.onmicrosoft\.com$/);
    expect(engine.world.entra.sync.errors.map((e) => e.attribute)).toContain("UserPrincipalName");
  });
});

describe("Azure", () => {
  test("RBAC: Reader can't change an NSG; the error is Azure's AuthorizationFailed and lands in the activity log", () => {
    const { engine } = lab("sysadmin");
    const { nsg } = careers(engine.world);
    const rule = { ...nsg.rules[1], description: "edited" };
    const err = caught(() => engine.azure.upsertNsgRule(nsg.id, rule, PORTAL));
    expect(err.serviceCode).toBe("AuthorizationFailed");
    expect(err.message).toContain("does not have authorization to perform action 'Microsoft.Network/networkSecurityGroups/securityRules/write'");
    expect(engine.world.azure.activity.at(-1)).toMatchObject({ status: "Failed", errorCode: "AuthorizationFailed" });
  });

  test("locks: a CanNotDelete lock blocks a rule DELETE but not an edit", () => {
    const { engine } = lab("infra");
    const { nsg } = careers(engine.world);
    const err = caught(() => engine.azure.deleteNsgRule(nsg.id, "Deny-Internet-Inbound", PORTAL));
    expect(err.serviceCode).toBe("ScopeLocked");
    const block = nsg.rules.find((r) => r.name === "Deny-Internet-Inbound");
    if (!block) throw new Error("planted rule missing");
    engine.azure.upsertNsgRule(nsg.id, { ...block, sourceAddressPrefix: "192.0.2.66" }, { ...PORTAL, originalName: block.name });
    expect(careers(engine.world).nsg.rules.find((r) => r.name === "Deny-Internet-Inbound")?.sourceAddressPrefix).toBe("192.0.2.66");
  });

  test("Contributor can't manage locks or access; Owner can", () => {
    const { engine } = lab("azure");
    const lock = engine.world.azure.locks[0];
    expect(caught(() => engine.azure.removeLock(lock.id, PORTAL)).serviceCode).toBe("AuthorizationFailed");
    engine.setPersona("global");
    engine.azure.removeLock(lock.id, PORTAL);
    expect(engine.world.azure.locks.length).toBe(0);
  });

  test("policy: resource groups need a CostCentre tag; storage names are global", () => {
    const { engine } = lab("azure");
    const denied = caught(() => engine.azure.createResourceGroup("rg-test-uks", "uksouth", {}, PORTAL));
    expect(denied.serviceCode).toBe("RequestDisallowedByPolicy");
    engine.azure.createResourceGroup("rg-test-uks", "uksouth", { CostCentre: "IT-LAB" }, PORTAL);
    const taken = caught(() => engine.azure.createStorageAccount({ name: "careers", resourceGroup: "rg-test-uks", location: "uksouth", sku: "Standard_LRS" }, PORTAL));
    expect(taken.serviceCode).toBe("StorageAccountAlreadyTaken");
    expect(caught(() => engine.azure.createStorageAccount({ name: "stnstest01", resourceGroup: "rg-test-uks", location: "eastus", sku: "Standard_LRS" }, PORTAL)).serviceCode).toBe("RequestDisallowedByPolicy");
    engine.azure.createStorageAccount({ name: "stnstest01", resourceGroup: "rg-test-uks", location: "uksouth", sku: "Standard_LRS" }, PORTAL);
    expect(policyCompliance(engine.world.azure).find((r) => r.name === "stnstest01" && r.assignment.name === "storage-restrict-network")?.compliant).toBe(false);
  });

  test("on-premises Test-NetConnection to Azure: public IP through the office egress, private VNet addresses don't route", () => {
    const { engine } = lab("support");
    const pub = engine.testNetConnection(null, "203.0.113.25", 3389, AD);
    expect(pub.tcpSucceeded).toBe(false);
    const priv = engine.testNetConnection(null, "10.50.1.4", 443, AD);
    expect(priv.detail).toContain("no VPN or ExpressRoute");
  });
});

describe("INC-004 new starter", () => {
  test("move, license, sync and test: verification passes and review praises the group licence", () => {
    const { engine } = lab("support");
    const leon = leonOf(engine.world);
    engine.startTicket("INC-004", AD);
    expect(engine.resolveTicket("INC-004", "tried", AD).resolved).toBe(false);
    engine.moveObject(leon.id, "ou-staff-compliance", AD);
    const lic = engine.findGroupBySam("Licence-M365-E3");
    engine.addGroupMembers(lic?.id ?? "", [leon.id], AD);
    engine.setPersona("infra");
    engine.entra.runSync("Delta", AD);
    engine.setPersona("support");
    const signIn = () => engine.entra.testSignIn({ upn: leon.upn, app: "teams", location: "london", clientApp: "modern", device: "hybrid" }, UI);
    // INC-012 left no free E3 seat: Leon's group licence is in error until leavers' seats are reclaimed.
    expect(signIn().access).toBe(false);
    expect(engine.resolveTicket("INC-004", "tried", AD).checks.find((c) => c.id === "licence")?.evidence).toContain("no seats left");
    for (const id of engine.world.tickets["INC-012"].affectedIds.slice(1)) {
      const leaver = cloudUserBySource(engine.world.entra, id);
      if (leaver) engine.entra.setLicence(leaver.id, "SPE_E3", false, UI);
    }
    const e = signIn();
    expect(e.access).toBe(true);
    engine.addTicketNote("INC-004", "Moved Leon to OU=Compliance and added Licence-M365-E3; delta sync; Teams works.", AD);
    const result = engine.resolveTicket("INC-004", "Moved to Compliance OU, licensed via group, synced.", AD);
    expect(result.checks.filter((c) => !c.passed)).toEqual([]);
    expect(result.resolved).toBe(true);
    expect(result.ticket.resolution?.review.map((r) => r.title)).toContain("Licensed through the group");
  });

  test("restart re-plants the cause and resets the sync scope", () => {
    const { engine } = lab("infra");
    const s = engine.world.entra.sync;
    engine.entra.setSyncScope(s.scope.include, [], AD);
    engine.restartScenario("INC-004");
    expect(engine.world.entra.sync.scope.exclude).toEqual(["ou-staff-contractors"]);
    const leons = Object.values(engine.world.users).filter((u) => u.givenName === "Leon" && u.surname === "Fischer");
    expect(leons.length).toBe(1);
    expect(leons[0].parentId).toBe("ou-staff-contractors");
  });
});

describe("INC-005 careers site", () => {
  test("scoping the deny rule to the scanner fixes candidates and keeps the scanner out", () => {
    const { engine } = lab("infra");
    const { nsg, vm } = careers(engine.world);
    engine.startTicket("INC-005", AD);
    expect(azureFlow(engine.world, { kind: "internet", ip: INTERNET_CLIENT_IP, label: "x" }, vm, 443).allowed).toBe(false);
    const block = nsg.rules.find((r) => r.name === "Deny-Internet-Inbound");
    if (!block) throw new Error("planted rule missing");
    expect(caught(() => engine.azure.deleteNsgRule(nsg.id, block.name, PORTAL)).serviceCode).toBe("ScopeLocked");
    engine.azure.upsertNsgRule(nsg.id, { ...block, sourceAddressPrefix: "192.0.2.66" }, { ...PORTAL, originalName: block.name });
    const test = engine.azure.testConnection({ kind: "internet" }, vm.id, 443, PORTAL);
    expect(test.allowed).toBe(true);
    const result = engine.resolveTicket("INC-005", "Scoped SEC-2207 deny rule to the scanner address.", AD);
    expect(result.resolved).toBe(true);
    const titles = result.ticket.resolution?.review.map((r) => r.title) ?? [];
    expect(titles).toContain("The scanner is still blocked");
    expect(titles).toContain("Delete lock left in place");
    expect(titles).toContain("You met the resource lock");
  });

  test("the activity log shows who planted the rule", () => {
    const { engine } = lab();
    const entry = engine.world.azure.activity.find((a) => a.resourceId.endsWith("/securityRules/Deny-Internet-Inbound"));
    expect(entry?.caller).toBe("az-admin@northstarlabs.onmicrosoft.com");
  });
});

describe("INC-006 executive abroad", () => {
  test("the travel exclusion fixes the CFO; disabling CA004 instead fails verification", () => {
    const { engine } = lab("sysadmin");
    const cfo = cfoOf(engine.world);
    const cloud = cloudUserBySource(engine.world.entra, cfo.id);
    const travel = cloudGroupByName(engine.world.entra, "CA-Exclusion-Travel");
    engine.startTicket("INC-006", AD);
    engine.entra.addGroupMember(travel?.id ?? "", cloud?.id ?? "", UI);
    engine.entra.testSignIn({ upn: cloud?.userPrincipalName ?? "", app: "exchange", location: "france", clientApp: "modern", device: "hybrid" }, UI);
    engine.addTicketNote("INC-006", "Added to CA-Exclusion-Travel until Friday; remove on return.", AD);
    const ok = engine.resolveTicket("INC-006", "Travel exclusion.", AD);
    expect(ok.checks.filter((c) => !c.passed)).toEqual([]);
    expect(ok.ticket.resolution?.review.map((r) => r.title)).toContain("Exception has an end date");

    const other = lab("security");
    const policy = other.engine.world.entra.policies.find((p) => p.name.startsWith("CA004"));
    other.engine.startTicket("INC-006", AD);
    other.engine.entra.updatePolicy(policy?.id ?? "", { state: "disabled" }, UI);
    const c2 = cfoOf(other.engine.world);
    const cloud2 = cloudUserBySource(other.engine.world.entra, c2.id);
    other.engine.entra.testSignIn({ upn: cloud2?.userPrincipalName ?? "", app: "exchange", location: "france", clientApp: "modern", device: "hybrid" }, UI);
    const bad = other.engine.resolveTicket("INC-006", "Turned the policy off.", AD);
    expect(bad.resolved).toBe(false);
    expect(bad.checks.find((c) => c.id === "others")?.passed).toBe(false);
  });
});

describe("upgrade", () => {
  test("a schema 2 save gains the cloud layers and tickets, keeping its directory changes", () => {
    const legacy = JSON.parse(JSON.stringify(generateWorld(SEED, NOW)));
    const pshah = Object.values(legacy.users as Record<string, { id: string; sam: string; title?: string }>).find((u) => u.sam === "pshah");
    if (!pshah) throw new Error("fixture");
    legacy.users[pshah.id].title = "Upgraded Analyst";
    delete legacy.entra;
    delete legacy.azure;
    for (const id of ["INC-004", "INC-005", "INC-006"]) delete legacy.tickets[id];
    legacy.schema = 2;
    const storage = createMemoryStorage();
    storage.data.set("test:records", JSON.stringify({ schema: 2, rev: 4, savedAt: new Date(NOW).toISOString(), world: legacy }));
    storage.data.set("test:records:rev", "4");
    const engine = new LabEngine({ storage, clock: () => NOW, seed: SEED });
    expect(engine.loadIssue).toBeNull();
    const w = engine.world;
    expect(w.schema).toBe(WORLD_SCHEMA);
    expect(Object.keys(w.tickets).sort()).toEqual(["INC-001", "INC-002", "INC-003", "INC-004", "INC-005", "INC-006", "INC-007", "INC-008", "INC-009", "INC-010", "INC-011", "INC-012", "INC-013"]);
    expect(cloudUserBySource(w.entra, pshah.id)?.jobTitle).toBe("Upgraded Analyst");
    expect(Object.keys(w.azure.resources).length).toBeGreaterThan(5);
    expect(rgScope(w.azure, "rg-network-uks")).toContain(w.azure.subscriptionId);
    expect(JSON.parse(storage.data.get("test:records") ?? "{}").schema).toBe(WORLD_SCHEMA);
  });
});

describe("console: Microsoft Graph and Entra Connect", () => {
  test("Graph needs a session; default properties are sparse like the real SDK", () => {
    const { session } = lab("support");
    expect(ps(session, "Get-MgUser -UserId pshah@northstar.test").errors.join("\n")).toContain("Authentication needed. Please call Connect-MgGraph.");
    expect(ps(session, "Connect-MgGraph -Scopes User.Read.All -NoWelcome").errors).toEqual([]);
    expect(ps(session, "(Get-MgUser -UserId pshah@northstar.test).AccountEnabled").out).toEqual([]);
    expect(ps(session, "(Get-MgUser -UserId pshah@northstar.test -Property AccountEnabled,UsageLocation).AccountEnabled").out).toEqual(["True"]);
    expect(ps(session, "(Get-MgUser -Filter \"startswith(displayName,'Priya')\").UserPrincipalName").out).toEqual(["pshah@northstar.test"]);
    expect(ps(session, "(Get-MgUser).Count").out).toEqual(["100"]);
    expect(Number(ps(session, "(Get-MgUser -All).Count").out[0])).toBeGreaterThan(200);
  });

  test("missing scopes and missing roles both give Insufficient privileges, with a lab hint", () => {
    const { session, engine } = lab("support");
    ps(session, "Connect-MgGraph -Scopes User.Read.All -NoWelcome");
    const noScope = ps(session, "Get-MgAuditLogSignIn -Top 1");
    expect(noScope.errors.join("\n")).toContain("Insufficient privileges to complete the operation.");
    expect(noScope.errors.join("\n")).toContain("Connect-MgGraph -Scopes AuditLog.Read.All");
    ps(session, "Connect-MgGraph -Scopes AuditLog.Read.All,GroupMember.ReadWrite.All,Group.Read.All -NoWelcome");
    const cfo = engine.world.users[engine.world.tickets["INC-006"].affectedIds[0]];
    expect(ps(session, "(Get-MgAuditLogSignIn -Filter \"status/errorCode eq 53003\" -Top 1).UserPrincipalName").out).toEqual([cfo.upn]);
    const denied = ps(session, "$g = Get-MgGroup -Filter \"displayName eq 'CA-Exclusion-Travel'\"; New-MgGroupMember -GroupId $g.Id -DirectoryObjectId pshah@northstar.test");
    expect(denied.errors.join("\n")).toContain("Status: 403 (Forbidden)");
    expect(denied.errors.join("\n")).toContain("ErrorCode: Authorization_RequestDenied");
    engine.setPersona("employee");
    const employee = ps(session, "Connect-MgGraph -Scopes AuditLog.Read.All -NoWelcome; Get-MgAuditLogSignIn -Top 1");
    expect(employee.errors.join("\n")).toContain("Reports Reader");
  });

  test("switching persona invalidates the Graph session", () => {
    const { session, engine } = lab("support");
    ps(session, "Connect-MgGraph -Scopes User.Read.All -NoWelcome");
    engine.setPersona("sysadmin");
    expect(ps(session, "Get-MgUser -Top 1").errors.join("\n")).toContain("you switched persona");
  });

  test("ADSync cmdlets exist only on NS-SYNC01, and need sync rights there", () => {
    const { session, engine } = lab("infra");
    expect(ps(session, "Start-ADSyncSyncCycle -PolicyType Delta").errors.join("\n")).toContain("installed only on the Entra Connect server");
    const r = ps(session, "Invoke-Command -ComputerName NS-SYNC01 { Start-ADSyncSyncCycle -PolicyType Delta }");
    expect(r.errors).toEqual([]);
    expect(r.text).toContain("Success");
    expect(engine.world.entra.sync.runs[0].trigger).toBe("Manual");
    expect(ps(session, "Invoke-Command -ComputerName NS-SYNC01 { (Get-ADSyncScheduler).SyncCycleEnabled }").out).toEqual(["True"]);
    engine.setPersona("support");
    expect(ps(session, "Invoke-Command -ComputerName NS-SYNC01 { Start-ADSyncSyncCycle }").errors.join("\n")).toMatch(/Access is denied|Insufficient access rights/);
  });

  test("Test-LabCloudSignIn explains a Conditional Access block", () => {
    const { session, engine } = lab("support");
    const cfo = engine.world.users[engine.world.tickets["INC-006"].affectedIds[0]];
    const r = ps(session, `Test-LabCloudSignIn ${cfo.upn} -Application exchange -Location france | Format-List SignIn,ErrorCode,Reason`);
    expect(r.text).toContain("53003");
    expect(r.text).toMatch(/SignIn\s*:\s*Failure/);
  });
});

describe("console: Az", () => {
  test("Az needs a session and a subscription; the service desk has no Azure role", () => {
    const { session } = lab("support");
    expect(ps(session, "Get-AzVM").errors.join("\n")).toContain("Run Connect-AzAccount to login.");
    const c = ps(session, "Connect-AzAccount");
    expect(c.text).toContain("No subscriptions found");
    expect(ps(session, "Get-AzResourceGroup").errors.join("\n")).toContain("No subscription found in the context");
  });

  test("the NSG object pattern: read, change, PUT; Reader is refused with Azure's error shape", () => {
    const { session, engine } = lab("sysadmin");
    ps(session, "Connect-AzAccount");
    const reader = ps(session, "Get-AzNetworkSecurityGroup -Name nsg-snet-web -ResourceGroupName rg-network-uks | Remove-AzNetworkSecurityRuleConfig -Name Deny-Internet-Inbound | Set-AzNetworkSecurityGroup");
    expect(reader.errors.join("\n")).toContain("ErrorCode: AuthorizationFailed");
    expect(reader.errors.join("\n")).toContain("StatusCode: 403");
    engine.setPersona("infra");
    ps(session, "Connect-AzAccount");
    expect(ps(session, "(Test-NetConnection 203.0.113.25 -Port 443).TcpTestSucceeded").out).toEqual(["False"]);
    const flow = ps(session, "$vm = Get-AzVM -Name vm-careers-web-01 -ResourceGroupName rg-careers-uks; Test-AzNetworkWatcherIPFlow -Location uksouth -TargetVirtualMachineId $vm.Id -Direction Inbound -Protocol TCP -LocalPort 443 -RemoteIPAddress 192.0.2.10 -RemotePort 50000");
    expect(flow.text).toContain("Deny-Internet-Inbound");
    const put = ps(session, "$nsg = Get-AzNetworkSecurityGroup -Name nsg-snet-web -ResourceGroupName rg-network-uks\n$nsg | Set-AzNetworkSecurityRuleConfig -Name Deny-Internet-Inbound -SourceAddressPrefix 192.0.2.66 | Set-AzNetworkSecurityGroup | Out-Null");
    expect(put.errors).toEqual([]);
    expect(ps(session, "(Test-NetConnection 203.0.113.25 -Port 443).TcpTestSucceeded").out).toEqual(["True"]);
    expect(ps(session, "(Test-LabAzureConnection vm-careers-web-01 443 -From Internet).Result").out).toEqual(["Connected"]);
    expect(ps(session, "Get-AzActivityLog -ResourceGroupName rg-network-uks -MaxRecord 1 | Select-Object -ExpandProperty OperationName").out).toEqual(["Microsoft.Network/networkSecurityGroups/write"]);
  });

  test("locks, policy and access control errors come back from the cmdlets", () => {
    const { session } = lab("azure");
    ps(session, "Connect-AzAccount");
    expect(ps(session, "Remove-AzResourceLock -LockName lock-network-nodelete -ResourceGroupName rg-network-uks -Force").errors.join("\n")).toContain("ErrorCode: AuthorizationFailed");
    expect(ps(session, "New-AzResourceGroup -Name rg-x-uks -Location uksouth").errors.join("\n")).toContain("ErrorCode: RequestDisallowedByPolicy");
    expect(ps(session, "Remove-AzResourceGroup -Name rg-network-uks -Force").errors.join("\n")).toContain("ErrorCode: ScopeLocked");
    expect(ps(session, "(Get-AzPolicyState -Filter \"ComplianceState eq 'NonCompliant'\").ResourceName").out).toEqual(expect.arrayContaining(["NetworkWatcherRG", "stnslabsandbox01"]));
    expect(ps(session, "(Get-AzRoleAssignment -ResourceGroupName rg-network-uks).RoleDefinitionName").out).toEqual(expect.arrayContaining(["Network Contributor", "Contributor"]));
  });
});
