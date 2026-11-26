// Persistence contract and spec test 10 (the script sandbox).

import { describe, expect, test } from "bun:test";
import { userBySam } from "../src/lab/directory";
import { LabEngine } from "../src/lab/engine";
import { createMemoryStorage } from "../src/lab/storage";
import { STARTER_FILES, WorkspaceStore } from "../src/lab/workspace";
import { makeLab, NOW, ps, SEED } from "./support";

describe("browser persistence", () => {
  test("changes survive a reload", () => {
    const storage = createMemoryStorage();
    const first = makeLab({ storage });
    ps(first.session, "Disable-ADAccount pshah");
    const reloaded = new LabEngine({ storage, clock: () => NOW, seed: SEED });
    expect(userBySam(reloaded.world, "pshah")?.enabled).toBe(false);
  });

  test("a deleted user stays deleted after reload", () => {
    const storage = createMemoryStorage();
    const { engine, session } = makeLab({ storage });
    engine.setPersona("sysadmin");
    const removed = ps(session, "Remove-ADUser gphillips -Confirm:$false");
    expect(removed.errors).toEqual([]);
    const reloaded = new LabEngine({ storage, clock: () => NOW, seed: SEED });
    expect(userBySam(reloaded.world, "gphillips")).toBeUndefined();
  });

  test("unreadable saved data is never overwritten implicitly", () => {
    const storage = createMemoryStorage();
    storage.data.set("test:records", "{ not json");
    storage.data.set("test:records:rev", "4");
    const engine = new LabEngine({ storage, clock: () => NOW, seed: SEED });
    expect(engine.loadIssue).not.toBeNull();
    engine.setPersona("support");
    engine.unlockAccount(userBySam(engine.world, "gphillips")?.id ?? "", { source: "Directory UI" });
    expect(storage.data.get("test:records")).toBe("{ not json");
    engine.resetLab();
    expect(storage.data.get("test:records")).not.toBe("{ not json");
  });

  test("a full browser store reports a save error instead of claiming success", () => {
    const storage = createMemoryStorage("test", 1_100_000);
    const { engine } = makeLab({ storage });
    expect(engine.saveState.status).toBe("saved");
    expect(() => {
      for (let i = 0; i < 5; i += 1) engine.saveSnapshot(`snap ${i}`);
    }).toThrow("Browser storage is full");
  });

  test("another tab's change is picked up before the next write", () => {
    const storage = createMemoryStorage();
    const tabA = new LabEngine({ storage, clock: () => NOW, seed: SEED });
    const tabB = new LabEngine({ storage, clock: () => NOW, seed: SEED });
    tabA.setAccountEnabled(userBySam(tabA.world, "pshah")?.id ?? "", false, { source: "Directory UI" });
    tabB.unlockAccount(userBySam(tabB.world, "gphillips")?.id ?? "", { source: "Directory UI" });
    const reloaded = new LabEngine({ storage, clock: () => NOW, seed: SEED });
    expect(userBySam(reloaded.world, "pshah")?.enabled).toBe(false);
    expect(userBySam(reloaded.world, "gphillips")?.lockoutTime).toBeNull();
  });

  test("workspace scripts persist, and a saved empty folder stays empty", () => {
    const storage = createMemoryStorage();
    const ws = new WorkspaceStore(storage, () => NOW);
    expect(ws.list().length).toBe(STARTER_FILES.length);
    for (const f of ws.list()) ws.remove(f.name);
    const again = new WorkspaceStore(storage, () => NOW);
    expect(again.list()).toEqual([]);
  });

  test("command history never stores password-like lines", () => {
    const storage = createMemoryStorage();
    const lines: string[][] = [];
    const { session } = makeLab({ storage });
    (session as unknown as { historySink: (l: string[]) => void }).historySink = (l) => lines.push(l);
    ps(session, "Get-Date");
    ps(session, "$pw = ConvertTo-SecureString $x -AsPlainText -Force");
    expect(lines.at(-1)?.some((l) => l.includes("AsPlainText"))).toBe(false);
  });
});

describe("10. script sandbox", () => {
  test("no .NET, file system, network or browser access", () => {
    const { session } = makeLab();
    expect(ps(session, "[System.IO.File]::ReadAllText('C:\\Windows\\win.ini')").errors[0]).toContain("Unable to find type");
    expect(ps(session, "Invoke-WebRequest https://example.com").errors[0]).toContain("is not recognized");
    expect(ps(session, "Get-Content C:\\Windows\\win.ini").errors[0]).toContain("does not exist");
    expect(ps(session, "Set-Content C:\\Windows\\evil.txt 'x'").errors[0]).toContain("Access to the path");
    expect(ps(session, "Add-Type -TypeDefinition 'class X {}'").errors[0]).toContain("is not recognized");
    expect(ps(session, "Start-Process notepad").errors[0]).toContain("is not recognized");
    expect(ps(session, "$ExecutionContext.InvokeCommand").errors).toEqual([]);
    expect(ps(session, "window.localStorage").errors[0]).toContain("is not recognized");
  });

  test("runaway loops and recursion are stopped", () => {
    const { session } = makeLab();
    const loop = ps(session, "while ($true) { $i++ }");
    expect(loop.errors[0]).toContain("execution limit");
    const deep = ps(session, "function f { f }; f");
    expect(deep.errors[0]).toContain("call depth overflow");
    expect(ps(session, "1..5000000").errors[0]).toContain("range is too large");
  });

  test("a stopped script leaves the console usable", () => {
    const { session } = makeLab();
    ps(session, "while ($true) { }");
    expect(ps(session, "1 + 1").out).toEqual(["2"]);
  });

  test("Invoke-Expression stays inside the interpreter", () => {
    const { session } = makeLab();
    expect(ps(session, "Invoke-Expression '2 * 21'").out).toEqual(["42"]);
  });
});
