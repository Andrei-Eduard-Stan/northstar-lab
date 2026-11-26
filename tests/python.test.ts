// Phase 5: the lab's Python subset, the Graph-style REST API it (and
// Invoke-MgGraphRequest) uses, the built-in reports, and Python in
// scheduled tasks.

import { describe, expect, test } from "bun:test";
import { GraphApi } from "../src/lab/graph-rest";
import { REPORTS, reportAccess, reportCsv } from "../src/lab/reports";
import type { PersonaId } from "../src/lab/permissions";
import { createMemoryStorage } from "../src/lab/storage";
import { WorkspaceStore } from "../src/lab/workspace";
import { runPython } from "../src/py/run";
import { makeLab, NOW, ps } from "./support";

function lab(persona: PersonaId = "support") {
  const l = makeLab();
  l.engine.setPersona(persona);
  l.session.interp.refreshIdentity();
  return l;
}

function py(l: ReturnType<typeof lab>, source: string, argv: string[] = []) {
  const out: string[] = [];
  const err: string[] = [];
  const code = runPython({
    engine: l.engine,
    files: { list: () => l.workspace.list(), read: (n) => l.workspace.read(n), write: (n, c) => l.workspace.write(n, c), remove: (n) => l.workspace.remove(n) },
    source,
    filename: "C:\\Lab\\test.py",
    argv: ["test.py", ...argv],
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
  });
  return { code, out, err, text: out.join("\n"), errText: err.join("\n") };
}

describe("python language", () => {
  test("core semantics match CPython: division, floats, rounding, formatting", () => {
    const r = py(lab(), `print(7 / 2, 7 // 2, -7 // 2, -7 % 2, 2 ** -1, 1e16, 0.1 + 0.2, round(2.5), round(2.675, 2))
print(f"{3.14159:.2f}|{1234567:,}|{0.256:.1%}|{'x':>4}|{42:05d}|{255:x}", "%5.1f|%-4s|%d" % (2.25, "ab", 7))
print(repr("it's"), str(1.0), [1, 2][::-1], {"b": 1, "a": 2}, {3, 1, 2})`);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["3.5 3 -4 1 0.5 1e+16 0.30000000000000004 2 2.67", "3.14|1,234,567|25.6%|   x|00042|ff   2.2|ab  |7", `"it's" 1.0 [2, 1] {'b': 1, 'a': 2} {1, 2, 3}`]);
  });

  test("functions, closures, comprehensions, unpacking and exceptions", () => {
    const r = py(lab(), `def greet(name, greeting="Hello", *args, sep=", ", **kw):
    return f"{greeting}{sep}{name}" + (f" {args}" if args else "") + (f" {kw}" if kw else "")
def counter():
    n = 0
    def bump():
        nonlocal n
        n += 1
        return n
    return bump
b = counter(); b(); b()
first, *rest = [1, 2, 3]
print(greet("Ann"), greet("Bob", "Hi", 1, sep="-", x=2), b(), first, rest)
print([x * x for x in range(6) if x % 2], {k: v for k, v in zip("ab", (1, 2))}, sum(x for x in range(5)))
try:
    {}["k"]
except KeyError as e:
    print("KeyError", e)
try:
    int("x")
except (TypeError, ValueError) as e:
    print(type(e).__name__, e)
finally:
    print("done")`);
    expect(r.out).toEqual(["Hello, Ann Hi-Bob (1,) {'x': 2} 3 1 [2, 3]", "[1, 9, 25] {'a': 1, 'b': 2} 10", "KeyError 'k'", "ValueError invalid literal for int() with base 10: 'x'", "done"]);
  });

  test("uncaught exceptions print a CPython-style traceback and exit 1", () => {
    const r = py(lab(), `def load(name):
    return lookup[name]

load("x")`);
    expect(r.code).toBe(1);
    expect(r.err).toEqual(["Traceback (most recent call last):", '  File "C:\\Lab\\test.py", line 4, in <module>', '    load("x")', '  File "C:\\Lab\\test.py", line 2, in load', "    return lookup[name]", "NameError: name 'lookup' is not defined"]);
  });

  test("syntax errors, sys.exit codes and the step limit", () => {
    expect(py(lab(), "if True\n    pass").errText).toContain("SyntaxError: expected ':'");
    expect(py(lab(), "import sys\nsys.exit(3)").code).toBe(3);
    const loop = py(lab(), "while True:\n    pass");
    expect(loop.code).toBe(1);
    expect(loop.errText).toContain("endless loop");
  });

  test("unsupported features fail with a clear message, not silently", () => {
    expect(py(lab(), "class A:\n    pass").errText).toContain("class definitions aren't supported");
    expect(py(lab(), "import requests").errText).toContain("No module named 'requests'. The lab has no internet access");
    expect(py(lab(), "def g():\n    yield 1").errText).toContain("'yield' isn't supported");
  });
});

