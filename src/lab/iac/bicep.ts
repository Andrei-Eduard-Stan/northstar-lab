// A Bicep subset: param (with decorators), var, resource (with existing,
// parent, dependsOn, if conditions and array for-expressions), output and
// targetScope, string interpolation, multi-line strings, objects and arrays,
// operators, property access and the common functions. A file compiles to the
// desired resources the deployment engine plans and applies.

import { findResourceGroup, LOCATION_NAMES, subscriptionScope, vmImage } from "../azure";
import { stableGuid } from "../entra";
import type { AzureState, NsgRule } from "../types";
import { armId, armJson, type IacSpec, type Tags } from "./model";

export class BicepError extends Error {
  constructor(
    message: string,
    public readonly line: number,
    public readonly code = "BCP000",
  ) {
    super(message);
  }
}

// ------------------------------------------------------------------ lexer
type TokKind = "ident" | "string" | "number" | "op" | "newline" | "eof";
interface Tok {
  kind: TokKind;
  value: string;
  line: number;
  /** Interpolated string parts: literal text and expression source. */
  parts?: (string | { expr: string })[];
}

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let line = 1;
  const push = (kind: TokKind, value: string, extra: Partial<Tok> = {}) => toks.push({ kind, value, line, ...extra });
  while (i < src.length) {
    const c = src[i];
    if (c === "\n") {
      push("newline", "\n");
      line += 1;
      i += 1;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i += 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) throw new BicepError("The multi-line comment is not terminated.", line, "BCP002");
      line += src.slice(i, end).split("\n").length - 1;
      i = end + 2;
      continue;
    }
    if (src.startsWith("'''", i)) {
      const end = src.indexOf("'''", i + 3);
      if (end < 0) throw new BicepError("The multi-line string is not terminated.", line, "BCP140");
      const text = src.slice(i + 3, end).replace(/^\r?\n/, "");
      push("string", text, { parts: [text] });
      line += src.slice(i, end).split("\n").length - 1;
      i = end + 3;
      continue;
    }
    if (c === "'") {
      const parts: (string | { expr: string })[] = [];
      let text = "";
      let j = i + 1;
      for (;;) {
        if (j >= src.length || src[j] === "\n") throw new BicepError("The string at this location is not terminated. Terminate the string with a single quote character.", line, "BCP004");
        const ch = src[j];
        if (ch === "\\") {
          const n = src[j + 1];
          const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", "\\": "\\", "'": "'", $: "$" };
          if (!(n in map)) throw new BicepError(`The specified escape sequence is not recognized. Only the following escape sequences are allowed: \\$, \\', \\\\, \\n, \\r, \\t.`, line, "BCP006");
          text += map[n];
          j += 2;
          continue;
        }
        if (ch === "$" && src[j + 1] === "{") {
          if (text) parts.push(text);
          text = "";
          let depth = 1;
          let k = j + 2;
          let inStr = false;
          while (k < src.length && depth > 0) {
            if (src[k] === "'" && src[k - 1] !== "\\") inStr = !inStr;
            if (!inStr && src[k] === "{") depth += 1;
            if (!inStr && src[k] === "}") depth -= 1;
            k += 1;
          }
          parts.push({ expr: src.slice(j + 2, k - 1) });
          j = k;
          continue;
        }
        if (ch === "'") break;
        text += ch;
        j += 1;
      }
      if (text || !parts.length) parts.push(text);
      push("string", parts.filter((p): p is string => typeof p === "string").join(""), { parts });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^\d+(\.\d+)?/.exec(src.slice(i)) as RegExpExecArray;
      push("number", m[0]);
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i)) as RegExpExecArray;
      push("ident", m[0]);
      i += m[0].length;
      continue;
    }
    const ops = ["==", "!=", "=~", "!~", "<=", ">=", "&&", "||", "??", "?.", "::", "{", "}", "[", "]", "(", ")", ",", ":", ".", "=", "@", "?", "!", "<", ">", "+", "-", "*", "/", "%"];
    const op = ops.find((o) => src.startsWith(o, i));
    if (!op) throw new BicepError(`The following token is not recognized: "${c}".`, line, "BCP001");
    push("op", op);
    i += op.length;
  }
  push("newline", "\n");
  push("eof", "");
  return toks;
}

// ------------------------------------------------------------------ syntax
type Expr =
  | { k: "lit"; v: unknown }
  | { k: "str"; parts: (string | Expr)[] }
  | { k: "id"; name: string; line: number }
  | { k: "arr"; items: Expr[] }
  | { k: "obj"; props: { key: string; value: Expr }[] }
  | { k: "for"; item: string; index: string | null; source: Expr; body: Expr }
  | { k: "un"; op: string; e: Expr }
  | { k: "bin"; op: string; l: Expr; r: Expr }
  | { k: "cond"; c: Expr; t: Expr; f: Expr }
  | { k: "call"; name: string; args: Expr[]; line: number }
  | { k: "prop"; e: Expr; name: string; safe: boolean }
  | { k: "idx"; e: Expr; i: Expr };

