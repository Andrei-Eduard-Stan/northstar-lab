// python.exe (the lab's Python subset) and Invoke-MgGraphRequest (raw REST
// calls to the simulated Microsoft Graph with the console's Graph session).

import { GRAPH_BASE, GraphApi, graphErrorOf } from "../../lab/graph-rest";
import { labPath } from "../../py/files";
import { PYTHON_VERSION, runPython } from "../../py/run";
import type { CmdContext, CommandDef } from "../runtime";
import { isNull, PSHashtable, PSObject, toStr } from "../values";
import { fromJson, toJson } from "./core";
import { graphSession } from "./cloud-common";
import { command, p } from "./helpers";

const PYTHON = "Python";
const GRAPH_AUTH_MODULE = "Microsoft.Graph.Authentication";

function usage(ctx: CmdContext) {
  ctx.emit(PYTHON_VERSION);
  ctx.emit("Interactive Python isn't available in the lab console. Run a script or a one-liner:");
  ctx.emit("  python .\\Get-StaleUsers.py");
  ctx.emit('  python -c "print(2 + 2)"');
}

function runScript(ctx: CmdContext, source: string, filename: string, argv: string[]) {
  const errors: string[] = [];
  const code = runPython({
    engine: ctx.rt.engine,
    files: {
      list: () => ctx.rt.workspace.list(),
      read: (n) => ctx.rt.workspace.read(n),
      write: (n, c) => ctx.rt.workspace.write(n, c),
      remove: (n) => ctx.rt.workspace.remove(n),
    },
    source,
    filename,
    argv,
    stdout: (line) => ctx.emit(line),
    stderr: (line) => errors.push(line),
    auditSource: "Python",
  });
  if (errors.length) ctx.writeError(ctx.error(errors.join("\n"), { category: "NotSpecified", errorId: "NativeCommandError" }));
  ctx.rt.setExitCode(code);
}

const python = command({
  name: "python",
  module: PYTHON,
  kind: "Simulated",
  synopsis: "Runs a Python script from C:\\Lab with the lab's Python 3 subset (python .\\script.py args, or python -c \"code\").",
  description:
    "The lab's Python is a Python 3 subset implemented in the browser: the core language, f-strings, comprehensions, functions, exceptions, and the json, csv, re, datetime, math, os, sys, collections, itertools, functools, statistics, random, secrets and pathlib modules. Files are read and written in C:\\Lab. The northstar module signs in to the simulated Microsoft Graph as your persona: graph = northstar.connect_graph(['User.Read.All']).",
  notes: "Not supported: classes, generators (yield), async, binary files, and packages such as requests or pandas. stdout lines are pipeline output; a traceback is an error record; the exit code is in $LASTEXITCODE.",
  examples: [
    { code: "python .\\Get-StaleUsers.py", remarks: "Runs the starter script that pages through /v1.0/users." },
    { code: "python .\\Get-StaleUsers.py --days 60", remarks: "Arguments arrive in sys.argv." },
    { code: "$names = python -c \"print('\\n'.join(['a', 'b']))\"", remarks: "stdout lines become strings in PowerShell." },
  ],
  params: [p.strs("Arguments")],
  rawArgs: true,
  end(ctx, params) {
    const args = ((params.Arguments as string[] | undefined) ?? []).slice();
    if (ctx.rt.computer.toUpperCase() !== "NS-ADM01") {
      return ctx.terminate(ctx.error(`python: The term 'python' is not recognized as a name of a cmdlet, function, script file, or executable program on ${ctx.rt.computer}. Python is installed on NS-ADM01 only.`, { category: "ObjectNotFound", errorId: "CommandNotFoundException" }));
    }
    if (!args.length) return usage(ctx);
    const first = args[0];
    if (first === "--version" || first === "-V" || first === "-version") {
      ctx.emit(PYTHON_VERSION.replace(/ \(.*\)$/, ""));
      ctx.rt.setExitCode(0);
      return;
    }
    if (first === "-c") {
      if (args.length < 2) {
        ctx.writeError(ctx.error("Argument expected for the -c option", { category: "InvalidArgument", errorId: "NativeCommandError" }));
        ctx.rt.setExitCode(2);
        return;
      }
      runScript(ctx, args[1], "<string>", ["-c", ...args.slice(2)]);
      return;
    }
    if (first === "-m") {
      ctx.writeError(ctx.error(`No module named ${args[1] ?? ""}: python -m isn't supported in the lab. Run a .py file from C:\\Lab instead.`, { category: "InvalidArgument", errorId: "NativeCommandError" }));
      ctx.rt.setExitCode(1);
      return;
    }
    if (first.startsWith("-")) {
      ctx.writeError(ctx.error(`Unknown option: ${first}. The lab's python takes a script path, -c "code" or --version.`, { category: "InvalidArgument", errorId: "NativeCommandError" }));
      ctx.rt.setExitCode(2);
      return;
    }
    const name = labPath(first.replace(/^'|'$/g, ""));
    const source = name ? ctx.rt.workspace.read(name) : null;
    if (!name || source === null) {
      ctx.writeError(ctx.error(`can't open file '${name ? `C:\\Lab\\${name}` : first}': [Errno 2] No such file or directory`, { category: "ObjectNotFound", errorId: "NativeCommandError" }));
      ctx.rt.setExitCode(2);
      return;
    }
    runScript(ctx, source, `C:\\Lab\\${name}`, [first, ...args.slice(1)]);
  },
});

