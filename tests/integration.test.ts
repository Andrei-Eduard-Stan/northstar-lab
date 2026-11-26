// Spec integration tests 1-3 and 6-8, run against one shared world: what the
// Directory UI changes is what PowerShell sees, and vice versa.

import { describe, expect, test } from "bun:test";
import { evaluateShareAccess, evaluateSignIn } from "../src/lab/access";
import { accountState, directGroups, groupBySam, userBySam } from "../src/lab/directory";
import { LabError } from "../src/lab/engine";
import { generateWorld } from "../src/lab/generate";
import { createMemoryStorage } from "../src/lab/storage";
import { PSObject } from "../src/ps/values";
import { makeLab, NOW, ps, SEED, values } from "./support";

/** A throwaway value that satisfies the lab's complexity rules, generated at run time. */
function randomPolicyCompliantValue(): string {
  const pick = (chars: string, n: number) => Array.from({ length: n }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return pick("ABCDEFGHJKMNPQRSTUVWXYZ", 4) + pick("abcdefghijkmnpqrstuvwxyz", 6) + pick("23456789", 3) + pick("!#%&*+-=", 2);
}

describe("1. user created in the UI is visible to PowerShell", () => {
  test("Directory UI create -> Get-ADUser", () => {
    const { engine, session } = makeLab();
    engine.createUser(
      { name: "Alice Morgan", givenName: "Alice", surname: "Morgan", sam: "amorgan", upn: "amorgan@northstar.test", parentId: "ou-staff-finance", department: "Finance", title: "Accounts Payable Analyst" },
      { source: "Directory UI" },
    );
    const [user] = values(session, 'Get-ADUser -Identity "amorgan" -Properties Department,Enabled');
    expect(user).toBeInstanceOf(PSObject);
    expect((user as PSObject).get("Department")).toBe("Finance");
    expect((user as PSObject).get("Enabled")).toBe(false);
    expect((user as PSObject).get("DistinguishedName")).toBe("CN=Alice Morgan,OU=Finance,OU=Staff,OU=Northstar Labs,DC=northstar,DC=test");
  });

  test("the spec's acceptance workflow, end to end", () => {
    const { engine, session } = makeLab();
    engine.createUser({ name: "Alice Morgan", sam: "amorgan", parentId: "ou-staff-finance", department: "Finance" }, { source: "Directory UI" });
    const add = ps(session, 'Add-ADGroupMember -Identity "Finance-Share-RW" -Members "amorgan"');
    expect(add.errors).toEqual([]);
    const groups = values(session, 'Get-ADPrincipalGroupMembership -Identity "amorgan" | Select-Object -ExpandProperty Name');
    expect(groups).toContain("Finance-Share-RW");
    // What the Directory UI reads (the same world) reflects the change.
    const alice = userBySam(engine.world, "amorgan");
    expect(directGroups(engine.world, alice?.id ?? "").map((g) => g.sam)).toContain("Finance-Share-RW");
  });
});

describe("2. group membership changes file share access", () => {
  test("adding Daniel to Finance-Staff grants Modify through nesting", () => {
    const { engine, session } = makeLab();
    const daniel = userBySam(engine.world, "dokafor");
    expect(evaluateShareAccess(engine.world, daniel?.id ?? "", "share-finance", NOW).level).toBe("None");
    ps(session, "Add-ADGroupMember -Identity Finance-Staff -Members dokafor");
    const result = evaluateShareAccess(engine.world, daniel?.id ?? "", "share-finance", NOW);
    expect(result.level).toBe("Modify");
    expect(result.matches.some((m) => m.layer === "NTFS" && m.via.join(">") === "dokafor>Finance-Staff>Finance-Share-RW")).toBe(true);
  });

  test("an explicit Deny ACE removes access", () => {
    const { engine } = makeLab();
    const priya = userBySam(engine.world, "pshah");
    const world = engine.world;
    const finance = world.shares["share-finance"];
    const financeStaff = groupBySam(world, "Finance-Staff");
    world.shares["share-finance"] = { ...finance, ntfsAcl: [...finance.ntfsAcl, { principal: { kind: "object", id: financeStaff?.id ?? "" }, type: "Deny", rights: "Read" }] };
    expect(evaluateShareAccess(world, priya?.id ?? "", "share-finance", NOW).level).toBe("None");
  });
});

describe("3. disabling an account makes simulated authentication fail", () => {
  test("Disable-ADAccount -> Test-LabSignIn fails with 0xC0000072", () => {
    const { engine, session } = makeLab();
    ps(session, "Disable-ADAccount -Identity pshah");
    const [result] = values(session, "Test-LabSignIn pshah");
    expect((result as PSObject).get("Result")).toBe("Failure");
    expect((result as PSObject).get("Status")).toBe("0xC0000072");
    const priya = userBySam(engine.world, "pshah");
    expect(evaluateShareAccess(engine.world, priya?.id ?? "", "share-finance", NOW).level).toBe("None");
  });

  test("lockouts, expiry and must-change are evaluated from state", () => {
    const { engine } = makeLab();
    const states = Object.values(engine.world.users).map((u) => ({ u, s: accountState(engine.world, u, NOW), r: evaluateSignIn(engine.world, u.id, NOW) }));
    const locked = states.filter((x) => x.s.lockedOut);
    expect(locked.length).toBe(3);
    expect(locked.every((x) => x.r.status === "0xC0000234")).toBe(true);
    expect(states.some((x) => x.r.status === "0xC0000193")).toBe(true);
    expect(states.some((x) => x.r.status === "0xC0000224")).toBe(true);
  });
});

describe("6. remediation is verified from state and history, then audited", () => {
  test("INC-001 cannot be resolved until access is fixed and verified", () => {
    const { engine, session } = makeLab();
    const first = engine.resolveTicket("INC-001", "Added to the group", { source: "Service Desk" });
    expect(first.resolved).toBe(false);
    expect(first.checks.map((c) => c.passed)).toEqual([false, false]);

    ps(session, "Add-ADGroupMember -Identity Finance-Staff -Members dokafor");
    const unverified = engine.resolveTicket("INC-001", "Added to the group", { source: "Service Desk" });
    expect(unverified.checks.map((c) => c.passed)).toEqual([true, false]);

    ps(session, "Test-LabShareAccess -Identity dokafor -Path \\\\NS-FS01\\Finance");
    const done = engine.resolveTicket("INC-001", "Daniel was missing from Finance-Staff after his move; added him and verified Modify access.", { source: "Service Desk" });
    expect(done.resolved).toBe(true);
    expect(done.ticket.status).toBe("Resolved");
    const review = done.ticket.resolution?.review.map((r) => r.title) ?? [];
    expect(review).toContain("Access granted through the role group");
    expect(review).toContain("Previous team's access remains");
    const audit = engine.world.audit.filter((e) => e.operation === "Resolve-LabTicket");
    expect(audit.map((e) => e.outcome)).toEqual(["Failed", "Failed", "Success"]);
  });

  test("restarting the scenario re-plants the root cause", () => {
    const { engine, session } = makeLab();
    ps(session, "Add-ADGroupMember -Identity Finance-Staff -Members dokafor");
    engine.restartScenario("INC-001");
    const daniel = userBySam(engine.world, "dokafor");
    expect(evaluateShareAccess(engine.world, daniel?.id ?? "", "share-finance", NOW).level).toBe("None");
    expect(engine.world.tickets["INC-001"].status).toBe("New");
  });
});

describe("7. snapshots", () => {
  test("save, change, restore", () => {
    const storage = createMemoryStorage();
    const { engine, session } = makeLab({ storage });
    const snapshot = engine.saveSnapshot("Before changes");
    ps(session, "Disable-ADAccount pshah; Remove-ADGroupMember Finance-Staff -Members pshah -Confirm:$false");
    expect(userBySam(engine.world, "pshah")?.enabled).toBe(false);
    engine.restoreSnapshot(snapshot.id);
    const priya = userBySam(engine.world, "pshah");
    expect(priya?.enabled).toBe(true);
    expect(directGroups(engine.world, priya?.id ?? "").map((g) => g.sam)).toContain("Finance-Staff");
    expect(engine.world.audit.at(-1)?.operation).toBe("Restore-LabSnapshot");
  });

  test("reset restores the deterministic baseline", () => {
    const { engine, session } = makeLab();
    ps(session, "Disable-ADAccount pshah");
    engine.resetLab();
    expect(userBySam(engine.world, "pshah")?.enabled).toBe(true);
  });
});

describe("8. unauthorised operations fail without changing data", () => {
  test("standard employee cannot disable an account", () => {
    const { engine, session } = makeLab();
    engine.setPersona("employee");
    const before = JSON.stringify(engine.world.users);
    const r = ps(session, "Disable-ADAccount dokafor");
    expect(r.errors[0]).toContain("Insufficient access rights to perform the operation");
    expect(JSON.stringify(engine.world.users)).toBe(before);
    expect(engine.world.audit.at(-1)?.outcome).toBe("Denied");
  });

  test("IT Support Analyst cannot touch protected admin groups", () => {
    const { engine } = makeLab();
    const domainAdmins = groupBySam(engine.world, "Domain Admins");
    const priya = userBySam(engine.world, "pshah");
    const before = domainAdmins?.memberIds.length;
    expect(() => engine.addGroupMembers(domainAdmins?.id ?? "", [priya?.id ?? ""], { source: "Directory UI" })).toThrow(LabError);
    expect(groupBySam(engine.world, "Domain Admins")?.memberIds.length).toBe(before);
  });

  test("Global Administrator can", () => {
    const { engine } = makeLab();
    engine.setPersona("global");
    const domainAdmins = groupBySam(engine.world, "Domain Admins");
    const priya = userBySam(engine.world, "pshah");
    engine.addGroupMembers(domainAdmins?.id ?? "", [priya?.id ?? ""], { source: "Directory UI" });
    expect(groupBySam(engine.world, "Domain Admins")?.memberIds).toContain(priya?.id);
  });

  test("a disabled persona account can't act at all", () => {
    const { engine } = makeLab();
    engine.setPersona("global");
    const analyst = userBySam(engine.world, "sd-analyst");
    engine.setAccountEnabled(analyst?.id ?? "", false, { source: "Directory UI" });
    engine.setPersona("support");
    expect(() => engine.unlockAccount(userBySam(engine.world, "gphillips")?.id ?? "", { source: "Directory UI" })).toThrow("Sign-in failed");
  });
});

describe("Active Directory cmdlet behaviour", () => {
  test("the analyst can't create users outside the delegated OUs", () => {
    const { session } = makeLab();
    expect(ps(session, "New-ADUser -Name 'Nowhere' -SamAccountName nowhere").errors[0]).toContain("needs 'Create user' on CN=Users");
  });

  test("-Identity rejects display names, as real AD does", () => {
    const { session } = makeLab();
    expect(ps(session, "Get-ADUser 'Daniel Okafor'").errors[0]).toContain("Cannot find an object with identity: 'Daniel Okafor'");
  });

  test("extended properties only appear when requested", () => {
    const { session } = makeLab();
    const [plain] = values(session, "Get-ADUser dokafor");
    const [full] = values(session, "Get-ADUser dokafor -Properties *");
    expect((plain as PSObject).has("Department")).toBe(false);
    expect((full as PSObject).get("Department")).toBe("Finance");
  });

  test("computed properties can't be filtered on", () => {
    const { session } = makeLab();
    expect(ps(session, 'Get-ADUser -Filter "LockedOut -eq $true"').errors[0]).toContain("Search-ADAccount");
  });

  test("filter with a variable from the caller's scope", () => {
    const { session } = makeLab();
    // 19: INC-013 adds Sofia Marin, a new HR advisor.
    expect(values(session, "$d = 'HR'; (Get-ADUser -Filter { Department -eq $d }).Count")).toEqual([19]);
    expect(ps(session, "Get-ADUser -Filter { Department -eq $undefinedVar }").errors[0]).toContain("is not defined");
  });

  test("high-impact removals need -Confirm:$false", () => {
    const { session } = makeLab();
    expect(ps(session, "Remove-ADGroupMember Operations-Staff -Members dokafor").errors[0]).toContain("Confirmation needed");
    expect(ps(session, "Remove-ADGroupMember Operations-Staff -Members dokafor -Confirm:$false").errors).toEqual([]);
  });

  test("-WhatIf changes nothing and writes no audit entry", () => {
    const { engine, session } = makeLab();
    const seq = engine.world.auditSeq;
    const r = ps(session, "Disable-ADAccount dokafor -WhatIf");
    expect(r.host[0]).toStartWith('What if: Performing the operation "Set"');
    expect(userBySam(engine.world, "dokafor")?.enabled).toBe(true);
    expect(engine.world.auditSeq).toBe(seq);
  });

  test("group nesting follows AD scope rules", () => {
    const { session } = makeLab();
    expect(ps(session, "Add-ADGroupMember Finance-Staff -Members Finance-Share-RW").errors[0]).toContain("can't contain a DomainLocal group");
  });

  test("New-ADUser enforces the password policy without storing the password", () => {
    const { engine, session } = makeLab();
    const weak = ps(session, "$pw = ConvertTo-SecureString ('a' * 4) -AsPlainText -Force; New-ADUser -Name 'Test One' -SamAccountName tone -AccountPassword $pw -Enabled $true -Path 'OU=HR,OU=Staff,OU=Northstar Labs,DC=northstar,DC=test'");
    expect(weak.errors[0]).toContain("does not meet the length, complexity");
    const candidate = randomPolicyCompliantValue();
    session.interp.setVariable("candidate", candidate);
    const strong = ps(session, "$pw = ConvertTo-SecureString $candidate -AsPlainText -Force; Remove-Variable candidate; New-ADUser -Name 'Test Two' -SamAccountName ttwo -AccountPassword $pw -Enabled $true -Path 'OU=HR,OU=Staff,OU=Northstar Labs,DC=northstar,DC=test'");
    expect(strong.errors).toEqual([]);
    expect(userBySam(engine.world, "ttwo")?.enabled).toBe(true);
    expect(JSON.stringify(engine.world)).not.toContain(candidate);
  });

  test("Search-ADAccount finds the seeded problems", () => {
    const { session } = makeLab();
    expect(values(session, "(Search-ADAccount -LockedOut -UsersOnly).Count")).toEqual([3]);
    expect((values(session, "(Search-ADAccount -AccountInactive -TimeSpan 90.00:00:00 -UsersOnly).Count")[0] as number) > 0).toBe(true);
  });
});

describe("determinism", () => {
  test("same seed and clock give the same world", () => {
    expect(JSON.stringify(generateWorld(SEED, NOW))).toBe(JSON.stringify(generateWorld(SEED, NOW)));
  });

  test("approximately 250 employees across eight departments", () => {
    const world = generateWorld(SEED, NOW);
    const people = Object.values(world.users).filter((u) => u.accountType === "person");
    expect(people.length).toBeGreaterThanOrEqual(230);
    expect(new Set(people.map((u) => u.department)).size).toBe(8);
  });
});
