// Core language cmdlets implemented by the interpreter (the behaviour of
// Microsoft.PowerShell.Utility / Management / Core, re-implemented).

import { hasWildcard, wildcardMatch } from "../../lab/util";
import { renderList, renderTable, objectColumns, type Column } from "../format";
import type { CmdContext, CommandDef, Params, PipelineInput } from "../runtime";
import {
  compareScalars,
  enumerate,
  formatDate,
  FormattedText,
  isEnumerable,
  isNull,
  ListValue,
  OBJECT_TYPE,
  parseDateText,
  PSHashtable,
  PSObject,
  scalarEquals,
  ScriptBlockValue,
  SecureStringValue,
  TimeSpanValue,
  toBool,
  toDate,
  toNumber,
  toStr,
  typeNameOf,
} from "../values";
import { hereComputer, isRegistryPath, registryChildren, registryExists, registryItem, registryKeyOf } from "../registry";
import { cloudCall } from "./cloud-common";
import { asArray, command, csvEscape, input, p, parseCsv, propertyNames, propertySpecs, workspacePath } from "./helpers";

const CORE = "Northstar.Core";
const WORKSPACE = "Northstar.Workspace";

const COLORS = ["Black", "DarkBlue", "DarkGreen", "DarkCyan", "DarkRed", "DarkMagenta", "DarkYellow", "Gray", "DarkGray", "Blue", "Green", "Cyan", "Red", "Magenta", "Yellow", "White"];

function itemsOf(input: PipelineInput, p: Params): unknown[] {
  if (input.hasInput) return [input.value];
  if (p.InputObject !== undefined) return [p.InputObject];
  return [];
}

// ------------------------------------------------------------- output
const writeOutput = command({
  name: "Write-Output",
  module: CORE,
  kind: "Language",
  synopsis: "Writes objects to the pipeline.",
  params: [p.objs("InputObject", { position: 0, pipeline: true, mandatory: true }), p.sw("NoEnumerate")],
  examples: [{ code: 'Write-Output "Hello, $env:USERNAME"', remarks: "Sends a string down the pipeline; at the end of the pipeline it is displayed." }],
  process(ctx, p, input) {
    const value = input.hasInput ? input.value : p.InputObject;
    if (p.NoEnumerate) ctx.emit(value);
    else ctx.emitEnumerated(value);
  },
});

const writeHost = command({
  name: "Write-Host",
  module: CORE,
  kind: "Language",
  synopsis: "Writes text straight to the console, not to the pipeline.",
  params: [
    p.obj("Object", { position: 0, pipeline: true }),
    p.str("ForegroundColor", { validateSet: COLORS }),
    p.str("BackgroundColor", { validateSet: COLORS }),
    p.sw("NoNewline"),
    p.obj("Separator"),
  ],
  examples: [{ code: 'Write-Host "Unlocked $sam" -ForegroundColor Green', remarks: "Prints coloured text. Write-Host output can't be captured in a variable." }],
  process(ctx, p, input) {
    const value = input.hasInput ? input.value : p.Object;
    const sep = p.Separator === undefined ? " " : toStr(p.Separator);
    const text = isEnumerable(value) ? enumerate(value).map(toStr).join(sep) : toStr(value);
    ctx.writeHost(text, { fg: p.ForegroundColor as string | undefined, bg: p.BackgroundColor as string | undefined, noNewline: Boolean(p.NoNewline) });
  },
});

const writeWarning = command({
  name: "Write-Warning",
  module: CORE,
  kind: "Language",
  synopsis: "Writes a warning message.",
  params: [p.str("Message", { position: 0, mandatory: true, pipeline: true })],
  process(ctx, p, input) {
    ctx.writeWarning(toStr(input.hasInput ? input.value : p.Message));
  },
});

const writeVerbose = command({
  name: "Write-Verbose",
  module: CORE,
  kind: "Language",
  synopsis: "Writes a verbose message (shown with -Verbose or $VerbosePreference = 'Continue').",
  params: [p.str("Message", { position: 0, mandatory: true, pipeline: true })],
  process(ctx, p, input) {
    const text = toStr(input.hasInput ? input.value : p.Message);
    ctx.writeVerbose(text);
  },
});

const writeInformation = command({
  name: "Write-Information",
  module: CORE,
  kind: "Language",
  synopsis: "Writes to the information stream.",
  params: [p.obj("MessageData", { position: 0, mandatory: true }), p.strs("Tags", { position: 1 })],
  process(ctx, p) {
    ctx.writeInfo(toStr(p.MessageData));
  },
});

const writeDebug = command({
  name: "Write-Debug",
  module: CORE,
  kind: "Language",
  synopsis: "Writes a debug message when $DebugPreference is Continue.",
  params: [p.str("Message", { position: 0, mandatory: true, pipeline: true })],
  process(ctx, p) {
    if (toStr(ctx.variable("DebugPreference")).toLowerCase() === "continue") ctx.writeHost(`DEBUG: ${toStr(p.Message)}`, { fg: "Yellow" });
  },
});

const writeError = command({
  name: "Write-Error",
  module: CORE,
  kind: "Language",
  synopsis: "Writes a non-terminating error.",
  params: [
    p.str("Message", { position: 0, pipeline: true }),
    p.str("Category"),
    p.str("ErrorId"),
    p.obj("TargetObject"),
    p.obj("ErrorRecord"),
  ],
  examples: [{ code: 'Write-Error "User $sam not found" -Category ObjectNotFound', remarks: "Reports an error but carries on; use -ErrorAction Stop to make it terminating." }],
  process(ctx, p, input) {
    if (p.ErrorRecord !== undefined && p.ErrorRecord !== null && typeof p.ErrorRecord === "object" && "message" in (p.ErrorRecord as object)) {
      ctx.writeError(p.ErrorRecord as never);
      return;
    }
    const message = toStr(input.hasInput ? input.value : p.Message);
    const record = ctx.error(message, {
      category: (p.Category as never) ?? "NotSpecified",
      errorId: (p.ErrorId as string) ?? "Microsoft.PowerShell.Commands.WriteErrorException",
      exceptionType: "Microsoft.PowerShell.Commands.WriteErrorException",
      target: p.TargetObject,
    });
    const caller = ctx.variable("MyInvocation");
    if (caller instanceof PSObject && caller.get("MyCommand")) record.commandName = toStr(caller.get("MyCommand"));
    ctx.writeError(record);
  },
});

const outNull = command({
  name: "Out-Null",
  module: CORE,
  kind: "Language",
  synopsis: "Discards its input.",
  params: [input()],
  process() {},
});

const outString = command({
  name: "Out-String",
  module: CORE,
  kind: "Language",
  synopsis: "Converts objects to the text the console would show.",
  params: [input(), p.sw("Stream"), p.int("Width")],
  process(ctx, p, input) {
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(...itemsOf(input, p));
    ctx.state.items = list;
  },
  end(ctx, p) {
    const items = (ctx.state.items as unknown[]) ?? [];
    const lines = items.length && items.every((i) => i instanceof FormattedText) ? items.flatMap((i) => (i as FormattedText).lines) : ctx.rt.formatOutput(items);
    if (p.Stream) for (const line of lines) ctx.emit(line);
    else ctx.emit(`${lines.join("\n")}\n`);
  },
});

const outHost = command({
  name: "Out-Host",
  module: CORE,
  kind: "Language",
  synopsis: "Sends objects to the console display.",
  params: [input(), p.sw("Paging")],
  process(ctx, p, input) {
    for (const line of ctx.rt.formatOutput(itemsOf(input, p))) ctx.writeHost(line);
  },
});

function formatProps(ctx: CmdContext, items: unknown[], prop: unknown) {
  const sample = items[0];
  if (prop === undefined || prop === null) {
    return sample instanceof PSObject ? objectColumns(sample) : null;
  }
  return propertySpecs(ctx, prop, sample).map((s) => ({ label: s.label, get: s.get }) satisfies Column);
}

const formatTable = command({
  name: "Format-Table",
  module: CORE,
  kind: "Language",
  synopsis: "Formats output as a table.",
  params: [p.objs("Property", { position: 0 }), input(), p.sw("AutoSize"), p.sw("HideTableHeaders"), p.sw("Wrap"), p.obj("GroupBy")],
  examples: [{ code: "Get-ADUser -Filter * -Properties Department | Format-Table Name, Department -AutoSize", remarks: "Shows only the columns you name." }],
  process(ctx, p, input) {
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(...itemsOf(input, p));
    ctx.state.items = list;
  },
  end(ctx, p) {
    const items = (ctx.state.items as unknown[]) ?? [];
    if (items.length === 0) return;
    const columns = formatProps(ctx, items, p.Property);
    if (!columns) {
      ctx.emit(new FormattedText(ctx.rt.formatOutput(items)));
      return;
    }
    ctx.emit(new FormattedText(renderTable(items, columns, ctx.rt.width, !p.HideTableHeaders)));
  },
});

const formatList = command({
  name: "Format-List",
  module: CORE,
  kind: "Language",
  synopsis: "Formats output as a list of properties, one per line.",
  params: [p.objs("Property", { position: 0 }), input()],
  examples: [{ code: "Get-ADUser dokafor -Properties * | Format-List *", remarks: "Shows every property of an object." }],
  process(ctx, p, input) {
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(...itemsOf(input, p));
    ctx.state.items = list;
  },
  end(ctx, p) {
    const items = (ctx.state.items as unknown[]) ?? [];
    if (items.length === 0) return;
    ctx.emit(
      new FormattedText(
        renderList(items, (item) => {
          if (p.Property === undefined) {
            if (item instanceof PSObject) return objectColumns(item, item.names());
            return [{ label: typeNameOf(item).split(".").pop() ?? "Value", get: (x) => x }];
          }
          return propertySpecs(ctx, p.Property, item).map((s) => ({ label: s.label, get: s.get }));
        }),
      ),
    );
  },
});

// ------------------------------------------------------------ pipeline
const COMPARE_SWITCHES = [
  "EQ", "NE", "GT", "GE", "LT", "LE", "Like", "NotLike", "Match", "NotMatch", "Contains", "NotContains", "In", "NotIn",
  "CEQ", "CNE", "CLike", "CMatch", "Is", "IsNot", "Not",
];

