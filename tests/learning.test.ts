// The learning engine: the exercise catalogue, judging on real lab state and
// the audit log, guided steps that actually solve their exercise, scoring,
// attempts, the console commands and the Phase 6 troubleshooting tickets.

import { describe, expect, test } from "bun:test";
import { LabEngine } from "../src/lab/engine";
import { cloudUserBySource } from "../src/lab/entra";
import { generateWorld } from "../src/lab/generate";
import { DISCLAIMER, EXERCISES, exerciseById, exerciseHints, fillPlaceholders, HINT_PENALTY, labFilesFrom, prepareExerciseFiles, scoreOf, TRACKS } from "../src/lab/learning";
import type { CriterionResult } from "../src/lab/learning-types";
import { PERSONAS } from "../src/lab/permissions";
import { scenarioById } from "../src/lab/scenarios";
import { createMemoryStorage } from "../src/lab/storage";
import { WORLD_SCHEMA } from "../src/lab/types";
import { WorkspaceStore } from "../src/lab/workspace";
import { PsSession } from "../src/ps/session";
import { makeLab, NOW, ps, SEED } from "./support";

const DESK = { source: "Service Desk" } as const;

function lab() {
  const l = makeLab();
  return { ...l, files: labFilesFrom(l.workspace) };
}

/** Run every command of an exercise's guided steps, as a learner copying them would. */
function runSteps(l: ReturnType<typeof lab>, id: string) {
  const def = exerciseById(id);
  if (!def) throw new Error(id);
  const active = l.engine.world.learning?.active;
  const errors: string[] = [];
  for (const c of def.steps.flatMap((s) => s.commands ?? [])) {
    const r = ps(l.session, fillPlaceholders(c, active?.context));
    errors.push(...r.errors);
  }
  return errors;
}

function start(l: ReturnType<typeof lab>, id: string, mode: "guided" | "assessment" = "guided") {
  const def = exerciseById(id);
  if (!def) throw new Error(id);
  prepareExerciseFiles(def, l.workspace);
  const active = l.engine.startExercise(id, mode, l.files);
  l.session.interp.refreshIdentity();
  return active;
}

describe("the exercise catalogue", () => {
  test("22 exercises across the ten tracks, each one complete", () => {
    expect(EXERCISES).toHaveLength(22);
    expect(TRACKS).toHaveLength(10);
    for (const t of TRACKS) expect(EXERCISES.some((e) => e.track === t.id)).toBe(true);
    expect(new Set(EXERCISES.map((e) => e.id)).size).toBe(EXERCISES.length);
    for (const e of EXERCISES) {
      expect(PERSONAS.some((p) => p.id === e.persona)).toBe(true);
      // Troubleshooting exercises take their hints from the ticket.
      for (const field of [e.objectives, e.prerequisites, e.initialState, e.requiredOutcome, e.concepts, e.steps, exerciseHints(e), e.solution]) expect(field.length).toBeGreaterThan(0);
      if (!e.scenarioId) expect(e.criteria.some((c) => !c.optional)).toBe(true);
      const ids = new Set(e.criteria.map((c) => c.id));
      expect(ids.size).toBe(e.criteria.length);
      // Every guided step that claims to complete something names a real criterion.
      for (const s of e.steps) for (const c of s.completes ?? []) if (!e.scenarioId) expect(ids.has(c)).toBe(true);
    }
    expect(DISCLAIMER).toContain("aren't official exam content");
  });

  test("no exercise passes the moment it starts", () => {
    const l = lab();
    for (const def of EXERCISES) {
      l.engine.setPersona(def.persona);
      start(l, def.id, "assessment");
      const ev = l.engine.checkExercise(l.files, true);
      expect({ id: def.id, passed: ev.passed }).toEqual({ id: def.id, passed: false });
      l.engine.abandonExercise(l.files);
    }
    expect(l.engine.world.learning?.attempts).toHaveLength(EXERCISES.length);
  }, 120_000);
});

