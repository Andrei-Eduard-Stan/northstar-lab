// The `northstar` module: the lab's bridge for Python scripts. It signs in
// to the simulated Microsoft Graph as the acting persona and returns a small
// requests-style client, and exposes the built-in reports and the lab clock.

import type { LabEngine } from "../lab/engine";
import { GraphApi, graphErrorOf, isGraphFailure, type GraphConnection, type GraphHttpResponse } from "../lab/graph-rest";
import { REPORTS, reportAccess } from "../lab/reports";
import type { AuditSource } from "../lab/types";
import { documented } from "./builtins";
import type { Interp } from "./interp";
import { floatRepr, PyBuiltin, PyDict, PyException, PyFloat, PyList, PyModule, PyObject, PyTuple, PyType, typeName, type Kwargs, type PyValue } from "./values";

const DEFAULT_SCOPES = ["User.Read.All", "Group.Read.All", "AuditLog.Read.All", "Organization.Read.All", "DeviceManagementManagedDevices.Read.All"];

/** JSON (from the Graph layer) to Python values. */
export function toPy(v: unknown): PyValue {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean" || typeof v === "string") return v;
  if (typeof v === "number") return Number.isInteger(v) ? v : new PyFloat(v);
  if (Array.isArray(v)) return new PyList(v.map(toPy));
  if (typeof v === "object") return PyDict.from(Object.entries(v as Record<string, unknown>).map(([k, x]): [PyValue, PyValue] => [k, toPy(x)]));
  return String(v);
}

/** Python values to JSON for request bodies. */
export function fromPy(interp: Interp, v: PyValue): unknown {
  if (v === null || typeof v === "boolean" || typeof v === "number" || typeof v === "string") return v;
  if (v instanceof PyFloat) return v.v;
  if (v instanceof PyList || v instanceof PyTuple) return v.items.map((x) => fromPy(interp, x));
  if (v instanceof PyDict) return Object.fromEntries(v.entries().map(([k, x]) => [interp.str(k), fromPy(interp, x)]));
  return interp.raise("TypeError", `Object of type ${typeName(v)} is not JSON serializable`);
}

function jsonText(body: unknown): string {
  if (body === null || body === undefined) return "";
  if (typeof body === "string" || typeof body === "number") return String(body);
  return JSON.stringify(body, (_k, x: unknown) => (typeof x === "number" && !Number.isInteger(x) ? Number(floatRepr(x)) : x));
}