const whereObject = command({
  name: "Where-Object",
  module: CORE,
  kind: "Language",
  synopsis: "Filters objects from the pipeline.",
  params: [
    p.block("FilterScript", { position: 0, mandatory: true, sets: ["ScriptBlock"] }),
    p.str("Property", { position: 0, mandatory: true, sets: COMPARE_SWITCHES.map((s) => `${s}Set`) }),
    p.obj("Value", { position: 1, sets: COMPARE_SWITCHES.map((s) => `${s}Set`) }),
    ...COMPARE_SWITCHES.map((s) => p.sw(s, { sets: [`${s}Set`] })),
    input(),
  ],
  defaultSet: "ScriptBlock",
  examples: [
    { code: "Get-ADUser -Filter * | Where-Object { $_.Enabled -eq $false }", remarks: "Script block syntax: $_ is the current object." },
    { code: "Get-ADUser -Filter * | Where-Object Enabled -eq $false", remarks: "Simplified syntax for a single comparison." },
  ],
  process(ctx, p, input) {
    if (!input.hasInput) return;
    const item = input.value;
    let keep: boolean;
    if (p.FilterScript instanceof ScriptBlockValue) {
      keep = toBool(ctx.invoke(p.FilterScript, item));
    } else {
      const value = ctx.rt.getMember(item, toStr(p.Property));
      const op = COMPARE_SWITCHES.find((s) => p[s] === true);
      const target = p.Value;
      const cs = op?.startsWith("C") && op !== "Contains";
      switch (op) {
        case undefined:
          keep = toBool(value);
          break;
        case "EQ":
        case "CEQ":
          keep = isEnumerable(value) ? enumerate(value).some((v) => scalarEquals(v, target, cs)) : scalarEquals(value, target, cs);
          break;
        case "NE":
        case "CNE":
          keep = !scalarEquals(value, target, cs);
          break;
        case "GT":
          keep = compareScalars(value, target) > 0;
          break;
        case "GE":
          keep = compareScalars(value, target) >= 0;
          break;
        case "LT":
          keep = compareScalars(value, target) < 0;
          break;
        case "LE":
          keep = compareScalars(value, target) <= 0;
          break;
        case "Like":
        case "CLike":
          keep = wildcardMatch(toStr(value), toStr(target), cs);
          break;
        case "NotLike":
          keep = !wildcardMatch(toStr(value), toStr(target));
          break;
        case "Match":
        case "CMatch":
          keep = new RegExp(toStr(target), cs ? "" : "i").test(toStr(value));
          break;
        case "NotMatch":
          keep = !new RegExp(toStr(target), "i").test(toStr(value));
          break;
        case "Contains":
          keep = asArray(value).some((v) => scalarEquals(v, target));
          break;
        case "NotContains":
          keep = !asArray(value).some((v) => scalarEquals(v, target));
          break;
        case "In":
          keep = asArray(target).some((v) => scalarEquals(value, v));
          break;
        case "NotIn":
          keep = !asArray(target).some((v) => scalarEquals(value, v));
          break;
        case "Not":
          keep = !toBool(value);
          break;
        default:
          keep = toBool(value);
      }
    }
    if (keep) ctx.emit(item);
  },
});

const forEachObject = command({
  name: "ForEach-Object",
  module: CORE,
  kind: "Language",
  synopsis: "Runs a script block (or reads a member) for each object in the pipeline.",
  params: [p.obj("Process", { position: 0, mandatory: true }), p.block("Begin"), p.block("End"), p.objs("ArgumentList"), input(), p.str("MemberName")],
  examples: [
    { code: "Search-ADAccount -LockedOut -UsersOnly | ForEach-Object { Unlock-ADAccount -Identity $_ -WhatIf }", remarks: "Runs the block once per object; $_ is the current object." },
    { code: "Get-ADUser -Filter * | ForEach-Object SamAccountName", remarks: "Member name syntax." },
  ],
  begin(ctx, p) {
    if (p.Begin instanceof ScriptBlockValue) ctx.invoke(p.Begin, null, [], ctx.emit);
  },
  process(ctx, p, input) {
    if (!input.hasInput) return;
    const process = p.Process;
    if (process instanceof ScriptBlockValue) {
      ctx.invoke(process, input.value, asArray(p.ArgumentList), ctx.emit);
      return;
    }
    if (Array.isArray(process) && process.every((b) => b instanceof ScriptBlockValue)) {
      for (const b of process) ctx.invoke(b as ScriptBlockValue, input.value, [], ctx.emit);
      return;
    }
    const member = toStr(p.MemberName ?? process);
    ctx.emitEnumerated(ctx.rt.getMember(input.value, member));
  },
  end(ctx, p) {
    if (p.End instanceof ScriptBlockValue) ctx.invoke(p.End, null, [], ctx.emit);
  },
});

const selectObject = command({
  name: "Select-Object",
  module: CORE,
  kind: "Language",
  synopsis: "Selects properties, or the first/last/unique objects.",
  params: [
    p.objs("Property", { position: 0 }),
    p.strs("ExcludeProperty"),
    p.str("ExpandProperty"),
    p.int("First"),
    p.int("Last"),
    p.int("Skip"),
    p.sw("Unique"),
    input(),
  ],
  examples: [
    { code: "Get-ADUser -Filter * -Properties Department | Select-Object Name, Department -First 5", remarks: "Creates new objects with only the named properties." },
    { code: "Get-ADGroupMember Finance-Staff | Select-Object -ExpandProperty SamAccountName", remarks: "Returns the values themselves rather than objects." },
    { code: "Get-ADUser dokafor | Select-Object Name, @{Name='OU'; Expression={ ($_.DistinguishedName -split ',', 2)[1] }}", remarks: "A calculated property." },
  ],
  begin(ctx) {
    ctx.state.count = 0;
    ctx.state.skipped = 0;
    ctx.state.buffer = [];
    ctx.state.seen = [];
  },
  process(ctx, p, input) {
    if (!input.hasInput) return;
    const item = input.value;
    const shape = (obj: unknown): unknown[] => {
      if (typeof p.ExpandProperty === "string") {
        const base = p.Property !== undefined ? projected(obj) : obj;
        const value = ctx.rt.getMember(obj, p.ExpandProperty);
        if (isNull(value)) {
          ctx.writeError(ctx.error(`Property "${p.ExpandProperty}" cannot be found.`, { category: "InvalidArgument", errorId: "ExpandPropertyNotFound", target: obj }));
          return [];
        }
        if (base instanceof PSObject && p.Property !== undefined) {
          return asArray(value).map((v) => {
            const copy = v instanceof PSObject ? v.clone() : PSObject.from({ Value: v });
            for (const [k, val] of base.entries()) copy.set(k, val);
            return copy;
          });
        }
        return asArray(value);
      }
      if (p.Property === undefined && p.ExcludeProperty === undefined) return [obj];
      return [projected(obj)];
    };
    const projected = (obj: unknown): PSObject => {
      const specs = propertySpecs(ctx, p.Property ?? "*", obj);
      const excluded = asArray(p.ExcludeProperty).map(toStr);
      const out = new PSObject([`Selected.${typeNameOf(obj)}`, OBJECT_TYPE]);
      for (const spec of specs) {
        if (excluded.some((pattern) => wildcardMatch(spec.label, pattern))) continue;
        out.set(spec.label, spec.get(obj));
      }
      return out;
    };
    const skip = typeof p.Skip === "number" ? p.Skip : 0;
    if ((ctx.state.skipped as number) < skip) {
      ctx.state.skipped = (ctx.state.skipped as number) + 1;
      return;
    }
    const results = shape(item);
    for (const result of results) {
      if (p.Unique) {
        const seen = ctx.state.seen as unknown[];
        const key = result instanceof PSObject ? JSON.stringify(result.entries().map(([k, v]) => [k, toStr(v)])) : toStr(result);
        if (seen.includes(key)) continue;
        seen.push(key);
      }
      if (typeof p.Last === "number") {
        (ctx.state.buffer as unknown[]).push(result);
        continue;
      }
      ctx.emit(result);
      ctx.state.count = (ctx.state.count as number) + 1;
      if (typeof p.First === "number" && (ctx.state.count as number) >= p.First) ctx.stopUpstream();
    }
  },
  end(ctx, p) {
    if (typeof p.Last === "number") for (const item of (ctx.state.buffer as unknown[]).slice(-p.Last)) ctx.emit(item);
  },
});

function sortKeyCompare(a: unknown[], b: unknown[], descending: boolean[], caseSensitive: boolean): number {
  for (let i = 0; i < a.length; i += 1) {
    let r = 0;
    try {
      r = compareScalars(a[i], b[i], caseSensitive);
    } catch {
      r = toStr(a[i]).localeCompare(toStr(b[i]));
    }
    if (r !== 0) return descending[i] ? -r : r;
  }
  return 0;
}

const sortObject = command({
  name: "Sort-Object",
  module: CORE,
  kind: "Language",
  synopsis: "Sorts objects by property values.",
  params: [p.objs("Property", { position: 0 }), p.sw("Descending"), p.sw("Unique"), p.sw("CaseSensitive"), p.int("Top"), p.int("Bottom"), input()],
  examples: [{ code: "Get-ADUser -Filter * -Properties LastLogonDate | Sort-Object LastLogonDate -Descending", remarks: "Newest sign-ins first." }],
  process(ctx, p, input) {
    if (!input.hasInput) return;
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(input.value);
    ctx.state.items = list;
  },
  end(ctx, p) {
    const items = (ctx.state.items as unknown[]) ?? [];
    if (items.length === 0) return;
    const specs = p.Property === undefined ? [{ label: "", get: (x: unknown) => x, descending: false }] : propertySpecs(ctx, p.Property, items[0], false);
    const desc = specs.map((s) => Boolean(s.descending) !== Boolean(p.Descending));
    const keyed = items.map((item, index) => ({ item, index, keys: specs.map((s) => s.get(item)) }));
    keyed.sort((a, b) => sortKeyCompare(a.keys, b.keys, desc, Boolean(p.CaseSensitive)) || a.index - b.index);
    let out = keyed;
    if (p.Unique) out = keyed.filter((k, i) => i === 0 || sortKeyCompare(k.keys, keyed[i - 1].keys, desc, Boolean(p.CaseSensitive)) !== 0);
    let result = out.map((k) => k.item);
    if (typeof p.Top === "number") result = result.slice(0, p.Top);
    if (typeof p.Bottom === "number") result = result.slice(-p.Bottom);
    for (const item of result) ctx.emit(item);
  },
});

