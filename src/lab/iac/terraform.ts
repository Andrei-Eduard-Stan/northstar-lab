// Terraform in the lab: the CLI workflow (init, validate, fmt, plan, apply,
// destroy, import, state, output, show, taint) over the .tf files in C:\Lab,
// with state in C:\Lab\terraform.tfstate. Changes go through the same audited
// Azure operations as the portal, Az PowerShell and Bicep, so RBAC, locks,
// policy and quotas apply; Terraform signs in as the lab persona.

import { getResource } from "../azure";
import type { LabEngine } from "../engine";
import { cloudActor } from "../entra";
import type { OpContext } from "../lab-error";
import type { AzVm } from "../types";
import type { HBlock } from "./hcl";
import { applySteps, destroyIds, diffSpec, type IacChange } from "./model";
import { DATA_TYPES, providerOf, RESOURCE_TYPES, type ArgDef, type Attrs, type BlockDef, type DataType, type ResourceType, type TfCtx } from "./tf-azurerm";
import { diagAt, loadConfig, LOCK_FILE, readLock, REGISTRY, requiredProviders, resolveVariables, satisfies, TERRAFORM_VERSION, validateStatic, writeLock, type Config, type ResBlock } from "./tf-config";
import { asSet, asString, deepEqual, didYouMean, Evaluator, flagsOf, isObject, isSet, Lazy, Mark, sensitiveValue, strip, TfDiag, top, typeName, unknownValue, wrap, type FnHost } from "./tf-eval";
import { attrLines, blockChangeLines, changeLines, diagBox, formatHcl, hclValue, hiddenLine, objectLines, resourceHeader, RULE, scalar } from "./tf-render";

export interface TfFiles {
  list(): { name: string; content: string }[];
  read(name: string): string | null;
  write(name: string, content: string): { ok: true } | { ok: false; error: string };
  remove(name: string): boolean;
}

export interface TfHost {
  engine: LabEngine;
  files: TfFiles;
  /** Environment variables (TF_VAR_name, ARM_SUBSCRIPTION_ID). */
  env(name: string): string | null;
  /** The console is in C:\Lab, where the configuration lives. */
  inLab: boolean;
  random?: () => number;
}

export interface TfResult {
  stdout: string[];
  stderr: string[];
  exitCode: number;
}

interface StateInstance {
  index_key?: number | string;
  schema_version: number;
  status?: "tainted";
  attributes: Attrs;
  sensitive_attributes: unknown[];
  dependencies?: string[];
}

interface StateResource {
  mode: "managed" | "data";
  type: string;
  name: string;
  provider: string;
  each?: "list" | "map";
  instances: StateInstance[];
}

export interface TfState {
  version: 4;
  terraform_version: string;
  serial: number;
  lineage: string;
  outputs: Record<string, { value: unknown; type: unknown; sensitive?: boolean }>;
  resources: StateResource[];
  check_results: null;
}

export const STATE_FILE = "terraform.tfstate";
const BACKUP_FILE = "terraform.tfstate.backup";
const providerAddr = (p: string) => `provider["registry.terraform.io/hashicorp/${p}"]`;
const instAddr = (key: string, index: number | string | null | undefined) => (index === null || index === undefined ? key : typeof index === "number" ? `${key}[${index}]` : `${key}[${JSON.stringify(index)}]`);
const keyOf = (address: string) => address.replace(/\[[^\]]*\]$/, "");
const SECONDS: Record<string, number> = {
  azurerm_resource_group: 1,
  azurerm_virtual_network: 5,
  azurerm_subnet: 5,
  azurerm_network_security_group: 3,
  azurerm_network_security_rule: 2,
  azurerm_subnet_network_security_group_association: 4,
  azurerm_network_interface_security_group_association: 2,
  azurerm_public_ip: 3,
  azurerm_network_interface: 2,
  azurerm_linux_virtual_machine: 48,
  azurerm_windows_virtual_machine: 57,
  azurerm_storage_account: 24,
};

function emptyState(): TfState {
  return { version: 4, terraform_version: TERRAFORM_VERSION, serial: 0, lineage: "", outputs: {}, resources: [], check_results: null };
}

/** Same value for diffing configuration against state: null, "", [] and {} are all "unset". */
function sameValue(a: unknown, b: unknown): boolean {
  const n = (v: unknown): unknown => {
    const x = strip(v);
    if (x === undefined || x === null || x === "" || (Array.isArray(x) && !x.length) || (isObject(x) && !Object.keys(x).length)) return null;
    if (typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x))) return Number(x);
    if (Array.isArray(x)) return x.map((i) => (typeof i === "object" ? i : String(i))).sort();
    return x;
  };
  return deepEqual(n(a), n(b));
}

/** Terraform attribute behind a model change ("hardwareProfile.vmSize" -> "size"). */
function tfAttr(type: string, c: IacChange, before: Attrs | null, after: Attrs): string {
  switch (c.property) {
    case "addressSpace":
      return "address_space";
    case "subnets":
      return "subnet";
    case "addressPrefix":
      return "address_prefixes";
    case "networkSecurityGroup":
      return "network_security_group_id";
    case "securityRules":
    case "security_rule":
      return type === "azurerm_network_security_rule" ? "priority" : "security_rule";
    case "publicIPAddress":
      return "ip_configuration";
    case "subnet":
      return "ip_configuration";
    case "hardwareProfile.vmSize":
      return "size";
    case "storageProfile.imageReference":
      return "source_image_reference";
    case "osProfile.adminUsername":
      return "admin_username";
    case "networkProfile":
      return "network_interface_ids";
    case "allowBlobPublicAccess":
      return "allow_nested_items_to_be_public";
    case "minimumTlsVersion":
      return "min_tls_version";
    case "networkAcls.defaultAction":
    case "networkAcls.ipRules":
    case "networkAcls.virtualNetworkRules":
      return "network_rules";
    case "sku":
      if (type === "azurerm_storage_account") return String(before?.account_tier ?? "") !== String(after.account_tier ?? "") ? "account_tier" : "account_replication_type";
      return "sku";
    default:
      return c.property;
  }
}

function isForceNew(def: ResourceType, attr: string): boolean {
  if (def.args[attr]?.forceNew) return true;
  const block = def.blocks?.[attr];
  return Boolean(block && Object.values(block.args).some((a) => a.forceNew) && Object.values(block.args).every((a) => a.forceNew || !a.required));
}

const ignored = (rule: string[] | "all", attr: string) => rule === "all" || rule.includes(attr);

function httpStatus(detail: string): string {
  if (/^(AuthorizationFailed|RequestDisallowedByPolicy|LinkedAuthorizationFailed)/.test(detail)) return "403 (403 Forbidden)";
  if (/NotFound/.test(detail)) return "404 (404 Not Found)";
  if (/^(ScopeLocked|Conflict|AlreadyExists|ResourceExists|OperationNotAllowed|QuotaExceeded|InUse|.*InUse)/.test(detail)) return "409 (409 Conflict)";
  return "400 (400 Bad Request)";
}

function jsonType(v: unknown): unknown {
  if (typeof v === "string") return "string";
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "bool";
  if (Array.isArray(v)) return ["tuple", v.map(jsonType)];
  if (isObject(v)) return ["object", Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonType(x)]))];
  return "dynamic";
}

// --------------------------------------------------------------------- state
interface StateEntry {
  res: StateResource;
  inst: StateInstance;
  address: string;
}

class StateIndex {
  readonly entries = new Map<string, StateEntry>();
  constructor(readonly state: TfState) {
    for (const res of state.resources) {
      const key = res.mode === "data" ? `data.${res.type}.${res.name}` : `${res.type}.${res.name}`;
      for (const inst of res.instances) {
        const address = instAddr(key, inst.index_key);
        this.entries.set(address, { res, inst, address });
      }
    }
  }
  get(address: string) {
    return this.entries.get(address);
  }
  addressesOf(key: string): string[] {
    return [...this.entries.keys()].filter((a) => keyOf(a) === key);
  }
}

// ----------------------------------------------------------------- planning
type Action = "create" | "update" | "replace" | "delete" | "noop" | "read";

interface InstCtx {
  count?: number;
  each?: { key: unknown; value: unknown };
}

interface PI {
  address: string;
  key: string;
  type: string;
  name: string;
  mode: "managed" | "data";
  index: number | string | null;
  rb: ResBlock | null;
  inst: InstCtx;
  action: Action;
  importing: string | null;
  cfg: Attrs | null;
  before: Attrs | null;
  after: Attrs | null;
  predicted: Attrs | null;
  id: string;
  priorId: string | null;
  deps: string[];
  reasons: string[];
  reason: "tainted" | "requested" | string | null;
  problem: string | null;
  existsOutside: string | null;
  changes: IacChange[];
  hadUnknown: boolean;
}

class Planner {
  readonly instances = new Map<string, PI>();
  readonly progress: string[] = [];
  readonly applied = new Map<string, Attrs>();
  applyMode = false;
  private resPlans = new Map<string, { mode: "single" | "count" | "each"; addrs: string[] }>();
  private busy: string[] = [];
  private depStack: Set<string>[] = [];
  private localCache = new Map<string, unknown>();
  private localDeps = new Map<string, Set<string>>();
  private localBusy: string[] = [];

  constructor(
    readonly cfg: Config,
    readonly state: StateIndex,
    readonly vars: Map<string, unknown>,
    readonly ctx: TfCtx,
    readonly host: FnHost,
    readonly opts: { replace: Set<string>; refreshed: Map<string, Attrs | null>; importIds: Map<string, string>; destroy: boolean },
  ) {}

  planAll(): void {
    if (this.opts.destroy) return;
    for (const rb of this.cfg.resources.values()) this.planResource(rb);
  }

  /** State instances that the configuration no longer has (or everything, for destroy). */
  orphans(): PI[] {
    const out: PI[] = [];
    for (const e of this.state.entries.values()) {
      if (e.res.mode !== "managed" || (!this.opts.destroy && this.instances.has(e.address))) continue;
      const before = this.opts.refreshed.has(e.address) ? this.opts.refreshed.get(e.address) : e.inst.attributes;
      if (before === null || before === undefined) continue;
      const key = `${e.res.type}.${e.res.name}`;
      const rb = this.cfg.resources.get(key) ?? null;
      const index = e.inst.index_key ?? null;
      let reason: string | null = null;
      if (!this.opts.destroy) {
        if (!rb) reason = `because ${key} is not in configuration`;
        else if (typeof index === "number" && rb.count) reason = `because index [${index}] is out of range for count`;
        else if (index !== null && rb.forEach) reason = `because key [${JSON.stringify(index)}] is not in for_each map`;
        else if (index !== null) reason = `because ${key} does not use ${typeof index === "number" ? "count" : "for_each"}`;
        else reason = `because ${key} uses ${rb.count ? "count" : "for_each"}`;
      }
      if (rb?.preventDestroy) throw diagAt("Instance cannot be destroyed", `Resource ${e.address} has lifecycle.prevent_destroy set, but the plan calls for this resource to be destroyed. To avoid this error and continue with the plan, either disable lifecycle.prevent_destroy or reduce the scope of the plan using the -target option.`, rb.block.file, rb.block.line, rb.within);
      out.push({
        address: e.address,
        key,
        type: e.res.type,
        name: e.res.name,
        mode: "managed",
        index,
        rb,
        inst: {},
        action: "delete",
        importing: null,
        cfg: null,
        before,
        after: null,
        predicted: null,
        id: String(before.id ?? ""),
        priorId: String(before.id ?? ""),
        deps: (e.inst.dependencies ?? []).flatMap((d) => this.state.addressesOf(d)),
        reasons: [],
        reason,
        problem: null,
        existsOutside: null,
        changes: [],
        hadUnknown: false,
      });
    }
    return out;
  }

  outputs(): Map<string, unknown> {
    if (this.applyMode) {
      this.localCache.clear();
      this.localDeps.clear();
    }
    const out = new Map<string, unknown>();
    for (const o of this.cfg.outputs.values()) {
      const v = this.evalAt(this.evaluator(null), o.value.expr, o.block.file, o.value.line, `output "${o.name}"`);
      if (flagsOf(v).sensitive && !o.sensitive) {
        throw diagAt(
          "Output refers to sensitive values",
          "To reduce the risk of accidentally exporting sensitive data that was intended to be only internal, Terraform requires that any root module output containing sensitive data be explicitly marked as sensitive, to confirm your intent.\n\nIf you do intend to export this data, annotate the output value as sensitive by adding the following argument:\n    sensitive = true",
          o.block.file,
          o.block.line,
          `output "${o.name}"`,
        );
      }
      out.set(o.name, o.sensitive ? sensitiveValue(v) : v);
    }
    return out;
  }

  /** Evaluate an instance's configuration again with the values known after earlier applies. */
  reevaluate(pi: PI): void {
    if (!pi.rb) return;
    const rb = pi.rb;
    this.localCache.clear();
    this.localDeps.clear();
    pi.cfg = this.withDeps(new Set(), () => this.evalBody(this.evaluator(pi.inst), rb.block, rb.def, "", true, rb.within, pi.address));
  }

  readDeferred(pi: PI): Attrs {
    this.reevaluate(pi);
    const rb = pi.rb as ResBlock;
    try {
      return (rb.def as DataType).read(strip(pi.cfg) as Attrs, this.ctx);
    } catch (error) {
      throw diagAt((error as Error).message, "", rb.block.file, rb.block.line, rb.within, pi.address);
    }
  }

  markSensitive(pi: PI | undefined, attrs: Attrs): Attrs {
    if (!pi?.rb) return attrs;
    const def = pi.rb.def as ResourceType;
    const names = [...(def.sensitiveAttrs ?? []), ...Object.entries(def.args).filter(([, a]) => a.sensitive).map(([k]) => k)];
    const out = { ...attrs };
    for (const n of names) if (out[n] !== null && out[n] !== undefined) out[n] = sensitiveValue(out[n]);
    return out;
  }

  private valueOf(address: string): unknown {
    const pi = this.instances.get(address);
    const applied = this.applyMode ? this.applied.get(address) : undefined;
    if (applied) return this.markSensitive(pi, applied);
    return pi?.after ?? null;
  }