describe("guided steps solve their exercise", () => {
  const solvable = ["ps-unlock-pipeline", "ps-disabled-report", "ws-service-recovery", "ws-firewall-port", "net-dns-publish", "net-subnet-plan", "ad-least-privilege-share", "az-rbac-scope", "az-storage-harden", "sc300-ca-enforce", "sc300-secret-rotation", "iac-bicep-network"];
  for (const id of solvable) {
    test(id, () => {
      const l = lab();
      start(l, id);
      expect(runSteps(l, id)).toEqual([]);
      const attempt = l.engine.submitExercise(l.files);
      expect(attempt.results.filter((r) => !r.passed)).toEqual([]);
      expect(attempt).toMatchObject({ outcome: "passed", score: 100 });
    }, 60_000);
  }

  test("the Terraform change exercise: apply, edit the rule, apply, and a clean plan", () => {
    const l = lab();
    start(l, "iac-terraform-change");
    expect(runSteps(l, "iac-terraform-change").filter((e) => !/subscription_id/.test(e))).toEqual([]);
    expect(l.engine.checkExercise(l.files, false).results.find((r) => r.id === "rule")?.passed).toBe(false);
    l.workspace.write("main.tf", (l.workspace.read("main.tf") ?? "").replace('source_address_prefix      = "Internet"', 'source_address_prefix      = "198.51.100.0/26"'));
    expect(ps(l.session, "terraform apply -auto-approve").text).toContain("Apply complete! Resources: 0 added, 1 changed, 0 destroyed.");
    const attempt = l.engine.submitExercise(l.files);
    expect(attempt.results.filter((r) => !r.passed)).toEqual([]);
  }, 60_000);
});

describe("judged on state and the audit log, not on commands", () => {
  test("-WhatIf changes nothing, so nothing passes; the real change passes from any surface", () => {
    const l = lab();
    const active = start(l, "ws-service-recovery");
    expect(ps(l.session, "Invoke-Command -ComputerName NS-APP01 { Set-Service NorthstarHR -StartupType Automatic -WhatIf; Start-Service NorthstarHR -WhatIf }").errors).toEqual([]);
    expect(l.engine.checkExercise(l.files).results.filter((r) => !r.optional).every((r) => !r.passed)).toBe(true);
    // The same fix through the engine, as the Infrastructure page does it.
    const server = active.context.server;
    l.engine.setServiceStartType(server, "NorthstarHR", "Automatic", { source: "Server Manager" });
    l.engine.controlService(server, "NorthstarHR", "start", { source: "Server Manager" });
    expect(l.engine.checkExercise(l.files).passed).toBe(true);
  });

  test("a file must be written during the exercise: an old export doesn't count", () => {
    let now = NOW;
    const engine = new LabEngine({ world: generateWorld(SEED, NOW), clock: () => now });
    const workspace = new WorkspaceStore(undefined, () => now);
    const session = new PsSession({ engine, workspace });
    const files = labFilesFrom(workspace);
    workspace.write("DisabledUsers.csv", "SamAccountName,Name,Department\nnobody,Nobody,None\n");
    now += 60_000;
    engine.startExercise("ps-disabled-report", "assessment", files);
    expect(engine.checkExercise(files).results.find((r) => r.id === "file")?.passed).toBe(false);
    now += 60_000;
    ps(session, "Get-ADUser -Filter 'Enabled -eq $false' -SearchBase 'OU=Northstar Labs,DC=northstar,DC=test' -Properties Department | Select-Object SamAccountName, Name, Department | Export-Csv C:\\Lab\\DisabledUsers.csv -NoTypeInformation");
    const results = engine.checkExercise(files).results;
    expect(results.find((r) => r.id === "file")?.passed).toBe(true);
    expect(results.find((r) => r.id === "rows")?.passed).toBe(true);
  });
});

describe("scoring, hints and attempts", () => {
  const r = (passed: boolean, optional = false): CriterionResult => ({ id: Math.random().toString(36), label: "x", passed, optional, evidence: "" });

  test("required criteria count double, optional once; a failed required criterion fails the attempt", () => {
    expect(scoreOf([r(true), r(true), r(false, true)], "guided", 0)).toEqual({ passed: true, score: 80 });
    expect(scoreOf([r(true), r(false), r(true, true)], "guided", 0)).toEqual({ passed: false, score: 60 });
    expect(scoreOf([r(true), r(true)], "guided", 3)).toEqual({ passed: true, score: 100 });
    expect(scoreOf([r(true), r(true)], "assessment", 2)).toEqual({ passed: true, score: 100 - 2 * HINT_PENALTY });
  });

  test("hints run out, one exercise runs at a time, and abandoning records a zero", () => {
    const l = lab();
    start(l, "az-storage-harden", "assessment");
    const def = exerciseById("az-storage-harden");
    for (let i = 0; i < (def?.hints.length ?? 0); i++) expect(l.engine.revealExerciseHint().number).toBe(i + 1);
    expect(() => l.engine.revealExerciseHint()).toThrow("every hint");
    expect(() => l.engine.startExercise("ps-unlock-pipeline", "guided", l.files)).toThrow("still in progress");
    const attempt = l.engine.abandonExercise(l.files);
    expect(attempt).toMatchObject({ outcome: "abandoned", score: 0, hintsUsed: 3, mode: "assessment" });
    expect(l.engine.world.learning?.active).toBeNull();
    expect(l.engine.world.audit.filter((a) => /LabExercise/.test(a.operation)).map((a) => a.operation)).toEqual(["Start-LabExercise", "Get-LabExerciseHint", "Get-LabExerciseHint", "Get-LabExerciseHint", "Stop-LabExercise"]);
  });

  test("starting switches to the exercise's persona and puts its files in C:\\Lab", () => {
    const l = lab();
    l.engine.setPersona("employee");
    l.workspace.remove("learn-network.bicep");
    const out = ps(l.session, "Start-LabExercise -Id iac-bicep-network -Mode Assessment");
    expect(out.errors).toEqual([]);
    expect(out.host.join("\n")).toContain("Acting as: Azure Administrator");
    expect(l.engine.personaId).toBe("azure");
    expect(ps(l.session, "$env:USERNAME").out).toEqual(["az-admin"]);
    expect(l.workspace.exists("learn-network.bicep")).toBe(true);
  });
});