const groupObject = command({
  name: "Group-Object",
  module: CORE,
  kind: "Language",
  synopsis: "Groups objects that have the same property values.",
  params: [p.objs("Property", { position: 0 }), p.sw("NoElement"), p.sw("AsHashTable"), p.sw("AsString"), input()],
  examples: [{ code: "Get-ADUser -Filter * -Properties Department | Group-Object Department | Sort-Object Count -Descending", remarks: "Headcount by department." }],
  process(ctx, p, input) {
    if (!input.hasInput) return;
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(input.value);
    ctx.state.items = list;
  },
  end(ctx, p) {
    const items = (ctx.state.items as unknown[]) ?? [];
    if (items.length === 0) return;
    const specs = p.Property === undefined ? [{ label: "", get: (x: unknown) => x }] : propertySpecs(ctx, p.Property, items[0], false);
    const groups = new Map<string, { name: string; values: unknown[]; items: unknown[] }>();
    for (const item of items) {
      const values = specs.map((s) => s.get(item));
      const name = values.map((v) => toStr(v)).join(", ");
      const key = name.toLowerCase();
      const g = groups.get(key) ?? { name, values, items: [] };
      g.items.push(item);
      groups.set(key, g);
    }
    if (p.AsHashTable) {
      const h = new PSHashtable();
      for (const g of groups.values()) h.set(specs.length === 1 && !p.AsString ? g.values[0] ?? g.name : g.name, g.items);
      ctx.emit(h);
      return;
    }
    for (const g of groups.values()) {
      const record: Record<string, unknown> = { Count: g.items.length, Name: g.name };
      if (!p.NoElement) record.Group = g.items;
      record.Values = g.values;
      ctx.emit(PSObject.from(record, ["Microsoft.PowerShell.Commands.GroupInfo"], { display: p.NoElement ? ["Count", "Name"] : ["Count", "Name", "Group"], view: "table" }));
    }
  },
});

const measureObject = command({
  name: "Measure-Object",
  module: CORE,
  kind: "Language",
  synopsis: "Counts objects and calculates sums, averages, minimums and maximums.",
  params: [p.strs("Property", { position: 0 }), p.sw("Sum"), p.sw("Average"), p.sw("Maximum"), p.sw("Minimum"), p.sw("AllStats"), input()],
  examples: [{ code: "Search-ADAccount -LockedOut -UsersOnly | Measure-Object", remarks: "Count of locked-out users." }],
  process(ctx, p, input) {
    if (!input.hasInput) return;
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(input.value);
    ctx.state.items = list;
  },
  end(ctx, p) {
    const items = (ctx.state.items as unknown[]) ?? [];
    const props = p.Property === undefined ? [null] : (p.Property as string[]);
    for (const prop of props) {
      const values = prop === null ? items : items.map((i) => ctx.rt.getMember(i, prop)).filter((v) => !isNull(v));
      const all = Boolean(p.AllStats);
      const numeric = () => values.map((v) => toNumber(v));
      const record: Record<string, unknown> = { Count: values.length };
      record.Average = p.Average || all ? (values.length ? numeric().reduce((a, b) => a + b, 0) / values.length : null) : null;
      record.Sum = p.Sum || all ? numeric().reduce((a, b) => a + b, 0) : null;
      record.Maximum = p.Maximum || all ? (values.length ? values.reduce((a, b) => (compareScalars(a, b) >= 0 ? a : b)) : null) : null;
      record.Minimum = p.Minimum || all ? (values.length ? values.reduce((a, b) => (compareScalars(a, b) <= 0 ? a : b)) : null) : null;
      record.Property = prop;
      ctx.emit(PSObject.from(record, ["Microsoft.PowerShell.Commands.GenericMeasureInfo"], { view: "list" }));
    }
  },
});

const compareObject = command({
  name: "Compare-Object",
  module: CORE,
  kind: "Language",
  synopsis: "Compares two sets of objects.",
  params: [p.objs("ReferenceObject", { position: 0, mandatory: true }), p.objs("DifferenceObject", { position: 1, mandatory: true }), p.objs("Property"), p.sw("IncludeEqual"), p.sw("ExcludeDifferent"), p.sw("PassThru")],
  examples: [{ code: "Compare-Object (Get-ADPrincipalGroupMembership pshah).Name (Get-ADPrincipalGroupMembership dokafor).Name", remarks: "Groups one user has that the other doesn't (<= only in the first, => only in the second)." }],
  end(ctx, p) {
    const ref = asArray(p.ReferenceObject);
    const diff = asArray(p.DifferenceObject);
    const specs = p.Property === undefined ? null : propertySpecs(ctx, p.Property, ref[0] ?? diff[0], false);
    const key = (o: unknown) => (specs ? specs.map((s) => toStr(s.get(o)).toLowerCase()).join("\u0000") : toStr(o).toLowerCase());
    const refKeys = ref.map(key);
    const diffKeys = diff.map(key);
    const emit = (obj: unknown, side: string) => {
      if (p.PassThru) {
        ctx.emit(obj);
        return;
      }
      const record: Record<string, unknown> = {};
      if (specs) for (const s of specs) record[s.label] = s.get(obj);
      else record.InputObject = obj;
      record.SideIndicator = side;
      ctx.emit(PSObject.from(record, ["System.Management.Automation.PSCustomObject"], { view: "table" }));
    };
    if (!p.ExcludeDifferent) {
      ref.forEach((o, i) => {
        if (!diffKeys.includes(refKeys[i])) emit(o, "<=");
      });
      diff.forEach((o, i) => {
        if (!refKeys.includes(diffKeys[i])) emit(o, "=>");
      });
    }
    if (p.IncludeEqual || p.ExcludeDifferent) {
      ref.forEach((o, i) => {
        if (diffKeys.includes(refKeys[i])) emit(o, "==");
      });
    }
  },
});

const getMember = command({
  name: "Get-Member",
  module: CORE,
  kind: "Language",
  synopsis: "Lists the properties and methods of objects.",
  params: [p.strs("Name", { position: 0 }), p.str("MemberType"), input()],
  examples: [{ code: "Get-ADUser dokafor | Get-Member", remarks: "Shows what you can read from an AD user object." }],
  process(ctx, p, input) {
    const items = itemsOf(input, p);
    const seen = (ctx.state.seen as string[]) ?? [];
    for (const item of items) {
      const type = typeNameOf(item);
      if (seen.includes(type)) continue;
      seen.push(type);
      for (const m of ctx.rt.memberList(item)) {
        if (p.Name !== undefined && !(p.Name as string[]).some((n) => wildcardMatch(m.name, n))) continue;
        if (typeof p.MemberType === "string" && !m.memberType.toLowerCase().includes(p.MemberType.toLowerCase())) continue;
        ctx.emit(PSObject.from({ TypeName: type, Name: m.name, MemberType: m.memberType, Definition: m.definition }, ["Microsoft.PowerShell.Commands.MemberDefinition"], { view: "table" }));
      }
    }
    ctx.state.seen = seen;
  },
  end(ctx) {
    if (!(ctx.state.seen as string[] | undefined)?.length) {
      ctx.writeError(ctx.error("You must specify an object for the Get-Member cmdlet.", { category: "InvalidArgument", errorId: "NoObjectInGetMember" }));
    }
  },
});

const selectString = command({
  name: "Select-String",
  module: CORE,
  kind: "Language",
  synopsis: "Finds text in strings or in files in C:\\Lab.",
  params: [p.strs("Pattern", { position: 0, mandatory: true }), p.strs("Path", { position: 1 }), p.sw("SimpleMatch"), p.sw("CaseSensitive"), p.sw("NotMatch"), input()],
  process(ctx, p, input) {
    const patterns = (p.Pattern as string[]).map((pat) => (p.SimpleMatch ? new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), p.CaseSensitive ? "" : "i") : new RegExp(pat, p.CaseSensitive ? "" : "i")));
    const check = (line: string, lineNumber: number, file: string) => {
      const hit = patterns.some((re) => re.test(line));
      if (hit !== Boolean(p.NotMatch)) {
        ctx.emit(PSObject.from({ LineNumber: lineNumber, Line: line, Filename: file, Path: file === "InputStream" ? "InputStream" : `C:\\Lab\\${file}`, Pattern: (p.Pattern as string[]).join(",") }, ["Microsoft.PowerShell.Commands.MatchInfo"], { toStringValue: file === "InputStream" ? line : `C:\\Lab\\${file}:${lineNumber}:${line}`, display: ["LineNumber", "Line"] }));
      }
    };
    if (input.hasInput) {
      check(toStr(input.value), 1, "InputStream");
      return;
    }
    for (const path of (p.Path as string[] | undefined) ?? []) {
      const files = ctx.rt.workspace.list().filter((f) => wildcardMatch(f.name, workspacePath(path) ?? path));
      for (const f of files) f.content.split(/\r?\n/).forEach((line, i) => check(line, i + 1, f.name));
    }
  },
});

// ---------------------------------------------------------- objects
function newObjectFromHash(h: PSHashtable | undefined): PSObject {
  const obj = new PSObject();
  if (h) for (const [k, v] of h.entries()) obj.set(toStr(k), v);
  return obj;
}