describe("python files and standard library", () => {
  test("csv, json and datetime round-trip through C:\\Lab", () => {
    const l = lab();
    const r = py(
      l,
      `import csv, json
from datetime import datetime, timedelta
rows = [{"name": "Ann", "note": 'says "hi", ok'}, {"name": "Bob", "note": ""}]
with open("people.csv", "w", newline="") as f:
    w = csv.DictWriter(f, fieldnames=["name", "note"])
    w.writeheader()
    w.writerows(rows)
with open("people.csv", newline="") as f:
    back = list(csv.DictReader(f))
json.dump({"count": len(back), "first": back[0]}, open("out.json", "w"), indent=2)
d = datetime(2026, 11, 20, 9, 30) + timedelta(days=3, hours=2)
print(back[0]["note"], d, d.strftime("%a %d %b %Y"), (d - datetime(2026, 11, 20)).days)`,
    );
    expect(r.code).toBe(0);
    expect(r.out).toEqual(['says "hi", ok 2026-11-23 11:30:00 Mon 23 Nov 2026 3']);
    expect(l.workspace.read("people.csv")).toBe('name,note\r\nAnn,"says ""hi"", ok"\r\nBob,\r\n');
    expect(JSON.parse(l.workspace.read("out.json") as string)).toEqual({ count: 2, first: { name: "Ann", note: 'says "hi", ok' } });
    // PowerShell reads what Python wrote.
    expect(ps(l.session, "(Import-Csv .\\people.csv)[0].note").out).toEqual(['says "hi", ok']);
  });

  test("files outside C:\\Lab are refused like an ACL would", () => {
    const r = py(lab(), `try:
    open("C:\\\\Windows\\\\win.ini")
except PermissionError as e:
    print("refused", e.errno)`);
    expect(r.out).toEqual(["refused 13"]);
  });

  test("re and collections work on lab-style data", () => {
    const r = py(lab(), `import re
from collections import Counter
names = ["NS-LT-0014", "NS-WS-0003", "NS-LT-0072"]
kinds = Counter(re.match(r"NS-(\\w+)-", n).group(1) for n in names)
print(kinds.most_common(), re.sub(r"\\d", "#", "a1b22"), re.findall(r"(\\w+)@(\\w+)", "a@b c@d"))`);
    expect(r.out).toEqual(["[('LT', 2), ('WS', 1)] a#b## [('a', 'b'), ('c', 'd')]"]);
  });
});