export function northstarModule(interp: Interp, engine: LabEngine, source: AuditSource): PyModule {
  const api = new GraphApi(engine, source);
  const graphError: PyType = new PyType("GraphError", (args): PyValue => new PyException(graphError, args), interp.types.Exception, new Map(), "northstar");
  const responseType = new PyType("Response", null, null, new Map(), "northstar");
  const clientType = new PyType("GraphClient", null, null, new Map(), "northstar");

  const raiseGraph = (status: number, reason: string, code: string, message: string, hint?: string): never => {
    const e = new PyException(graphError, [`${status} ${reason}: ${code}: ${message}${hint ? `\nLab hint: ${hint}` : ""}`]);
    e.attrs.set("status_code", status);
    e.attrs.set("code", code);
    e.attrs.set("message", message);
    e.attrs.set("lab_hint", hint ?? null);
    throw interp.throwExc(e);
  };

  const makeResponse = (r: GraphHttpResponse, url: string): PyObject => {
    const obj = new PyObject(responseType);
    obj.getter = (n) => {
      switch (n) {
        case "status_code":
          return r.status;
        case "reason":
          return r.reason;
        case "ok":
          return r.status < 400;
        case "url":
          return url;
        case "headers":
          return PyDict.from(Object.entries(r.headers));
        case "text":
          return jsonText(r.body);
        case "json":
          return new PyBuiltin("json", () => {
            if (r.body === null || r.body === undefined) interp.raise("ValueError", "Expecting value: line 1 column 1 (char 0) (the response has no body)");
            return toPy(r.body);
          });
        case "raise_for_status":
          return new PyBuiltin("raise_for_status", () => {
            const e = graphErrorOf(r);
            if (e) raiseGraph(r.status, r.reason, e.code, e.message, e.hint);
            return null;
          });
        case "__repr__":
          return `<Response [${r.status}]>`;
        case "__bool__":
          return r.status < 400;
      }
      return undefined;
    };
    return obj;
  };

  const withParams = (url: string, params: PyValue | undefined): string => {
    if (!(params instanceof PyDict) || params.size === 0) return url;
    const q = params.entries().map(([k, v]) => `${interp.str(k)}=${encodeURIComponent(interp.str(v))}`).join("&");
    return url + (url.includes("?") ? "&" : "?") + q;
  };
  const headersOf = (h: PyValue | undefined): Record<string, string> => (h instanceof PyDict ? Object.fromEntries(h.entries().map(([k, v]) => [interp.str(k), interp.str(v)])) : {});

  const connect = (args: PyValue[], kw: Kwargs): PyObject => {
    const raw = args[0] ?? kw.get("scopes") ?? null;
    const scopes = raw === null ? DEFAULT_SCOPES : typeof raw === "string" ? [raw] : interp.toList(raw).map((s) => interp.str(s));
    let conn: GraphConnection;
    try {
      conn = api.connect(scopes, "Python: connect_graph");
    } catch (error) {
      if (isGraphFailure(error)) return raiseGraph(error.status, error.status === 401 ? "Unauthorized" : "Bad Request", error.code, error.message, error.hint);
      throw error;
    }
    const send = (method: string, url: string, body: unknown, headers: Record<string, string>) => makeResponse(api.request(conn, { method, url, body, headers }), url);
    const client = new PyObject(clientType);
    const verb = (method: string) =>
      new PyBuiltin(method.toLowerCase(), (a, k) => {
        const url = a[0];
        if (typeof url !== "string") return interp.raise("TypeError", `${method.toLowerCase()}() needs a URL such as '/v1.0/users'`);
        const body = k.get("json") ?? a[1];
        return send(method, withParams(url, k.get("params")), body === undefined ? undefined : fromPy(interp, body), headersOf(k.get("headers")));
      });
    const getAll = new PyBuiltin("get_all", (a, k) => {
      let url: string | null = withParams(interp.str(a[0] ?? ""), k.get("params"));
      const headers = headersOf(k.get("headers"));
      const items: PyValue[] = [];
      let pages = 0;
      while (url && pages < 50) {
        interp.tick();
        const r = api.request(conn, { method: "GET", url, headers });
        const e = graphErrorOf(r);
        if (e) raiseGraph(r.status, r.reason, e.code, e.message, e.hint);
        const body = r.body as { value?: unknown[]; "@odata.nextLink"?: string };
        items.push(...(body.value ?? []).map(toPy));
        url = body["@odata.nextLink"] ?? null;
        pages += 1;
      }
      return new PyList(items);
    });
    client.getter = (n) => {
      switch (n) {
        case "get":
        case "post":
        case "patch":
        case "put":
        case "delete":
          return verb(n.toUpperCase());
        case "get_all":
          return getAll;
        case "account":
          return conn.account;
        case "scopes":
          return new PyList(conn.scopes);
        case "__repr__":
          return `<GraphClient ${conn.account} scopes=${conn.scopes.join(" ")}>`;
      }
      return undefined;
    };
    return client;
  };

  const report = (args: PyValue[]) => {
    const name = interp.str(args[0] ?? "").toLowerCase();
    const def = REPORTS.find((r) => r.id === name || r.title.toLowerCase() === name);
    if (!def) return interp.raise("ValueError", `No report '${name}'. northstar.reports() lists them.`);
    const access = reportAccess(engine.world, engine.personaId, def);
    if (!access.allowed) return interp.raise("PermissionError", `Access denied running '${def.title}'. ${access.reason}`);
    const r = def.build(engine.world, engine.now());
    return new PyList(r.rows.map((row) => PyDict.from(r.columns.map((c): [PyValue, PyValue] => [c, toPy(row[c] ?? null)]))));
  };

  const nowFn = new PyBuiltin("now", () => {
    const dt = interp.importModule("datetime");
    return interp.call(interp.getAttr(interp.getAttr(dt, "datetime"), "now"), []);
  });

  return new PyModule(
    "northstar",
    new Map<string, PyValue>([
      ["__name__", "northstar"],
      [
        "__doc__",
        "Northstar Labs helpers for Python scripts.\n\n  graph = northstar.connect_graph(['User.Read.All'])   # signs in as your persona\n  r = graph.get('/v1.0/users', params={'$top': '5'})\n  r.raise_for_status(); users = r.json()['value']\n  everyone = graph.get_all('/v1.0/users')             # follows @odata.nextLink\n  rows = northstar.report('stale-accounts')            # a built-in report as dicts\n  northstar.now()                                      # the lab clock",
      ],
      ["connect_graph", documented(new PyBuiltin("connect_graph", connect), "connect_graph(scopes=None) -> GraphClient\n\nSigns in to the simulated Microsoft Graph as the current persona (Conditional Access applies) with the delegated scopes you ask for. Default scopes are read-only.")],
      ["GraphError", graphError],
      ["report", documented(new PyBuiltin("report", report), "report(name) -> list of dicts\n\nRuns a built-in report (see reports()) with your persona's rights.")],
      ["reports", new PyBuiltin("reports", () => new PyList(REPORTS.map((r) => new PyTuple([r.id, r.title]))))],
      ["now", nowFn],
      ["whoami", new PyBuiltin("whoami", () => PyDict.from([["persona", engine.personaId], ["account", engine.cloudActorName()], ["domain_account", `NORTHSTAR\\${engine.actor()?.sam ?? "unknown"}`]]))],
    ]),
  );
}