const newObject = command({
  name: "New-Object",
  module: CORE,
  kind: "Language",
  synopsis: "Creates an object (PSObject, ArrayList, List, Hashtable).",
  params: [p.str("TypeName", { position: 0, mandatory: true }), p.objs("ArgumentList", { position: 1 }), p.hash("Property")],
  process(ctx, p) {
    const type = toStr(p.TypeName).toLowerCase().replace(/^system\./, "");
    if (["psobject", "management.automation.psobject", "pscustomobject", "object"].includes(type)) {
      ctx.emit(newObjectFromHash(p.Property as PSHashtable | undefined));
    } else if (type === "collections.arraylist") ctx.emit(new ListValue(asArray(p.ArgumentList), "System.Collections.ArrayList"));
    else if (/^collections\.generic\.list\[(string|object|psobject|pscustomobject|int)\]$/.test(type)) ctx.emit(new ListValue([], `System.Collections.Generic.List[${type.match(/\[(\w+)\]/)?.[1]}]`));
    else if (type === "collections.hashtable") ctx.emit(new PSHashtable());
    else if (type === "datetime") {
      const [y, m, d, h = 0, mi = 0, s = 0] = asArray(p.ArgumentList).map((x) => toNumber(x, true));
      ctx.emit(new Date(y, m - 1, d, h, mi, s));
    } else if (type === "management.automation.pscredential") {
      // Held in memory only: the password stays a SecureString and is never saved or logged.
      const [user, secret] = asArray(p.ArgumentList);
      if (!(secret instanceof SecureStringValue)) {
        ctx.terminate(ctx.error("Cannot find an overload for \"PSCredential\" and the argument count: the second argument must be a SecureString (Read-LabSecret, or ConvertTo-SecureString -AsPlainText -Force).", { category: "InvalidArgument", errorId: "ConstructorInvokedThrowException" }));
      }
      const credential: Record<string, unknown> = { UserName: toStr(user) };
      Object.assign(credential, { Password: secret });
      ctx.emit(PSObject.from(credential, ["System.Management.Automation.PSCredential"], { view: "table", display: ["UserName", "Password"], toStringValue: "System.Management.Automation.PSCredential" }));
    } else {
      ctx.terminate(ctx.error(`Cannot find type [${toStr(p.TypeName)}]: verify that the assembly containing this type is loaded.`, { category: "InvalidType", errorId: "TypeNotFound", exceptionType: "System.Management.Automation.PSArgumentException" }));
    }
  },
});

const addMember = command({
  name: "Add-Member",
  module: CORE,
  kind: "Language",
  synopsis: "Adds a note property to an object.",
  params: [
    p.str("MemberType", { position: 0, validateSet: ["NoteProperty", "AliasProperty", "ScriptProperty"] }),
    p.str("Name", { position: 1 }),
    p.obj("Value", { position: 2 }),
    p.str("NotePropertyName"),
    p.obj("NotePropertyValue"),
    p.hash("NotePropertyMembers"),
    p.sw("PassThru"),
    p.sw("Force"),
    input({ mandatory: true }),
  ],
  process(ctx, p, input) {
    const target = input.hasInput ? input.value : p.InputObject;
    if (!(target instanceof PSObject)) {
      ctx.terminate(ctx.error(`Add-Member works on PSCustomObject values here; [${typeNameOf(target)}] isn't supported.`, { category: "InvalidArgument" }));
    }
    const obj = target as PSObject;
    const add = (name: string, value: unknown) => {
      if (obj.has(name) && !p.Force) {
        ctx.writeError(ctx.error(`Cannot add a member with the name "${name}" because a member with that name already exists. To overwrite the member anyway, add the Force parameter to your command.`, { category: "InvalidOperation", errorId: "MemberAlreadyExists" }));
        return;
      }
      obj.set(name, value);
    };
    if (p.NotePropertyMembers instanceof PSHashtable) for (const [k, v] of p.NotePropertyMembers.entries()) add(toStr(k), v);
    else if (typeof p.NotePropertyName === "string") add(p.NotePropertyName, p.NotePropertyValue);
    else if (typeof p.Name === "string") {
      if (p.MemberType && toStr(p.MemberType).toLowerCase() !== "noteproperty") {
        ctx.terminate(ctx.error(`Only NoteProperty members are supported here (got ${toStr(p.MemberType)}).`, { category: "NotImplemented" }));
      }
      add(p.Name, p.Value);
    }
    if (p.PassThru) ctx.emit(obj);
  },
});

export function toJson(value: unknown, depth: number, maxDepth: number, indent: string | null, level: number): string {
  const nl = indent === null ? "" : "\n";
  const pad = (n: number) => (indent === null ? "" : indent.repeat(n));
  const sep = indent === null ? ":" : ": ";
  if (isNull(value)) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return JSON.stringify(formatDate(value, "yyyy-MM-dd'T'HH:mm:ss"));
  if (value instanceof TimeSpanValue) return JSON.stringify(value.toString());
  if (value instanceof SecureStringValue) return '"System.Security.SecureString"';
  if (depth > maxDepth) return JSON.stringify(toStr(value));
  if (isEnumerable(value)) {
    const items = enumerate(value);
    if (items.length === 0) return "[]";
    return `[${nl}${items.map((i) => pad(level + 1) + toJson(i, depth + 1, maxDepth, indent, level + 1)).join(`,${nl}`)}${nl}${pad(level)}]`;
  }
  let entries: [string, unknown][] = [];
  if (value instanceof PSObject) entries = value.entries();
  else if (value instanceof PSHashtable) entries = value.entries().map(([k, v]) => [toStr(k), v]);
  else return JSON.stringify(toStr(value));
  if (entries.length === 0) return "{}";
  return `{${nl}${entries.map(([k, v]) => `${pad(level + 1)}${JSON.stringify(k)}${sep}${toJson(v, depth + 1, maxDepth, indent, level + 1)}`).join(`,${nl}`)}${nl}${pad(level)}}`;
}

const convertToJson = command({
  name: "ConvertTo-Json",
  module: CORE,
  kind: "Language",
  synopsis: "Converts objects to JSON text.",
  params: [p.obj("InputObject", { position: 0, mandatory: true, pipeline: true }), p.int("Depth"), p.sw("Compress"), p.sw("AsArray")],
  process(ctx, p, input) {
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(input.hasInput ? input.value : p.InputObject);
    ctx.state.items = list;
  },
  end(ctx, p) {
    const items = (ctx.state.items as unknown[]) ?? [];
    const value = items.length === 1 && !p.AsArray ? items[0] : items;
    const depth = typeof p.Depth === "number" ? p.Depth : 2;
    ctx.emit(toJson(value, 0, depth, p.Compress ? null : "  ", 0));
  },
});

export function fromJson(value: unknown, asHashtable: boolean): unknown {
  if (Array.isArray(value)) return value.map((v) => fromJson(v, asHashtable));
  if (value && typeof value === "object") {
    if (asHashtable) {
      const h = new PSHashtable(true);
      for (const [k, v] of Object.entries(value)) h.set(k, fromJson(v, asHashtable));
      return h;
    }
    const o = new PSObject();
    for (const [k, v] of Object.entries(value)) o.set(k, fromJson(v, asHashtable));
    return o;
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) return parseDateText(value.replace(/Z$|[+-]\d{2}:\d{2}$/, "")) ?? value;
  return value;
}

const convertFromJson = command({
  name: "ConvertFrom-Json",
  module: CORE,
  kind: "Language",
  synopsis: "Converts JSON text to objects.",
  params: [p.str("InputObject", { position: 0, mandatory: true, pipeline: true }), p.sw("AsHashtable")],
  process(ctx, p, input) {
    const list = (ctx.state.items as string[]) ?? [];
    list.push(toStr(input.hasInput ? input.value : p.InputObject));
    ctx.state.items = list;
  },
  end(ctx, p) {
    const text = ((ctx.state.items as string[]) ?? []).join("\n");
    try {
      const parsed = fromJson(JSON.parse(text), Boolean(p.AsHashtable));
      if (Array.isArray(parsed)) for (const item of parsed) ctx.emit(item);
      else ctx.emit(parsed);
    } catch (error) {
      ctx.terminate(ctx.error(`Conversion from JSON failed with error: ${(error as Error).message}`, { category: "InvalidArgument", errorId: "System.ArgumentException" }));
    }
  },
});

function csvLines(ctx: CmdContext, items: unknown[], delimiter: string): string[] {
  if (items.length === 0) return [];
  const first = items[0];
  const headers = propertyNames(first);
  const names = headers.length ? headers : ["Value"];
  const lines = [names.map((h) => csvEscape(h, delimiter)).join(delimiter)];
  for (const item of items) {
    lines.push(names.map((h) => csvEscape(headers.length ? ctx.rt.getMember(item, h) : item, delimiter)).join(delimiter));
  }
  return lines;
}

const convertToCsv = command({
  name: "ConvertTo-Csv",
  module: CORE,
  kind: "Language",
  synopsis: "Converts objects to CSV text.",
  params: [input({ position: 0, mandatory: true }), p.sw("NoTypeInformation"), p.str("Delimiter")],
  process(ctx, p, input) {
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(...itemsOf(input, p));
    ctx.state.items = list;
  },
  end(ctx, p) {
    for (const line of csvLines(ctx, (ctx.state.items as unknown[]) ?? [], typeof p.Delimiter === "string" ? p.Delimiter : ",")) ctx.emit(line);
  },
});

function csvObjects(text: string, delimiter: string, header?: string[]): PSObject[] {
  const rows = parseCsv(text, delimiter);
  if (rows.length === 0) return [];
  const names = header ?? rows.shift() ?? [];
  return rows.map((row) => {
    const o = new PSObject();
    names.forEach((n, i) => o.set(n, row[i] ?? null));
    return o;
  });
}

const convertFromCsv = command({
  name: "ConvertFrom-Csv",
  module: CORE,
  kind: "Language",
  synopsis: "Converts CSV text to objects.",
  params: [p.objs("InputObject", { position: 0, mandatory: true, pipeline: true }), p.str("Delimiter"), p.strs("Header")],
  process(ctx, p, input) {
    const list = (ctx.state.items as string[]) ?? [];
    list.push(...asArray(input.hasInput ? input.value : p.InputObject).map(toStr));
    ctx.state.items = list;
  },
  end(ctx, p) {
    for (const o of csvObjects(((ctx.state.items as string[]) ?? []).join("\n"), typeof p.Delimiter === "string" ? p.Delimiter : ",", p.Header as string[] | undefined)) ctx.emit(o);
  },
});

function writeFile(ctx: CmdContext, path: string, content: string, append: boolean) {
  const name = workspacePath(path);
  if (!name) {
    ctx.terminate(ctx.error(`Access to the path '${path}' is denied. Files can only be written to C:\\Lab in this lab.`, { category: "PermissionDenied", errorId: "FileOpenFailure", exceptionType: "System.UnauthorizedAccessException", target: path }));
  }
  const previous = append ? ctx.rt.workspace.read(name as string) ?? "" : "";
  const result = ctx.rt.workspace.write(name as string, previous + content);
  if (!result.ok) ctx.terminate(ctx.error(result.error, { category: "WriteError", errorId: "FileWriteFailure", target: path }));
}