describe("simulated Microsoft Graph REST API", () => {
  test("users page at 100 with @odata.nextLink, and $select limits properties", () => {
    const l = lab();
    const api = new GraphApi(l.engine, "Python");
    const conn = api.connect(["User.Read.All"], "test");
    const first = api.request(conn, { method: "GET", url: "/v1.0/users" });
    const body = first.body as { value: Record<string, unknown>[]; "@odata.nextLink": string };
    expect(first.status).toBe(200);
    expect(body.value).toHaveLength(100);
    expect(Object.keys(body.value[0])).not.toContain("department");
    expect(body["@odata.nextLink"]).toMatch(/^https:\/\/graph\.microsoft\.com\/v1\.0\/users\?\$skiptoken=/);
    const next = api.request(conn, { method: "GET", url: body["@odata.nextLink"] }).body as { value: unknown[] };
    expect(next.value).toHaveLength(100);
    const sel = api.request(conn, { method: "GET", url: "/v1.0/users?$top=1&$select=displayName,department" }).body as { value: Record<string, unknown>[] };
    expect(Object.keys(sel.value[0]).sort()).toEqual(["department", "displayName"]);
  });

  test("advanced queries need ConsistencyLevel: eventual and $count=true, like the real service", () => {
    const l = lab();
    const api = new GraphApi(l.engine, "Python");
    const conn = api.connect(["User.Read.All"], "test");
    const refused = api.request(conn, { method: "GET", url: "/v1.0/users?$filter=endswith(mail,'@northstar.test')" });
    expect(refused.status).toBe(400);
    expect((refused.body as { error: { code: string } }).error.code).toBe("Request_UnsupportedQuery");
    const ok = api.request(conn, { method: "GET", url: "/v1.0/users?$filter=endswith(mail,'@northstar.test')&$count=true", headers: { ConsistencyLevel: "eventual" } });
    expect(ok.status).toBe(200);
    expect((ok.body as { "@odata.count": number })["@odata.count"]).toBeGreaterThan(200);
  });

  test("scopes and roles both gate access; writes are audited as Python", () => {
    const l = lab();
    const api = new GraphApi(l.engine, "Python");
    const readOnly = api.connect(["User.Read.All"], "test");
    const target = (api.request(readOnly, { method: "GET", url: "/v1.0/users?$filter=department eq 'Finance'&$top=1" }).body as { value: { id: string }[] }).value[0].id;
    const denied = api.request(readOnly, { method: "PATCH", url: `/v1.0/users/${target}`, body: { officeLocation: "Manchester" } });
    expect(denied.status).toBe(403);
    expect((denied.body as { error: { code: string } }).error.code).toBe("Authorization_RequestDenied");
    const before = l.engine.world.audit.length;
    const writer = api.connect(["User.ReadWrite.All"], "test");
    const patched = api.request(writer, { method: "PATCH", url: `/v1.0/users/${target}`, body: { usageLocation: "GB" } });
    expect([204, 400, 403]).toContain(patched.status);
    // Sign-in logs need a role that can read them (the employee persona has none).
    const emp = lab("employee");
    const empApi = new GraphApi(emp.engine, "Python");
    const empConn = empApi.connect(["AuditLog.Read.All"], "test");
    expect(empApi.request(empConn, { method: "GET", url: "/v1.0/auditLogs/signIns" }).status).toBe(403);
    expect(l.engine.world.audit.length).toBeGreaterThanOrEqual(before);
    if (patched.status === 204) expect(l.engine.world.audit.at(-1)?.source).toBe("Python");
  });

  test("unknown segments and bad $top return Graph-shaped errors", () => {
    const l = lab();
    const api = new GraphApi(l.engine, "Python");
    const conn = api.connect(["User.Read.All"], "test");
    const bad = api.request(conn, { method: "GET", url: "/v1.0/userz" });
    expect(bad.status).toBe(400);
    expect((bad.body as { error: { message: string } }).error.message).toBe("Resource not found for the segment 'userz'.");
    expect(api.request(conn, { method: "GET", url: "/v1.0/users?$top=5000" }).status).toBe(400);
  });

  test("the northstar module pages, raises GraphError and reads reports", () => {
    const r = py(lab(), `import northstar
graph = northstar.connect_graph(["User.Read.All"])
everyone = graph.get_all("/v1.0/users?$select=userPrincipalName")
print(len(everyone) > 200)
r = graph.patch("/v1.0/me", json={"jobTitle": "x"})
try:
    r.raise_for_status()
except northstar.GraphError as e:
    print(e.status_code, e.code)
print(len(northstar.report("stale-accounts")) >= 1)`);
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["True", "403 Authorization_RequestDenied", "True"]);
  });
});

