// Loading a Terraform root module from C:\Lab: top-level blocks, variable
// declarations and type constraints, input variable values, the provider
// lock file, and the static checks behind `terraform validate`.

import { HclError, parseHcl, parseTfvars, type HAttribute, type HBlock, type HExpr } from "./hcl";
import { DATA_TYPES, providerOf, RESOURCE_TYPES, type ArgDef, type BlockDef, type DataType, type ResourceType } from "./tf-azurerm";
import { asSet, asString, didYouMean, Evaluator, FUNCTIONS, isObject, Lazy, NOT_SIMULATED, references, sensitiveValue, strip, TfDiag, typeName, type FnHost } from "./tf-eval";

export const TERRAFORM_VERSION = "1.9.8";

/** Provider versions the lab's registry offers (newest first). */
export const REGISTRY: Record<string, { source: string; versions: string[] }> = {
  azurerm: { source: "hashicorp/azurerm", versions: ["4.14.0", "3.117.0"] },
  random: { source: "hashicorp/random", versions: ["3.6.3"] },
};

export interface SourceFile {
  name: string;
  content: string;
}

export type TfType =
  | { k: "any" | "string" | "number" | "bool" }
  | { k: "list" | "set" | "map"; e: TfType }
  | { k: "object"; attrs: Record<string, { t: TfType; optional: boolean; def: unknown }> }
  | { k: "tuple"; items: TfType[] };

export interface VarDecl {
  name: string;
  file: string;
  line: number;
  type: TfType;
  typeText: string;
  defaultExpr: HExpr | null;
  sensitive: boolean;
  nullable: boolean;
  description: string;
  validations: { condition: HExpr; message: HExpr; line: number }[];
}

export interface ResBlock {
  mode: "managed" | "data";
  type: string;
  name: string;
  /** azurerm_x.y, or data.azurerm_x.y. */
  key: string;
  block: HBlock;
  def: ResourceType | DataType;
  count: HAttribute | null;
  forEach: HAttribute | null;
  dependsOn: string[];
  preventDestroy: boolean;
  ignoreChanges: string[] | "all";
  within: string;
}

export interface OutputDecl {
  name: string;
  block: HBlock;
  value: HAttribute;
  sensitive: boolean;
  description: string;
}

export interface ImportDecl {
  to: string;
  id: HExpr;
  block: HBlock;
}

export interface Config {
  files: Map<string, string[]>;
  vars: Map<string, VarDecl>;
  locals: Map<string, { attr: HAttribute; file: string }>;
  outputs: Map<string, OutputDecl>;
  resources: Map<string, ResBlock>;
  providers: Map<string, HBlock>;
  /** Provider local name -> version constraint ("" when none). */
  required: Map<string, string>;
  imports: ImportDecl[];
  hash: string;
}

export const diagAt = (summary: string, detail: string, file: string, line: number, within?: string, subject?: string) => new TfDiag(summary, detail, file, line, within, subject);

export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

// --------------------------------------------------------------------- types
const PRIMITIVES = ["any", "string", "number", "bool"] as const;

export function parseType(e: HExpr, file: string, line: number): TfType {
  const bad = () => diagAt("Invalid type specification", "The type constraint must be a type keyword (string, number, bool, any) or a type constructor: list(...), set(...), map(...), object({...}) or tuple([...]).", file, line);
  if (e.k === "var") {
    if ((PRIMITIVES as readonly string[]).includes(e.name)) return { k: e.name as "any" };
    if (e.name === "list" || e.name === "set" || e.name === "map") return { k: e.name, e: { k: "any" } };
    throw diagAt("Invalid type specification", `The keyword "${e.name}" is not a valid type specification.`, file, line);
  }
  if (e.k === "call") {
    if ((e.name === "list" || e.name === "set" || e.name === "map") && e.args.length === 1) return { k: e.name, e: parseType(e.args[0], file, line) };
    if (e.name === "tuple" && e.args.length === 1 && e.args[0].k === "list") return { k: "tuple", items: e.args[0].items.map((x) => parseType(x, file, line)) };
    if (e.name === "object" && e.args.length === 1 && e.args[0].k === "map") {
      const attrs: Record<string, { t: TfType; optional: boolean; def: unknown }> = {};
      for (const en of e.args[0].entries) {
        const key = en.key.k === "lit" ? String(en.key.v) : en.key.k === "var" ? en.key.name : null;
        if (key === null) throw bad();
        const v = en.value;
        if (v.k === "call" && v.name === "optional") {
          const def = v.args[1] ? strip(new Evaluator({ root: () => null, host: { readFile: () => null, now: () => new Date(0), random: () => 0 } }).value(v.args[1])) : null;
          attrs[key] = { t: parseType(v.args[0], file, line), optional: true, def };
        } else attrs[key] = { t: parseType(v, file, line), optional: false, def: null };
      }
      return { k: "object", attrs };
    }
  }
  throw bad();
}