interface Decorator {
  name: string;
  args: Expr[];
}

type Statement =
  | { k: "param"; name: string; type: string; dflt: Expr | null; decorators: Decorator[]; line: number }
  | { k: "var"; name: string; value: Expr; line: number }
  | { k: "resource"; name: string; typeRef: string; existing: boolean; condition: Expr | null; body: Expr; line: number }
  | { k: "output"; name: string; type: string; value: Expr; line: number }
  | { k: "target"; scope: string; line: number };

class Parser {
  private pos = 0;
  constructor(private readonly toks: Tok[]) {}
  private peek(o = 0) {
    return this.toks[Math.min(this.pos + o, this.toks.length - 1)];
  }
  private next() {
    return this.toks[this.pos++];
  }
  private isOp(v: string) {
    const t = this.peek();
    return t.kind === "op" && t.value === v;
  }
  private eatOp(v: string) {
    if (!this.isOp(v)) return false;
    this.pos += 1;
    return true;
  }
  private expectOp(v: string, message?: string) {
    if (!this.eatOp(v)) throw new BicepError(message ?? `Expected the "${v}" character at this location.`, this.peek().line, "BCP018");
  }
  private skipNl() {
    while (this.peek().kind === "newline") this.pos += 1;
  }
  private ident(message = "Expected an identifier at this location."): string {
    const t = this.peek();
    if (t.kind !== "ident") throw new BicepError(message, t.line, "BCP013");
    this.pos += 1;
    return t.value;
  }

  program(): Statement[] {
    const out: Statement[] = [];
    this.skipNl();
    while (this.peek().kind !== "eof") {
      out.push(this.statement());
      this.skipNl();
    }
    return out;
  }

  private statement(): Statement {
    const decorators: Decorator[] = [];
    while (this.eatOp("@")) {
      const name = this.ident();
      this.expectOp("(");
      const args = this.args(")");
      decorators.push({ name, args });
      this.skipNl();
    }
    const t = this.peek();
    const line = t.line;
    if (t.kind !== "ident") throw new BicepError("This declaration type is not recognized. Specify a metadata, parameter, variable, resource, or output declaration.", line, "BCP007");
    switch (t.value) {
      case "param": {
        this.next();
        const name = this.ident();
        const type = this.ident("Expected a parameter type at this location. Please specify one of the following types: \"array\", \"bool\", \"int\", \"object\", \"string\".");
        const dflt = this.eatOp("=") ? this.expr() : null;
        return { k: "param", name, type, dflt, decorators, line };
      }
      case "var": {
        this.next();
        const name = this.ident();
        this.expectOp("=");
        return { k: "var", name, value: this.expr(), line };
      }
      case "resource": {
        this.next();
        const name = this.ident();
        const typeTok = this.next();
        if (typeTok.kind !== "string") throw new BicepError("Expected a resource type string. Specify a valid resource type of format \"<types>@<apiVersion>\".", line, "BCP068");
        const existing = this.peek().kind === "ident" && this.peek().value === "existing" ? (this.next(), true) : false;
        this.expectOp("=");
        let condition: Expr | null = null;
        if (this.peek().kind === "ident" && this.peek().value === "if") {
          this.next();
          this.expectOp("(");
          condition = this.expr();
          this.expectOp(")");
        }
        const body = this.expr();
        return { k: "resource", name, typeRef: typeTok.value, existing, condition, body, line };
      }
      case "output": {
        this.next();
        const name = this.ident();
        const type = this.ident();
        this.expectOp("=");
        return { k: "output", name, type, value: this.expr(), line };
      }
      case "targetScope": {
        this.next();
        this.expectOp("=");
        const v = this.next();
        return { k: "target", scope: v.value, line };
      }
      case "module":
        throw new BicepError("Modules aren't supported in the lab's Bicep: put the resources in one file.", line, "BCP091");
      case "import":
      case "using":
      case "metadata":
      case "type":
      case "func":
        throw new BicepError(`'${t.value}' declarations aren't supported in the lab's Bicep.`, line, "BCP007");
    }
    throw new BicepError(`This declaration type is not recognized: '${t.value}'. Specify a metadata, parameter, variable, resource, or output declaration.`, line, "BCP007");
  }

  private args(close: string): Expr[] {
    const out: Expr[] = [];
    this.skipNl();
    while (!this.isOp(close)) {
      out.push(this.expr());
      this.skipNl();
      if (!this.eatOp(",")) break;
      this.skipNl();
    }
    this.expectOp(close);
    return out;
  }

  expr(): Expr {
    const c = this.binary(0);
    if (this.eatOp("?")) {
      this.skipNl();
      const t = this.expr();
      this.skipNl();
      this.expectOp(":");
      this.skipNl();
      return { k: "cond", c, t, f: this.expr() };
    }
    return c;
  }