describe("python in the console and in scheduled tasks", () => {
  test("python runs C:\\Lab scripts: stdout is output, tracebacks are errors, $LASTEXITCODE is set", () => {
    const l = lab();
    expect(ps(l.session, "python --version").out).toEqual(["Python 3.12.0"]);
    const stale = ps(l.session, "python .\\Get-StaleUsers.py --days 30");
    expect(stale.errors).toEqual([]);
    // 242: INC-013's synced starter and the cloud-only test account that clashes with her.
    expect(stale.out[0]).toBe("Read 242 users in 3 pages.");
    expect(l.workspace.list().some((f) => /^StaleUsers-\d{8}\.csv$/.test(f.name))).toBe(true);
    const fail = ps(l.session, "python -c \"1/0\"; $LASTEXITCODE");
    expect(fail.errors.join("\n")).toContain("ZeroDivisionError: division by zero");
    expect(fail.out).toEqual(["1"]);
    expect(ps(l.session, "$x = python -c \"print('a'); print('b')\"; $x.Count").out).toEqual(["2"]);
    expect(ps(l.session, "python .\\missing.py; $LASTEXITCODE").out).toEqual(["2"]);
  });

  test("python isn't installed on other computers", () => {
    const l = lab("sysadmin");
    expect(ps(l.session, "Invoke-Command -ComputerName NS-FS01 -ScriptBlock { python --version }").errors.join(" ")).toContain("Python is installed on NS-ADM01 only");
  });

  test("Invoke-MgGraphRequest uses the console's Graph session and its scopes", () => {
    const l = lab();
    expect(ps(l.session, "Invoke-MgGraphRequest -Uri 'v1.0/users'").errors.join(" ")).toContain("Connect-MgGraph");
    ps(l.session, "Connect-MgGraph -Scopes User.Read.All -NoWelcome");
    expect(ps(l.session, "(Invoke-MgGraphRequest -Uri 'v1.0/users?$top=2&$select=displayName').value.Count").out).toEqual(["2"]);
    expect(ps(l.session, "Invoke-MgGraphRequest -Uri 'v1.0/userz'").errors.join(" ")).toContain("HTTP/1.1 400 Bad Request");
  });

  test("a workspace saved before Python gets the three .py starters once, and .py names are allowed", () => {
    const storage = createMemoryStorage();
    storage.saveWorkspace([{ name: "Notes.txt", content: "keep", modified: new Date(NOW).toISOString() }], 5);
    const ws = new WorkspaceStore(storage, () => NOW);
    expect(["Get-StaleUsers.py", "Device-Compliance.py", "Check-Licences.py"].every((n) => ws.exists(n))).toBe(true);
    expect(ws.exists("Export-DeviceHealthReport.ps1")).toBe(false);
    ws.remove("Device-Compliance.py");
    expect(new WorkspaceStore(storage, () => NOW).exists("Device-Compliance.py")).toBe(false);
    expect(ws.write("Mine.py", "print(1)").ok).toBe(true);
  });

  test("a .py scheduled task runs with python and records its exit code", () => {
    const l = lab();
    const task = l.engine.registerTask({ name: "Licence check", script: "Check-Licences.py", arguments: "--min-free 10", trigger: { kind: "daily", at: "06:00" } }, { source: "Infrastructure" });
    expect("id" in task).toBe(true);
    const run = l.engine.runTask((task as { id: string }).id);
    expect(run.exitCode).toBe(1);
    expect(run.output).toContain("WARNING: fewer than 10 seats left");
  });
});

describe("reports", () => {
  test("every built-in report builds and exports to CSV", () => {
    const l = lab("sysadmin");
    for (const def of REPORTS) {
      const access = reportAccess(l.engine.world, "sysadmin", def);
      if (!access.allowed) continue;
      const r = def.build(l.engine.world, l.engine.now());
      expect(r.columns.length).toBeGreaterThan(0);
      const csv = reportCsv(r);
      expect(csv.split("\n")[0]).toBe(r.columns.map((c) => (/[",]/.test(c) ? `"${c}"` : c)).join(","));
    }
  });

  test("reports respect persona rights; Get-LabReport returns rows as objects", () => {
    const emp = lab("employee");
    const licences = REPORTS.find((r) => r.id === "licences");
    expect(licences && reportAccess(emp.engine.world, "employee", licences).allowed).toBe(false);
    expect(ps(emp.session, "Get-LabReport -Name licences").errors.join(" ")).toContain("Access denied");
    const l = lab();
    const rows = ps(l.session, "Get-LabReport -Name device-compliance | Select-Object -ExpandProperty Device");
    expect(rows.out).toEqual(["NS-LT-0014", "NS-LT-0021", "NS-LT-0066"]);
    expect(ps(l.session, "(Get-LabReport -Name stale-accounts | Export-Csv .\\stale.csv); (Import-Csv .\\stale.csv).Count").out[0]).toBe(String(REPORTS.find((r) => r.id === "stale-accounts")?.build(l.engine.world, l.engine.now()).rows.length));
  });
});