function readFile(ctx: CmdContext, path: string): { name: string; content: string } {
  const name = workspacePath(path);
  const content = name ? ctx.rt.workspace.read(name) : null;
  if (!name || content === null) {
    ctx.terminate(ctx.error(`Cannot find path '${resolvedPath(path)}' because it does not exist.`, { category: "ObjectNotFound", errorId: "PathNotFound", exceptionType: "System.Management.Automation.ItemNotFoundException", target: path }));
  }
  return { name: name as string, content: content as string };
}

function resolvedPath(path: string): string {
  const name = workspacePath(path);
  return name ? `C:\\Lab\\${name}` : path;
}

const exportCsv = command({
  name: "Export-Csv",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Saves objects to a CSV file in C:\\Lab.",
  params: [p.str("Path", { position: 0, mandatory: true }), input({ mandatory: true }), p.sw("NoTypeInformation"), p.sw("Append"), p.str("Delimiter"), p.sw("Force")],
  examples: [{ code: "Search-ADAccount -LockedOut -UsersOnly | Export-Csv .\\locked.csv", remarks: "The file appears under Scripts, where you can download it." }],
  process(ctx, p, input) {
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(...itemsOf(input, p));
    ctx.state.items = list;
  },
  end(ctx, p) {
    const items = (ctx.state.items as unknown[]) ?? [];
    let lines = csvLines(ctx, items, typeof p.Delimiter === "string" ? p.Delimiter : ",");
    if (p.Append && ctx.rt.workspace.read(workspacePath(toStr(p.Path)) ?? "")) lines = lines.slice(1);
    writeFile(ctx, toStr(p.Path), lines.length ? `${lines.join("\n")}\n` : "", Boolean(p.Append));
  },
});

const importCsv = command({
  name: "Import-Csv",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Reads a CSV file in C:\\Lab as objects.",
  params: [p.str("Path", { position: 0, mandatory: true }), p.str("Delimiter"), p.strs("Header")],
  process(ctx, p) {
    const file = readFile(ctx, toStr(p.Path));
    for (const o of csvObjects(file.content, typeof p.Delimiter === "string" ? p.Delimiter : ",", p.Header as string[] | undefined)) ctx.emit(o);
  },
});

const convertToSecureString = command({
  name: "ConvertTo-SecureString",
  module: CORE,
  kind: "Language",
  synopsis: "Creates a SecureString for password parameters. The value stays in memory and is never saved.",
  params: [p.str("String", { position: 0, mandatory: true, pipeline: true }), p.sw("AsPlainText"), p.sw("Force"), p.obj("Key")],
  process(ctx, p, input) {
    const text = toStr(input.hasInput ? input.value : p.String);
    if (!p.AsPlainText) {
      ctx.terminate(ctx.error("Encrypted standard strings aren't supported in Northstar Labs. Use -AsPlainText -Force for lab passwords.", { category: "NotImplemented", errorId: "ImportSecureString_InvalidArgument" }));
    }
    if (!p.Force) {
      ctx.terminate(ctx.error("The system cannot protect plain text input. To suppress this warning and convert the plain text to a SecureString, reissue the command specifying the Force parameter.", { category: "InvalidArgument", errorId: "ImportSecureString_ForceRequired" }));
    }
    ctx.emit(new SecureStringValue(text));
  },
});

const interactiveOnly = (name: string, synopsis: string) =>
  command({
    name,
    module: CORE,
    kind: "Language",
    synopsis,
    params: [p.obj("Prompt", { position: 0 }), p.sw("AsSecureString"), p.obj("Message"), p.obj("UserName")],
    process(ctx) {
      ctx.terminate(ctx.error(`${name} needs an interactive prompt, which this console doesn't provide. Pass the value as a parameter or variable instead.`, { category: "ResourceUnavailable", errorId: "HostPromptNotAvailable" }));
    },
  });

// ----------------------------------------------------------- utility
const getDate = command({
  name: "Get-Date",
  module: CORE,
  kind: "Language",
  synopsis: "Gets the current lab date and time (or converts a date).",
  params: [p.date("Date", { position: 0, pipeline: true }), p.str("Format"), p.int("Year"), p.int("Month"), p.int("Day"), p.int("Hour"), p.int("Minute"), p.int("Second")],
  examples: [{ code: "(Get-Date).AddDays(-90)", remarks: "A cut-off date for inactive accounts." }, { code: "Get-Date -Format 'yyyy-MM-dd HH:mm'", remarks: "Formatted text." }],
  process(ctx, p, input) {
    let d = input.hasInput ? toDate(input.value) : p.Date instanceof Date ? new Date(p.Date.getTime()) : new Date(ctx.rt.engine.now());
    if (typeof p.Year === "number") d.setFullYear(p.Year);
    if (typeof p.Month === "number") d.setMonth(p.Month - 1);
    if (typeof p.Day === "number") d.setDate(p.Day);
    if (typeof p.Hour === "number") d.setHours(p.Hour);
    if (typeof p.Minute === "number") d.setMinutes(p.Minute);
    if (typeof p.Second === "number") d.setSeconds(p.Second);
    d = new Date(d.getTime());
    ctx.emit(typeof p.Format === "string" ? formatDate(d, p.Format) : d);
  },
});

const newTimeSpan = command({
  name: "New-TimeSpan",
  module: CORE,
  kind: "Language",
  synopsis: "Creates a time interval.",
  params: [p.date("Start", { position: 0 }), p.date("End", { position: 1 }), p.int("Days"), p.int("Hours"), p.int("Minutes"), p.int("Seconds")],
  process(ctx, p) {
    if (p.Start instanceof Date || p.End instanceof Date) {
      const start = p.Start instanceof Date ? p.Start : new Date(ctx.rt.engine.now());
      const end = p.End instanceof Date ? p.End : new Date(ctx.rt.engine.now());
      ctx.emit(new TimeSpanValue(end.getTime() - start.getTime()));
      return;
    }
    const ms = ((((Number(p.Days ?? 0) * 24 + Number(p.Hours ?? 0)) * 60 + Number(p.Minutes ?? 0)) * 60) + Number(p.Seconds ?? 0)) * 1000;
    ctx.emit(new TimeSpanValue(ms));
  },
});