  private static PREC: [string[], number][] = [
    [["??"], 1],
    [["||"], 2],
    [["&&"], 3],
    [["==", "!=", "=~", "!~"], 4],
    [["<", ">", "<=", ">="], 5],
    [["+", "-"], 6],
    [["*", "/", "%"], 7],
  ];

  private binary(min: number): Expr {
    let left = this.unary();
    for (;;) {
      const t = this.peek();
      const entry = t.kind === "op" ? Parser.PREC.find(([ops]) => ops.includes(t.value)) : undefined;
      if (!entry || entry[1] <= min) return left;
      this.next();
      this.skipNl();
      left = { k: "bin", op: t.value, l: left, r: this.binary(entry[1]) };
    }
  }

  private unary(): Expr {
    if (this.eatOp("!")) return { k: "un", op: "!", e: this.unary() };
    if (this.eatOp("-")) return { k: "un", op: "-", e: this.unary() };
    return this.postfix();
  }

  private postfix(): Expr {
    let e = this.primary();
    for (;;) {
      if (this.isOp(".") || this.isOp("?.")) {
        const safe = this.next().value === "?.";
        e = { k: "prop", e, name: this.ident(), safe };
      } else if (this.isOp("[")) {
        this.next();
        const i = this.expr();
        this.expectOp("]");
        e = { k: "idx", e, i };
      } else if (this.isOp("::")) {
        throw new BicepError("Nested resource accessors (::) aren't supported in the lab's Bicep: use parent: instead.", this.peek().line, "BCP000");
      } else return e;
    }
  }

  private primary(): Expr {
    const t = this.next();
    if (t.kind === "string") return { k: "str", parts: (t.parts ?? [t.value]).map((p) => (typeof p === "string" ? p : new Parser(lex(p.expr).map((x) => ({ ...x, line: t.line }))).expr())) };
    if (t.kind === "number") return { k: "lit", v: Number(t.value) };
    if (t.kind === "ident") {
      if (t.value === "true" || t.value === "false") return { k: "lit", v: t.value === "true" };
      if (t.value === "null") return { k: "lit", v: null };
      if (this.isOp("(")) {
        this.next();
        return { k: "call", name: t.value, args: this.args(")"), line: t.line };
      }
      return { k: "id", name: t.value, line: t.line };
    }
    if (t.kind === "op" && t.value === "(") {
      this.skipNl();
      const e = this.expr();
      this.skipNl();
      this.expectOp(")");
      return e;
    }
    if (t.kind === "op" && t.value === "[") {
      this.skipNl();
      if (this.peek().kind === "ident" && this.peek().value === "for") {
        this.next();
        let item: string;
        let index: string | null = null;
        if (this.eatOp("(")) {
          item = this.ident();
          this.expectOp(",");
          index = this.ident();
          this.expectOp(")");
        } else item = this.ident();
        if (this.ident() !== "in") throw new BicepError("Expected the \"in\" keyword at this location.", t.line, "BCP138");
        const source = this.expr();
        this.expectOp(":");
        this.skipNl();
        const body = this.expr();
        this.skipNl();
        this.expectOp("]");
        return { k: "for", item, index, source, body };
      }
      const items: Expr[] = [];
      while (!this.isOp("]")) {
        if (this.peek().kind === "eof") throw new BicepError('Expected the "]" character at this location.', this.peek().line, "BCP018");
        items.push(this.expr());
        this.eatOp(",");
        this.skipNl();
      }
      this.expectOp("]");
      return { k: "arr", items };
    }
    if (t.kind === "op" && t.value === "{") {
      const props: { key: string; value: Expr }[] = [];
      this.skipNl();
      while (!this.isOp("}")) {
        if (this.peek().kind === "eof") throw new BicepError('Expected the "}" character at this location.', this.peek().line, "BCP018");
        const keyTok = this.next();
        if (keyTok.kind !== "ident" && keyTok.kind !== "string") throw new BicepError("Expected a property name at this location.", keyTok.line, "BCP022");
        this.expectOp(":");
        props.push({ key: keyTok.value, value: this.expr() });
        const comma = this.eatOp(",");
        if (!comma && !this.isOp("}") && this.peek().kind !== "newline") throw new BicepError("Expected a new line character at this location.", this.peek().line, "BCP019");
        this.skipNl();
      }
      this.expectOp("}");
      return { k: "obj", props };
    }
    throw new BicepError(`Expected an expression at this location, but found "${t.value.trim() || "the end of the line"}".`, t.line, "BCP009");
  }
}

// --------------------------------------------------------------- evaluation
const RESOURCE_TYPES = ["Microsoft.Network/virtualNetworks", "Microsoft.Network/virtualNetworks/subnets", "Microsoft.Network/networkSecurityGroups", "Microsoft.Network/publicIPAddresses", "Microsoft.Network/networkInterfaces", "Microsoft.Compute/virtualMachines", "Microsoft.Storage/storageAccounts"];