describe("console commands", () => {
  test("list, start, test, hint, submit and review from PowerShell", () => {
    const l = lab();
    expect(ps(l.session, "(Get-LabExercise).Count").out).toEqual(["22"]);
    expect(ps(l.session, "Get-LabExercise -Track az104 | Select-Object -ExpandProperty Id").out).toEqual(["az-rbac-scope", "az-storage-harden", "az-vm-ssh-office"]);
    expect(ps(l.session, "Test-LabExercise").errors[0]).toContain("No exercise is in progress");
    expect(ps(l.session, "Start-LabExercise -Id nope").errors[0]).toContain("There's no exercise 'nope'");
    const started = ps(l.session, "Start-LabExercise ps-unlock-pipeline");
    expect(started.host.join("\n")).toContain("1. Find who is locked");
    expect(ps(l.session, "Start-LabExercise ws-service-recovery").errors[0]).toContain("still in progress");
    expect(ps(l.session, "(Test-LabExercise | Where-Object Kind -eq 'Required' | Where-Object Status -eq 'Pass').Count").out).toEqual(["0"]);
    expect(ps(l.session, "Get-LabExerciseHint").out[0]).toContain("Search-ADAccount");
    ps(l.session, "Search-ADAccount -LockedOut -UsersOnly | Get-ADUser -Properties Department | Where-Object Department -eq 'Operations' | Unlock-ADAccount");
    const submitted = ps(l.session, "Submit-LabExercise");
    expect(submitted.host[0]).toBe("Unlock a team's accounts with the pipeline: PASSED with 100 points.");
    expect(submitted.host.join("\n")).toContain("Model answer:");
    expect(ps(l.session, "Get-LabExerciseAttempt | Select-Object -ExpandProperty Outcome").out).toEqual(["Passed"]);
    expect(ps(l.session, "Get-LabExercise ps-unlock-pipeline | Select-Object -ExpandProperty Status").out).toEqual(["1 attempt, best 100"]);
  });

  test("an assessment hint warns about the penalty, and -WhatIf changes nothing", () => {
    const l = lab();
    ps(l.session, "Start-LabExercise az-storage-harden -Mode Assessment");
    expect(ps(l.session, "Get-LabExerciseHint -WhatIf").host.join("")).toContain("What if");
    expect(l.engine.world.learning?.active?.hintsUsed).toBe(0);
    const hint = ps(l.session, "Get-LabExerciseHint");
    expect(hint.text).toContain(`-${HINT_PENALTY} points`);
    expect(ps(l.session, "Stop-LabExercise -WhatIf").errors).toEqual([]);
    expect(l.engine.world.learning?.active).not.toBeNull();
  });
});