  // ------------------------------------------------------------ evaluation
  private evaluator(inst: InstCtx | null): Evaluator {
    return new Evaluator({ host: this.host, root: (name, line) => this.root(name, line, inst) });
  }

  private withDeps<T>(deps: Set<string>, fn: () => T): T {
    this.depStack.push(deps);
    try {
      return fn();
    } finally {
      this.depStack.pop();
    }
  }

  private addDep(key: string) {
    this.depStack[this.depStack.length - 1]?.add(key);
  }

  private evalAt(ev: Evaluator, expr: Parameters<Evaluator["value"]>[0], file: string, line: number, within: string, subject?: string): unknown {
    try {
      return ev.value(expr);
    } catch (error) {
      if (error instanceof TfDiag && !error.file) {
        error.file = file;
        error.line = ev.line || line;
        error.within = within;
        if (subject && /^(Error in function call|Invalid function argument)/.test(error.summary)) error.subject = subject;
      }
      throw error;
    }
  }

  private root(name: string, _line: number, inst: InstCtx | null): unknown {
    switch (name) {
      case "var":
        return new Lazy("var", (k) => {
          if (!this.cfg.vars.has(k)) throw new TfDiag("Reference to undeclared input variable", `An input variable with the name "${k}" has not been declared. This variable can be declared with a variable "${k}" {} block.${didYouMean(k, [...this.cfg.vars.keys()])}`);
          return this.vars.get(k) ?? null;
        });
      case "local":
        return new Lazy("local", (k) => this.local(k));
      case "data":
        return new Lazy("data", (type) => new Lazy(`data.${type}`, (n) => this.resourceValue(`data.${type}.${n}`, type, n, "data")));
      case "path":
        return { module: ".", root: ".", cwd: "C:/Lab" };
      case "terraform":
        return { workspace: "default" };
      case "count":
        if (inst?.count === undefined) throw new TfDiag('Reference to "count" in non-counted context', 'The "count" object can only be used in "module", "resource", and "data" blocks, and only when the "count" argument is set.');
        return { index: inst.count };
      case "each":
        if (!inst?.each) throw new TfDiag('Reference to "each" in context without for_each', 'The "each" object can be used only in "module" or "resource" blocks, and only when the "for_each" argument is set.');
        return { key: inst.each.key, value: inst.each.value };
      case "self":
        throw new TfDiag('Invalid "self" reference', 'The "self" object is not available in this context. This object can be used only in resource provisioner, connection, and postcondition blocks.');
      case "module":
        throw new TfDiag("Module calls aren't simulated", "The lab's Terraform works with a single root module.");
      default:
        return new Lazy(name, (n) => this.resourceValue(`${name}.${n}`, name, n, "managed"));
    }
  }

  private local(name: string): unknown {
    const decl = this.cfg.locals.get(name);
    if (!decl) throw new TfDiag("Reference to undeclared local value", `A local value with the name "${name}" has not been declared.${didYouMean(name, [...this.cfg.locals.keys()])}`);
    if (this.localCache.has(name)) {
      for (const d of this.localDeps.get(name) ?? []) this.addDep(d);
      return this.localCache.get(name);
    }
    if (this.localBusy.includes(name)) throw new TfDiag("Cycle", `Cycle: ${[...this.localBusy.slice(this.localBusy.indexOf(name)), name].map((n) => `local.${n}`).join(", ")}`);
    this.localBusy.push(name);
    const deps = new Set<string>();
    try {
      const v = this.withDeps(deps, () => this.evalAt(this.evaluator(null), decl.attr.expr, decl.file, decl.attr.line, "locals"));
      this.localCache.set(name, v);
      this.localDeps.set(name, deps);
      for (const d of deps) this.addDep(d);
      return v;
    } finally {
      this.localBusy.pop();
    }
  }

  private resourceValue(key: string, type: string, name: string, mode: "managed" | "data"): unknown {
    const rb = this.cfg.resources.get(key);
    if (!rb) {
      const names = [...this.cfg.resources.values()].filter((r) => r.type === type && r.mode === mode).map((r) => r.name);
      throw new TfDiag("Reference to undeclared resource", `A ${mode === "data" ? "data" : "managed"} resource "${type}" "${name}" has not been declared in the root module.${didYouMean(name, names)}`);
    }
    this.addDep(key);
    const p = this.planResource(rb);
    const values = p.addrs.map((a) => this.valueOf(a));
    if (p.mode === "single") return values[0] ?? null;
    if (p.mode === "count") {
      const list = [...values];
      Object.defineProperty(list, "tfResource", { value: { key, mode: "count" }, enumerable: false });
      return list;
    }
    const map: Attrs = {};
    p.addrs.forEach((a, i) => {
      map[String(this.instances.get(a)?.index)] = values[i];
    });
    Object.defineProperty(map, "tfResource", { value: { key, mode: "for_each" }, enumerable: false });
    return map;
  }

  private planResource(rb: ResBlock): { mode: "single" | "count" | "each"; addrs: string[] } {
    const done = this.resPlans.get(rb.key);
    if (done) return done;
    if (this.busy.includes(rb.key)) {
      if (this.busy[this.busy.length - 1] === rb.key) throw new TfDiag("Self-referential block", `Configuration for ${rb.key} may not refer to itself.`);
      throw new TfDiag("Cycle", `Cycle: ${this.busy.slice(this.busy.indexOf(rb.key)).join(", ")}`);
    }
    this.busy.push(rb.key);
    try {
      const metaDeps = new Set<string>(rb.dependsOn);
      for (const d of rb.dependsOn) {
        const dep = this.cfg.resources.get(d);
        if (dep) this.planResource(dep);
      }
      let mode: "single" | "count" | "each" = "single";
      const keys: (number | string)[] = [];
      const eachValues = new Map<string, unknown>();
      const ev = this.evaluator(null);
      const fail = (summary: string, detail: string, line: number) => diagAt(summary, detail, rb.block.file, line, rb.within);
      if (rb.count) {
        mode = "count";
        const attr = rb.count;
        const v = this.withDeps(metaDeps, () => this.evalAt(ev, attr.expr, rb.block.file, attr.line, rb.within));
        if (flagsOf(v).unknown) throw fail("Invalid count argument", 'The "count" value depends on resource attributes that cannot be determined until apply, so Terraform cannot predict how many instances will be created. To work around this, use the -target argument to first apply only the resources that the count depends on.', attr.line);
        if (flagsOf(v).sensitive) throw fail("Invalid count argument", "Sensitive values, or values derived from sensitive values, cannot be used as count arguments.", attr.line);
        const raw = strip(v);
        const n = typeof raw === "number" ? raw : Number(raw);
        if (!Number.isInteger(n) || n < 0) throw fail("Invalid count argument", 'The given "count" argument value is unsuitable: must be a whole number greater than or equal to 0.', attr.line);
        for (let i = 0; i < n; i++) keys.push(i);
      } else if (rb.forEach) {
        mode = "each";
        const attr = rb.forEach;
        const v = this.withDeps(metaDeps, () => this.evalAt(ev, attr.expr, rb.block.file, attr.line, rb.within));
        if (flagsOf(v).unknown) throw fail("Invalid for_each argument", 'The "for_each" map includes keys or set values derived from resource attributes that cannot be determined until apply, and so Terraform cannot determine the full set of keys that will identify the instances of this resource.\n\nWhen working with unknown values in for_each, it\'s better to define the map keys statically in your configuration and place apply-time results only in the map values.', attr.line);
        if (top(v).flags.sensitive) throw fail("Invalid for_each argument", "Sensitive values, or values derived from sensitive values, cannot be used as for_each arguments. If used, the sensitive value could be exposed as a resource instance key.", attr.line);
        const x = top(v).value;
        if (isObject(x)) {
          for (const k of Object.keys(x).sort()) {
            keys.push(k);
            eachValues.set(k, x[k]);
          }
        } else if (Array.isArray(x) && isSet(x)) {
          for (const item of x) {
            const s = strip(item);
            if (typeof s !== "string") throw fail("Invalid for_each set argument", `The given "for_each" argument value is unsuitable: "for_each" supports sets of strings, but you have provided a set containing type ${typeName(s)}.`, attr.line);
            keys.push(s);
            eachValues.set(s, item);
          }
        } else throw fail("Invalid for_each argument", `The given "for_each" argument value is unsuitable: the "for_each" argument must be a map, or set of strings, and you have provided a value of type ${typeName(x)}.${Array.isArray(x) ? " (Convert a list with toset(...).)" : ""}`, attr.line);
      }
      const addrs = mode === "single" ? [this.planInstance(rb, null, undefined, metaDeps)] : keys.map((k) => this.planInstance(rb, k, mode === "each" ? eachValues.get(String(k)) : undefined, metaDeps));
      const result = { mode, addrs };
      this.resPlans.set(rb.key, result);
      return result;
    } finally {
      this.busy.pop();
    }
  }

  private planInstance(rb: ResBlock, index: number | string | null, eachValue: unknown, metaDeps: Set<string>): string {
    const address = instAddr(rb.key, index);
    const inst: InstCtx = { ...(typeof index === "number" && rb.count ? { count: index } : {}), ...(rb.forEach ? { each: { key: index, value: eachValue } } : {}) };
    const deps = new Set(metaDeps);
    const cfgVal = this.withDeps(deps, () => this.evalBody(this.evaluator(inst), rb.block, rb.def, "", true, rb.within, address));
    const pi: PI = {
      address,
      key: rb.key,
      type: rb.type,
      name: rb.name,
      mode: rb.mode,
      index,
      rb,
      inst,
      action: "noop",
      importing: null,
      cfg: cfgVal,
      before: null,
      after: null,
      predicted: null,
      id: "",
      priorId: null,
      deps: [...deps].flatMap((k) => this.resPlans.get(k)?.addrs ?? []),
      reasons: [],
      reason: null,
      problem: null,
      existsOutside: null,
      changes: [],
      hadUnknown: flagsOf(cfgVal).unknown,
    };
    if (rb.mode === "data") this.planData(pi);
    else if ((rb.def as ResourceType).provider === "random") this.planRandom(pi);
    else this.planAzure(pi);
    this.instances.set(address, pi);
    return address;
  }

  private afterAttrs(def: ResourceType, cfg: Attrs, prior: Attrs | null, predicted: Attrs, createLike: boolean): Attrs {
    const out: Attrs = { ...cfg };
    const fill = (name: string) => {
      out[name] = createLike || !prior ? unknownValue(predicted[name] ?? null) : (prior[name] ?? null);
    };
    for (const name of def.computed) fill(name);
    for (const name of def.optionalComputed ?? []) {
      const v = strip(cfg[name]);
      if (v === undefined || (Array.isArray(v) && !v.length)) fill(name);
    }
    return this.markSensitive({ rb: { def } } as unknown as PI, out);
  }

  private planAzure(pi: PI): void {
    const rb = pi.rb as ResBlock;
    const def = rb.def as ResourceType;
    const plain = strip(pi.cfg) as Attrs;
    const msg = def.check?.(plain);
    if (msg) throw diagAt(msg, "", rb.block.file, rb.block.line, rb.within, pi.address);
    pi.id = def.id(plain, this.ctx);
    const spec = (def.spec as NonNullable<ResourceType["spec"]>)(plain, this.ctx, pi.address, pi.deps);
    const entry = this.state.get(pi.address);
    let prior: Attrs | null = entry ? (this.opts.refreshed.get(pi.address) ?? null) : null;
    pi.priorId = entry && prior ? String(entry.inst.attributes.id ?? "") : null;
    const importId = entry ? undefined : this.opts.importIds.get(pi.address);
    if (importId !== undefined) {
      const attrs = def.read?.(this.ctx, importId, plain, null) ?? null;
      if (!attrs) throw diagAt("Cannot import non-existent remote object", `While attempting to import an existing object to "${pi.address}", the provider detected that no object exists with the given id. Only pre-existing objects can be imported; check that the id is correct and that it is associated with the provider's configured region or endpoint, or use "terraform apply" to create a new remote object for this resource.`, rb.block.file, rb.block.line, rb.within);
      prior = attrs;
      pi.importing = String(attrs.id);
      pi.priorId = String(attrs.id);
    }
    pi.before = prior;
    const applyProblem = def.applyProblem?.(plain) ?? null;
    if (prior) {
      if (entry?.inst.status === "tainted") {
        pi.action = "replace";
        pi.reason = "tainted";
      } else if (this.opts.replace.has(pi.address)) {
        pi.action = "replace";
        pi.reason = "requested";
      } else if ((pi.priorId ?? "").toLowerCase() !== pi.id.toLowerCase()) {
        pi.action = "replace";
        pi.reasons = Object.entries(def.args)
          .filter(([k, a]) => a.forceNew && k in plain && !sameValue(plain[k], prior?.[k]))
          .map(([k]) => k);
        if (!pi.reasons.length) pi.reasons = ["name"];
      } else {
        const step = diffSpec(this.ctx.az, spec);
        if (step.action === "Create") pi.action = "create";
        else {
          pi.changes = step.changes.filter((c) => !ignored(rb.ignoreChanges, tfAttr(pi.type, c, prior, plain)));
          const forced = [...new Set(pi.changes.map((c) => tfAttr(pi.type, c, prior, plain)).filter((a) => isForceNew(def, a)))];
          if (forced.length) {
            pi.action = "replace";
            pi.reasons = forced;
          } else if (pi.changes.length) {
            pi.action = "update";
            pi.problem = applyProblem ?? step.problem ?? null;
          } else pi.action = "noop";
        }
      }
      if (pi.action === "replace") pi.problem = applyProblem;
    } else {
      pi.action = "create";
      pi.problem = applyProblem;
      const step = diffSpec(this.ctx.az, spec);
      if (step.action !== "Create") pi.existsOutside = def.id(plain, this.ctx);
    }
    if (pi.action === "replace" && rb.preventDestroy) throw diagAt("Instance cannot be destroyed", `Resource ${pi.address} has lifecycle.prevent_destroy set, but the plan calls for this resource to be destroyed. To avoid this error and continue with the plan, either disable lifecycle.prevent_destroy or reduce the scope of the plan using the -target option.`, rb.block.file, rb.block.line, rb.within);
    pi.predicted = def.predict(plain, this.ctx, pi.id, this.host.random);
    pi.after = this.afterAttrs(def, pi.cfg as Attrs, prior, pi.predicted, pi.action === "create" || pi.action === "replace");
  }