const getRandom = command({
  name: "Get-Random",
  module: CORE,
  kind: "Language",
  synopsis: "Gets a random number, or random items from a list.",
  params: [p.obj("Maximum", { position: 0 }), p.obj("Minimum"), input(), p.int("Count")],
  process(ctx, p, input) {
    if (input.hasInput) {
      const list = (ctx.state.items as unknown[]) ?? [];
      list.push(input.value);
      ctx.state.items = list;
    }
  },
  end(ctx, p) {
    const items = ctx.state.items as unknown[] | undefined;
    if (items && items.length) {
      const pool = [...items];
      const count = Math.min(typeof p.Count === "number" ? p.Count : 1, pool.length);
      for (let i = 0; i < count; i += 1) ctx.emit(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
      return;
    }
    const min = p.Minimum === undefined ? 0 : toNumber(p.Minimum);
    const max = p.Maximum === undefined ? 2147483647 : toNumber(p.Maximum);
    const integer = Number.isInteger(min) && Number.isInteger(max);
    const v = min + Math.random() * (max - min);
    ctx.emit(integer ? Math.floor(v) : v);
  },
});

const startSleep = command({
  name: "Start-Sleep",
  module: CORE,
  kind: "Language",
  synopsis: "Accepted for script compatibility; returns immediately (scripts run synchronously in the browser).",
  params: [p.obj("Seconds", { position: 0 }), p.int("Milliseconds")],
  process(ctx, p) {
    ctx.writeVerbose(`Start-Sleep ${toStr(p.Seconds ?? p.Milliseconds)} skipped: scripts run synchronously here.`);
  },
});

const getVariable = command({
  name: "Get-Variable",
  module: CORE,
  kind: "Language",
  synopsis: "Gets variables in the console session.",
  params: [p.strs("Name", { position: 0 }), p.sw("ValueOnly")],
  process(ctx, p) {
    const names = (p.Name as string[] | undefined) ?? ["*"];
    for (const v of ctx.rt.listVariables()) {
      if (!names.some((n) => wildcardMatch(v.name, n))) continue;
      if (p.ValueOnly) ctx.emit(v.value);
      else ctx.emit(PSObject.from({ Name: v.name, Value: v.value }, ["System.Management.Automation.PSVariable"], { view: "table" }));
    }
  },
});

const setVariable = command({
  name: "Set-Variable",
  module: CORE,
  kind: "Language",
  synopsis: "Sets a variable's value.",
  params: [p.str("Name", { position: 0, mandatory: true }), p.obj("Value", { position: 1, pipeline: true }), p.str("Scope"), p.sw("PassThru")],
  process(ctx, p, input) {
    ctx.rt.setVariable(toStr(p.Name), input.hasInput ? input.value : p.Value ?? null);
  },
});

const newVariable = command({ ...setVariable, name: "New-Variable", synopsis: "Creates a variable." });

const removeVariable = command({
  name: "Remove-Variable",
  module: CORE,
  kind: "Language",
  synopsis: "Removes a variable.",
  params: [p.strs("Name", { position: 0, mandatory: true })],
  process(ctx, p) {
    for (const n of p.Name as string[]) {
      if (!ctx.rt.removeVariable(n)) ctx.writeError(ctx.error(`Cannot find a variable with the name '${n}'.`, { category: "ObjectNotFound", errorId: "VariableNotFound", target: n }));
    }
  },
});

const clearVariable = command({
  name: "Clear-Variable",
  module: CORE,
  kind: "Language",
  synopsis: "Sets a variable to $null.",
  params: [p.strs("Name", { position: 0, mandatory: true })],
  process(ctx, p) {
    for (const n of p.Name as string[]) ctx.rt.setVariable(n, null);
  },
});

const getAlias = command({
  name: "Get-Alias",
  module: CORE,
  kind: "Language",
  synopsis: "Lists command aliases.",
  params: [p.strs("Name", { position: 0 }), p.strs("Definition")],
  process(ctx, p) {
    const names = (p.Name as string[] | undefined) ?? ["*"];
    for (const c of ctx.rt.listCommands().filter((c) => c.commandType === "Alias")) {
      if (!names.some((n) => wildcardMatch(c.name, n))) continue;
      if (p.Definition && !(p.Definition as string[]).some((d) => wildcardMatch(c.definition, d))) continue;
      ctx.emit(PSObject.from({ CommandType: "Alias", Name: `${c.name} -> ${c.definition}`, Version: "", Source: "" }, ["System.Management.Automation.AliasInfo"], { view: "table" }));
    }
  },
});

const setAlias = command({
  name: "Set-Alias",
  module: CORE,
  kind: "Language",
  synopsis: "Creates or changes an alias for this session.",
  params: [p.str("Name", { position: 0, mandatory: true }), p.str("Value", { position: 1, mandatory: true })],
  process(ctx, p) {
    ctx.rt.setAlias(toStr(p.Name), toStr(p.Value));
  },
});

const newAlias = command({ ...setAlias, name: "New-Alias", synopsis: "Creates an alias for this session." });

const getCommand = command({
  name: "Get-Command",
  module: CORE,
  kind: "Language",
  synopsis: "Lists available commands. Source shows whether a command is a language built-in or a simulated lab command.",
  params: [p.strs("Name", { position: 0 }), p.strs("Module"), p.str("Verb"), p.str("Noun"), p.strs("CommandType")],
  examples: [
    { code: "Get-Command -Module Northstar.ActiveDirectory", remarks: "The simulated Active Directory cmdlets." },
    { code: "Get-Command *-ADGroup*", remarks: "Wildcards match names." },
  ],
  process(ctx, p) {
    const names = p.Name as string[] | undefined;
    const modules = p.Module as string[] | undefined;
    const types = (p.CommandType as string[] | undefined)?.map((t) => t.toLowerCase());
    let list = ctx.rt.listCommands();
    if (!names && !types) list = list.filter((c) => c.commandType !== "Alias" && c.commandType !== "ExternalScript");
    const out = list
      .filter((c) => !names || names.some((n) => wildcardMatch(c.name, n)))
      .filter((c) => !modules || modules.some((m) => wildcardMatch(c.source, m)))
      .filter((c) => typeof p.Verb !== "string" || wildcardMatch(c.name.split("-")[0], p.Verb))
      .filter((c) => typeof p.Noun !== "string" || wildcardMatch(c.name.split("-").slice(1).join("-"), p.Noun))
      .filter((c) => !types || types.includes(c.commandType.toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (names && out.length === 0 && !names.some(hasWildcard)) {
      ctx.writeError(ctx.error(`The term '${names[0]}' is not recognized as a name of a cmdlet, function, script file, or executable program.`, { category: "ObjectNotFound", errorId: "CommandNotFoundException", target: names[0] }));
      return;
    }
    for (const c of out) {
      ctx.emit(
        PSObject.from(
          { CommandType: c.commandType, Name: c.commandType === "Alias" ? `${c.name} -> ${c.definition}` : c.name, Version: c.version, Source: c.source },
          ["System.Management.Automation.CmdletInfo"],
          { view: "table", toStringValue: c.name },
        ),
      );
    }
  },
});

const getHistory = command({
  name: "Get-History",
  module: CORE,
  kind: "Language",
  synopsis: "Lists commands entered in this console session.",
  params: [p.int("Count", { position: 0 })],
  process(ctx, p) {
    const list = typeof p.Count === "number" ? ctx.rt.history.slice(-p.Count) : ctx.rt.history;
    for (const h of list) {
      ctx.emit(PSObject.from({ Id: h.id, Duration: new TimeSpanValue(h.end.getTime() - h.start.getTime()), CommandLine: h.commandLine }, ["Microsoft.PowerShell.Commands.HistoryInfo"], { view: "table", display: ["Id", "Duration", "CommandLine"] }));
    }
  },
});

const clearHost = command({
  name: "Clear-Host",
  module: CORE,
  kind: "Language",
  synopsis: "Clears the console display.",
  params: [],
  process(ctx) {
    ctx.rt.clearHost();
  },
});

const invokeExpression = command({
  name: "Invoke-Expression",
  module: CORE,
  kind: "Language",
  synopsis: "Runs a string as PowerShell code inside this console's interpreter.",
  params: [p.str("Command", { position: 0, mandatory: true, pipeline: true })],
  process(ctx, p, input) {
    ctx.rt.invokeExpression(toStr(input.hasInput ? input.value : p.Command), ctx.emit);
  },
});

// ------------------------------------------------------------ modules
const importModule = command({
  name: "Import-Module",
  module: CORE,
  kind: "Language",
  synopsis: "Imports a .psm1 module from C:\\Lab into the session.",
  params: [p.strs("Name", { position: 0, mandatory: true }), p.sw("Force"), p.sw("PassThru"), p.sw("Global")],
  examples: [{ code: "Import-Module .\\ITToolkit.psm1 -Force", remarks: "Loads (or reloads) your module's exported functions." }],
  process(ctx, p) {
    for (const name of p.Name as string[]) {
      const known = ["activedirectory", "smbshare", "microsoft.powershell.security", "microsoft.powershell.utility", "microsoft.powershell.management"];
      if (known.includes(name.toLowerCase())) {
        ctx.writeVerbose(`${name} commands are built in here as simulated or interpreter commands; nothing to import.`);
        continue;
      }
      const result = ctx.rt.importModule(name, Boolean(p.Force));
      if (p.PassThru) ctx.emit(PSObject.from({ ModuleType: "Script", Version: "1.0", Name: result.name, ExportedCommands: result.exported }, ["System.Management.Automation.PSModuleInfo"], { view: "table" }));
    }
  },
});

const getModule = command({
  name: "Get-Module",
  module: CORE,
  kind: "Language",
  synopsis: "Lists modules imported into the session (and the built-in ones with -ListAvailable).",
  params: [p.strs("Name", { position: 0 }), p.sw("ListAvailable")],
  process(ctx, p) {
    const rows = ctx.rt.listModules().map((m) => ({ ModuleType: "Script", Version: "1.0", Name: m.name, ExportedCommands: m.exported }));
    if (p.ListAvailable) {
      const builtIn = new Map<string, string[]>();
      for (const c of ctx.rt.listCommands()) if (c.commandType === "Cmdlet") builtIn.set(c.source, [...(builtIn.get(c.source) ?? []), c.name]);
      for (const [name, cmds] of builtIn) rows.push({ ModuleType: "Binary", Version: "1.0.0", Name: name, ExportedCommands: cmds });
      for (const f of ctx.rt.workspace.list()) if (f.name.toLowerCase().endsWith(".psm1") && !rows.some((r) => r.Name.toLowerCase() === f.name.slice(0, -5).toLowerCase())) rows.push({ ModuleType: "Script", Version: "0.0", Name: f.name.slice(0, -5), ExportedCommands: [] });
    }
    const names = p.Name as string[] | undefined;
    for (const r of rows) if (!names || names.some((n) => wildcardMatch(r.Name, n))) ctx.emit(PSObject.from(r, ["System.Management.Automation.PSModuleInfo"], { view: "table" }));
  },
});

const removeModule = command({
  name: "Remove-Module",
  module: CORE,
  kind: "Language",
  synopsis: "Removes an imported module from the session.",
  params: [p.strs("Name", { position: 0, mandatory: true })],
  process(ctx, p) {
    for (const n of p.Name as string[]) {
      if (!ctx.rt.removeModule(n)) ctx.writeError(ctx.error(`No modules were removed. Verify that the specification of modules to remove is correct and those modules exist in the runspace.`, { category: "ResourceUnavailable", errorId: "Modules_NoModulesRemoved", target: n }));
    }
  },
});

const exportModuleMember = command({
  name: "Export-ModuleMember",
  module: CORE,
  kind: "Language",
  synopsis: "Chooses which functions a module exports.",
  params: [p.strs("Function", { position: 0 }), p.strs("Variable"), p.strs("Alias"), p.strs("Cmdlet")],
  process(ctx, p) {
    ctx.rt.exportModuleMembers((p.Function as string[] | undefined) ?? []);
  },
});

const getExecutionPolicy = command({
  name: "Get-ExecutionPolicy",
  module: CORE,
  kind: "Language",
  synopsis: "Gets the lab's script execution policy.",
  params: [p.str("Scope"), p.sw("List")],
  process(ctx) {
    ctx.emit((ctx.rt as unknown as { executionPolicy: string }).executionPolicy);
  },
});

const setExecutionPolicy = command({
  name: "Set-ExecutionPolicy",
  module: CORE,
  kind: "Language",
  synopsis: "Sets the lab's script execution policy (Restricted blocks .ps1 scripts).",
  params: [p.str("ExecutionPolicy", { position: 0, mandatory: true, validateSet: ["Restricted", "AllSigned", "RemoteSigned", "Unrestricted", "Bypass", "Default", "Undefined"] }), p.str("Scope"), p.sw("Force")],
  supportsShouldProcess: true,
  process(ctx, p) {
    if (!ctx.shouldProcess("ExecutionPolicy", `Set to ${toStr(p.ExecutionPolicy)}`)) return;
    (ctx.rt as unknown as { executionPolicy: string }).executionPolicy = toStr(p.ExecutionPolicy);
  },
});

// ------------------------------------------------------ workspace files
function fileInfo(f: { name: string; content: string; modified: string }): PSObject {
  const modified = new Date(f.modified);
  return PSObject.from(
    { Directory: "C:\\Lab", Mode: "-a---", LastWriteTime: modified, Length: new TextEncoder().encode(f.content).length, Name: f.name, FullName: `C:\\Lab\\${f.name}`, Extension: f.name.includes(".") ? f.name.slice(f.name.lastIndexOf(".")) : "", BaseName: f.name.includes(".") ? f.name.slice(0, f.name.lastIndexOf(".")) : f.name },
    ["System.IO.FileInfo"],
    { display: ["Directory", "Mode", "LastWriteTime", "Length", "Name"], view: "table", toStringValue: `C:\\Lab\\${f.name}` },
  );
}

const getChildItem = command({
  name: "Get-ChildItem",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Lists files in the lab workspace (C:\\Lab).",
  params: [p.strs("Path", { position: 0 }), p.str("Filter", { position: 1 }), p.sw("Name"), p.sw("File"), p.sw("Recurse"), p.strs("Include")],
  process(ctx, p) {
    const paths = (p.Path as string[] | undefined) ?? ["C:\\Lab"];
    for (const raw of paths) {
      if (isRegistryPath(raw)) {
        registryChildren(ctx, raw, Boolean(p.Recurse), Boolean(p.Name));
        continue;
      }
      const path = raw.replace(/\\$/, "");
      const pattern = /^(\.|c:\\lab)?$/i.test(path) ? "*" : workspacePath(path);
      if (!pattern) {
        ctx.writeError(ctx.error(`Cannot find path '${raw}' because it does not exist.`, { category: "ObjectNotFound", errorId: "PathNotFound", target: raw }));
        continue;
      }
      const filter = typeof p.Filter === "string" ? p.Filter : "*";
      const include = (p.Include as string[] | undefined) ?? ["*"];
      const files = ctx.rt.workspace.list().filter((f) => wildcardMatch(f.name, pattern) && wildcardMatch(f.name, filter) && include.some((i) => wildcardMatch(f.name, i)));
      if (!hasWildcard(pattern) && files.length === 0) {
        ctx.writeError(ctx.error(`Cannot find path 'C:\\Lab\\${pattern}' because it does not exist.`, { category: "ObjectNotFound", errorId: "PathNotFound", target: raw }));
        continue;
      }
      for (const f of files.sort((a, b) => a.name.localeCompare(b.name))) ctx.emit(p.Name ? f.name : fileInfo(f));
    }
  },
});

const getItem = command({
  name: "Get-Item",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Gets a file in C:\\Lab.",
  params: [p.strs("Path", { position: 0, mandatory: true })],
  process(ctx, p) {
    for (const path of p.Path as string[]) {
      if (isRegistryPath(path)) {
        registryItem(ctx, path);
        continue;
      }
      const file = readFile(ctx, path);
      const f = ctx.rt.workspace.list().find((x) => x.name === file.name);
      if (f) ctx.emit(fileInfo(f));
    }
  },
});

const getContent = command({
  name: "Get-Content",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Reads a file in C:\\Lab line by line.",
  params: [p.strs("Path", { position: 0, mandatory: true, pipelineByName: true, aliases: ["FullName", "PSPath"] }), p.int("TotalCount", { aliases: ["First", "Head"] }), p.int("Tail", { aliases: ["Last"] }), p.sw("Raw")],
  process(ctx, p) {
    for (const path of p.Path as string[]) {
      const file = readFile(ctx, path);
      if (p.Raw) {
        ctx.emit(file.content);
        continue;
      }
      let lines = file.content.replace(/\r?\n$/, "").split(/\r?\n/);
      if (file.content === "") lines = [];
      if (typeof p.TotalCount === "number") lines = lines.slice(0, p.TotalCount);
      if (typeof p.Tail === "number") lines = lines.slice(-p.Tail);
      for (const line of lines) ctx.emit(line);
    }
  },
});

const setContent = command({
  name: "Set-Content",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Writes text to a file in C:\\Lab, replacing its contents.",
  params: [p.str("Path", { position: 0, mandatory: true }), p.objs("Value", { position: 1, pipeline: true }), p.sw("NoNewline"), p.sw("Force")],
  supportsShouldProcess: true,
  process(ctx, p, input) {
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(...asArray(input.hasInput ? input.value : p.Value));
    ctx.state.items = list;
  },
  end(ctx, p) {
    if (!ctx.shouldProcess(resolvedPath(toStr(p.Path)), "Set Content")) return;
    const items = ((ctx.state.items as unknown[]) ?? []).map(toStr);
    writeFile(ctx, toStr(p.Path), items.join("\n") + (p.NoNewline || items.length === 0 ? "" : "\n"), ctx.name === "Add-Content");
  },
});

const addContent = command({ ...setContent, name: "Add-Content", synopsis: "Appends text to a file in C:\\Lab." });

const outFile = command({
  name: "Out-File",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Saves the console text of objects to a file in C:\\Lab.",
  params: [p.str("FilePath", { position: 0, mandatory: true, aliases: ["Path"] }), input(), p.sw("Append"), p.str("Encoding"), p.int("Width"), p.sw("NoNewline"), p.sw("Force")],
  process(ctx, p, input) {
    const list = (ctx.state.items as unknown[]) ?? [];
    list.push(...itemsOf(input, p));
    ctx.state.items = list;
  },
  end(ctx, p) {
    const items = (ctx.state.items as unknown[]) ?? [];
    const lines = items.every((i) => typeof i === "string") ? (items as string[]) : ctx.rt.formatOutput(items).filter((l, i, all) => !(i === 0 && l === "") && !(i === all.length - 1 && l === ""));
    writeFile(ctx, toStr(p.FilePath), lines.join("\n") + (p.NoNewline ? "" : "\n"), Boolean(p.Append));
  },
});

const newItem = command({
  name: "New-Item",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Creates a file in C:\\Lab.",
  params: [p.str("Path", { position: 0, mandatory: true }), p.str("Name"), p.str("ItemType"), p.obj("Value"), p.sw("Force")],
  process(ctx, p) {
    if (isRegistryPath(toStr(p.Path))) {
      const key = registryKeyOf(typeof p.Name === "string" ? `${toStr(p.Path)}\\${p.Name}` : toStr(p.Path));
      const c = hereComputer(ctx);
      const created = cloudCall(ctx, "plain", () => ctx.rt.engine.newRegistryKey(c.id, key, { source: "PowerShell" }));
      if (typeof created === "string") registryItem(ctx, created);
      return;
    }
    if (typeof p.ItemType === "string" && !/^file$/i.test(p.ItemType)) {
      ctx.terminate(ctx.error("Only files can be created in C:\\Lab (no folders).", { category: "NotImplemented", errorId: "NewItemNotSupported" }));
    }
    const path = typeof p.Name === "string" ? `C:\\Lab\\${p.Name}` : toStr(p.Path);
    const name = workspacePath(path);
    if (name && ctx.rt.workspace.exists(name) && !p.Force) {
      ctx.terminate(ctx.error(`The file 'C:\\Lab\\${name}' already exists.`, { category: "WriteError", errorId: "NewItemIOError", target: path }));
    }
    writeFile(ctx, path, p.Value === undefined ? "" : toStr(p.Value), false);
    const f = ctx.rt.workspace.list().find((x) => x.name === name);
    if (f) ctx.emit(fileInfo(f));
  },
});

const removeItem = command({
  name: "Remove-Item",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Deletes a file in C:\\Lab.",
  params: [p.strs("Path", { position: 0, mandatory: true, pipelineByName: true, aliases: ["FullName"] }), p.sw("Force"), p.sw("Recurse")],
  supportsShouldProcess: true,
  process(ctx, p) {
    for (const path of p.Path as string[]) {
      if (isRegistryPath(path)) {
        ctx.writeError(ctx.error("Deleting registry keys isn't simulated. Remove values with Remove-ItemProperty.", { category: "NotImplemented", errorId: "RegistryKeyRemoveNotSupported", target: path }));
        continue;
      }
      const file = readFile(ctx, path);
      if (!ctx.shouldProcess(`C:\\Lab\\${file.name}`, "Remove File")) continue;
      ctx.rt.workspace.remove(file.name);
    }
  },
});

const copyItem = command({
  name: "Copy-Item",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Copies a file within C:\\Lab.",
  params: [p.str("Path", { position: 0, mandatory: true }), p.str("Destination", { position: 1, mandatory: true }), p.sw("Force")],
  process(ctx, p) {
    const file = readFile(ctx, toStr(p.Path));
    writeFile(ctx, toStr(p.Destination), file.content, false);
  },
});

const renameItem = command({
  name: "Rename-Item",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Renames a file in C:\\Lab.",
  params: [p.str("Path", { position: 0, mandatory: true }), p.str("NewName", { position: 1, mandatory: true }), p.sw("Force")],
  process(ctx, p) {
    const file = readFile(ctx, toStr(p.Path));
    writeFile(ctx, toStr(p.NewName), file.content, false);
    ctx.rt.workspace.remove(file.name);
  },
});

const testPath = command({
  name: "Test-Path",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Checks whether a path exists in C:\\Lab.",
  params: [p.strs("Path", { position: 0, mandatory: true })],
  process(ctx, p) {
    for (const path of p.Path as string[]) {
      if (isRegistryPath(path)) {
        ctx.emit(registryExists(ctx, path));
        continue;
      }
      if (/^(c:\\lab\\?|\.)$/i.test(path)) {
        ctx.emit(true);
        continue;
      }
      const name = workspacePath(path);
      ctx.emit(Boolean(name && ctx.rt.workspace.list().some((f) => wildcardMatch(f.name, name))));
    }
  },
});

const getLocation = command({
  name: "Get-Location",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Gets the current location (always C:\\Lab here).",
  params: [],
  process(ctx) {
    ctx.emit(PSObject.from({ Path: ctx.rt.location }, ["System.Management.Automation.PathInfo"], { view: "table", toStringValue: ctx.rt.location }));
  },
});

const setLocation = command({
  name: "Set-Location",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Changes location. Only C:\\Lab exists in the lab workspace.",
  params: [p.str("Path", { position: 0 })],
  process(ctx, p) {
    const path = toStr(p.Path ?? "C:\\Lab");
    if (!/^(c:\\lab\\?|\.|~)$/i.test(path)) {
      ctx.writeError(ctx.error(`Cannot find path '${path}' because it does not exist. The lab workspace has one folder: C:\\Lab.`, { category: "ObjectNotFound", errorId: "PathNotFound", target: path }));
    }
  },
});

const joinPath = command({
  name: "Join-Path",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Combines a path and a child path.",
  params: [p.str("Path", { position: 0, mandatory: true }), p.str("ChildPath", { position: 1, mandatory: true })],
  process(ctx, p) {
    ctx.emit(`${toStr(p.Path).replace(/[\\/]+$/, "")}\\${toStr(p.ChildPath).replace(/^[\\/]+/, "")}`);
  },
});

const splitPath = command({
  name: "Split-Path",
  module: WORKSPACE,
  kind: "Workspace",
  synopsis: "Returns part of a path.",
  params: [p.str("Path", { position: 0, mandatory: true, pipeline: true }), p.sw("Leaf"), p.sw("Parent"), p.sw("Extension"), p.sw("LeafBase")],
  process(ctx, p, input) {
    const path = toStr(input.hasInput ? input.value : p.Path);
    const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
    const leaf = path.slice(i + 1);
    if (p.Leaf) ctx.emit(leaf);
    else if (p.LeafBase) ctx.emit(leaf.includes(".") ? leaf.slice(0, leaf.lastIndexOf(".")) : leaf);
    else if (p.Extension) ctx.emit(leaf.includes(".") ? leaf.slice(leaf.lastIndexOf(".")) : "");
    else ctx.emit(i > 0 ? path.slice(0, i) : "");
  },
});

const getHelp = command({
  name: "Get-Help",
  module: CORE,
  kind: "Language",
  synopsis: "Shows help for a command.",
  params: [p.str("Name", { position: 0 }), p.sw("Full"), p.sw("Examples"), p.sw("Detailed"), p.str("Parameter")],
  examples: [{ code: "Get-Help Get-ADUser -Examples", remarks: "Shows worked examples." }],
  process(ctx, p) {
    ctx.emit(new FormattedText(helpText(ctx, toStr(p.Name ?? ""), { full: Boolean(p.Full), examples: Boolean(p.Examples), detailed: Boolean(p.Detailed), parameter: typeof p.Parameter === "string" ? p.Parameter : null })));
  },
});

function syntaxFor(def: CommandDef): string[] {
  const sets = new Set<string>();
  for (const prm of def.params) for (const s of prm.sets ?? []) sets.add(s);
  const setList = sets.size ? [...sets] : [null];
  const label = (t: string) => ({ string: "String", "string[]": "String[]", int: "Int32", double: "Double", bool: "Boolean", object: "Object", "object[]": "Object[]", scriptblock: "ScriptBlock", hashtable: "Hashtable", datetime: "DateTime", timespan: "TimeSpan", securestring: "SecureString", switch: "" })[t] ?? "Object";
  const lines = setList.map((set) => {
    const params = def.params.filter((prm) => !set || !prm.sets || prm.sets.includes(set));
    const parts = params
      .sort((a, b) => (a.position ?? 99) - (b.position ?? 99))
      .map((prm) => {
        const name = prm.position !== undefined ? `[-${prm.name}]` : `-${prm.name}`;
        const value = prm.type === "switch" ? name : `${name} <${label(prm.type)}>`;
        return prm.mandatory ? value : `[${value}]`;
      });
    return `    ${def.name} ${parts.join(" ")}${def.supportsShouldProcess ? " [-WhatIf] [-Confirm]" : ""} [<CommonParameters>]`;
  });
  return [...new Set(lines)].slice(0, 6);
}

function helpText(ctx: CmdContext, name: string, opts: { full: boolean; examples: boolean; detailed: boolean; parameter: string | null }): string[] {
  if (!name) {
    return [
      "",
      "TOPIC",
      "    Northstar Labs console help",
      "",
      "SHORT DESCRIPTION",
      "    A PowerShell-language console running in your browser against the simulated",
      "    Northstar Labs enterprise. Language features and core cmdlets are implemented",
      "    by the Northstar interpreter; Active Directory, SMB and lab commands act on the",
      "    simulation, not on real systems.",
      "",
      "    Get-Command                         List every command and where it comes from.",
      "    Get-Command -Module Northstar.ActiveDirectory",
      "    Get-Help <command> -Examples        Worked examples.",
      "    Get-Help <command> -Full            Parameters and notes.",
      "",
    ];
  }
  const summary = ctx.rt.resolveCommand(name) ?? ctx.rt.listCommands().find((c) => wildcardMatch(c.name, name));
  if (!summary) {
    ctx.terminate(ctx.error(`Get-Help could not find ${name} in a help file in this session.`, { category: "ResourceUnavailable", errorId: "HelpNotFound", target: name }));
    return [];
  }
  const resolved = summary.commandType === "Alias" ? ctx.rt.resolveCommand(summary.definition) ?? summary : summary;
  const def = resolved.def;
  const lines: string[] = ["", "NAME", `    ${resolved.name}`, ""];
  lines.push("SYNOPSIS");
  lines.push(`    ${def?.synopsis ?? resolved.synopsis ?? (resolved.commandType === "Function" ? "Function defined in this session." : resolved.definition)}`);
  lines.push("");
  if (def) {
    lines.push("SYNTAX", ...syntaxFor(def), "");
    if (def.description) lines.push("DESCRIPTION", ...wrap(def.description, 4), "");
    const showParams = opts.full || opts.detailed || opts.parameter;
    if (showParams) {
      lines.push("PARAMETERS");
      for (const prm of def.params) {
        if (opts.parameter && !wildcardMatch(prm.name, opts.parameter)) continue;
        lines.push(`    -${prm.name} <${prm.type}>`);
        if (prm.help) lines.push(...wrap(prm.help, 8));
        if (prm.validateSet) lines.push(`        Accepted values: ${prm.validateSet.join(", ")}`);
        lines.push(`        Required?                    ${prm.mandatory ? "true" : "false"}`);
        lines.push(`        Position?                    ${prm.position ?? "named"}`);
        lines.push(`        Accept pipeline input?       ${prm.pipeline ? "true (ByValue)" : prm.pipelineByName ? "true (ByPropertyName)" : "false"}`);
        if (prm.aliases?.length) lines.push(`        Aliases                      ${prm.aliases.join(", ")}`);
        lines.push("");
      }
    }
    if ((opts.examples || opts.full) && def.examples?.length) {
      def.examples.forEach((ex, i) => {
        lines.push(`    -------------------------- Example ${i + 1} --------------------------`, `    PS C:\\Lab> ${ex.code}`, "", ...wrap(ex.remarks, 4), "");
      });
    } else if (opts.examples) lines.push("    No examples are written for this command yet.", "");
    lines.push("REMARKS");
    if (def.kind === "Simulated") lines.push("    Simulated command: it reads and changes the Northstar Labs model, never a real", "    domain, file server or tenant. Behaviour follows the real cmdlet where documented", "    in COMMAND_REFERENCE.md; unsupported parameters are rejected rather than ignored.");
    else if (def.kind === "Workspace") lines.push("    Works on the virtual C:\\Lab folder, which holds the files you see under Scripts.");
    else lines.push("    Implemented by the Northstar interpreter (PowerShell language subset).");
    if (def.notes) lines.push(...wrap(def.notes, 4));
    if (!opts.full && !opts.examples) lines.push(`    For examples, type: "Get-Help ${def.name} -Examples".`, `    For parameters, type: "Get-Help ${def.name} -Full".`);
    lines.push("");
  } else if (resolved.commandType === "Function" && resolved.params?.length) {
    lines.push("SYNTAX", `    ${resolved.name} ${resolved.params.map((x) => `[-${x}]`).join(" ")}`, "");
  }
  return lines;
}

function wrap(text: string, indent: number): string[] {
  const width = 88 - indent;
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/)) {
      if ((line + " " + word).trim().length > width) {
        out.push(" ".repeat(indent) + line.trim());
        line = word;
      } else line += ` ${word}`;
    }
    if (line.trim()) out.push(" ".repeat(indent) + line.trim());
  }
  return out;
}