interface ResourceDecl {
  name: string;
  type: string;
  existing: boolean;
  line: number;
  body: Record<string, unknown>;
  id: string;
  deps: Set<string>;
}

class Ref {
  constructor(public readonly symbol: string) {}
}

/** A property path on a resource symbol (vnet.properties.subnets[1].id), resolved when used. */
class RefPath {
  constructor(
    public readonly symbol: string,
    public readonly path: (string | number)[],
  ) {}
}

const CHILD_COLLECTIONS = ["subnets", "ipConfigurations", "securityRules"];

function uniqueString(...parts: string[]): string {
  const hex = stableGuid(parts.join("|")).replace(/-/g, "");
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let out = "";
  for (let i = 0; i < 13; i++) out += alphabet[parseInt(hex.slice(i * 2, i * 2 + 2), 16) % 32];
  return out;
}

export interface BicepResult {
  specs: IacSpec[];
  /** Outputs, evaluated against the subscription after the deployment. */
  outputs: (az: AzureState) => Record<string, string>;
  params: Record<string, unknown>;
  warnings: string[];
}

export function compileBicep(source: string, az: AzureState, rgName: string, provided: Record<string, unknown>): BicepResult {
  const statements = new Parser(lex(source)).program();
  const rg = findResourceGroup(az, rgName);
  if (!rg) throw new BicepError(`Resource group '${rgName}' could not be found. (ResourceGroupNotFound)`, 1, "ResourceGroupNotFound");
  const target = statements.find((s): s is Extract<Statement, { k: "target" }> => s.k === "target");
  if (target && target.scope !== "resourceGroup") throw new BicepError(`targetScope '${target.scope}' isn't simulated: the lab deploys to resource groups (New-AzResourceGroupDeployment).`, target.line, "BCP033");
  const warnings: string[] = [];
  const params: Record<string, unknown> = {};
  const vars: Record<string, unknown> = {};
  const decls = new Map<string, ResourceDecl>();
  const declared = new Set(statements.flatMap((s) => (s.k === "param" || s.k === "var" || s.k === "resource" || s.k === "output" ? [s.name] : [])));
  let deps: Set<string> | null = null;
  let outputsMode: AzureState | null = null;
  const loops: Record<string, unknown>[] = [];

  const ev = (e: Expr): unknown => {
    switch (e.k) {
      case "lit":
        return e.v;
      case "str":
        return e.parts.map((p) => (typeof p === "string" ? p : stringify(ev(p)))).join("");
      case "id": {
        for (let i = loops.length - 1; i >= 0; i--) if (e.name in loops[i]) return loops[i][e.name];
        if (e.name in params) return params[e.name];
        if (e.name in vars) return vars[e.name];
        const decl = decls.get(e.name);
        if (decl) {
          deps?.add(decl.name);
          return new Ref(decl.name);
        }
        if (declared.has(e.name)) throw new BicepError(`The symbol "${e.name}" is used before it's declared in this file.`, e.line, "BCP057");
        throw new BicepError(`The name "${e.name}" does not exist in the current context.`, e.line, "BCP057");
      }
      case "arr":
        return e.items.map((x) => store(ev(x)));
      case "obj": {
        const o: Record<string, unknown> = {};
        for (const p of e.props) o[p.key] = store(ev(p.value));
        return o;
      }
      case "for": {
        const src = deref(ev(e.source));
        if (!Array.isArray(src)) throw new BicepError("The for-expression must iterate over an array.", 0, "BCP137");
        return src.map((item, index) => {
          loops.push({ [e.item]: item, ...(e.index ? { [e.index]: index } : {}) });
          try {
            return store(ev(e.body));
          } finally {
            loops.pop();
          }
        });
      }
      case "un": {
        const v = deref(ev(e.e));
        return e.op === "!" ? !v : -(v as number);
      }
      case "bin": {
        const l = deref(ev(e.l));
        if (e.op === "&&") return Boolean(l) && Boolean(deref(ev(e.r)));
        if (e.op === "||") return Boolean(l) || Boolean(deref(ev(e.r)));
        if (e.op === "??") return l ?? deref(ev(e.r));
        const r = deref(ev(e.r));
        switch (e.op) {
          case "==":
            return JSON.stringify(l) === JSON.stringify(r);
          case "!=":
            return JSON.stringify(l) !== JSON.stringify(r);
          case "=~":
            return String(l).toLowerCase() === String(r).toLowerCase();
          case "!~":
            return String(l).toLowerCase() !== String(r).toLowerCase();
          case "<":
            return (l as number) < (r as number);
          case ">":
            return (l as number) > (r as number);
          case "<=":
            return (l as number) <= (r as number);
          case ">=":
            return (l as number) >= (r as number);
          case "+":
            if (typeof l !== "number" || typeof r !== "number") throw new BicepError("Use string interpolation ('${a}${b}') or concat() to join strings; + works on numbers only.", 0, "BCP045");
            return l + r;
          case "-":
            return (l as number) - (r as number);
          case "*":
            return (l as number) * (r as number);
          case "/":
            return Math.trunc((l as number) / (r as number));
          case "%":
            return (l as number) % (r as number);
        }
        return null;
      }
      case "cond":
        return deref(ev(e.c)) ? store(ev(e.t)) : store(ev(e.f));
      case "call":
        return call(e.name, e.args.map((a) => deref(ev(a))), e.line);
      case "prop": {
        const base = ev(e.e);
        if (base instanceof Ref) return new RefPath(base.symbol, [e.name]);
        if (base instanceof RefPath) return new RefPath(base.symbol, [...base.path, e.name]);
        const v = deref(base);
        if (v === null || v === undefined) {
          if (e.safe) return null;
          throw new BicepError(`The property "${e.name}" can't be read from null.`, 0, "BCP052");
        }
        const obj = v as Record<string, unknown>;
        return obj[e.name] ?? (e.safe ? null : obj[Object.keys(obj).find((k) => k.toLowerCase() === e.name.toLowerCase()) ?? e.name]);
      }
      case "idx": {
        const base = ev(e.e);
        const i = deref(ev(e.i));
        if (base instanceof Ref) return new RefPath(base.symbol, [typeof i === "number" ? i : String(i)]);
        if (base instanceof RefPath) return new RefPath(base.symbol, [...base.path, typeof i === "number" ? i : String(i)]);
        const v = deref(base);
        if (Array.isArray(v)) {
          if (typeof i !== "number" || i < 0 || i >= v.length) throw new BicepError(`The array index ${String(i)} is out of bounds.`, 0, "BCP067");
          return v[i];
        }
        return (v as Record<string, unknown>)?.[String(i)];
      }
    }
  };

  /** Resource references: id/name/type/location are known at compile time; the rest come from the body, or from Azure after deployment. */
  const resolvePath = (rp: RefPath): unknown => {
    const decl = decls.get(rp.symbol) as ResourceDecl;
    const [head] = rp.path;
    if (rp.path.length === 1) {
      if (head === "id") return decl.id;
      if (head === "name") return decl.body.name;
      if (head === "type") return decl.type;
      if (head === "location") return decl.body.location ?? rg.location;
    }
    let cur: unknown = outputsMode ? (armJson(outputsMode, decl.id) ?? decl.body) : decl.body;
    let collection: string | null = null;
    for (let i = 0; i < rp.path.length; i++) {
      const key = rp.path[i];
      if (cur === null || cur === undefined) return null;
      if (key === "id" && typeof cur === "object" && !Array.isArray(cur) && !("id" in (cur as object))) {
        const name = (cur as Record<string, unknown>).name;
        if (collection && typeof name === "string") return `${decl.id}/${collection}/${name}`;
        if (i === 0) return decl.id;
      }
      if (typeof key === "string" && CHILD_COLLECTIONS.includes(key)) collection = key;
      cur = Array.isArray(cur) ? cur[key as number] : (cur as Record<string, unknown>)[key as string];
    }
    return deref(cur);
  };

  const deref = (v: unknown): unknown => {
    if (v instanceof RefPath) return resolvePath(v);
    if (v instanceof Ref) return { id: (decls.get(v.symbol) as ResourceDecl).id };
    return v;
  };

  /** Values stored in objects and arrays keep bare resource symbols (for dependencies) but resolve paths. */
  const store = (v: unknown): unknown => (v instanceof RefPath ? resolvePath(v) : v);

  const stringify = (v: unknown): string => {
    const d = deref(v);
    if (d === null || d === undefined) return "";
    if (typeof d === "object") return JSON.stringify(d);
    return String(d);
  };

  const call = (name: string, args: unknown[], line: number): unknown => {
    switch (name) {
      case "resourceGroup":
        return { id: `${subscriptionScope(az)}/resourceGroups/${rg.name}`, name: rg.name, location: rg.location, tags: rg.tags };
      case "subscription":
        return { id: subscriptionScope(az), subscriptionId: az.subscriptionId, displayName: az.subscriptionName };
      case "uniqueString":
        return uniqueString(...args.map(String));
      case "toLower":
        return String(args[0]).toLowerCase();
      case "toUpper":
        return String(args[0]).toUpperCase();
      case "concat":
        return Array.isArray(args[0]) ? args.flatMap((a) => a as unknown[]) : args.map(stringify).join("");
      case "format":
        return String(args[0]).replace(/\{(\d+)\}/g, (_m, n: string) => stringify(args[Number(n) + 1]));
      case "length":
        return Array.isArray(args[0]) || typeof args[0] === "string" ? (args[0] as unknown[] | string).length : Object.keys(args[0] as object).length;
      case "contains":
        return Array.isArray(args[0]) ? (args[0] as unknown[]).includes(args[1]) : typeof args[0] === "string" ? args[0].includes(String(args[1])) : Object.prototype.hasOwnProperty.call(args[0], String(args[1]));
      case "empty":
        return args[0] === null || args[0] === "" || (Array.isArray(args[0]) && !args[0].length) || (typeof args[0] === "object" && args[0] !== null && !Object.keys(args[0]).length);
      case "replace":
        return String(args[0]).split(String(args[1])).join(String(args[2]));
      case "take":
        return typeof args[0] === "string" ? args[0].slice(0, Number(args[1])) : (args[0] as unknown[]).slice(0, Number(args[1]));
      case "string":
        return stringify(args[0]);
      case "int":
        return Math.trunc(Number(args[0]));
      case "first":
        return Array.isArray(args[0]) ? args[0][0] : String(args[0])[0];
      case "last":
        return Array.isArray(args[0]) ? args[0][args[0].length - 1] : String(args[0]).slice(-1);
      case "union":
        return Object.assign({}, ...args);
      case "resourceId": {
        const type = String(args[0]);
        const names = args.slice(1).map(String);
        return armId(az, rg.name, type, ...names);
      }
      case "guid":
        return stableGuid(args.map(String).join("|"));
      case "environment":
        return { name: "AzureCloud", suffixes: { storage: "core.windows.net" } };
    }
    throw new BicepError(`The function "${name}" isn't supported in the lab's Bicep.`, line, "BCP082");
  };

  const decorator = (decs: Decorator[], name: string) => decs.find((d) => d.name === name);

  for (const s of statements) {
    if (s.k === "param") {
      let value: unknown = provided[s.name];
      if (value === undefined) {
        if (!s.dflt) {
          const clash = /^(name|mode|force|templatefile|resourcegroupname)$/i.test(s.name) ? ` Lab: '${s.name}' is also a parameter of the cmdlet, so pass it as -${s.name}FromTemplate.` : "";
          throw new BicepError(`The value for the template parameter '${s.name}' is not provided. Please see https://aka.ms/arm-create-parameter-file for usage details. (InvalidTemplate)${clash}`, s.line, "MissingParameter");
        }
        value = deref(ev(s.dflt));
      }
      const typeOk = s.type === "string" ? typeof value === "string" : s.type === "int" ? typeof value === "number" : s.type === "bool" ? typeof value === "boolean" : s.type === "array" ? Array.isArray(value) : s.type === "object" ? typeof value === "object" : true;
      if (!typeOk) throw new BicepError(`The provided value for the template parameter '${s.name}' is not valid. Expected a value of type '${s.type}'.`, s.line, "InvalidTemplate");
      const allowed = decorator(s.decorators, "allowed");
      if (allowed) {
        const list = deref(ev(allowed.args[0])) as unknown[];
        if (!list.some((x) => JSON.stringify(x) === JSON.stringify(value))) throw new BicepError(`The provided value '${String(value)}' for the template parameter '${s.name}' is not valid. The value must be one of: ${list.map(String).join(", ")}.`, s.line, "InvalidTemplate");
      }
      const minLen = decorator(s.decorators, "minLength");
      if (minLen && String(value).length < Number(deref(ev(minLen.args[0])))) throw new BicepError(`The provided value for the template parameter '${s.name}' is too short: the minimum length is ${String(deref(ev(minLen.args[0])))}.`, s.line, "InvalidTemplate");
      const maxLen = decorator(s.decorators, "maxLength");
      if (maxLen && String(value).length > Number(deref(ev(maxLen.args[0])))) throw new BicepError(`The provided value for the template parameter '${s.name}' is too long: the maximum length is ${String(deref(ev(maxLen.args[0])))}.`, s.line, "InvalidTemplate");
      if (!decorator(s.decorators, "secure") && /password|secret|key/i.test(s.name) && s.dflt) warnings.push(`Warning secure-parameter-default: Parameter '${s.name}' looks like a secret but isn't marked @secure(). (line ${s.line})`);
      params[s.name] = value;
    } else if (s.k === "var") {
      vars[s.name] = store(ev(s.value));
    } else if (s.k === "resource") {
      const [type, api] = s.typeRef.split("@");
      if (!api || !/^\d{4}-\d{2}-\d{2}(-preview)?$/.test(api)) throw new BicepError(`The resource type "${s.typeRef}" isn't valid: specify a type and API version, for example 'Microsoft.Network/virtualNetworks@2023-11-01'.`, s.line, "BCP029");
      if (!RESOURCE_TYPES.some((t) => t.toLowerCase() === type.toLowerCase())) throw new BicepError(`Resource type "${type}" isn't simulated. The lab deploys: ${RESOURCE_TYPES.join(", ")}.`, s.line, "BCP081");
      const canonical = RESOURCE_TYPES.find((t) => t.toLowerCase() === type.toLowerCase()) as string;
      if (s.condition && !deref(ev(s.condition))) continue;
      deps = new Set();
      const body = store(ev(s.body));
      const collected = deps;
      deps = null;
      if (Array.isArray(body)) throw new BicepError("Resource loops aren't supported in the lab's Bicep: loop inside a property (for example subnets) instead.", s.line, "BCP000");
      const b = (body ?? {}) as Record<string, unknown>;
      if (typeof b.name !== "string" || !b.name) throw new BicepError(`The resource '${s.name}' needs a name.`, s.line, "BCP035");
      let id: string;
      if (canonical === "Microsoft.Network/virtualNetworks/subnets") {
        const parent = b.parent;
        if (!(parent instanceof Ref) && !(parent && typeof parent === "object" && "id" in (parent as object))) throw new BicepError("A subnet declared on its own needs parent: <virtual network symbol>.", s.line, "BCP036");
        const parentDecl = parent instanceof Ref ? decls.get(parent.symbol) : undefined;
        const vnetName = parentDecl ? String(parentDecl.body.name) : String((parent as { id: string }).id).split("/").pop() ?? "";
        id = armId(az, rg.name, canonical, vnetName, b.name);
        b.__vnet = vnetName;
      } else id = armId(az, rg.name, canonical, b.name);
      for (const d of asArray(b.dependsOn)) if (d instanceof Ref) collected.add(d.symbol);
      if (b.parent instanceof Ref) collected.add(b.parent.symbol);
      decls.set(s.name, { name: s.name, type: canonical, existing: s.existing, line: s.line, body: b, id, deps: collected });
    }
  }

  const specs: IacSpec[] = [];
  for (const d of decls.values()) {
    if (d.existing) continue;
    specs.push(toSpec(d, rg.name, rg.location, decls));
  }
  const outputs = (after: AzureState) => {
    outputsMode = after;
    const out: Record<string, string> = {};
    try {
      for (const s of statements) if (s.k === "output") out[s.name] = stringify(ev(s.value));
    } finally {
      outputsMode = null;
    }
    return out;
  };
  return { specs, outputs, params, warnings };
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
}