export function typeText(t: TfType): string {
  switch (t.k) {
    case "list":
    case "set":
    case "map":
      return `${t.k}(${typeText(t.e)})`;
    case "object":
      return `object({${Object.entries(t.attrs).map(([k, a]) => `${k}=${a.optional ? `optional(${typeText(a.t)})` : typeText(a.t)}`).join(", ")}})`;
    case "tuple":
      return `tuple([${t.items.map(typeText).join(", ")}])`;
    default:
      return t.k;
  }
}

/** Convert a value to a type constraint; throws an Error with Terraform's wording. */
export function convertType(v: unknown, t: TfType, path = ""): unknown {
  const at = path ? `${path}: ` : "";
  if (v === null || v === undefined) return null;
  switch (t.k) {
    case "any":
      return v;
    case "string":
      if (typeof v === "string") return v;
      if (typeof v === "number" || typeof v === "boolean") return asString(v);
      throw new Error(`${at}string required`);
    case "number":
      if (typeof v === "number") return v;
      if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
      throw new Error(`${at}a number is required`);
    case "bool":
      if (typeof v === "boolean") return v;
      if (v === "true" || v === "false") return v === "true";
      throw new Error(`${at}bool required`);
    case "list":
    case "set": {
      if (!Array.isArray(v)) throw new Error(`${at}${t.k} of ${typeText(t.e)} required`);
      const items = v.map((x, i) => convertType(x, t.e, `${path}[${i}]`));
      return t.k === "set" ? asSet(items) : items;
    }
    case "map":
      if (!isObject(v)) throw new Error(`${at}map of ${typeText(t.e)} required`);
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, convertType(x, t.e, `${path}["${k}"]`)]));
    case "tuple":
      if (!Array.isArray(v) || v.length !== t.items.length) throw new Error(`${at}tuple required with ${t.items.length} elements`);
      return v.map((x, i) => convertType(x, t.items[i], `${path}[${i}]`));
    case "object": {
      if (!isObject(v)) throw new Error(`${at}object required`);
      const out: Record<string, unknown> = {};
      for (const [k, a] of Object.entries(t.attrs)) {
        if (!(k in v) || v[k] === null) {
          if (!a.optional) throw new Error(`${at}attribute "${k}" is required`);
          out[k] = a.def;
        } else out[k] = convertType(v[k], a.t, path ? `${path}.${k}` : k);
      }
      return out;
    }
  }
}

// ------------------------------------------------------------ the root module
const RESOURCE_META = new Set(["count", "for_each", "depends_on", "provider"]);

function literal(e: HExpr): unknown {
  return strip(new Evaluator({ root: (n) => n, host: { readFile: () => null, now: () => new Date(0), random: () => 0 } }).value(e));
}

/** The address a traversal names: azurerm_x.y, data.azurerm_x.y, azurerm_x.y[0] or azurerm_x.y["k"]. */
export function traversalAddress(e: HExpr): string | null {
  const parts: string[] = [];
  let x: HExpr = e;
  let index = "";
  if (x.k === "index") {
    const i = x.i.k === "lit" ? x.i.v : null;
    if (i === null) return null;
    index = typeof i === "number" ? `[${i}]` : `[${JSON.stringify(i)}]`;
    x = x.e;
  }
  while (x.k === "attr") {
    parts.unshift(x.name);
    x = x.e;
  }
  if (x.k !== "var") return null;
  parts.unshift(x.name);
  if (parts[0] === "data" && parts.length === 3) return `data.${parts[1]}.${parts[2]}${index}`;
  if (parts.length === 2) return `${parts[0]}.${parts[1]}${index}`;
  return null;
}

const typeList = (o: Record<string, unknown>) => Object.keys(o).sort().join(", ");