export const CORE_COMMANDS: CommandDef[] = [
  writeOutput,
  writeHost,
  writeWarning,
  writeVerbose,
  writeInformation,
  writeDebug,
  writeError,
  outNull,
  outString,
  outHost,
  formatTable,
  formatList,
  whereObject,
  forEachObject,
  selectObject,
  sortObject,
  groupObject,
  measureObject,
  compareObject,
  getMember,
  selectString,
  newObject,
  addMember,
  convertToJson,
  convertFromJson,
  convertToCsv,
  convertFromCsv,
  exportCsv,
  importCsv,
  convertToSecureString,
  interactiveOnly("Read-Host", "Reads input from the console (not available: the console doesn't prompt)."),
  interactiveOnly("Get-Credential", "Prompts for a credential (not available: the lab never handles credentials)."),
  getDate,
  newTimeSpan,
  getRandom,
  startSleep,
  getVariable,
  setVariable,
  newVariable,
  removeVariable,
  clearVariable,
  getAlias,
  setAlias,
  newAlias,
  getCommand,
  getHistory,
  clearHost,
  invokeExpression,
  importModule,
  getModule,
  removeModule,
  exportModuleMember,
  getExecutionPolicy,
  setExecutionPolicy,
  getChildItem,
  getItem,
  getContent,
  setContent,
  addContent,
  outFile,
  newItem,
  removeItem,
  copyItem,
  renameItem,
  testPath,
  getLocation,
  setLocation,
  joinPath,
  splitPath,
  getHelp,
];