function bodyJson(value: unknown): unknown {
  if (isNull(value) || value === undefined) return undefined;
  if (typeof value === "string") return value;
  return JSON.parse(toJson(value, 0, 20, null, 0)) as unknown;
}

const invokeGraph = command({
  name: "Invoke-MgGraphRequest",
  module: GRAPH_AUTH_MODULE,
  kind: "Simulated",
  synopsis: "Sends a raw HTTP request to the simulated Microsoft Graph with this console's Graph session (Connect-MgGraph first).",
  description: "Uses the same REST API as Python's northstar module: /v1.0/users, /groups, /subscribedSkus, /auditLogs/signIns and /deviceManagement/managedDevices, with $filter, $select, $top, $orderby, $count and paging through @odata.nextLink. Results are hashtables by default.",
  notes: "Advanced queries (endswith, ne, not, $count) need -Headers @{ ConsistencyLevel = 'eventual' } and $count=true, as in the real service.",
  examples: [
    { code: "Invoke-MgGraphRequest -Uri 'v1.0/users?$top=5&$select=displayName,department'", remarks: "The first five users." },
    { code: "$r = Invoke-MgGraphRequest -Uri 'v1.0/users'; $r.value.Count; $r.'@odata.nextLink'", remarks: "100 users per page, and the link to the next page." },
    { code: "Invoke-MgGraphRequest -Method PATCH -Uri 'v1.0/users/<id>' -Body @{ jobTitle = 'Analyst' }", remarks: "Updates a user (needs User.ReadWrite.All)." },
  ],
  params: [p.str("Uri", { position: 0, mandatory: true }), p.str("Method", { validateSet: ["GET", "POST", "PATCH", "PUT", "DELETE"] }), p.obj("Body"), p.hash("Headers"), p.str("OutputType", { validateSet: ["HashTable", "PSObject", "Json", "HttpResponseMessage"] }), p.str("ContentType")],
  end(ctx, params) {
    const session = graphSession(ctx);
    const method = toStr(params.Method ?? "GET").toUpperCase();
    const uri = toStr(params.Uri);
    const headers: Record<string, string> = {};
    if (params.Headers instanceof PSHashtable) for (const [k, v] of params.Headers.entries()) headers[toStr(k)] = toStr(v);
    const api = new GraphApi(ctx.rt.engine, "PowerShell");
    const r = api.request({ persona: session.persona, account: session.account, scopes: session.scopes }, { method, url: uri, body: bodyJson(params.Body), headers });
    const err = graphErrorOf(r);
    if (err) {
      const absolute = uri.toLowerCase().startsWith(GRAPH_BASE) ? uri : `${GRAPH_BASE}/${uri.replace(/^\//, "")}`;
      return ctx.terminate(
        ctx.error(`${method} ${absolute}\nHTTP/1.1 ${r.status} ${r.reason}\n${JSON.stringify(r.body)}${err.hint ? `\nLab hint: ${err.hint}` : ""}`, {
          category: r.status === 403 || r.status === 401 ? "PermissionDenied" : r.status === 404 ? "ObjectNotFound" : "InvalidOperation",
          errorId: `${err.code},Microsoft.Graph.PowerShell.Authentication.Cmdlets.InvokeMgGraphRequest`,
        }),
      );
    }
    if (r.body === null) return;
    const output = toStr(params.OutputType ?? "HashTable").toLowerCase();
    if (output === "json") return void ctx.emit(JSON.stringify(r.body));
    if (output === "httpresponsemessage") return void ctx.emit(PSObject.from({ StatusCode: r.status, ReasonPhrase: r.reason, IsSuccessStatusCode: r.status < 400, Content: JSON.stringify(r.body) }, ["System.Net.Http.HttpResponseMessage"], { view: "list" }));
    ctx.emit(typeof r.body === "object" ? fromJson(r.body, output !== "psobject") : r.body);
  },
});

export const PYTHON_COMMANDS: CommandDef[] = [python, invokeGraph];