function str(v: unknown, fallback = ""): string {
  return v === null || v === undefined ? fallback : String(v);
}

function idOf(v: unknown, decls: Map<string, ResourceDecl>): string | null {
  if (v instanceof Ref) return decls.get(v.symbol)?.id ?? null;
  if (v && typeof v === "object" && "id" in (v as object)) return str((v as { id: unknown }).id) || null;
  if (typeof v === "string" && v.startsWith("/subscriptions/")) return v;
  return null;
}

function tagsOf(v: unknown): Tags {
  if (!v || typeof v !== "object") return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, str(x)]));
}

function toSpec(d: ResourceDecl, rgName: string, rgLocation: string, decls: Map<string, ResourceDecl>): IacSpec {
  const b = d.body;
  const p = (b.properties ?? {}) as Record<string, unknown>;
  const base = { address: d.name, dependsOn: [...d.deps] };
  const location = str(b.location, rgLocation).toLowerCase().replace(/\s+/g, "");
  if (d.type !== "Microsoft.Network/virtualNetworks/subnets" && !LOCATION_NAMES[location] && location !== "global") throw new BicepError(`The location '${str(b.location)}' isn't valid for resource '${d.name}'.`, d.line, "LocationNotAvailableForResourceType");
  const tags = tagsOf(b.tags);
  switch (d.type) {
    case "Microsoft.Network/virtualNetworks": {
      const space = asArray(((p.addressSpace ?? {}) as Record<string, unknown>).addressPrefixes).map((x) => str(x));
      // As in ARM, a virtual network declared without "subnets" manages them as an empty list
      // (redeploying it tries to delete existing subnets), unless the template declares the
      // subnets as child resources.
      const childSubnets = [...decls.values()].some((x) => x.type === "Microsoft.Network/virtualNetworks/subnets" && str(x.body.__vnet).toLowerCase() === str(b.name).toLowerCase());
      const subnets = p.subnets === undefined ? (childSubnets ? null : []) : asArray(p.subnets).map((sn) => {
        const o = sn as Record<string, unknown>;
        const sp = (o.properties ?? {}) as Record<string, unknown>;
        return { name: str(o.name), prefix: str(sp.addressPrefix ?? asArray(sp.addressPrefixes)[0]), nsgId: idOf(sp.networkSecurityGroup, decls) };
      });
      return { ...base, kind: "vnet", name: str(b.name), rg: rgName, location, addressSpace: space, subnets, tags };
    }
    case "Microsoft.Network/virtualNetworks/subnets":
      return { ...base, kind: "subnet", name: str(b.name), rg: rgName, vnet: str(b.__vnet), prefix: str(p.addressPrefix ?? asArray(p.addressPrefixes)[0]), nsgId: idOf(p.networkSecurityGroup, decls) };
    case "Microsoft.Network/networkSecurityGroups": {
      const rules: NsgRule[] = asArray(p.securityRules).map((r) => {
        const o = r as Record<string, unknown>;
        const rp = (o.properties ?? {}) as Record<string, unknown>;
        const joined = (single: unknown, plural: unknown) => (single !== undefined && single !== null ? str(single) : asArray(plural).map((x) => str(x)).join(",") || "*");
        return {
          name: str(o.name),
          priority: Number(rp.priority),
          direction: str(rp.direction, "Inbound") as NsgRule["direction"],
          access: str(rp.access, "Allow") as NsgRule["access"],
          protocol: (str(rp.protocol, "*") === "*" ? "*" : str(rp.protocol).charAt(0).toUpperCase() + str(rp.protocol).slice(1).toLowerCase()) as NsgRule["protocol"],
          sourceAddressPrefix: joined(rp.sourceAddressPrefix, rp.sourceAddressPrefixes),
          sourcePortRange: joined(rp.sourcePortRange, rp.sourcePortRanges),
          destinationAddressPrefix: joined(rp.destinationAddressPrefix, rp.destinationAddressPrefixes),
          destinationPortRange: joined(rp.destinationPortRange, rp.destinationPortRanges),
          description: rp.description === undefined ? undefined : str(rp.description),
        };
      });
      return { ...base, kind: "nsg", name: str(b.name), rg: rgName, location, rules, tags };
    }
    case "Microsoft.Network/publicIPAddresses":
      return { ...base, kind: "pip", name: str(b.name), rg: rgName, location, sku: str(((b.sku ?? {}) as Record<string, unknown>).name, "Standard"), allocation: str(p.publicIPAllocationMethod, "Static"), tags };
    case "Microsoft.Network/networkInterfaces": {
      const cfg = (asArray(p.ipConfigurations)[0] ?? {}) as Record<string, unknown>;
      const cp = (cfg.properties ?? {}) as Record<string, unknown>;
      const subnetId = idOf(cp.subnet, decls);
      if (!subnetId) throw new BicepError(`Network interface '${d.name}' needs properties.ipConfigurations[0].properties.subnet.id.`, d.line, "InvalidTemplate");
      return { ...base, kind: "nic", name: str(b.name), rg: rgName, location, subnetId, publicIpId: idOf(cp.publicIPAddress, decls), nsgId: idOf(p.networkSecurityGroup, decls), privateIp: str(cp.privateIPAllocationMethod).toLowerCase() === "static" ? str(cp.privateIPAddress) || null : null, tags };
    }
    case "Microsoft.Compute/virtualMachines": {
      const hw = (p.hardwareProfile ?? {}) as Record<string, unknown>;
      const os = (p.osProfile ?? {}) as Record<string, unknown>;
      const img = (((p.storageProfile ?? {}) as Record<string, unknown>).imageReference ?? {}) as Record<string, unknown>;
      const nicRef = asArray(((p.networkProfile ?? {}) as Record<string, unknown>).networkInterfaces)[0];
      const nicId = idOf(nicRef, decls);
      if (!nicId) throw new BicepError(`Virtual machine '${d.name}' needs properties.networkProfile.networkInterfaces[0].id.`, d.line, "InvalidTemplate");
      const urn = [str(img.publisher), str(img.offer), str(img.sku), str(img.version, "latest")].join(":");
      const image = vmImage(urn) ?? vmImage(str(img.sku));
      if (!image) throw new BicepError(`The image ${urn} isn't available in the lab. Use publisher/offer/sku from: ${["MicrosoftWindowsServer:WindowsServer:2022-datacenter-azure-edition", "Canonical:0001-com-ubuntu-server-jammy:22_04-lts-gen2", "Debian:debian-12:12-gen2"].join(", ")}.`, d.line, "InvalidParameter");
      return { ...base, kind: "vm", name: str(b.name), rg: rgName, location, size: str(hw.vmSize), image: image.urn, adminUsername: str(os.adminUsername), adminPassword: os.adminPassword === undefined ? null : str(os.adminPassword), nicId, tags };
    }
    case "Microsoft.Storage/storageAccounts": {
      const acl = (p.networkAcls ?? null) as Record<string, unknown> | null;
      return {
        ...base,
        kind: "storage",
        name: str(b.name),
        rg: rgName,
        location,
        sku: str(((b.sku ?? {}) as Record<string, unknown>).name, "Standard_LRS"),
        accountKind: str(b.kind, "StorageV2"),
        allowBlobPublicAccess: p.allowBlobPublicAccess === undefined ? null : Boolean(p.allowBlobPublicAccess),
        minimumTlsVersion: p.minimumTlsVersion === undefined ? null : str(p.minimumTlsVersion),
        defaultAction: acl && acl.defaultAction !== undefined ? (str(acl.defaultAction) === "Deny" ? "Deny" : "Allow") : null,
        ipRules: acl && acl.ipRules !== undefined ? asArray(acl.ipRules).map((r) => str((r as Record<string, unknown>).value ?? r)) : null,
        vnetSubnetIds: acl && acl.virtualNetworkRules !== undefined ? asArray(acl.virtualNetworkRules).map((r) => idOf(r, decls) ?? "").filter(Boolean) : null,
        tags,
      };
    }
  }
  throw new BicepError(`Resource type ${d.type} isn't simulated.`, d.line, "BCP081");
}