describe("Phase 6 troubleshooting tickets", () => {
  test("INC-011: a new client secret fixes the payroll app; removing the expired one is noticed", () => {
    const l = lab();
    l.engine.setPersona("global");
    l.session.interp.refreshIdentity();
    const verify = () => scenarioById("inc-011")?.verify(l.engine.world, l.engine.world.tickets["INC-011"], l.engine.now()) ?? [];
    expect(verify().every((c) => c.passed)).toBe(false);
    for (const c of [
      "Connect-MgGraph -Scopes Application.ReadWrite.All -NoWelcome",
      "$app = Get-MgApplication -Filter \"displayName eq 'Payroll export'\"",
      "$s = Add-MgApplicationPassword -ApplicationId $app.Id -PasswordCredential @{ DisplayName = 'payroll-sftp 2027'; EndDateTime = (Get-Date).AddMonths(12) }",
      "$old = (Get-MgApplication -ApplicationId $app.Id).PasswordCredentials | Where-Object EndDateTime -lt (Get-Date)",
      "Remove-MgApplicationPassword -ApplicationId $app.Id -KeyId $old.KeyId",
    ])
      expect(ps(l.session, c).errors).toEqual([]);
    expect(ps(l.session, "$s.SecretText.Length").out).toEqual(["28"]);
    expect(verify().every((c) => c.passed)).toBe(true);
    const result = l.engine.resolveTicket("INC-011", "New 12-month secret; expired one removed.", DESK);
    expect(result.resolved).toBe(true);
    expect(result.ticket.resolution?.review.map((r) => r.title)).not.toContain("The expired secret is still listed");
  });

  test("INC-012: reclaiming a leaver's seat licenses the starter; the review spots the second leaver", () => {
    const l = lab();
    l.engine.setPersona("support");
    const t = l.engine.world.tickets["INC-012"];
    expect(t.affectedIds).toHaveLength(3);
    expect(l.engine.resolveTicket("INC-012", "tried", DESK).resolved).toBe(false);
    const leaver = cloudUserBySource(l.engine.world.entra, t.affectedIds[1]);
    l.engine.entra.setLicence(leaver?.id ?? "", "SPE_E3", false, DESK);
    const result = l.engine.resolveTicket("INC-012", "Removed E3 from the leaver.", DESK);
    expect(result.checks.filter((c) => !c.passed)).toEqual([]);
    expect(result.ticket.resolution?.review.map((r) => r.title)).toContain("Another leaver still holds a seat");
  });

  test("INC-013: deleting the stale cloud-only account and syncing gives Sofia her UPN", () => {
    const l = lab();
    const verify = () => scenarioById("inc-013")?.verify(l.engine.world, l.engine.world.tickets["INC-013"], l.engine.now()) ?? [];
    expect(verify().map((c) => c.passed)).toEqual([false, false, false]);
    l.engine.setPersona("global");
    l.session.interp.refreshIdentity();
    expect(ps(l.session, "Connect-MgGraph -Scopes User.ReadWrite.All -NoWelcome; Remove-MgUser -UserId (Get-MgUser -Filter \"userPrincipalName eq 'smarin@northstar.test'\").Id").errors).toEqual([]);
    l.engine.setPersona("infra");
    l.session.interp.refreshIdentity();
    expect(ps(l.session, "Invoke-Command -ComputerName NS-SYNC01 { Start-ADSyncSyncCycle -PolicyType Delta }").errors).toEqual([]);
    expect(ps(l.session, "(Test-LabCloudSignIn -UserPrincipalName smarin@northstar.test -Application exchange).Access").out).toEqual(["True"]);
    expect(verify().map((c) => c.passed)).toEqual([true, true, true]);
  });

  test("troubleshooting exercises wrap their ticket and add a work-note criterion", () => {
    const l = lab();
    start(l, "ts-share-access", "assessment");
    ps(l.session, "Add-ADGroupMember -Identity Finance-Staff -Members dokafor; Test-LabShareAccess -Identity dokafor -Path \\\\NS-FS01\\Finance");
    expect(l.engine.checkExercise(l.files).passed).toBe(true);
    expect(l.engine.checkExercise(l.files).results.find((r) => r.id === "work-note")?.passed).toBe(false);
    l.engine.addTicketNote("INC-001", "Cause: the move removed Finance-Staff. Fix: re-added it.", DESK);
    expect(l.engine.submitExercise(l.files)).toMatchObject({ outcome: "passed", score: 100 });
  });
});

describe("saved labs", () => {
  test("a schema 5 save gains learning state and the advanced tickets, keeping its changes", () => {
    const legacy = generateWorld(SEED, NOW) as unknown as Record<string, unknown> & { tickets: Record<string, unknown>; users: Record<string, { description?: string }> };
    delete legacy.learning;
    for (const id of ["INC-011", "INC-012", "INC-013"]) delete legacy.tickets[id];
    legacy.schema = 5;
    const firstUser = Object.keys(legacy.users)[0];
    legacy.users[firstUser].description = "kept from the old save";
    const storage = createMemoryStorage();
    storage.data.set("test:records", JSON.stringify({ schema: 5, rev: 2, savedAt: new Date(NOW).toISOString(), world: legacy }));
    storage.data.set("test:records:rev", "2");
    const engine = new LabEngine({ storage, clock: () => NOW, seed: SEED });
    expect(engine.loadIssue).toBeNull();
    expect(engine.world.schema).toBe(WORLD_SCHEMA);
    expect(engine.world.learning).toEqual({ active: null, attempts: [] });
    expect(["INC-011", "INC-012", "INC-013"].every((id) => engine.world.tickets[id])).toBe(true);
    expect(engine.world.users[firstUser].description).toBe("kept from the old save");
  });
});