export function loadConfig(sources: SourceFile[]): { config: Config | null; diags: TfDiag[] } {
  const diags: TfDiag[] = [];
  const cfg: Config = {
    files: new Map(sources.map((f) => [f.name, f.content.replace(/\r\n/g, "\n").split("\n")])),
    vars: new Map(),
    locals: new Map(),
    outputs: new Map(),
    resources: new Map(),
    providers: new Map(),
    required: new Map(),
    imports: [],
    hash: hashText(sources.map((f) => `${f.name}\n${f.content}`).join("\u0000")),
  };
  let blocks: HBlock[] = [];
  for (const f of sources) {
    try {
      blocks = blocks.concat(parseHcl([f]));
    } catch (error) {
      if (error instanceof HclError) diags.push(diagAt(error.summary, error.message, error.file, error.line));
      else throw error;
    }
  }
  if (diags.length) return { config: null, diags };
  const unsupportedArg = (b: HBlock, a: HAttribute, allowed: string[], within: string) => diags.push(diagAt("Unsupported argument", `An argument named "${a.name}" is not expected here.${didYouMean(a.name, allowed)}`, b.file, a.line, within));
  const declaredAt = (b: HBlock) => `${b.file}:${b.line}`;
  for (const b of blocks) {
    const within = `${b.type}${b.labels.map((l) => ` "${l}"`).join("")}`;
    const needLabels = (n: number, names: string) => {
      if (b.labels.length === n) return true;
      diags.push(diagAt(b.labels.length < n ? "Missing name for " + b.type : "Extraneous label for " + b.type, `${b.type} blocks require ${n} label${n === 1 ? "" : "s"}: ${names}.`, b.file, b.line));
      return false;
    };
    switch (b.type) {
      case "terraform": {
        for (const a of b.attrs) {
          if (a.name === "required_version") {
            const c = String(literal(a.expr));
            if (!satisfies(TERRAFORM_VERSION, c)) diags.push(diagAt("Unsupported Terraform Core version", `This configuration does not support Terraform version ${TERRAFORM_VERSION}. To proceed, either choose another supported Terraform version or update this version constraint (${c}). Version constraints are normally set for good reason, so updating the constraint may lead to other errors or unexpected behavior.`, b.file, a.line, "terraform"));
          } else if (a.name !== "experiments") unsupportedArg(b, a, ["required_version", "required_providers", "backend"], "terraform");
        }
        for (const inner of b.blocks) {
          if (inner.type === "required_providers") {
            for (const a of inner.attrs) {
              const v = literal(a.expr);
              const version = typeof v === "string" ? v : isObject(v) ? String(v.version ?? "") : "";
              const source = isObject(v) ? String(v.source ?? `hashicorp/${a.name}`) : `hashicorp/${a.name}`;
              if (!REGISTRY[a.name] || source.toLowerCase().replace(/^registry\.terraform\.io\//, "") !== REGISTRY[a.name].source) {
                diags.push(diagAt("Failed to query available provider packages", `Could not retrieve the list of available versions for provider ${source}: the lab's registry has only hashicorp/azurerm and hashicorp/random.`, inner.file, a.line));
                continue;
              }
              cfg.required.set(a.name, version);
            }
          } else if (inner.type === "backend") {
            if (inner.labels[0] !== "local") diags.push(diagAt("Backend not simulated", `The lab keeps Terraform state in C:\\Lab\\terraform.tfstate (the "local" backend). Remove the backend "${inner.labels[0] ?? ""}" block, or use backend "local" {}.`, inner.file, inner.line, "terraform"));
          } else if (inner.type === "cloud") diags.push(diagAt("HCP Terraform isn't simulated", "The lab keeps state locally in C:\\Lab\\terraform.tfstate: remove the cloud block.", inner.file, inner.line, "terraform"));
          else diags.push(diagAt("Unsupported block type", `Blocks of type "${inner.type}" are not expected here.`, inner.file, inner.line, "terraform"));
        }
        break;
      }
      case "provider":
        if (!needLabels(1, "the provider name")) break;
        if (!REGISTRY[b.labels[0]]) {
          diags.push(diagAt("Failed to query available provider packages", `Could not retrieve the list of available versions for provider hashicorp/${b.labels[0]}: the lab's registry has only hashicorp/azurerm and hashicorp/random.`, b.file, b.line));
          break;
        }
        if (!b.attrs.some((a) => a.name === "alias")) cfg.providers.set(b.labels[0], b);
        break;
      case "variable": {
        if (!needLabels(1, "the variable name")) break;
        const name = b.labels[0];
        if (cfg.vars.has(name)) {
          diags.push(diagAt("Duplicate variable declaration", `A variable named "${name}" was already declared at ${declaredAt(cfg.vars.get(name) as unknown as HBlock)}. Variable names must be unique within a module.`, b.file, b.line));
          break;
        }
        const decl: VarDecl = { name, file: b.file, line: b.line, type: { k: "any" }, typeText: "any", defaultExpr: null, sensitive: false, nullable: true, description: "", validations: [] };
        try {
          for (const a of b.attrs) {
            if (a.name === "type") {
              decl.type = parseType(a.expr, b.file, a.line);
              decl.typeText = typeText(decl.type);
            } else if (a.name === "default") decl.defaultExpr = a.expr;
            else if (a.name === "description") decl.description = String(literal(a.expr));
            else if (a.name === "sensitive") decl.sensitive = literal(a.expr) === true;
            else if (a.name === "nullable") decl.nullable = literal(a.expr) !== false;
            else if (a.name !== "ephemeral") unsupportedArg(b, a, ["type", "default", "description", "sensitive", "nullable"], within);
          }
        } catch (error) {
          if (error instanceof TfDiag) diags.push(error);
          else throw error;
        }
        for (const v of b.blocks) {
          if (v.type !== "validation") {
            diags.push(diagAt("Unsupported block type", `Blocks of type "${v.type}" are not expected here.`, v.file, v.line, within));
            continue;
          }
          const condition = v.attrs.find((a) => a.name === "condition");
          const message = v.attrs.find((a) => a.name === "error_message");
          if (!condition || !message) {
            diags.push(diagAt("Missing required argument", `The argument "${condition ? "error_message" : "condition"}" is required, but no definition was found.`, v.file, v.line, within));
            continue;
          }
          decl.validations.push({ condition: condition.expr, message: message.expr, line: v.line });
        }
        cfg.vars.set(name, decl);
        break;
      }
      case "locals":
        for (const a of b.attrs) {
          const prev = cfg.locals.get(a.name);
          if (prev) diags.push(diagAt("Duplicate local value definition", `A local value named "${a.name}" was already defined at ${prev.file}:${prev.attr.line}. Local value names must be unique within a module.`, b.file, a.line, "locals"));
          else cfg.locals.set(a.name, { attr: a, file: b.file });
        }
        for (const inner of b.blocks) diags.push(diagAt("Unsupported block type", `Blocks of type "${inner.type}" are not expected here.`, inner.file, inner.line, "locals"));
        break;
      case "output": {
        if (!needLabels(1, "the output name")) break;
        const value = b.attrs.find((a) => a.name === "value");
        if (!value) {
          diags.push(diagAt("Missing required argument", 'The argument "value" is required, but no definition was found.', b.file, b.line, within));
          break;
        }
        for (const a of b.attrs) if (!["value", "description", "sensitive", "depends_on", "ephemeral"].includes(a.name)) unsupportedArg(b, a, ["value", "description", "sensitive", "depends_on"], within);
        const sens = b.attrs.find((a) => a.name === "sensitive");
        const desc = b.attrs.find((a) => a.name === "description");
        cfg.outputs.set(b.labels[0], { name: b.labels[0], block: b, value, sensitive: sens ? literal(sens.expr) === true : false, description: desc ? String(literal(desc.expr)) : "" });
        break;
      }
      case "resource":
      case "data": {
        if (!needLabels(2, "the type and the name")) break;
        const [type, name] = b.labels;
        const mode = b.type === "data" ? "data" : "managed";
        const def = mode === "data" ? DATA_TYPES[type] : RESOURCE_TYPES[type];
        if (!def) {
          const known = mode === "data" ? DATA_TYPES : RESOURCE_TYPES;
          const provider = providerOf(type);
          diags.push(
            diagAt(
              mode === "data" ? "Invalid data source" : "Invalid resource type",
              REGISTRY[provider]
                ? `The lab's hashicorp/${provider} provider doesn't simulate ${mode === "data" ? "data source" : "resource type"} "${type}".${didYouMean(type, Object.keys(known))} Simulated ${mode === "data" ? "data sources" : "types"}: ${typeList(known)}.`
                : `The lab's Terraform has only the hashicorp/azurerm and hashicorp/random providers, so "${type}" can't be used.`,
              b.file,
              b.line,
              within,
            ),
          );
          break;
        }
        const key = mode === "data" ? `data.${type}.${name}` : `${type}.${name}`;
        const existing = cfg.resources.get(key);
        if (existing) {
          diags.push(diagAt(`Duplicate ${mode === "data" ? "data" : "resource"} "${type}" configuration`, `A ${type} ${mode === "data" ? "data resource" : "resource"} named "${name}" was already declared at ${existing.block.file}:${existing.block.line}. Resource names must be unique per type in each module.`, b.file, b.line));
          break;
        }
        const count = b.attrs.find((a) => a.name === "count") ?? null;
        const forEach = b.attrs.find((a) => a.name === "for_each") ?? null;
        if (count && forEach) diags.push(diagAt('Invalid combination of "count" and "for_each"', 'The "count" and "for_each" meta-arguments are mutually-exclusive, only one should be used to be explicit about the number of resources to be created.', b.file, forEach.line, within));
        const dependsOn: string[] = [];
        const dep = b.attrs.find((a) => a.name === "depends_on");
        if (dep) {
          if (dep.expr.k !== "list") diags.push(diagAt("Invalid expression", "A static list expression is required.", b.file, dep.line, within));
          else
            for (const item of dep.expr.items) {
              const addr = traversalAddress(item);
              if (!addr) diags.push(diagAt("Invalid depends_on reference", "References in depends_on must be to a whole object (resource, data or local) rather than to an attribute of it.", b.file, dep.line, within));
              else dependsOn.push(addr.replace(/\[.*\]$/, ""));
            }
        }
        let preventDestroy = false;
        let ignoreChanges: string[] | "all" = [];
        for (const inner of b.blocks) {
          if (inner.type === "lifecycle") {
            for (const a of inner.attrs) {
              if (a.name === "prevent_destroy") preventDestroy = literal(a.expr) === true;
              else if (a.name === "ignore_changes") {
                if (a.expr.k === "var" && a.expr.name === "all") ignoreChanges = "all";
                else if (a.expr.k === "list")
                  ignoreChanges = a.expr.items.map((it) => {
                    const refs = references(it);
                    return refs.length ? [refs[0].root, ...refs[0].parts.filter((p) => p !== "[]")].join(".") : String(literal(it));
                  });
              } else if (!["create_before_destroy", "replace_triggered_by"].includes(a.name)) unsupportedArg(inner, a, ["create_before_destroy", "prevent_destroy", "ignore_changes", "replace_triggered_by"], "lifecycle");
            }
          } else if (inner.type === "provisioner" || inner.type === "connection") diags.push(diagAt("Provisioners aren't simulated", `The lab doesn't run ${inner.type} blocks (they need a real machine to connect to). Use custom_data or a VM extension pattern instead.`, inner.file, inner.line, within));
        }
        cfg.resources.set(key, { mode, type, name, key, block: b, def, count, forEach, dependsOn, preventDestroy, ignoreChanges, within });
        break;
      }
      case "import": {
        const to = b.attrs.find((a) => a.name === "to");
        const id = b.attrs.find((a) => a.name === "id");
        if (!to || !id) {
          diags.push(diagAt("Missing required argument", `The argument "${to ? "id" : "to"}" is required, but no definition was found.`, b.file, b.line, "import"));
          break;
        }
        const addr = traversalAddress(to.expr);
        if (!addr) diags.push(diagAt("Invalid import address", "The import address must be a resource address such as azurerm_resource_group.main.", b.file, to.line, "import"));
        else cfg.imports.push({ to: addr, id: id.expr, block: b });
        break;
      }
      case "module":
        diags.push(diagAt("Module calls aren't simulated", "The lab's Terraform works with a single root module: put the resources directly in the .tf files in C:\\Lab.", b.file, b.line, within));
        break;
      case "moved":
      case "removed":
      case "check":
        diags.push(diagAt(`${b.type} blocks aren't simulated`, `The lab doesn't support "${b.type}" blocks; use terraform state mv or terraform state rm instead.`, b.file, b.line));
        break;
      default:
        diags.push(diagAt("Unsupported block type", `Blocks of type "${b.type}" are not expected here.${didYouMean(b.type, ["terraform", "provider", "variable", "locals", "output", "resource", "data", "import"])}`, b.file, b.line));
    }
  }
  for (const imp of cfg.imports) {
    const key = imp.to.replace(/\[.*\]$/, "");
    if (!cfg.resources.has(key)) diags.push(diagAt("Configuration for import target does not exist", `The configuration for the given import ${imp.to} does not exist. All target instances must have an associated configuration to be imported.`, imp.block.file, imp.block.line, "import"));
  }
  return { config: diags.length ? null : cfg, diags };
}

/** Providers the configuration needs: required_providers plus implied ones (resource type prefixes). */
export function requiredProviders(cfg: Config): Map<string, string> {
  const out = new Map(cfg.required);
  for (const rb of cfg.resources.values()) if (!out.has(providerOf(rb.type))) out.set(providerOf(rb.type), "");
  for (const p of cfg.providers.keys()) if (!out.has(p)) out.set(p, "");
  return out;
}

// --------------------------------------------------------- version constraints
function cmp(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

export function satisfies(version: string, constraint: string): boolean {
  if (!constraint.trim()) return true;
  return constraint.split(",").every((part) => {
    const m = /^\s*(~>|>=|<=|!=|>|<|=)?\s*v?(\d+(?:\.\d+){0,2})\s*$/.exec(part);
    if (!m) return false;
    const op = m[1] ?? "=";
    const target = m[2];
    const c = cmp(version, target);
    switch (op) {
      case "=":
        return c === 0;
      case "!=":
        return c !== 0;
      case ">":
        return c > 0;
      case ">=":
        return c >= 0;
      case "<":
        return c < 0;
      case "<=":
        return c <= 0;
      default: {
        const segs = target.split(".");
        if (c < 0) return false;
        const upper = segs.length === 1 ? [Number(segs[0]) + 1] : [...segs.slice(0, -2).map(Number), Number(segs[segs.length - 2]) + 1];
        return cmp(version, upper.join(".")) < 0;
      }
    }
  });
}

export const LOCK_FILE = ".terraform.lock.hcl";

export function readLock(content: string | null): Map<string, { version: string; constraints: string }> {
  const out = new Map<string, { version: string; constraints: string }>();
  if (!content) return out;
  const re = /provider\s+"registry\.terraform\.io\/hashicorp\/([a-z0-9]+)"\s*\{([\s\S]*?)\n\}/g;
  for (let m = re.exec(content); m; m = re.exec(content)) {
    const version = /version\s*=\s*"([^"]+)"/.exec(m[2])?.[1] ?? "";
    const constraints = /constraints\s*=\s*"([^"]*)"/.exec(m[2])?.[1] ?? "";
    out.set(m[1], { version, constraints });
  }
  return out;
}