  private planRandom(pi: PI): void {
    const rb = pi.rb as ResBlock;
    const def = rb.def as ResourceType;
    const plain = strip(pi.cfg) as Attrs;
    const msg = def.check?.(plain);
    if (msg) throw diagAt(msg, "", rb.block.file, rb.block.line, rb.within, pi.address);
    const entry = this.state.get(pi.address);
    const prior = entry?.inst.attributes ?? null;
    pi.before = prior;
    pi.priorId = prior ? String(prior.id ?? "") : null;
    if (prior) {
      const changed = Object.keys(def.args).filter((k) => !sameValue(plain[k], prior[k]));
      if (entry?.inst.status === "tainted") {
        pi.action = "replace";
        pi.reason = "tainted";
      } else if (this.opts.replace.has(pi.address)) {
        pi.action = "replace";
        pi.reason = "requested";
      } else if (changed.length) {
        pi.action = "replace";
        pi.reasons = changed;
        pi.changes = changed.map((k) => ({ property: k, before: JSON.stringify(prior[k] ?? null), after: JSON.stringify(plain[k] ?? null) }));
      } else pi.action = "noop";
    } else pi.action = "create";
    pi.predicted = def.predict(plain, this.ctx, "", this.host.random);
    pi.id = String(pi.action === "noop" ? (prior?.id ?? "") : pi.predicted.id);
    pi.after = this.afterAttrs(def, pi.cfg as Attrs, prior, pi.predicted, pi.action !== "noop");
  }

  private planData(pi: PI): void {
    const rb = pi.rb as ResBlock;
    const def = rb.def as DataType;
    if (pi.hadUnknown) {
      pi.action = "read";
      const out: Attrs = { ...(pi.cfg as Attrs) };
      for (const c of def.computed) if (!(c in out)) out[c] = unknownValue(null);
      pi.after = out;
      return;
    }
    let attrs: Attrs;
    try {
      attrs = def.read(strip(pi.cfg) as Attrs, this.ctx);
    } catch (error) {
      throw diagAt((error as Error).message, "", rb.block.file, rb.block.line, rb.within, pi.address);
    }
    pi.action = "noop";
    pi.id = String(attrs.id ?? "");
    pi.before = attrs;
    pi.after = { ...(pi.cfg as Attrs), ...attrs };
    this.progress.push(`${pi.address}: Reading...`, `${pi.address}: Read complete after 0s [id=${pi.id}]`);
  }

  private coerce(v: unknown, def: ArgDef, path: string, file: string, line: number, within: string, subject: string): unknown {
    const t = top(v);
    const x = t.value;
    if (t.flags.unknown && !Array.isArray(x) && !isObject(x)) return v;
    const name = path.split(".").pop() ?? path;
    const bad = (what: string) => diagAt("Incorrect attribute value type", `Inappropriate value for attribute "${name}": ${what} required.`, file, line, within);
    const prim = (val: unknown): unknown => {
      const p = top(val);
      if (p.flags.unknown || typeof p.value === "string") return val;
      if (typeof p.value === "number" || typeof p.value === "boolean") return wrap(asString(p.value), p.flags);
      throw bad(`${def.type === "map" ? "map" : def.type} of string`);
    };
    switch (def.type) {
      case "string":
        if (typeof x === "number" || typeof x === "boolean") return wrap(asString(x), t.flags);
        if (typeof x !== "string") throw bad("string");
        if (def.oneOf && !def.oneOf.includes(x)) throw diagAt(`expected ${path} to be one of [${def.oneOf.map((o) => JSON.stringify(o)).join(" ")}], got ${x}`, "", file, line, within, subject);
        return v;
      case "number":
        if (typeof x === "number") return v;
        if (typeof x === "string" && x.trim() !== "" && Number.isFinite(Number(x))) return wrap(Number(x), t.flags);
        throw bad("number");
      case "bool":
        if (typeof x === "boolean") return v;
        if (x === "true" || x === "false") return wrap(x === "true", t.flags);
        throw bad("bool");
      case "list":
      case "set": {
        if (!Array.isArray(x)) throw bad(`${def.type} of string`);
        const items = x.map(prim);
        return wrap(def.type === "set" ? asSet(items) : items, t.flags);
      }
      case "map":
        if (!isObject(x)) throw bad("map of string");
        return wrap(Object.fromEntries(Object.entries(x).map(([k, val]) => [k, prim(val)])), t.flags);
    }
  }

  private evalBody(ev: Evaluator, b: HBlock, schema: { args: Record<string, ArgDef>; blocks?: Record<string, BlockDef> }, path: string, isTop: boolean, within: string, subject: string): Attrs {
    const out: Attrs = {};
    for (const a of b.attrs) {
      if (isTop && ["count", "for_each", "depends_on", "provider"].includes(a.name)) continue;
      const def = schema.args[a.name];
      if (!def) throw diagAt("Unsupported argument", schema.blocks?.[a.name] ? `An argument named "${a.name}" is not expected here. Did you mean to define a block of type "${a.name}"?` : `An argument named "${a.name}" is not expected here.${didYouMean(a.name, Object.keys(schema.args))}`, b.file, a.line, within);
      const v = this.evalAt(ev, a.expr, b.file, a.line, within, subject);
      if (strip(v) === null && !(v instanceof Mark && v.unknown)) continue;
      out[a.name] = this.coerce(v, def, `${path}${a.name}`, b.file, a.line, within, subject);
    }
    const counts = new Map<string, number>();
    for (const inner of b.blocks) {
      if (isTop && inner.type === "lifecycle") continue;
      if (inner.type === "dynamic") {
        const label = inner.labels[0] ?? "";
        const bdef = schema.blocks?.[label];
        if (!bdef) throw diagAt("Unsupported block type", `Blocks of type "${label}" are not expected here.`, inner.file, inner.line, within);
        const fe = inner.attrs.find((a) => a.name === "for_each");
        const content = inner.blocks.find((x) => x.type === "content");
        if (!fe) throw diagAt("Missing required argument", 'The argument "for_each" is required, but no definition was found.', inner.file, inner.line, within);
        if (!content) throw diagAt("Missing required block", 'A "content" block is required in a dynamic block.', inner.file, inner.line, within);
        const iterAttr = inner.attrs.find((a) => a.name === "iterator");
        const iter = iterAttr?.expr.k === "var" ? iterAttr.expr.name : label;
        const coll = this.evalAt(ev, fe.expr, inner.file, fe.line, within, subject);
        if (flagsOf(coll).unknown) throw diagAt("Invalid dynamic for_each value", "Cannot use a value that will be known only after apply as the for_each of a dynamic block.", inner.file, fe.line, within);
        const cv = top(coll).value;
        if (!Array.isArray(cv) && !isObject(cv)) throw diagAt("Invalid dynamic for_each value", `Cannot use a ${typeName(cv)} value in for_each. An iterable collection is required.`, inner.file, fe.line, within);
        const entries: [unknown, unknown][] = Array.isArray(cv) ? cv.map((v, i) => [isSet(cv) ? v : i, v]) : Object.keys(cv).sort().map((k) => [k, cv[k]]);
        const list = (out[label] as Attrs[] | undefined) ?? [];
        for (const [k, v] of entries) list.push(ev.withFrame({ [iter]: { key: k, value: v } }, () => this.evalBody(ev, content, bdef, `${path}${label}.${list.length}.`, false, within, subject)));
        out[label] = list;
        counts.set(label, (counts.get(label) ?? 0) + entries.length);
        continue;
      }
      const bdef = schema.blocks?.[inner.type];
      if (!bdef) throw diagAt("Unsupported block type", schema.args[inner.type] ? `Blocks of type "${inner.type}" are not expected here. Did you mean to define argument "${inner.type}"? If so, use the equals sign to assign it a value.` : `Blocks of type "${inner.type}" are not expected here.${didYouMean(inner.type, Object.keys(schema.blocks ?? {}))}`, inner.file, inner.line, within);
      const list = (out[inner.type] as Attrs[] | undefined) ?? [];
      list.push(this.evalBody(ev, inner, bdef, `${path}${inner.type}.${list.length}.`, false, within, subject));
      out[inner.type] = list;
      counts.set(inner.type, (counts.get(inner.type) ?? 0) + 1);
    }
    for (const [name, def] of Object.entries(schema.args)) {
      if (out[name] !== undefined) continue;
      if (def.required) throw diagAt("Missing required argument", `The argument "${name}" is required, but no definition was found.`, b.file, b.line, within);
      if (def.default !== undefined) out[name] = def.default;
    }
    for (const [name, def] of Object.entries(schema.blocks ?? {})) {
      const n = counts.get(name) ?? 0;
      if (def.min && n < def.min) throw diagAt(`Insufficient ${name} blocks`, `At least ${def.min} "${name}" blocks are required.`, b.file, b.line, within);
      if (def.max !== undefined && n > def.max) throw diagAt(`Too many ${name} blocks`, `No more than ${def.max} "${name}" blocks are allowed`, b.file, b.line, within);
      if (!(name in out)) out[name] = [];
    }
    return out;
  }
}

/** Dependencies first (creates and updates). */
function topo(pis: PI[]): PI[] {
  const by = new Map(pis.map((p) => [p.address, p]));
  const out: PI[] = [];
  const seen = new Set<string>();
  const visit = (p: PI) => {
    if (seen.has(p.address)) return;
    seen.add(p.address);
    for (const d of p.deps) {
      const dep = by.get(d);
      if (dep) visit(dep);
    }
    out.push(p);
  };
  [...pis].sort((a, b) => a.address.localeCompare(b.address)).forEach(visit);
  return out;
}

// ---------------------------------------------------------------------- CLI
type FlagKind = "bool" | "string" | "multi";

function parseFlags(args: string[], spec: Record<string, FlagKind>): { flags: Map<string, string | boolean | string[]>; rest: string[] } {
  const flags = new Map<string, string | boolean | string[]>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = /^--?([a-z][a-z0-9-]*)(?:[=:]([\s\S]*))?$/i.exec(a);
    if (!m || a === "-") {
      rest.push(a);
      continue;
    }
    const name = m[1].toLowerCase();
    const kind = spec[name];
    if (!kind) throw new TfDiag("Failed to parse command-line flags", `flag provided but not defined: -${name}`);
    if (kind === "bool") {
      flags.set(name, m[2] === undefined ? true : !/^(false|0)$/i.test(m[2]));
      continue;
    }
    let v = m[2];
    if (v === undefined) {
      v = args[++i];
      if (v === undefined) throw new TfDiag("Failed to parse command-line flags", `flag needs an argument: -${name}`);
    }
    v = v.replace(/^'([\s\S]*)'$/, "$1").replace(/^"([\s\S]*)"$/, "$1");
    if (kind === "multi") flags.set(name, [...((flags.get(name) as string[] | undefined) ?? []), v]);
    else flags.set(name, v);
  }
  return { flags, rest };
}

/**
 * PowerShell passes -target=azurerm_x.y to a native program as two arguments,
 * -target=azurerm_x and .y (it ends a -parameter token at the dot). Terraform
 * then sees a stray argument; real users meet this, so the error explains it.
 */