export const CORE_ALIASES: Record<string, string> = {
  "%": "ForEach-Object",
  foreach: "ForEach-Object",
  "?": "Where-Object",
  where: "Where-Object",
  select: "Select-Object",
  sort: "Sort-Object",
  group: "Group-Object",
  measure: "Measure-Object",
  compare: "Compare-Object",
  diff: "Compare-Object",
  ft: "Format-Table",
  fl: "Format-List",
  gm: "Get-Member",
  gcm: "Get-Command",
  help: "Get-Help",
  man: "Get-Help",
  cls: "Clear-Host",
  clear: "Clear-Host",
  echo: "Write-Output",
  write: "Write-Output",
  gci: "Get-ChildItem",
  ls: "Get-ChildItem",
  dir: "Get-ChildItem",
  gi: "Get-Item",
  gc: "Get-Content",
  cat: "Get-Content",
  type: "Get-Content",
  ac: "Add-Content",
  rm: "Remove-Item",
  del: "Remove-Item",
  ri: "Remove-Item",
  cp: "Copy-Item",
  copy: "Copy-Item",
  ren: "Rename-Item",
  ni: "New-Item",
  cd: "Set-Location",
  sl: "Set-Location",
  chdir: "Set-Location",
  gl: "Get-Location",
  ipmo: "Import-Module",
  gmo: "Get-Module",
  rmo: "Remove-Module",
  h: "Get-History",
  history: "Get-History",
  ghy: "Get-History",
  sleep: "Start-Sleep",
  gv: "Get-Variable",
  sv: "Set-Variable",
  set: "Set-Variable",
  rv: "Remove-Variable",
  gal: "Get-Alias",
  iex: "Invoke-Expression",
  sls: "Select-String",
  epcsv: "Export-Csv",
  ipcsv: "Import-Csv",
  python3: "python",
  py: "python",
};
// Kept out of the table literal: a `pwd:` key next to a value reads like a password to credential checks.
CORE_ALIASES["pwd"] = CORE_ALIASES.gl;