export function writeLock(selections: Map<string, { version: string; constraints: string }>): string {
  const blocks = [...selections.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, s]) => {
      const h = hashText(`${name}@${s.version}`);
      return [`provider "registry.terraform.io/hashicorp/${name}" {`, `  version     = "${s.version}"`, ...(s.constraints ? [`  constraints = "${s.constraints}"`] : []), "  hashes = [", `    "h1:${btoa(`${h}${name}${s.version}lab`).slice(0, 43)}=",`, `    "zh:${h}${hashText(h)}${hashText(name + h)}${hashText(s.version + h)}${hashText(h + h)}${hashText("lab" + h)}${hashText(name)}${hashText(s.version)}",`, "  ]", "}"].join("\n");
    });
  return `# This file is maintained automatically by "terraform init".\n# Manual edits may be lost in future updates.\n\n${blocks.join("\n\n")}\n`;
}

// --------------------------------------------------------- input variable values
export interface VarSources {
  cli: { name: string; raw: string }[];
  varFiles: string[];
  read(name: string): string | null;
  list(): string[];
  env(name: string): string | null;
}

const isPrimitiveType = (t: TfType) => t.k === "string" || t.k === "number" || t.k === "bool" || t.k === "any";

function parseValueText(raw: string, file: string): unknown {
  const attrs = parseTfvars(file, `value = ${raw}\n`);
  return literal(attrs[0].expr);
}