function strayArgument(args: string[], rest: string[], command: string): TfDiag {
  const i = args.findIndex((a, n) => a.startsWith(".") && /^--?[a-z-]+=[^.'"]*$/i.test(args[n - 1] ?? ""));
  const detail = command === "plan" ? "To specify a working directory for the plan, use the global -chdir flag." : `Unexpected argument: ${rest[0]}.`;
  if (i > 0) return new TfDiag("Too many command line arguments", `${detail}\n\nLab: PowerShell split ${args[i - 1]}${args[i]} at the dot, so Terraform received ${args[i - 1]} and ${args[i]}. Quote the whole argument: '${args[i - 1]}${args[i]}'.`);
  return new TfDiag("Too many command line arguments", detail);
}

const PLAN_FLAGS: Record<string, FlagKind> = {
  var: "multi",
  "var-file": "multi",
  out: "string",
  destroy: "bool",
  "refresh-only": "bool",
  refresh: "bool",
  replace: "multi",
  target: "multi",
  input: "bool",
  "no-color": "bool",
  lock: "bool",
  "lock-timeout": "string",
  parallelism: "string",
  "compact-warnings": "bool",
  "detailed-exitcode": "bool",
  "auto-approve": "bool",
  json: "bool",
};

interface Prepared {
  cfg: Config;
  ctx: TfCtx;
  vars: Map<string, unknown>;
  state: TfState;
}

interface SavedPlan {
  lab_tfplan: 1;
  config_hash: string;
  serial: number;
  lineage: string;
  vars: Record<string, unknown>;
  destroy: boolean;
  refresh_only: boolean;
  replace: string[];
  target: string[];
  lines: string[];
}

class TerraformRun {
  readonly stdout: string[] = [];
  readonly stderr: string[] = [];
  code = 0;
  private files = new Map<string, string[]>();
  private inLab: boolean;
  private readonly rnd: () => number;

  constructor(private readonly host: TfHost) {
    this.inLab = host.inLab;
    this.rnd = host.random ?? Math.random;
  }

  private out(...lines: string[]) {
    this.stdout.push(...lines);
  }

  error(d: TfDiag) {
    this.stderr.push(...diagBox("Error", d, this.files));
    this.code = 1;
  }

  private warn(d: TfDiag) {
    this.stdout.push(...diagBox("Warning", d, this.files));
  }

  private fnHost(): FnHost {
    return { readFile: (p) => this.host.files.read(p.replace(/^\.?[\\/]/, "").replace(/^c:[\\/]lab[\\/]/i, "").replace(/^\$\{path\.module\}[\\/]/, "")), now: () => new Date(this.host.engine.now()), random: this.rnd };
  }

  main(argv: string[]) {
    const args = [...argv];
    while (args.length && args[0].startsWith("-")) {
      const a = args[0].replace(/^--/, "-");
      if (a === "-version" || a === "-v") {
        args.splice(0, 1, "version");
        break;
      }
      if (a === "-help" || a === "-h") {
        this.usage();
        return;
      }
      const m = /^-chdir[=:](.*)$/i.exec(a);
      if (m) {
        const dir = m[1].replace(/^['"]|['"]$/g, "").replace(/\//g, "\\").replace(/\\$/, "");
        if (!/^c:\\lab$/i.test(dir) && !(dir === "." && this.inLab)) return this.error(new TfDiag("Invalid -chdir option", `chdir ${m[1]}: The system cannot find the path specified.\n\nThe lab's Terraform works with the configuration in C:\\Lab.`));
        this.inLab = true;
        args.shift();
        continue;
      }
      return this.error(new TfDiag("Invalid global option", `${args[0]} isn't a global option. Global options (-chdir=DIR, -help, -version) come before the subcommand.`));
    }
    const [cmd, ...rest] = args;
    if (!cmd) {
      this.usage();
      this.code = 127;
      return;
    }
    switch (cmd) {
      case "init":
        return this.init(rest);
      case "validate":
        return this.validate(rest);
      case "fmt":
        return this.fmt(rest);
      case "plan":
        return this.plan(rest);
      case "apply":
        return this.apply(rest, false);
      case "destroy":
        return this.apply(rest, true);
      case "refresh":
        return this.apply(["-refresh-only", "-auto-approve", ...rest], false);
      case "import":
        return this.importCmd(rest);
      case "output":
        return this.output(rest);
      case "show":
        return this.show(rest);
      case "state":
        return this.stateCmd(rest);
      case "taint":
      case "untaint":
        return this.taint(rest, cmd === "taint");
      case "version":
        return this.version();
      case "providers":
        return this.providers();
      case "console":
        return this.error(new TfDiag("Interactive commands aren't available", "terraform console needs an interactive terminal, which the lab console doesn't have. Use outputs, or test expressions in a locals block with terraform plan."));
      case "workspace":
      case "login":
      case "logout":
      case "graph":
      case "test":
      case "get":
      case "force-unlock":
      case "metadata":
      case "modules":
        return this.error(new TfDiag(`terraform ${cmd} isn't simulated`, "The lab simulates init, validate, fmt, plan, apply, destroy, import, output, show, state, taint, untaint, providers and version."));
      default:
        this.stderr.push(`Terraform has no command named "${cmd}".${didYouMean(cmd, ["init", "validate", "plan", "apply", "destroy", "fmt", "import", "output", "show", "state", "taint", "untaint", "version", "providers"]).replace("Did you mean", " Did you mean")}`, "", "To see all of Terraform's top-level commands, run:", "  terraform -help", "");
        this.code = 1;
    }
  }

  summary(): TfPlanSummary {
    const failure = () => this.stderr.filter((l) => /^│ Error: /.test(l)).map((l) => l.replace(/^│ Error: /, "")).join("; ") || "Terraform couldn't plan.";
    const flags = new Map<string, string | boolean | string[]>();
    const p = this.prepare(flags, "Plan");
    if (!p) return { error: failure(), changes: [] };
    const result = this.computePlan(p, flags, false, true);
    if (!result) return { error: failure(), changes: [] };
    return { error: null, changes: result.pis.filter((x) => x.action !== "noop" || x.importing).map((x) => ({ address: x.address, action: x.importing ? `import, then ${x.action === "noop" ? "no change" : x.action}` : x.action, id: x.priorId ?? x.id })) };
  }

  private usage() {
    this.out(
      "Usage: terraform [global options] <subcommand> [args]",
      "",
      "The available commands for execution are listed below.",
      "The primary workflow commands are given first, followed by",
      "less common or more advanced commands.",
      "",
      "Main commands:",
      "  init          Prepare your working directory for other commands",
      "  validate      Check whether the configuration is valid",
      "  plan          Show changes required by the current configuration",
      "  apply         Create or update infrastructure",
      "  destroy       Destroy previously-created infrastructure",
      "",
      "All other commands:",
      "  fmt           Reformat your configuration in the standard style",
      "  import        Associate existing infrastructure with a Terraform resource",
      "  output        Show output values from your root module",
      "  providers     Show the providers required for this configuration",
      "  refresh       Update the state to match remote systems",
      "  show          Show the current state or a saved plan",
      "  state         Advanced state management",
      "  taint         Mark a resource instance as not fully functional",
      "  untaint       Remove the 'tainted' state from a resource instance",
      "  version       Show the current Terraform version",
      "",
      "Global options (use these before the subcommand, if any):",
      "  -chdir=DIR    Switch to a different working directory before executing the",
      "                given subcommand.",
      "  -help         Show this help output, or the help for a specified subcommand.",
      "  -version      An alias for the \"version\" subcommand.",
      "",
      "Lab: the configuration is every .tf file in C:\\Lab; state is C:\\Lab\\terraform.tfstate.",
    );
  }

  // ------------------------------------------------------------------ files
  private tfFiles() {
    if (!this.inLab) return [];
    return this.host.files
      .list()
      .filter((f) => /\.tf$/i.test(f.name))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private noConfig(what: string) {
    this.error(new TfDiag("No configuration files", `${what} requires configuration to be present. Planning without a configuration would mark everything for destruction, which is normally not what is desired. If you would like to destroy everything, run plan with the -destroy option. Otherwise, create a Terraform configuration file (.tf file) and try again.${this.inLab ? "" : "\n\nLab: Terraform files live in C:\\Lab. Run Set-Location C:\\Lab first."}`));
  }

  private load(): Config | null {
    const files = this.tfFiles();
    if (!files.length) return null;
    this.files = new Map(files.map((f) => [f.name, f.content.replace(/\r\n/g, "\n").split("\n")]));
    const { config, diags } = loadConfig(files);
    if (!config) {
      diags.forEach((d) => this.error(d));
      return null;
    }
    return config;
  }

  private readState(): TfState | null {
    const text = this.host.files.read(STATE_FILE);
    if (!text) return emptyState();
    try {
      const st = JSON.parse(text) as TfState;
      if (st.version !== 4 || !Array.isArray(st.resources)) throw new Error("bad");
      return st;
    } catch {
      this.error(new TfDiag("Failed to load state", `${STATE_FILE} isn't a valid Terraform state file. Restore it from ${BACKUP_FILE}, or remove it (Terraform then loses track of what it created).`));
      return null;
    }
  }

  private writeState(st: TfState, previous: TfState): boolean {
    const prevText = this.host.files.read(STATE_FILE);
    st.serial = previous.serial + 1;
    st.lineage = previous.lineage || this.lineage();
    st.terraform_version = TERRAFORM_VERSION;
    st.resources.sort((a, b) => `${a.mode}.${a.type}.${a.name}`.localeCompare(`${b.mode}.${b.type}.${b.name}`));
    if (prevText) this.host.files.write(BACKUP_FILE, prevText);
    const r = this.host.files.write(STATE_FILE, `${JSON.stringify(st, null, 2)}\n`);
    if (!r.ok) {
      this.error(new TfDiag("Failed to persist state", `Error saving state: ${r.error}`));
      return false;
    }
    return true;
  }

  private lineage(): string {
    const h = Array.from({ length: 32 }, () => Math.floor(this.rnd() * 16).toString(16)).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20)}`;
  }

  private checkLock(cfg: Config): boolean {
    const lock = readLock(this.host.files.read(LOCK_FILE));
    const problems: string[] = [];
    for (const [name, constraint] of requiredProviders(cfg)) {
      const sel = lock.get(name);
      if (!sel) problems.push(`  - provider registry.terraform.io/hashicorp/${name}: required by this configuration but no version is selected`);
      else if (constraint && !satisfies(sel.version, constraint)) problems.push(`  - provider registry.terraform.io/hashicorp/${name}: locked version selection ${sel.version} doesn't match the updated version constraints "${constraint}"`);
    }
    if (!problems.length) return true;
    this.error(new TfDiag("Inconsistent dependency lock file", `The following dependency selections recorded in the lock file are inconsistent with the current configuration:\n${problems.join("\n")}\n\nTo make the initial dependency selections that will initialize the dependency lock file, run:\n  terraform init`));
    return false;
  }

  private cliVars(flags: Map<string, string | boolean | string[]>): { name: string; raw: string }[] | null {
    const out: { name: string; raw: string }[] = [];
    for (const v of (flags.get("var") as string[] | undefined) ?? []) {
      const i = v.indexOf("=");
      if (i <= 0) {
        this.error(new TfDiag("Invalid -var option", `The given -var option "${v}" is not correctly specified. Must be a variable name and value separated by an equals sign, like -var="key=value".`));
        return null;
      }
      out.push({ name: v.slice(0, i).trim(), raw: v.slice(i + 1) });
    }
    return out;
  }

  /** Load, check the lock file, resolve variables, sign in the provider. */
  private prepare(flags: Map<string, string | boolean | string[]>, what: string, savedVars?: Record<string, unknown>): Prepared | null {
    const cfg = this.load();
    if (!cfg) {
      if (!this.stderr.length) this.noConfig(what);
      return null;
    }
    if (!this.checkLock(cfg)) return null;
    const state = this.readState();
    if (!state) return null;
    let vars: Map<string, unknown>;
    if (savedVars) {
      vars = new Map(Object.entries(savedVars).map(([k, v]) => [k, cfg.vars.get(k)?.sensitive ? sensitiveValue(v) : v]));
    } else {
      const cli = this.cliVars(flags);
      if (!cli) return null;
      const resolved = resolveVariables(
        cfg,
        {
          cli,
          varFiles: (flags.get("var-file") as string[] | undefined) ?? [],
          read: (n) => this.host.files.read(n),
          list: () => this.host.files.list().map((f) => f.name),
          env: (n) => this.host.env(n),
        },
        this.fnHost(),
      );
      resolved.warnings.forEach((w) => this.warn(w));
      if (resolved.diags.length) {
        resolved.diags.forEach((d) => this.error(d));
        return null;
      }
      vars = resolved.values;
    }
    const ctx = this.providerCtx(cfg, vars);
    if (!ctx) return null;
    return { cfg, ctx, vars, state };
  }

  private providerCtx(cfg: Config, vars: Map<string, unknown>): TfCtx | null {
    const engine = this.host.engine;
    const user = cloudActor(engine.world, engine.personaId);
    const actor = user ? { id: user.id, upn: user.userPrincipalName } : null;
    const ctx: TfCtx = {
      get az() {
        return engine.world.azure;
      },
      tenantId: engine.world.entra.tenantId,
      subscriptionId: engine.world.azure.subscriptionId,
      actor,
    };
    if (!requiredProviders(cfg).has("azurerm")) return ctx;
    const block = cfg.providers.get("azurerm");
    const at = (summary: string, detail: string, line?: number) => (block ? diagAt(summary, detail, block.file, line ?? block.line, 'provider "azurerm"', providerAddr("azurerm")) : new TfDiag(summary, detail));
    if (!block || !block.blocks.some((b) => b.type === "features")) {
      this.error(block ? at("Insufficient features blocks", 'At least 1 "features" blocks are required.') : new TfDiag("Insufficient features blocks", 'At least 1 "features" blocks are required.\n\nThe azurerm provider needs a provider "azurerm" block containing an empty features {} block.'));
      return null;
    }
    const allowed = ["subscription_id", "tenant_id", "client_id", "client_secret", "use_cli", "use_msi", "use_oidc", "environment", "skip_provider_registration", "resource_provider_registrations", "storage_use_azuread", "alias"];
    let sub = this.host.env("ARM_SUBSCRIPTION_ID") ?? "";
    for (const a of block.attrs) {
      if (!allowed.includes(a.name)) {
        this.error(diagAt("Unsupported argument", `An argument named "${a.name}" is not expected here.${didYouMean(a.name, allowed)}`, block.file, a.line, 'provider "azurerm"'));
        return null;
      }
      if (a.name === "subscription_id" || a.name === "tenant_id") {
        const ev = new Evaluator({ host: this.fnHost(), root: (n) => (n === "var" ? new Lazy("var", (k) => vars.get(k) ?? null) : null) });
        let v: string;
        try {
          v = String(strip(ev.value(a.expr)) ?? "");
        } catch (error) {
          if (error instanceof TfDiag) {
            error.file = block.file;
            error.line = a.line;
            this.error(error);
            return null;
          }
          throw error;
        }
        if (a.name === "subscription_id") sub = v;
        else if (v && v.toLowerCase() !== ctx.tenantId.toLowerCase()) {
          this.error(at("building account", `the tenant ID "${v}" doesn't match the signed-in account's tenant (${ctx.tenantId}).`, a.line));
          return null;
        }
      }
    }
    const lock = readLock(this.host.files.read(LOCK_FILE)).get("azurerm");
    if (!sub && (lock?.version ?? "4").startsWith("4")) {
      this.error(at("`subscription_id` is a required provider property when performing a plan/apply operation", "Lab: azurerm 4.x needs the subscription ID in the provider block (subscription_id = \"...\") or in $env:ARM_SUBSCRIPTION_ID. Get-AzContext shows it."));
      return null;
    }
    if (sub && sub.toLowerCase() !== ctx.subscriptionId.toLowerCase()) {
      this.error(at("building account", `retrieving subscription "${sub}": the subscription was not found, or ${actor?.upn ?? "the signed-in account"} has no access to it. The lab subscription is ${ctx.subscriptionId}.`));
      return null;
    }
    if (!actor) {
      this.error(at("building account", "could not acquire access token to parse claims: running Azure CLI: exit status 1: ERROR: Please run 'az login' to setup account.\n\nLab: this persona has no cloud account. Switch to the Azure administrator persona."));
      return null;
    }
    return ctx;
  }

  private refresh(state: StateIndex, ctx: TfCtx, quiet = false): Map<string, Attrs | null> {
    const refreshed = new Map<string, Attrs | null>();
    for (const e of state.entries.values()) {
      if (e.res.mode !== "managed") continue;
      const def = RESOURCE_TYPES[e.res.type];
      if (!def || def.provider === "random" || !def.read) {
        refreshed.set(e.address, e.inst.attributes);
        continue;
      }
      const id = String(e.inst.attributes.id ?? "");
      if (!quiet) this.out(`${e.address}: Refreshing state... [id=${id}]`);
      refreshed.set(e.address, def.read(ctx, id, null, e.inst.attributes));
    }
    return refreshed;
  }

  // ------------------------------------------------------------------ init
  private init(args: string[]) {
    let flags: Map<string, string | boolean | string[]>;
    try {
      ({ flags } = parseFlags(args, { upgrade: "bool", input: "bool", "no-color": "bool", backend: "bool", reconfigure: "bool", "migrate-state": "bool", "lockfile": "string", "backend-config": "multi", get: "bool" }));
    } catch (error) {
      return this.error(error as TfDiag);
    }
    const files = this.tfFiles();
    if (!files.length) {
      this.out("Terraform initialized in an empty directory!", "", "The directory has no Terraform configuration files. You may begin working", "with Terraform immediately by creating Terraform configuration files.");
      if (!this.inLab) this.out("", "Lab: Terraform files live in C:\\Lab. Run Set-Location C:\\Lab first.");
      return;
    }
    const cfg = this.load();
    if (!cfg) return;
    const lock = readLock(this.host.files.read(LOCK_FILE));
    const upgrade = flags.get("upgrade") === true;
    this.out("Initializing the backend...", "Initializing provider plugins...");
    const selections = new Map(lock);
    let created = !this.host.files.read(LOCK_FILE);
    for (const [name, constraint] of [...requiredProviders(cfg)].sort(([a], [b]) => a.localeCompare(b))) {
      const reg = REGISTRY[name];
      const locked = lock.get(name);
      if (locked && !upgrade && (!constraint || satisfies(locked.version, constraint))) {
        this.out(`- Reusing previous version of ${reg.source} from the dependency lock file`, `- Using previously-installed ${reg.source} v${locked.version}`);
        continue;
      }
      this.out(constraint ? `- Finding ${reg.source} versions matching "${constraint}"...` : `- Finding latest version of ${reg.source}...`);
      const version = reg.versions.find((v) => satisfies(v, constraint));
      if (!version) {
        return this.error(new TfDiag("Failed to query available provider packages", `Could not retrieve the list of available versions for provider ${reg.source}: no available releases match the given constraints ${constraint}\n\nLab: the lab's registry has ${reg.source} ${reg.versions.join(" and ")}.`));
      }
      this.out(`- Installing ${reg.source} v${version}...`, `- Installed ${reg.source} v${version} (signed by HashiCorp)`);
      selections.set(name, { version, constraints: constraint });
      created = created || !locked;
    }
    for (const name of [...selections.keys()]) if (!requiredProviders(cfg).has(name)) selections.delete(name);
    const lockText = writeLock(selections);
    if (lockText !== this.host.files.read(LOCK_FILE)) {
      const r = this.host.files.write(LOCK_FILE, lockText);
      if (!r.ok) return this.error(new TfDiag("Failed to write the dependency lock file", r.error));
      if (created) this.out("Terraform has created a lock file .terraform.lock.hcl to record the provider", "selections it made above. Include this file in your version control repository", "so that Terraform can guarantee to make the same selections by default when", 'you run "terraform init" in the future.');
      else this.out("Terraform has made some changes to the provider dependency selections recorded", "in the .terraform.lock.hcl file. Review those changes and commit them to your", "version control system if they represent changes you intended to make.");
    }
    this.out(
      "",
      "Terraform has been successfully initialized!",
      "",
      'You may now begin working with Terraform. Try running "terraform plan" to see',
      "any changes that are required for your infrastructure. All Terraform commands",
      "should now work.",
      "",
      "If you ever set or change modules or backend configuration for Terraform,",
      "rerun this command to reinitialize your working directory. If you forget, other",
      "commands will detect it and remind you to do so if necessary.",
    );
  }

  // -------------------------------------------------------------- validate
  private validate(args: string[]) {
    try {
      parseFlags(args, { "no-color": "bool", json: "bool" });
    } catch (error) {
      return this.error(error as TfDiag);
    }
    const cfg = this.load();
    if (!cfg) {
      if (!this.stderr.length) this.noConfig("Validation");
      return;
    }
    if (!this.checkLock(cfg)) return;
    const diags = validateStatic(cfg);
    if (diags.length) return diags.forEach((d) => this.error(d));
    this.out("Success! The configuration is valid.", "");
  }

  // ------------------------------------------------------------------- fmt
  private fmt(args: string[]) {
    let flags: Map<string, string | boolean | string[]>;
    let rest: string[];
    try {
      ({ flags, rest } = parseFlags(args, { check: "bool", diff: "bool", recursive: "bool", list: "bool", write: "bool", "no-color": "bool" }));
    } catch (error) {
      return this.error(error as TfDiag);
    }
    if (!this.inLab) return;
    const names = rest.length ? rest.map((r) => r.replace(/^\.[\\/]/, "")) : this.host.files.list().filter((f) => /\.(tf|tfvars)$/i.test(f.name)).map((f) => f.name);
    let changed = 0;
    for (const name of names) {
      const content = this.host.files.read(name);
      if (content === null) {
        this.error(new TfDiag("No file or directory at " + name, `There is no file or directory at ${name}.`));
        continue;
      }
      let formatted: string;
      try {
        loadOnlyParse(name, content);
        formatted = formatHcl(content);
      } catch (error) {
        if (error instanceof TfDiag) this.error(error);
        continue;
      }
      if (formatted === content) continue;
      changed += 1;
      this.out(name);
      if (flags.get("check") === true || flags.get("write") === false) continue;
      const r = this.host.files.write(name, formatted);
      if (!r.ok) this.error(new TfDiag("Failed to write " + name, r.error));
    }
    if (flags.get("check") === true && changed && this.code === 0) this.code = 3;
  }

  // ------------------------------------------------------------- plan/apply
  private makePlanner(p: Prepared, flags: Map<string, string | boolean | string[]>, destroy: boolean, quietRefresh = false): { planner: Planner; refreshed: Map<string, Attrs | null>; index: StateIndex } | null {
    const index = new StateIndex(p.state);
    const refreshed = flags.get("refresh") === false ? new Map([...index.entries.values()].filter((e) => e.res.mode === "managed").map((e) => [e.address, e.inst.attributes])) : this.refresh(index, p.ctx, quietRefresh);
    const importIds = new Map<string, string>();
    if (!destroy) {
      for (const imp of p.cfg.imports) {
        if (index.get(imp.to)) continue;
        const ev = new Evaluator({ host: this.fnHost(), root: (n) => (n === "var" ? new Lazy("var", (k) => p.vars.get(k) ?? null) : null) });
        try {
          importIds.set(imp.to, String(strip(ev.value(imp.id))));
        } catch (error) {
          if (error instanceof TfDiag) {
            error.file = imp.block.file;
            error.line = imp.block.line;
            this.error(error);
            return null;
          }
          throw error;
        }
      }
    }
    const planner = new Planner(p.cfg, index, p.vars, p.ctx, this.fnHost(), { replace: new Set((flags.get("replace") as string[] | undefined) ?? []), refreshed, importIds, destroy });
    return { planner, refreshed, index };
  }

  private plan(args: string[]) {
    let flags: Map<string, string | boolean | string[]>;
    let rest: string[];
    try {
      ({ flags, rest } = parseFlags(args, PLAN_FLAGS));
    } catch (error) {
      return this.error(error as TfDiag);
    }
    if (rest.length) return this.error(strayArgument(args, rest, "plan"));
    if (flags.get("json")) return this.error(new TfDiag("JSON output isn't simulated", "The lab prints the human-readable plan. Save a plan with -out and use terraform show."));
    const p = this.prepare(flags, "Plan");
    if (!p) return;
    const result = this.computePlan(p, flags, flags.get("destroy") === true);
    if (!result) return;
    const lines = result.lines;
    this.out(...lines);
    const out = flags.get("out") as string | undefined;
    if (out) {
      const saved: SavedPlan = { lab_tfplan: 1, config_hash: p.cfg.hash, serial: p.state.serial, lineage: p.state.lineage, vars: Object.fromEntries([...p.vars].map(([k, v]) => [k, strip(v)])), destroy: flags.get("destroy") === true, refresh_only: flags.get("refresh-only") === true, replace: (flags.get("replace") as string[] | undefined) ?? [], target: (flags.get("target") as string[] | undefined) ?? [], lines };
      const name = out.replace(/^\.[\\/]/, "").replace(/^c:\\lab\\/i, "");
      const r = this.host.files.write(name, JSON.stringify(saved, null, 2));
      if (!r.ok) return this.error(new TfDiag("Failed to write plan file", `${r.error}\n\nLab: name plan files tfplan or something.tfplan.`));
      this.out("", RULE, "", `Saved the plan to: ${name}`, "", "To perform exactly these actions, run the following command to apply:", `    terraform apply "${name}"`);
    } else if (result.changes) this.out("", RULE, "", "Note: You didn't use the -out option to save this plan, so Terraform can't guarantee to take exactly these actions if you run \"terraform apply\" now.");
    if (flags.get("detailed-exitcode") === true && result.changes) this.code = 2;
  }

  /** Plan and render. */
  private computePlan(p: Prepared, flags: Map<string, string | boolean | string[]>, destroy: boolean, quietRefresh = false): { lines: string[]; changes: boolean; planner: Planner; pis: PI[]; outputs: Map<string, unknown>; refreshed: Map<string, Attrs | null>; index: StateIndex } | null {
    const made = this.makePlanner(p, flags, destroy, quietRefresh);
    if (!made) return null;
    const { planner, refreshed, index } = made;
    const refreshOnly = flags.get("refresh-only") === true;
    let pis: PI[];
    let outputs = new Map<string, unknown>();
    try {
      planner.planAll();
      pis = [...planner.instances.values(), ...planner.orphans()];
      if (!destroy) outputs = planner.outputs();
    } catch (error) {
      if (error instanceof TfDiag) {
        this.out(...planner.progress);
        this.error(error);
        return null;
      }
      throw error;
    }
    this.out(...planner.progress);
    const targets = (flags.get("target") as string[] | undefined) ?? [];
    if (targets.length) {
      const keep = new Set<string>();
      const add = (addr: string) => {
        if (keep.has(addr)) return;
        keep.add(addr);
        const pi = pis.find((x) => x.address === addr);
        pi?.deps.forEach(add);
      };
      for (const t of targets) for (const pi of pis) if (pi.address === t || pi.key === t) add(pi.address);
      pis = pis.filter((x) => keep.has(x.address));
    }
    const lines: string[] = [];
    // Drift: objects changed or deleted outside Terraform.
    const drift: string[] = [];
    for (const e of index.entries.values()) {
      if (e.res.mode !== "managed" || !refreshed.has(e.address)) continue;
      const now = refreshed.get(e.address);
      if (now === null) {
        drift.push(`  # ${e.address} has been deleted`, resourceHeader("-", "managed", e.res.type, e.res.name), ...objectLines(1, "-", pick(e.inst.attributes, ["id", "name"]), null, { arrowNull: true }), ...hiddenLine(1, Math.max(0, Object.keys(e.inst.attributes).length - 2)), "    }", "");
        continue;
      }
      const pi = planner.instances.get(e.address);
      if (!now || !pi?.cfg) continue;
      const configured = Object.keys(pi.cfg).filter((k) => !sameValue(pi.cfg?.[k], null));
      const keys = [...new Set([...configured, "tags"])].filter((k) => k in now && k in e.inst.attributes && !sameValue(now[k], e.inst.attributes[k]) && !isSensitiveAttr(e.res.type, k));
      if (!keys.length) continue;
      const w = Math.max(...["id", "name", ...keys].filter((k) => k in now).map((k) => k.length));
      drift.push(`  # ${e.address} has changed`, resourceHeader("~", "managed", e.res.type, e.res.name), ...objectLines(1, " ", pick(now, ["id", "name"]), null, { width: w }));
      for (const k of keys.sort()) drift.push(...changeLines(1, k.padEnd(w), e.inst.attributes[k], now[k]));
      drift.push(...hiddenLine(1, Math.max(0, Object.keys(now).length - keys.length - 2)), "    }", "");
    }
    if (drift.length) {
      lines.push("", "Note: Objects have changed outside of Terraform", "", 'Terraform detected the following changes made outside of Terraform since the last "terraform apply" which may have affected this plan:', "", ...drift);
      if (!refreshOnly) lines.push("", "Unless you have made equivalent changes to your configuration, or ignored the relevant attributes using ignore_changes, the following plan may include actions to undo or respond to these changes.", "", RULE);
    }
    if (refreshOnly) {
      if (!drift.length) lines.push("", "No changes. Your infrastructure still matches the configuration.", "", "Terraform has checked that the real remote objects still match the result of your most recent changes, and found no differences.");
      else lines.push("", "This is a refresh-only plan, so Terraform will not take any actions to undo these. If you were expecting these changes then you can apply this plan to record the updated values in the Terraform state without changing any remote objects.");
      return { lines: this.withTargetWarning(lines, targets), changes: drift.length > 0, planner, pis: [], outputs, refreshed, index };
    }
    const shown = pis.filter((x) => x.action !== "noop" || x.importing).sort((a, b) => a.address.localeCompare(b.address));
    const outputChanges = destroy ? this.outputRemovals(p.state) : this.outputChanges(p.state, outputs);
    if (!shown.length && !outputChanges.length) {
      lines.push("", "No changes. Your infrastructure matches the configuration.", "", "Terraform has compared your real infrastructure against your configuration and found no differences, so no changes are needed.");
      return { lines: this.withTargetWarning(lines, targets), changes: false, planner, pis, outputs, refreshed, index };
    }
    if (shown.length) {
      lines.push("", "Terraform used the selected providers to generate the following execution plan. Resource actions are indicated with the following symbols:");
      const syms = new Set(shown.map((x) => x.action));
      if (syms.has("create")) lines.push("  + create");
      if (syms.has("update")) lines.push("  ~ update in-place");
      if (syms.has("delete")) lines.push("  - destroy");
      if (syms.has("replace")) lines.push("-/+ destroy and then create replacement");
      if (syms.has("read")) lines.push(" <= read (data resources)");
      lines.push("", "Terraform will perform the following actions:", "");
      for (const pi of shown) lines.push(...this.renderPI(pi), "");
    }
    const count = (a: Action) => shown.filter((x) => x.action === a).length;
    const imports = shown.filter((x) => x.importing).length;
    const add = count("create") + count("replace");
    const change = count("update");
    const destroyN = count("delete") + count("replace");
    if (shown.length) lines.push(`Plan: ${imports ? `${imports} to import, ` : ""}${add} to add, ${change} to change, ${destroyN} to destroy.`);
    if (outputChanges.length) lines.push("", "Changes to Outputs:", ...outputChanges);
    return { lines: this.withTargetWarning(lines, targets), changes: true, planner, pis, outputs, refreshed, index };
  }

  private withTargetWarning(lines: string[], targets: string[]): string[] {
    if (!targets.length) return lines;
    return [...lines, "", ...diagBox("Warning", new TfDiag("Resource targeting is in effect", "You are creating a plan with the -target option, which means that the result of this plan may not represent all of the changes requested by the current configuration.\n\nThe -target option is not for routine use, and is provided only for exceptional situations such as recovering from errors or mistakes, or when Terraform specifically suggests to use it as part of an error message."), this.files)];
  }

  private outputChanges(state: TfState, outputs: Map<string, unknown>): string[] {
    const names = [...new Set([...outputs.keys(), ...Object.keys(state.outputs)])].sort();
    const w = Math.max(0, ...names.map((n) => n.length));
    const lines: string[] = [];
    for (const n of names) {
      const prev = state.outputs[n];
      const next = outputs.get(n);
      if (!outputs.has(n)) lines.push(`  - ${n.padEnd(w)} = ${prev.sensitive ? "(sensitive value)" : scalar(prev.value)} -> null`);
      else if (!prev) lines.push(...attrLines(0, "+", n.padEnd(w), outputDisplay(next)));
      else if (flagsOf(next).unknown || !deepEqual(strip(next), prev.value)) lines.push(...(prev.sensitive || top(next).flags.sensitive ? [`  ~ ${n.padEnd(w)} = (sensitive value)`] : changeLines(0, n.padEnd(w), prev.value, outputDisplay(next))));
    }
    return lines;
  }

  private outputRemovals(state: TfState): string[] {
    const names = Object.keys(state.outputs).sort();
    const w = Math.max(0, ...names.map((n) => n.length));
    return names.map((n) => `  - ${n.padEnd(w)} = ${state.outputs[n].sensitive ? "(sensitive value)" : scalar(state.outputs[n].value)} -> null`);
  }

  private renderPI(pi: PI): string[] {
    const def = pi.mode === "data" ? null : (RESOURCE_TYPES[pi.type] ?? null);
    const schema = pi.mode === "data" ? (DATA_TYPES[pi.type] ?? null) : def;
    const sensitive = new Set([...(def?.sensitiveAttrs ?? []), ...Object.entries(def?.args ?? {}).filter(([, a]) => a.sensitive).map(([k]) => k)]);
    const lines: string[] = [];
    switch (pi.action) {
      case "create":
        lines.push(`  # ${pi.address} will be created`, resourceHeader("+", pi.mode, pi.type, pi.name), ...objectLines(1, "+", pi.after ?? {}, schema, { sensitive, skipEmpty: true }), "    }");
        break;
      case "read":
        lines.push(`  # ${pi.address} will be read during apply`, "  # (config refers to values not yet known)", resourceHeader("<=", "data", pi.type, pi.name), ...objectLines(1, "+", pi.after ?? {}, schema, { skipEmpty: true }), "    }");
        break;
      case "delete":
        lines.push(`  # ${pi.address} will be destroyed`, ...(pi.reason ? [`  # (${pi.reason})`] : []), resourceHeader("-", "managed", pi.type, pi.name), ...objectLines(1, "-", pick(pi.before ?? {}, Object.keys(pi.before ?? {}).filter((k) => !isBlockValue(pi.before?.[k]))), null, { sensitive, arrowNull: true, skipEmpty: true }), ...hiddenLine(1, Object.keys(pi.before ?? {}).filter((k) => isBlockValue(pi.before?.[k])).length), "    }");
        break;
      case "update":
      case "noop": {
        const header = pi.action === "noop" ? `  # ${pi.address} will be imported` : `  # ${pi.address} will be updated in-place`;
        lines.push(header);
        if (pi.importing && pi.action === "update") lines.push(`  # (imported from "${pi.importing}")`);
        if (pi.action === "noop") {
          lines.push(`    resource "${pi.type}" "${pi.name}" {`, ...objectLines(1, " ", pick(pi.before ?? {}, Object.keys(pi.before ?? {}).filter((k) => !isBlockValue(pi.before?.[k]))), null, { sensitive, skipEmpty: true }), "    }");
          break;
        }
        lines.push(resourceHeader("~", "managed", pi.type, pi.name), ...this.changeBody(pi, def, sensitive, false), "    }");
        break;
      }
      case "replace": {
        const why = pi.reason === "tainted" ? `  # ${pi.address} is tainted, so must be replaced` : pi.reason === "requested" ? `  # ${pi.address} will be replaced, as requested` : `  # ${pi.address} must be replaced`;
        lines.push(why, resourceHeader("-/+", "managed", pi.type, pi.name), ...this.changeBody(pi, def, sensitive, true), "    }");
        break;
      }
    }
    if (pi.problem && pi.action !== "noop") lines.push(`    # Lab: this change will fail when applied: ${pi.problem.replace(/^performing \w+: unexpected status [^:]+ with error: /, "")}`);
    return lines;
  }

  private changeBody(pi: PI, def: ResourceType | null, sensitive: Set<string>, replace: boolean): string[] {
    const before = pi.before ?? {};
    const after = pi.after ?? {};
    const lines: string[] = [];
    const shownKeys = new Set<string>();
    const forces = (k: string) => (pi.reasons.includes(k) ? " # forces replacement" : "");
    const attrs = new Map<string, IacChange[]>();
    for (const c of pi.changes) {
      const k = tfAttr(pi.type, c, before, strip(after) as Attrs);
      attrs.set(k, [...(attrs.get(k) ?? []), c]);
    }
    if (replace) for (const k of pi.reasons) if (!attrs.has(k) && k in after) attrs.set(k, []);
    const computedShown = replace ? (def?.computed ?? []).filter((c) => c in before && !sameValue(before[c], null)) : [];
    const plainKeys = [...(replace ? computedShown : ["id"]), ...("name" in before && !attrs.has("name") ? ["name"] : []), ...[...attrs.keys()].filter((k) => !def?.blocks?.[k])];
    const w = Math.max(0, ...plainKeys.map((k) => k.length));
    const idLine = (k: string) => (k in before ? objectLines(1, " ", { [k]: before[k] }, null, { width: w }) : []);
    if (replace) {
      for (const c of computedShown) {
        lines.push(...changeLines(1, c.padEnd(w), sensitive.has(c) ? new Mark(before[c], false, true) : before[c], unknownValue(null)));
        shownKeys.add(c);
      }
    } else {
      lines.push(...idLine("id"));
      shownKeys.add("id");
    }
    if ("name" in before && !attrs.has("name")) {
      lines.push(...idLine("name"));
      shownKeys.add("name");
    }
    for (const [k, changes] of [...attrs].sort(([a], [b]) => a.localeCompare(b))) {
      shownKeys.add(k);
      const b = before[k];
      const sb = strip(b);
      const a = after[k] ?? (isObject(sb) ? {} : Array.isArray(sb) ? [] : b === undefined ? undefined : null);
      const block = def?.blocks?.[k];
      if (sensitive.has(k)) lines.push(`      ~ ${k.padEnd(w)} = (sensitive value)${forces(k)}`);
      else if (block && Array.isArray(strip(b)) && Array.isArray(strip(a))) {
        const norm = (el: Attrs) => Object.fromEntries(Object.keys(block.args).map((x) => [x, normalizeForCompare(el[x])]));
        lines.push(...blockChangeLines(1, k, strip(b) as Attrs[], strip(a) as Attrs[], { args: block.args, blocks: block.blocks }, norm, forces(k)));
      } else if (b !== undefined && a !== undefined && !(isBlockValue(b) || isBlockValue(a))) lines.push(...changeLines(1, k.padEnd(w), b, a, forces(k)));
      else for (const c of changes) lines.push(`      ~ ${k.padEnd(w)} = ${scalar(c.before)} -> ${scalar(c.after)}${forces(k)}`);
    }
    const hidden = Object.keys(before).filter((k) => !shownKeys.has(k)).length;
    lines.push(...hiddenLine(1, hidden));
    return lines;
  }

  private apply(args: string[], destroyCmd: boolean) {
    let flags: Map<string, string | boolean | string[]>;
    let rest: string[];
    try {
      ({ flags, rest } = parseFlags(args, PLAN_FLAGS));
    } catch (error) {
      return this.error(error as TfDiag);
    }
    let saved: SavedPlan | null = null;
    if (rest.length > 1 || (rest.length && rest[0].startsWith(".") && !/^\.[\\/]/.test(rest[0]))) return this.error(strayArgument(args, rest, destroyCmd ? "destroy" : "apply"));
    if (rest.length) {
      const name = rest[0].replace(/^\.[\\/]/, "").replace(/^c:\\lab\\/i, "");
      const text = this.host.files.read(name);
      if (text === null) return this.error(new TfDiag("Failed to load plan file", `Couldn't read plan file ${name}: the file doesn't exist in C:\\Lab.`));
      try {
        saved = JSON.parse(text) as SavedPlan;
        if (saved.lab_tfplan !== 1) throw new Error("not a plan");
      } catch {
        return this.error(new TfDiag("Failed to load plan file", `${name} isn't a saved plan (create one with terraform plan -out=${name}).`));
      }
      if ((flags.get("var") as string[] | undefined)?.length || (flags.get("var-file") as string[] | undefined)?.length) return this.error(new TfDiag("Can't set variables when applying a saved plan", "The -var and -var-file options cannot be used when applying a saved plan file, because a saved plan includes the variable values that were set when it was created."));
      for (const k of ["destroy", "refresh-only"]) flags.set(k, k === "destroy" ? saved.destroy : saved.refresh_only);
      flags.set("replace", saved.replace);
      flags.set("target", saved.target);
    }
    const destroy = destroyCmd || flags.get("destroy") === true;
    const p = this.prepare(flags, destroy ? "Destroy" : "Apply", saved?.vars);
    if (!p) return;
    if (saved) {
      if (saved.config_hash !== p.cfg.hash) return this.error(new TfDiag("Saved plan is stale", "The given plan file was created from a different version of the configuration (the .tf files changed after the plan was saved). Create a new plan with terraform plan -out."));
      if (saved.serial !== p.state.serial || (saved.lineage && saved.lineage !== p.state.lineage)) return this.error(new TfDiag("Saved plan is stale", "The given plan file can no longer be applied because the state was changed by another operation after the plan was created."));
    }
    const result = this.computePlan(p, flags, destroy, Boolean(saved));
    if (!result) return;
    const refreshOnly = flags.get("refresh-only") === true;
    if (!saved) this.out(...result.lines);
    if (!result.changes) {
      if (refreshOnly || !result.pis.some((x) => x.action !== "noop" || x.importing)) {
        this.persistAfterApply(p, result.planner, result.pis, result.refreshed, result.index, result.outputs, refreshOnly, destroy);
        this.out("", `${destroy ? "Destroy" : "Apply"} complete! Resources: 0 ${destroy ? "destroyed" : "added, 0 changed, 0 destroyed"}.`);
        this.printOutputs(result.outputs, destroy);
        return;
      }
    }
    if (!saved && flags.get("auto-approve") !== true) {
      if (destroy) this.out("", "Do you really want to destroy all resources?", "  Terraform will destroy all your managed infrastructure, as shown above.", "  There is no undo. Only 'yes' will be accepted to confirm.", "", "  Enter a value: ");
      else this.out("", "Do you want to perform these actions?", "  Terraform will perform the actions described above.", "  Only 'yes' will be accepted to approve.", "", "  Enter a value: ");
      this.out("", `${destroy ? "Destroy" : "Apply"} cancelled.`, "", "Lab: the console can't answer prompts. Re-run with -auto-approve, or save the plan with -out=main.tfplan and apply that file.");
      this.code = 1;
      return;
    }
    if (refreshOnly) {
      this.persistAfterApply(p, result.planner, [], result.refreshed, result.index, result.outputs, true, false);
      this.out("", "Apply complete! Resources: 0 added, 0 changed, 0 destroyed.");
      this.printOutputs(result.outputs, false);
      return;
    }
    if (!saved) this.out("");
    const counts = this.execute(p, result.planner, result.pis, result.refreshed, result.index);
    if (this.code !== 0) return;
    if (destroy) this.out("", `Destroy complete! Resources: ${counts.destroyed} destroyed.`);
    else {
      this.out("", `Apply complete! Resources: ${counts.imported ? `${counts.imported} imported, ` : ""}${counts.added} added, ${counts.changed} changed, ${counts.destroyed} destroyed.`);
      this.printOutputs(counts.outputs, false);
    }
  }

  private printOutputs(outputs: Map<string, unknown>, destroy: boolean) {
    if (destroy || !outputs.size) return;
    this.out("", "Outputs:", "");
    for (const [k, v] of [...outputs].sort(([a], [b]) => a.localeCompare(b))) this.out(`${k} = ${top(v).flags.sensitive ? "<sensitive>" : hclValue(strip(v))}`);
  }

  /** Apply the plan: destroys (dependents first), then creates and updates in dependency order. */
  private execute(p: Prepared, planner: Planner, pis: PI[], refreshed: Map<string, Attrs | null>, index: StateIndex): { added: number; changed: number; destroyed: number; imported: number; outputs: Map<string, unknown> } {
    const engine = this.host.engine;
    const op: OpContext = { source: "Infrastructure as code" };
    const st: TfState = JSON.parse(JSON.stringify(p.state)) as TfState;
    // Persist refreshed attributes and forget objects deleted outside Terraform.
    for (const [address, attrs] of refreshed) {
      if (attrs === null) this.stateRemove(st, address);
      else this.stateSetAttrs(st, address, attrs);
    }
    planner.applyMode = true;
    const failed = new Set<string>();
    const counts = { added: 0, changed: 0, destroyed: 0, imported: 0 };
    const errors: TfDiag[] = [];
    const fail = (pi: PI, verb: string, detail: string) => {
      failed.add(pi.address);
      const def = RESOURCE_TYPES[pi.type];
      const message = def?.provider === "azurerm" ? this.azMessage(verb, pi, def, detail) : detail;
      errors.push(pi.rb ? diagAt(message, "", pi.rb.block.file, pi.rb.block.line, pi.rb.within, pi.address) : new TfDiag(message, "", undefined, undefined, undefined, pi.address));
    };
    const destroyOne = (pi: PI): boolean => {
      const def = RESOURCE_TYPES[pi.type];
      const id = pi.priorId ?? "";
      this.out(`${pi.address}: Destroying... [id=${id}]`);
      if (def && def.provider === "azurerm") {
        const vm = def.armType === "Microsoft.Compute/virtualMachines" ? (getResource(engine.world.azure, id) as AzVm | undefined) : undefined;
        const [r] = destroyIds(engine, [{ address: pi.address, id, type: def.armType }], op);
        if (r.status !== "Succeeded") {
          fail(pi, "deleting", r.message);
          return false;
        }
        // azurerm deletes the OS disk with the VM (features.virtual_machine.delete_os_disk_on_deletion).
        if (vm?.osDiskId && getResource(engine.world.azure, vm.osDiskId)) destroyIds(engine, [{ address: `${pi.address} (OS disk)`, id: vm.osDiskId, type: "Microsoft.Compute/disks" }], op);
      }
      this.stateRemove(st, pi.address);
      this.out(`${pi.address}: Destruction complete after ${SECONDS[pi.type] ?? 0}s`);
      return true;
    };
    const deletes = topo(pis.filter((x) => x.action === "delete")).reverse();
    const others = topo(pis.filter((x) => x.action !== "delete"));
    engine.batch(() => {
      for (const pi of deletes) {
        if (destroyOne(pi)) counts.destroyed += 1;
      }
      for (const pi of others) {
        if (pi.deps.some((d) => failed.has(d))) {
          failed.add(pi.address);
          continue;
        }
        try {
          if (pi.mode === "data") {
            if (pi.action === "read") {
              this.out(`${pi.address}: Reading...`);
              const attrs = planner.readDeferred(pi);
              planner.applied.set(pi.address, { ...(strip(pi.cfg) as Attrs), ...attrs });
              this.stateSet(st, pi, { ...(strip(pi.cfg) as Attrs), ...attrs });
              this.out(`${pi.address}: Read complete after 0s [id=${String(attrs.id ?? "")}]`);
            } else if (pi.before) this.stateSet(st, pi, { ...(strip(pi.cfg) as Attrs), ...pi.before });
            continue;
          }
          const def = RESOURCE_TYPES[pi.type];
          if (pi.action === "noop") {
            if (pi.importing) {
              this.out(`${pi.address}: Importing... [id=${pi.importing}]`, `${pi.address}: Import complete [id=${pi.importing}]`);
              this.stateSet(st, pi, { ...(strip(pi.cfg) as Attrs), ...(pi.before ?? {}) });
              counts.imported += 1;
            } else if (pi.before) this.stateSet(st, pi, { ...(strip(pi.cfg) as Attrs), ...pi.before }, true);
            continue;
          }
          if (pi.hadUnknown) planner.reevaluate(pi);
          const plain = strip(pi.cfg) as Attrs;
          if (def.provider === "random") {
            if (pi.action === "replace" && !destroyOne(pi)) continue;
            this.out(`${pi.address}: Creating...`);
            const attrs = { ...plain, ...(pi.predicted ?? {}) };
            planner.applied.set(pi.address, attrs);
            this.stateSet(st, pi, attrs);
            this.out(`${pi.address}: Creation complete after 0s [id=${String(attrs.id)}]`);
            counts.added += 1;
            if (pi.action === "replace") counts.destroyed += 0;
            continue;
          }
          if (pi.importing) {
            this.out(`${pi.address}: Importing... [id=${pi.importing}]`, `${pi.address}: Import complete [id=${pi.importing}]`);
            this.stateSet(st, pi, { ...plain, ...(pi.before ?? {}) });
            counts.imported += 1;
          }
          if (pi.action === "replace") {
            if (!destroyOne(pi)) continue;
            counts.destroyed += 1;
          }
          const spec = (def.spec as NonNullable<ResourceType["spec"]>)(plain, p.ctx, pi.address, pi.deps);
          const step = diffSpec(engine.world.azure, spec);
          const id = def.id(plain, p.ctx);
          if (pi.action === "create" || pi.action === "replace") {
            this.out(`${pi.address}: Creating...`);
            if (step.action !== "Create") {
              failed.add(pi.address);
              errors.push(diagAt(`A resource with the ID "${id}" already exists - to be managed via Terraform this resource needs to be imported into the State. Please see the resource documentation for "${pi.type}" for more information.`, "", (pi.rb as ResBlock).block.file, (pi.rb as ResBlock).block.line, (pi.rb as ResBlock).within, pi.address));
              continue;
            }
            if (pi.problem) {
              fail(pi, "creating", pi.problem);
              continue;
            }
            const [r] = applySteps(engine, [step], op);
            if (r.status !== "Succeeded") {
              fail(pi, "creating", r.message);
              // A create that failed part-way leaves the object behind: Terraform records it as tainted.
              const partial = def.read?.(p.ctx, id, plain, null);
              if (partial) {
                this.stateSet(st, pi, { ...plain, ...partial });
                const inst = st.resources.find((x) => x.type === pi.type && x.name === pi.name)?.instances.find((x) => (x.index_key ?? null) === pi.index);
                if (inst) inst.status = "tainted";
              }
              continue;
            }
            const attrs = { ...plain, ...(def.read?.(p.ctx, id, plain, null) ?? {}) };
            planner.applied.set(pi.address, attrs);
            this.stateSet(st, pi, attrs);
            this.out(`${pi.address}: Creation complete after ${SECONDS[pi.type] ?? 1}s [id=${String(attrs.id ?? id)}]`);
            counts.added += 1;
          } else if (pi.action === "update") {
            this.out(`${pi.address}: Modifying... [id=${pi.priorId ?? id}]`);
            if (step.action !== "NoChange") {
              if (step.problem || pi.problem) {
                fail(pi, "updating", pi.problem ?? step.problem ?? "");
                continue;
              }
              const [r] = applySteps(engine, [step], op);
              if (r.status !== "Succeeded") {
                fail(pi, "updating", r.message);
                continue;
              }
            }
            const attrs = { ...plain, ...(def.read?.(p.ctx, id, plain, pi.before) ?? {}) };
            planner.applied.set(pi.address, attrs);
            this.stateSet(st, pi, attrs);
            this.out(`${pi.address}: Modifications complete after ${Math.max(1, Math.round((SECONDS[pi.type] ?? 2) / 2))}s [id=${String(attrs.id ?? id)}]`);
            counts.changed += 1;
          }
        } catch (error) {
          if (!(error instanceof TfDiag)) throw error;
          failed.add(pi.address);
          errors.push(error);
        }
      }
    });
    let outputs = new Map<string, unknown>();
    if (!errors.length) {
      try {
        outputs = pis.length && !pis.every((x) => x.action === "delete" && !x.rb) ? planner.outputs() : planner.outputs();
      } catch (error) {
        if (error instanceof TfDiag) errors.push(error);
        else throw error;
      }
    }
    st.outputs = Object.fromEntries([...outputs].map(([k, v]) => [k, { value: strip(v), type: jsonType(strip(v)), ...(top(v).flags.sensitive ? { sensitive: true } : {}) }]));
    if (pis.every((x) => x.action === "delete")) st.outputs = {};
    this.writeState(st, p.state);
    void index;
    for (const e of errors) this.error(e);
    return { ...counts, outputs };
  }

  private persistAfterApply(p: Prepared, _planner: Planner, pis: PI[], refreshed: Map<string, Attrs | null>, _index: StateIndex, outputs: Map<string, unknown>, refreshOnly: boolean, destroy: boolean) {
    const st: TfState = JSON.parse(JSON.stringify(p.state)) as TfState;
    let changed = false;
    for (const [address, attrs] of refreshed) {
      if (attrs === null) {
        this.stateRemove(st, address);
        changed = true;
      } else if (refreshOnly) {
        this.stateSetAttrs(st, address, attrs);
        changed = true;
      }
    }
    for (const pi of pis) if (pi.mode === "data" && pi.before) this.stateSet(st, pi, { ...(strip(pi.cfg) as Attrs), ...pi.before });
    const outs = Object.fromEntries([...outputs].map(([k, v]) => [k, { value: strip(v), type: jsonType(strip(v)), ...(top(v).flags.sensitive ? { sensitive: true } : {}) }]));
    if (!destroy && JSON.stringify(outs) !== JSON.stringify(st.outputs)) {
      st.outputs = outs;
      changed = true;
    }
    if (changed || pis.some((x) => x.mode === "data")) this.writeState(st, p.state);
  }

  private azMessage(verb: string, pi: PI, def: ResourceType, detail: string): string {
    const attrs = ((pi.cfg ? strip(pi.cfg) : pi.before) ?? {}) as Attrs;
    const name = String(attrs.name ?? pi.name);
    const rg = String(attrs.resource_group_name ?? "");
    const sub = this.host.engine.world.azure.subscriptionId;
    const ident = pi.type === "azurerm_resource_group" ? `(Subscription: "${sub}"\nResource Group Name: "${name}")` : rg ? `(Subscription: "${sub}"\nResource Group Name: "${rg}"\n${def.label} Name: "${name}")` : `(${pi.priorId ?? pi.id})`;
    const body = detail.startsWith("performing") ? detail : `performing ${verb === "deleting" ? "Delete" : "CreateOrUpdate"}: unexpected status ${httpStatus(detail)} with error: ${detail}`;
    return `${verb} ${def.label} ${ident}: ${body}`;
  }

  private stateResource(st: TfState, pi: { type: string; name: string; mode: "managed" | "data"; rb: ResBlock | null }): StateResource {
    let res = st.resources.find((r) => r.mode === pi.mode && r.type === pi.type && r.name === pi.name);
    if (!res) {
      res = { mode: pi.mode, type: pi.type, name: pi.name, provider: providerAddr(providerOf(pi.type)), instances: [] };
      if (pi.rb?.count) res.each = "list";
      if (pi.rb?.forEach) res.each = "map";
      st.resources.push(res);
    }
    return res;
  }

  private stateSet(st: TfState, pi: PI, attrs: Attrs, keepStatus = false) {
    const res = this.stateResource(st, pi);
    const deps = [...new Set(pi.deps.map(keyOf))].filter((k) => !k.startsWith("data.")).sort();
    const inst: StateInstance = { ...(pi.index !== null ? { index_key: pi.index } : {}), schema_version: 0, attributes: attrs, sensitive_attributes: [], ...(deps.length ? { dependencies: deps } : {}) };
    const i = res.instances.findIndex((x) => (x.index_key ?? null) === pi.index);
    if (i >= 0) {
      if (keepStatus && res.instances[i].status) inst.status = res.instances[i].status;
      res.instances[i] = inst;
    } else res.instances.push(inst);
  }

  private stateSetAttrs(st: TfState, address: string, attrs: Attrs) {
    for (const res of st.resources) {
      const key = res.mode === "data" ? `data.${res.type}.${res.name}` : `${res.type}.${res.name}`;
      for (const inst of res.instances) if (instAddr(key, inst.index_key) === address) inst.attributes = { ...inst.attributes, ...attrs };
    }
  }

  private stateRemove(st: TfState, address: string) {
    for (const res of st.resources) {
      const key = res.mode === "data" ? `data.${res.type}.${res.name}` : `${res.type}.${res.name}`;
      res.instances = res.instances.filter((inst) => instAddr(key, inst.index_key) !== address);
    }
    st.resources = st.resources.filter((r) => r.instances.length);
  }

  // ---------------------------------------------------------------- import
  private importCmd(args: string[]) {
    let flags: Map<string, string | boolean | string[]>;
    let rest: string[];
    try {
      ({ flags, rest } = parseFlags(args, { var: "multi", "var-file": "multi", input: "bool", "no-color": "bool", lock: "bool", "lock-timeout": "string", config: "string", "allow-missing-config": "bool", parallelism: "string" }));
    } catch (error) {
      return this.error(error as TfDiag);
    }
    if (rest.length !== 2) return this.error(new TfDiag("Invalid number of arguments", "The import command expects two arguments: ADDR ID.\n\nUsage: terraform import [options] ADDR ID"));
    const [address, id] = rest;
    const p = this.prepare(flags, "Import");
    if (!p) return;
    const key = keyOf(address);
    const rb = p.cfg.resources.get(key);
    if (!rb || rb.mode !== "managed") return this.error(new TfDiag("resource address \"" + address + "\" does not exist in the configuration.", `Before importing this resource, please create its configuration in the root module. For example:\n\nresource "${key.split(".")[0]}" "${key.split(".")[1] ?? "name"}" {\n  # (resource arguments)\n}`));
    const def = rb.def as ResourceType;
    if (def.provider !== "azurerm" || !def.read) return this.error(new TfDiag("Resource type doesn't support import", `${rb.type} can't be imported.`));
    const index = new StateIndex(p.state);
    if (index.get(address)) return this.error(new TfDiag("Resource already managed by Terraform", `Terraform is already managing a remote object for ${address}. To import to this address you must first remove the existing object from the state.`));
    if (def.importPattern && !def.importPattern.test(id)) return this.error(new TfDiag(`parsing "${id}"`, `The ID isn't a valid ${def.label} ID. Expected something like:\n  ${def.importExample ?? ""}`));
    this.out(`${address}: Importing from ID "${id}"...`);
    const attrs = def.read(p.ctx, id, null, null);
    if (!attrs) return this.error(new TfDiag("Cannot import non-existent remote object", `While attempting to import an existing object to "${address}", the provider detected that no object exists with the given id. Only pre-existing objects can be imported; check that the id is correct and that it is associated with the provider's configured region or endpoint, or use "terraform apply" to create a new remote object for this resource.`));
    this.out(`${address}: Import prepared!`, `  Prepared ${rb.type} for import`, `${address}: Refreshing state... [id=${String(attrs.id)}]`);
    const st: TfState = JSON.parse(JSON.stringify(p.state)) as TfState;
    const m = /\[(.*)\]$/.exec(address);
    const idx = m ? (/^\d+$/.test(m[1]) ? Number(m[1]) : (JSON.parse(m[1]) as string)) : null;
    this.stateSet(st, { address, key, type: rb.type, name: rb.name, mode: "managed", index: idx, rb, deps: [] } as unknown as PI, attrs);
    if (!this.writeState(st, p.state)) return;
    this.out("", "Import successful!", "", "The resources that were imported are shown above. These resources are now in", "your Terraform state and will henceforth be managed by Terraform.", "");
  }

  // ------------------------------------------------------------ output/show
  private output(args: string[]) {
    let flags: Map<string, string | boolean | string[]>;
    let rest: string[];
    try {
      ({ flags, rest } = parseFlags(args, { json: "bool", raw: "bool", "no-color": "bool", state: "string" }));
    } catch (error) {
      return this.error(error as TfDiag);
    }
    const st = this.readState();
    if (!st) return;
    const outs = st.outputs;
    if (rest.length) {
      const o = outs[rest[0]];
      if (!o) return this.error(new TfDiag(`Output "${rest[0]}" not found`, "The output variable requested could not be found in the state file. If you recently added this to your configuration, be sure to run `terraform apply`, since the state won't be updated with new output variables until that command is run."));
      if (flags.get("json")) return this.out(JSON.stringify(o.value));
      if (flags.get("raw")) {
        if (typeof o.value === "object" && o.value !== null) return this.error(new TfDiag("Unsupported value for raw output", `The -raw option only supports strings, numbers, and boolean values, but output value "${rest[0]}" is ${Array.isArray(o.value) ? "a tuple" : "an object"}.\n\nUse the -json option for machine-readable representations of output values that have complex types.`));
        return this.out(String(o.value));
      }
      return this.out(hclValue(o.value));
    }
    const names = Object.keys(outs).sort();
    if (flags.get("json")) {
      this.out(JSON.stringify(Object.fromEntries(names.map((n) => [n, { sensitive: Boolean(outs[n].sensitive), type: outs[n].type, value: outs[n].value }])), null, 2));
      return;
    }
    if (!names.length) {
      this.out(...diagBox("Warning", new TfDiag("No outputs found", "The state file either has no outputs defined, or all the defined outputs are empty. Please define an output in your configuration with the `output` keyword and run `terraform refresh` for it to become available. If you are using interpolation, please verify the interpolated value is not empty. You can use the `terraform console` command to assist."), this.files));
      return;
    }
    for (const n of names) this.out(`${n} = ${outs[n].sensitive ? "<sensitive>" : hclValue(outs[n].value)}`);
  }

  private show(args: string[]) {
    let flags: Map<string, string | boolean | string[]>;
    let rest: string[];
    try {
      ({ flags, rest } = parseFlags(args, { json: "bool", "no-color": "bool" }));
    } catch (error) {
      return this.error(error as TfDiag);
    }
    if (rest.length) {
      const name = rest[0].replace(/^\.[\\/]/, "");
      const text = this.host.files.read(name);
      if (text === null) return this.error(new TfDiag("Failed to read the given file as a state or plan file", `${name}: the file doesn't exist in C:\\Lab.`));
      try {
        const saved = JSON.parse(text) as SavedPlan;
        if (saved.lab_tfplan === 1) return this.out(...saved.lines.filter((l) => !/: (Refreshing state|Reading|Read complete)/.test(l)));
      } catch {
        // fall through
      }
    }
    const st = this.readState();
    if (!st) return;
    if (flags.get("json")) return this.out(JSON.stringify({ format_version: "1.0", terraform_version: TERRAFORM_VERSION, values: { outputs: st.outputs, root_module: { resources: st.resources.flatMap((r) => r.instances.map((i) => ({ address: instAddr(r.mode === "data" ? `data.${r.type}.${r.name}` : `${r.type}.${r.name}`, i.index_key), mode: r.mode, type: r.type, name: r.name, values: i.attributes }))) } } }));
    if (!st.resources.length && !Object.keys(st.outputs).length) return this.out("No state.");
    for (const res of st.resources) {
      const key = res.mode === "data" ? `data.${res.type}.${res.name}` : `${res.type}.${res.name}`;
      for (const inst of res.instances) this.out(...this.stateBlock(res, key, inst), "");
    }
    if (Object.keys(st.outputs).length) {
      this.out("", "Outputs:", "");
      for (const [k, o] of Object.entries(st.outputs).sort(([a], [b]) => a.localeCompare(b))) this.out(`${k} = ${o.sensitive ? "(sensitive value)" : hclValue(o.value)}`);
    }
  }

  private stateBlock(res: StateResource, key: string, inst: StateInstance): string[] {
    const def = res.mode === "data" ? DATA_TYPES[res.type] : RESOURCE_TYPES[res.type];
    const sensitive = new Set([...(def?.sensitiveAttrs ?? []), ...Object.entries(def?.args ?? {}).filter(([, a]) => a.sensitive).map(([k]) => k)]);
    const schema = def ? ({ args: def.args, blocks: (def as ResourceType).blocks } as { args: Record<string, unknown>; blocks?: Record<string, BlockDef> }) : null;
    const body = objectLines(1, " ", inst.attributes, schema, { sensitive, skipEmpty: true }).map((l) => l.slice(4));
    return [`# ${instAddr(key, inst.index_key)}:${inst.status === "tainted" ? " (tainted)" : ""}`, `${res.mode === "data" ? "data" : "resource"} "${res.type}" "${res.name}" {`, ...body, "}"];
  }

  // ------------------------------------------------------------------ state
  private stateCmd(args: string[]) {
    const [sub, ...rest] = args;
    const st = this.readState();
    if (!st) return;
    const index = new StateIndex(st);
    switch (sub) {
      case "list": {
        const filters = rest.filter((r) => !r.startsWith("-"));
        for (const address of [...index.entries.keys()].sort()) if (!filters.length || filters.some((f) => address === f || keyOf(address) === f || address.startsWith(`${f}.`))) this.out(address);
        return;
      }
      case "show": {
        if (!rest[0]) return this.error(new TfDiag("Exactly one argument expected", "Usage: terraform state show [options] ADDRESS"));
        const e = index.get(rest[0]);
        if (!e) return this.error(new TfDiag("No instance found for the given address!", "This command requires that the address references one specific instance. To view the available instances, use \"terraform state list\". Please modify the address to reference a specific instance."));
        return this.out(...this.stateBlock(e.res, keyOf(e.address), e.inst));
      }
      case "rm": {
        if (!rest.length) return this.error(new TfDiag("Invalid target address", "At least one address is required.\n\nUsage: terraform state rm [options] ADDRESS..."));
        const next: TfState = JSON.parse(JSON.stringify(st)) as TfState;
        let n = 0;
        for (const a of rest.filter((r) => !r.startsWith("-"))) {
          const matches = [...index.entries.keys()].filter((x) => x === a || keyOf(x) === a);
          if (!matches.length) return this.error(new TfDiag("Invalid target address", `No matching objects found. To view the available instances, use "terraform state list". Please modify the address to reference a specific instance.`));
          for (const m of matches) {
            this.stateRemove(next, m);
            this.out(`Removed ${m}`);
            n += 1;
          }
        }
        if (this.writeState(next, st)) this.out(`Successfully removed ${n} resource instance(s).`);
        return;
      }
      case "mv": {
        const [from, to] = rest.filter((r) => !r.startsWith("-"));
        if (!from || !to) return this.error(new TfDiag("Exactly two arguments expected", "Usage: terraform state mv [options] SOURCE DESTINATION"));
        const e = index.get(from);
        if (!e) return this.error(new TfDiag("Invalid source address", `Cannot move ${from}: does not match anything in the current state.`));
        if (index.get(to)) return this.error(new TfDiag("Invalid target address", `Cannot move to ${to}: there is already a resource instance at that address in the current state.`));
        const m = /^([a-z0-9_]+)\.([A-Za-z0-9_-]+)(?:\[(.+)\])?$/.exec(to);
        if (!m || m[1] !== e.res.type) return this.error(new TfDiag("Invalid state move request", `Cannot move ${from} to ${to}: resource types don't match.`));
        const next: TfState = JSON.parse(JSON.stringify(st)) as TfState;
        this.stateRemove(next, from);
        const idx = m[3] === undefined ? null : /^\d+$/.test(m[3]) ? Number(m[3]) : (JSON.parse(m[3]) as string);
        const pi = { address: to, key: keyOf(to), type: m[1], name: m[2], mode: "managed", index: idx, rb: null, deps: (e.inst.dependencies ?? []).map((d) => d) } as unknown as PI;
        this.stateSet(next, pi, e.inst.attributes);
        if (this.writeState(next, st)) this.out(`Move "${from}" to "${to}"`, "Successfully moved 1 object(s).");
        return;
      }
      case "pull":
        return this.out(this.host.files.read(STATE_FILE) ?? JSON.stringify(emptyState(), null, 2));
      default:
        this.out("Usage: terraform [global options] state <subcommand> [options] [args]", "", "Subcommands:", "    list                List resources in the state", "    mv                  Move an item in the state", "    pull                Pull current state and output to stdout", "    rm                  Remove instances from the state", "    show                Show a resource in the state");
        if (sub) this.code = 1;
    }
  }

  private taint(args: string[], taint: boolean) {
    const address = args.find((a) => !a.startsWith("-"));
    if (!address) return this.error(new TfDiag("Invalid number of arguments", `The ${taint ? "taint" : "untaint"} command expects exactly one argument: the address of the resource instance.`));
    const st = this.readState();
    if (!st) return;
    const next: TfState = JSON.parse(JSON.stringify(st)) as TfState;
    const e = new StateIndex(next).get(address);
    if (!e) return this.error(new TfDiag("No such resource instance", `There is no resource instance in the state with the address ${address}. If the resource configuration has just been added, you must run "terraform apply" once to create the corresponding instance(s) before they can be tainted.`));
    if (taint) e.inst.status = "tainted";
    else if (e.inst.status !== "tainted") return this.error(new TfDiag("Resource instance is not tainted", `Resource instance ${address} is not currently tainted, and so it cannot be untainted.`));
    else delete e.inst.status;
    if (this.writeState(next, st)) this.out(taint ? `Resource instance ${address} has been marked as tainted.` : `Resource instance ${address} has been successfully untainted.`);
  }

  private version() {
    this.out(`Terraform v${TERRAFORM_VERSION}`, "on windows_amd64");
    for (const [name, sel] of [...readLock(this.host.files.read(LOCK_FILE))].sort(([a], [b]) => a.localeCompare(b))) this.out(`+ provider registry.terraform.io/hashicorp/${name} v${sel.version}`);
  }

  private providers() {
    const cfg = this.load();
    if (!cfg) {
      if (!this.stderr.length) this.noConfig("Providers");
      return;
    }
    const req = [...requiredProviders(cfg)].sort(([a], [b]) => a.localeCompare(b));
    this.out("", "Providers required by configuration:", ".");
    req.forEach(([name, c], i) => this.out(`${i === req.length - 1 ? "└──" : "├──"} provider[registry.terraform.io/hashicorp/${name}]${c ? ` ${c}` : ""}`));
    const st = this.readState();
    const inState = [...new Set((st?.resources ?? []).map((r) => providerOf(r.type)))].sort();
    if (inState.length) this.out("", "Providers required by state:", "", ...inState.map((p) => `    provider[registry.terraform.io/hashicorp/${p}]`), "");
  }
}

function loadOnlyParse(name: string, content: string) {
  const { diags } = /\.tfvars$/i.test(name) ? { diags: [] as TfDiag[] } : loadConfig([{ name, content }]);
  const syntax = diags.find((d) => /Invalid|Unterminated|Missing|Argument or block|Unclosed/.test(d.summary));
  if (syntax) throw syntax;
}

const pick = (o: Attrs, keys: string[]): Attrs => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
const isBlockValue = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every((x) => isObject(x));
const normalizeForCompare = (v: unknown): unknown => {
  const x = strip(v);
  if (x === undefined || x === null || x === "" || (Array.isArray(x) && !x.length)) return null;
  if (Array.isArray(x)) return [...x].map(String).sort();
  if (typeof x === "number") return String(x);
  return x;
};
function isSensitiveAttr(type: string, k: string): boolean {
  const def = RESOURCE_TYPES[type];
  return Boolean(def?.sensitiveAttrs?.includes(k) || def?.args[k]?.sensitive);
}
/** An output for "Changes to Outputs": unknown anywhere inside means (known after apply). */
function outputDisplay(v: unknown): unknown {
  const t = top(v);
  if (t.flags.sensitive) return new Mark(null, false, true);
  return v;
}

export interface TfPlanSummary {
  error: string | null;
  changes: { address: string; action: string; id: string }[];
}

/** Plan the configuration in C:\Lab without printing anything (for exercise checks). */
export function terraformPlanSummary(engine: LabEngine, files: { list(): { name: string; content: string }[]; read(name: string): string | null }): TfPlanSummary {
  const run = new TerraformRun({
    engine,
    files: { list: () => files.list(), read: (n) => files.read(n), write: () => ({ ok: false, error: "The check doesn't write files." }), remove: () => false },
    env: (n) => (n === "ARM_SUBSCRIPTION_ID" ? engine.world.azure.subscriptionId : null),
    inLab: true,
  });
  return run.summary();
}

/** Run one terraform command line in C:\Lab. */
export function runTerraform(host: TfHost, argv: string[]): TfResult {
  const run = new TerraformRun(host);
  try {
    run.main(argv);
  } catch (error) {
    if (error instanceof TfDiag) run.error(error);
    else {
      run.stderr.push(`Error: ${(error as Error).message}`);
      run.code = 1;
    }
  }
  return { stdout: run.stdout, stderr: run.stderr, exitCode: run.code };
}