/** Resolve every declared variable (defaults, TF_VAR_ env, tfvars files, -var-file and -var), then validate them. */
export function resolveVariables(cfg: Config, src: VarSources, host: FnHost): { values: Map<string, unknown>; diags: TfDiag[]; warnings: TfDiag[] } {
  const diags: TfDiag[] = [];
  const warnings: TfDiag[] = [];
  const raw = new Map<string, { value: unknown; from: string }>();
  for (const [name, decl] of cfg.vars) {
    const env = src.env(`TF_VAR_${name}`);
    if (env !== null) {
      try {
        raw.set(name, { value: isPrimitiveType(decl.type) ? env : parseValueText(env, `TF_VAR_${name}`), from: `environment variable TF_VAR_${name}` });
      } catch {
        diags.push(new TfDiag("Invalid value for input variable", `The environment variable TF_VAR_${name} does not contain a valid value for variable "${name}".`));
      }
    }
  }
  const files = [...(src.read("terraform.tfvars") !== null ? ["terraform.tfvars"] : []), ...src.list().filter((n) => /\.auto\.tfvars$/i.test(n)).sort()];
  const loadFile = (name: string, explicit: boolean) => {
    const content = src.read(name);
    if (content === null) {
      diags.push(new TfDiag("Failed to read variables file", `Given variables file ${name} does not exist.`));
      return;
    }
    try {
      for (const a of parseTfvars(name, content)) {
        if (!cfg.vars.has(a.name)) {
          warnings.push(diagAt("Value for undeclared variable", `The root module does not declare a variable named "${a.name}" but a value was found in file "${name}". If you meant to use this value, add a "variable" block to the configuration.\n\nTo silence these warnings, use TF_VAR_... environment variables to provide certain "global" settings to all configurations in your organization. To reduce the verbosity of these warnings, use the -compact-warnings option.`, name, a.line));
          continue;
        }
        const ev = new Evaluator({
          host,
          root: () => {
            throw new TfDiag("Variables not allowed", "Variables may not be used here.");
          },
        });
        try {
          raw.set(a.name, { value: strip(ev.value(a.expr)), from: `file ${name}` });
        } catch (error) {
          if (error instanceof TfDiag) {
            error.file = name;
            error.line = a.line;
            diags.push(error);
          } else throw error;
        }
      }
    } catch (error) {
      if (error instanceof HclError) diags.push(diagAt(error.summary, error.message, error.file, error.line));
      else throw error;
    }
    void explicit;
  };
  for (const f of files) loadFile(f, false);
  for (const f of src.varFiles) loadFile(f.replace(/^\.[\\/]/, "").replace(/^c:\\lab\\/i, ""), true);
  for (const { name, raw: text } of src.cli) {
    const decl = cfg.vars.get(name);
    if (!decl) {
      diags.push(new TfDiag("Value for undeclared variable", `A variable named "${name}" was assigned on the command line, but the root module does not declare a variable of that name. To use this value, add a "variable" block to the configuration.`));
      continue;
    }
    try {
      raw.set(name, { value: isPrimitiveType(decl.type) ? text : parseValueText(text, "<value for var." + name + ">"), from: "command line" });
    } catch (error) {
      diags.push(new TfDiag("Invalid value for input variable", `The value given for var.${name} on the command line isn't a valid expression: ${(error as Error).message}`));
    }
  }
  const values = new Map<string, unknown>();
  for (const [name, decl] of cfg.vars) {
    let v: unknown;
    const given = raw.get(name);
    if (given) v = given.value;
    else if (decl.defaultExpr) v = literal(decl.defaultExpr);
    else {
      diags.push(diagAt("No value for required variable", `The root module input variable "${name}" is not set, and has no default value. Use a -var or -var-file command line argument to provide a value for this variable.`, decl.file, decl.line, `variable "${name}"`));
      continue;
    }
    try {
      v = convertType(v, decl.type);
    } catch (error) {
      diags.push(diagAt("Invalid value for input variable", `The given value is not suitable for var.${name} declared at ${decl.file}:${decl.line}: ${(error as Error).message}.`, decl.file, decl.line, `variable "${name}"`));
      continue;
    }
    if (v === null && !decl.nullable) {
      diags.push(diagAt("Required variable not set", `Unsuitable value for var.${name} set from outside of the configuration: required variable may not be set to null.`, decl.file, decl.line));
      continue;
    }
    values.set(name, decl.sensitive ? sensitiveValue(v) : v);
  }
  if (diags.length) return { values, diags, warnings };
  for (const [name, decl] of cfg.vars) {
    for (const rule of decl.validations) {
      const ev = new Evaluator({
        host,
        root: (n) => {
          if (n === "var") return new Lazy("var", (k) => values.get(k) ?? null);
          throw new TfDiag("Invalid reference in variable validation", `The condition for variable "${name}" can only refer to input variables.`);
        },
      });
      try {
        const ok = strip(ev.value(rule.condition));
        if (ok === false) {
          const message = String(strip(ev.value(rule.message)));
          diags.push(diagAt("Invalid value for variable", `${message}\n\nThis was checked by the validation rule at ${decl.file}:${rule.line}.`, decl.file, rule.line, `variable "${name}"`));
        } else if (ok !== true) diags.push(diagAt("Invalid variable validation result", "Invalid validation condition result value: a bool is required.", decl.file, rule.line, `variable "${name}"`));
      } catch (error) {
        if (error instanceof TfDiag) {
          error.file ??= decl.file;
          error.line ??= rule.line;
          diags.push(error);
        } else throw error;
      }
    }
  }
  return { values, diags, warnings };
}

// ------------------------------------------------------- terraform validate
/** Static checks: arguments and blocks against the schemas, references and function names. */
export function validateStatic(cfg: Config): TfDiag[] {
  const diags: TfDiag[] = [];
  const checkRefs = (e: HExpr, file: string, line: number, within: string, ctx: { count: boolean; each: boolean; iterators?: Set<string> }) => {
    for (const r of references(e)) {
      if (ctx.iterators?.has(r.root)) continue;
      const head = r.parts[0];
      switch (r.root) {
        case "var":
          if (head && !cfg.vars.has(head)) diags.push(diagAt("Reference to undeclared input variable", `An input variable with the name "${head}" has not been declared. This variable can be declared with a variable "${head}" {} block.${didYouMean(head, [...cfg.vars.keys()])}`, file, r.line || line, within));
          break;
        case "local":
          if (head && !cfg.locals.has(head)) diags.push(diagAt("Reference to undeclared local value", `A local value with the name "${head}" has not been declared.${didYouMean(head, [...cfg.locals.keys()])}`, file, r.line || line, within));
          break;
        case "data":
          if (head && r.parts[1] && !cfg.resources.has(`data.${head}.${r.parts[1]}`)) diags.push(diagAt("Reference to undeclared resource", `A data resource "${head}" "${r.parts[1]}" has not been declared in the root module.`, file, r.line || line, within));
          break;
        case "count":
          if (!ctx.count) diags.push(diagAt('Reference to "count" in non-counted context', 'The "count" object can only be used in "module", "resource", and "data" blocks, and only when the "count" argument is set.', file, r.line || line, within));
          break;
        case "each":
          if (!ctx.each) diags.push(diagAt('Reference to "each" in context without for_each', 'The "each" object can be used only in "module" or "resource" blocks, and only when the "for_each" argument is set.', file, r.line || line, within));
          break;
        case "path":
        case "terraform":
          break;
        case "self":
          diags.push(diagAt('Invalid "self" reference', 'The "self" object is not available in this context. This object can be used only in resource provisioner, connection, and postcondition blocks.', file, r.line || line, within));
          break;
        default:
          if (!head) diags.push(diagAt("Invalid reference", "A reference to a resource type must be followed by at least one attribute access, specifying the resource name. (If you meant a literal string, put it in quotes.)", file, r.line || line, within));
          else if (!cfg.resources.has(`${r.root}.${head}`)) diags.push(diagAt("Reference to undeclared resource", `A managed resource "${r.root}" "${head}" has not been declared in the root module.`, file, r.line || line, within));
      }
    }
    const walkCalls = (x: HExpr) => {
      if (x.k === "call" && !FUNCTIONS[x.name] && !["try", "can", "templatefile"].includes(x.name)) {
        diags.push(NOT_SIMULATED.includes(x.name) ? diagAt("Function not simulated", `The function "${x.name}" exists in Terraform but isn't simulated in the lab.`, file, x.line || line, within) : diagAt("Call to unknown function", `There is no function named "${x.name}".${didYouMean(x.name, Object.keys(FUNCTIONS))}`, file, x.line || line, within));
      }
      for (const child of childExprs(x)) walkCalls(child);
    };
    walkCalls(e);
  };
  const checkBody = (b: HBlock, schema: { args: Record<string, ArgDef>; blocks?: Record<string, BlockDef> }, top: boolean, within: string, ctx: { count: boolean; each: boolean; iterators?: Set<string> }) => {
    for (const a of b.attrs) {
      if (top && (RESOURCE_META.has(a.name) || a.name === "depends_on")) {
        if (a.name !== "depends_on") checkRefs(a.expr, b.file, a.line, within, { count: false, each: false });
        continue;
      }
      if (!schema.args[a.name]) {
        diags.push(diagAt("Unsupported argument", schema.blocks?.[a.name] ? `An argument named "${a.name}" is not expected here. Did you mean to define a block of type "${a.name}"?` : `An argument named "${a.name}" is not expected here.${didYouMean(a.name, Object.keys(schema.args))}`, b.file, a.line, within));
        continue;
      }
      checkRefs(a.expr, b.file, a.line, within, ctx);
    }
    const seen = new Map<string, number>();
    for (const inner of b.blocks) {
      if (top && ["lifecycle", "provisioner", "connection"].includes(inner.type)) continue;
      if (inner.type === "dynamic") {
        const label = inner.labels[0] ?? "";
        const bdef = schema.blocks?.[label];
        if (!bdef) {
          diags.push(diagAt("Unsupported block type", `Blocks of type "${label}" are not expected here.`, inner.file, inner.line, within));
          continue;
        }
        seen.set(label, Infinity);
        const fe = inner.attrs.find((a) => a.name === "for_each");
        if (!fe) diags.push(diagAt("Missing required argument", 'The argument "for_each" is required, but no definition was found.', inner.file, inner.line, `dynamic "${label}"`));
        else checkRefs(fe.expr, inner.file, fe.line, within, ctx);
        const iterAttr = inner.attrs.find((a) => a.name === "iterator");
        const iter = iterAttr && iterAttr.expr.k === "var" ? iterAttr.expr.name : label;
        const content = inner.blocks.find((x) => x.type === "content");
        if (!content) diags.push(diagAt("Missing required block", 'A "content" block is required in a dynamic block.', inner.file, inner.line, `dynamic "${label}"`));
        else checkBody(content, bdef, false, within, { ...ctx, iterators: new Set([...(ctx.iterators ?? []), iter]) });
        continue;
      }
      const bdef = schema.blocks?.[inner.type];
      if (!bdef) {
        diags.push(diagAt("Unsupported block type", schema.args[inner.type] ? `Blocks of type "${inner.type}" are not expected here. Did you mean to define argument "${inner.type}"? If so, use the equals sign to assign it a value.` : `Blocks of type "${inner.type}" are not expected here.${didYouMean(inner.type, Object.keys(schema.blocks ?? {}))}`, inner.file, inner.line, within));
        continue;
      }
      seen.set(inner.type, (seen.get(inner.type) ?? 0) + 1);
      checkBody(inner, bdef, false, within, ctx);
    }
    for (const [name, def] of Object.entries(schema.args)) {
      if (def.required && !b.attrs.some((a) => a.name === name)) diags.push(diagAt("Missing required argument", `The argument "${name}" is required, but no definition was found.`, b.file, b.line, within));
    }
    for (const [name, def] of Object.entries(schema.blocks ?? {})) {
      const n = seen.get(name) ?? 0;
      if (def.min && n < def.min) diags.push(diagAt(`Insufficient ${name} blocks`, `At least ${def.min} "${name}" blocks are required.`, b.file, b.line, within));
      if (def.max !== undefined && n !== Infinity && n > def.max) diags.push(diagAt(`Too many ${name} blocks`, `No more than ${def.max} "${name}" blocks are allowed`, b.file, b.line, within));
    }
  };
  for (const rb of cfg.resources.values()) {
    checkBody(rb.block, rb.def, true, rb.within, { count: Boolean(rb.count), each: Boolean(rb.forEach) });
    for (const d of rb.dependsOn) if (!cfg.resources.has(d)) diags.push(diagAt("Reference to undeclared resource", `A managed resource "${d.split(".")[0]}" "${d.split(".")[1] ?? ""}" has not been declared in the root module.`, rb.block.file, rb.block.line, rb.within));
  }
  for (const [, l] of cfg.locals) checkRefs(l.attr.expr, l.file, l.attr.line, "locals", { count: false, each: false });
  for (const o of cfg.outputs.values()) checkRefs(o.value.expr, o.block.file, o.value.line, `output "${o.name}"`, { count: false, each: false });
  const azurerm = cfg.providers.get("azurerm");
  const usesAzurerm = [...cfg.resources.values()].some((r) => providerOf(r.type) === "azurerm");
  if (usesAzurerm && (!azurerm || !azurerm.blocks.some((b) => b.type === "features"))) {
    diags.push(azurerm ? diagAt("Insufficient features blocks", 'At least 1 "features" blocks are required.', azurerm.file, azurerm.line, 'provider "azurerm"') : new TfDiag("Insufficient features blocks", 'At least 1 "features" blocks are required.\n\nThe azurerm provider needs a provider "azurerm" block with an empty features {} block in it.'));
  }
  return diags;
}

function childExprs(x: HExpr): HExpr[] {
  switch (x.k) {
    case "tpl":
      return x.parts.filter((p): p is HExpr => typeof p !== "string");
    case "list":
      return x.items;
    case "map":
      return x.entries.flatMap((e) => [e.key, e.value]);
    case "un":
      return [x.e];
    case "bin":
      return [x.l, x.r];
    case "cond":
      return [x.c, x.t, x.f];
    case "call":
      return x.args;
    case "attr":
    case "splat":
      return [x.e];
    case "index":
      return [x.e, x.i];
    case "for":
      return [x.source, x.body, ...(x.keyExpr ? [x.keyExpr] : []), ...(x.cond ? [x.cond] : [])];
    default:
      return [];
  }
}

export const describeType = typeName;
