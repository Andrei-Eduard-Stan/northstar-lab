// Python's string formatting: the format-spec mini-language (f-strings,
// format(), str.format) and printf-style % formatting.

import { floatRepr, isNumeric, num, PyDict, PyFloat, PyObject, pyRepr, pyStr, PyTuple, typeName, type PyValue } from "./values";

export class FormatError extends Error {
  constructor(
    message: string,
    public readonly pyType: "ValueError" | "TypeError" | "KeyError" | "IndexError" = "ValueError",
  ) {
    super(message);
  }
}

interface Spec {
  fill: string;
  align: string | null;
  sign: string;
  alt: boolean;
  zero: boolean;
  width: number;
  grouping: string;
  precision: number | null;
  type: string;
}

function parseSpec(spec: string): Spec {
  const m = /^(?:([\s\S])?([<>=^]))?([+\- ])?(z)?(#)?(0)?(\d+)?([,_])?(?:\.(\d+))?([bcdeEfFgGnosxX%])?$/.exec(spec);
  if (!m) throw new FormatError("Invalid format specifier");
  return {
    fill: m[1] ?? (m[6] && !m[2] ? "0" : " "),
    align: m[2] ?? (m[6] ? "=" : null),
    sign: m[3] ?? "-",
    alt: Boolean(m[5]),
    zero: Boolean(m[6]),
    width: m[7] ? Number(m[7]) : 0,
    grouping: m[8] ?? "",
    precision: m[9] !== undefined ? Number(m[9]) : null,
    type: m[10] ?? "",
  };
}

/** toFixed with Python's round-half-even on exact ties (2.25 -> 2.2, but 2.675 -> 2.67 as it's below the tie). */
export function fixed(x: number, p: number): string {
  if (!Number.isFinite(x)) return x.toFixed(p);
  const exact = Math.abs(x).toFixed(Math.min(100, p + 60));
  const [ip, frac = ""] = exact.split(".");
  if (/^50*$/.test(frac.slice(p))) {
    const last = p > 0 ? frac[p - 1] : ip[ip.length - 1];
    if (Number(last) % 2 === 0) return `${x < 0 ? "-" : ""}${p > 0 ? `${ip}.${frac.slice(0, p)}` : ip}`;
  }
  return x.toFixed(p);
}

function group(intPart: string, sep: string): string {
  if (!sep) return intPart;
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

function padExp(s: string): string {
  return s.replace(/e([+-])(\d+)$/, (_m, sign: string, d: string) => `e${sign}${d.padStart(2, "0")}`);
}

function generalFormat(x: number, precision: number, alt: boolean, upper: boolean): string {
  const p = precision === 0 ? 1 : precision;
  if (x === 0) return alt ? `0.${"0".repeat(p - 1)}` : "0";
  if (!Number.isFinite(x)) return floatRepr(x);
  const exp = Math.floor(Math.log10(Math.abs(Number(x.toPrecision(p)))));
  let s: string;
  if (exp >= -4 && exp < p) {
    s = x.toFixed(Math.max(0, p - 1 - exp));
    if (!alt && s.includes(".")) s = s.replace(/\.?0+$/, "");
  } else {
    s = x.toExponential(p - 1);
    if (!alt) s = s.replace(/\.?0+e/, "e");
    s = padExp(s);
  }
  return upper ? s.toUpperCase() : s;
}

function applyAlign(body: string, sign: string, spec: Spec, defaultAlign: string): string {
  const total = sign.length + body.length;
  if (total >= spec.width) return sign + body;
  const pad = spec.width - total;
  const align = spec.align ?? defaultAlign;
  const fill = spec.fill;
  if (align === "=") return sign + fill.repeat(pad) + body;
  if (align === "<") return sign + body + fill.repeat(pad);
  if (align === "^") {
    const left = Math.floor(pad / 2);
    return fill.repeat(left) + sign + body + fill.repeat(pad - left);
  }
  return fill.repeat(pad) + sign + body;
}

function signOf(negative: boolean, spec: Spec): string {
  if (negative) return "-";
  return spec.sign === "+" ? "+" : spec.sign === " " ? " " : "";
}

/** format(value, spec). `custom` handles objects with their own __format__ (datetimes). */
export function formatValue(value: PyValue, specText: string, custom?: (v: PyObject, spec: string) => string | null): string {
  if (value instanceof PyObject && custom) {
    const r = custom(value, specText);
    if (r !== null) return r;
  }
  if (!specText) return pyStr(value);
  const spec = parseSpec(specText);
  if (typeof value === "string" || !isNumeric(value)) {
    if (spec.type && spec.type !== "s") throw new FormatError(`Unknown format code '${spec.type}' for object of type '${typeName(value)}'`);
    if (spec.sign !== "-" || spec.grouping) throw new FormatError(spec.grouping ? "Cannot specify ',' with 's'." : "Sign not allowed in string format specifier");
    let s = pyStr(value);
    if (spec.precision !== null) s = s.slice(0, spec.precision);
    if (spec.align === "=") throw new FormatError("'=' alignment not allowed in string format specifier");
    return applyAlign(s, "", spec, "<");
  }
  const isFloat = value instanceof PyFloat;
  let t = spec.type;
  const x = num(value);
  if (!t) t = isFloat ? (spec.precision !== null ? "g*" : "r") : "d";
  if (!isFloat && "eEfFgG%".includes(t)) {
    // ints format as floats with float presentation types
  } else if (isFloat && "bcdoxX".includes(t)) {
    throw new FormatError(`Unknown format code '${t}' for object of type 'float'`);
  }
  if (spec.precision !== null && "bcdoxX".includes(t)) throw new FormatError("Precision not allowed in integer format specifier");
  const negative = x < 0 || Object.is(x, -0);
  const ax = Math.abs(x);
  let body: string;
  switch (t) {
    case "d":
    case "n":
      body = group(ax.toFixed(0), spec.grouping);
      break;
    case "b":
    case "o":
    case "x":
    case "X": {
      const radix = t === "b" ? 2 : t === "o" ? 8 : 16;
      body = ax.toString(radix);
      if (t === "X") body = body.toUpperCase();
      if (spec.grouping === "_") body = body.replace(/\B(?=([0-9a-fA-F]{4})+(?!\w))/g, "_");
      if (spec.alt) body = `0${t === "X" ? "X" : t}${body}`;
      break;
    }
    case "c":
      return applyAlign(String.fromCodePoint(x), "", spec, "<");
    case "f":
    case "F": {
      const s = fixed(ax, spec.precision ?? 6);
      const [i, f] = s.split(".");
      body = group(i, spec.grouping) + (f !== undefined ? `.${f}` : spec.alt ? "." : "");
      if (!Number.isFinite(ax)) body = t === "F" ? "INF" : "inf";
      break;
    }
    case "e":
    case "E":
      body = padExp(ax.toExponential(spec.precision ?? 6));
      if (t === "E") body = body.toUpperCase();
      break;
    case "g":
    case "G":
      body = generalFormat(ax, spec.precision ?? 6, spec.alt, t === "G");
      break;
    case "g*": {
      // A float with a precision but no type: like 'g' but always shows a decimal point or exponent.
      body = generalFormat(ax, spec.precision ?? 6, spec.alt, false);
      if (!/[.e]/.test(body) && Number.isFinite(ax)) body += ".0";
      break;
    }
    case "%": {
      const s = fixed(ax * 100, spec.precision ?? 6);
      const [i, f] = s.split(".");
      body = `${group(i, spec.grouping)}${f !== undefined ? `.${f}` : ""}%`;
      break;
    }
    default: {
      // repr-style float with grouping support.
      const r = floatRepr(ax);
      const [i, f] = r.split(".");
      body = f !== undefined && !/e/.test(r) ? `${group(i, spec.grouping)}.${f}` : r;
    }
  }
  return applyAlign(body, signOf(negative && !(t === "d" && x === 0), spec), spec, ">");
}

// ------------------------------------------------------------ % formatting
export function percentFormat(fmt: string, args: PyValue, custom?: (v: PyObject, spec: string) => string | null): string {
  const positional = args instanceof PyTuple ? args.items : [args];
  const mapping = args instanceof PyDict ? args : null;
  let index = 0;
  let usedMapping = false;
  let out = "";
  const re = /%(?:\(([^)]*)\))?([-+ 0#]*)(\*|\d+)?(?:\.(\*|\d+))?([diouxXeEfFgGcrsa%])/g;
  let last = 0;
  const nextArg = (): PyValue => {
    if (index >= positional.length) throw new FormatError("not enough arguments for format string", "TypeError");
    return positional[index++];
  };
  for (let m = re.exec(fmt); m; m = re.exec(fmt)) {
    out += fmt.slice(last, m.index);
    last = re.lastIndex;
    const [, key, flags, widthText, precText, type] = m;
    if (type === "%") {
      out += "%";
      continue;
    }
    const width = widthText === "*" ? num(nextArg()) : widthText ? Number(widthText) : 0;
    const precision = precText === "*" ? num(nextArg()) : precText !== undefined ? Number(precText) : null;
    let value: PyValue;
    if (key !== undefined) {
      if (!mapping) throw new FormatError("format requires a mapping", "TypeError");
      const v = mapping.get(key);
      if (v === undefined) throw new FormatError(pyRepr(key), "KeyError");
      value = v;
      usedMapping = true;
    } else {
      value = nextArg();
    }
    const left = flags.includes("-");
    const zero = flags.includes("0") && !left;
    const sign = flags.includes("+") ? "+" : flags.includes(" ") ? " " : "";
    if (type === "s" || type === "r" || type === "a") {
      let s = type === "s" ? (value instanceof PyObject && custom ? (custom(value, "") ?? pyStr(value)) : pyStr(value)) : pyRepr(value);
      if (precision !== null) s = s.slice(0, precision);
      out += left ? s.padEnd(width) : s.padStart(width);
      continue;
    }
    if (!isNumeric(value)) throw new FormatError(`%${type} format: a real number is required, not ${typeName(value)}`, "TypeError");
    if (type === "c") {
      out += String.fromCodePoint(num(value));
      continue;
    }
    const t = type === "i" || type === "u" ? "d" : type;
    const v: PyValue = "dxXo".includes(t) ? Math.trunc(num(value)) : new PyFloat(num(value));
    const alt = flags.includes("#") ? "#" : "";
    const prec = precision !== null && "eEfFgG".includes(t) ? `.${precision}` : "";
    out += formatValue(v, `${left ? "<" : zero ? "" : ">"}${sign}${alt}${zero ? "0" : ""}${width || ""}${prec}${t}`);
  }
  out += fmt.slice(last);
  if (!mapping && !usedMapping && index < positional.length) throw new FormatError("not all arguments converted during string formatting", "TypeError");
  return out;
}

// ------------------------------------------------------------- str.format
export interface FieldAccess {
  attr(value: PyValue, name: string): PyValue;
  item(value: PyValue, key: PyValue): PyValue;
}

export function strFormat(fmt: string, args: PyValue[], kwargs: Map<string, PyValue>, access: FieldAccess, custom?: (v: PyObject, spec: string) => string | null): string {
  let auto = 0;
  let manual = false;
  const render = (text: string, depth: number): string => {
    let out = "";
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === "{" && text[i + 1] === "{") {
        out += "{";
        i += 2;
        continue;
      }
      if (c === "}" && text[i + 1] === "}") {
        out += "}";
        i += 2;
        continue;
      }
      if (c === "}") throw new FormatError("Single '}' encountered in format string");
      if (c !== "{") {
        out += c;
        i += 1;
        continue;
      }
      let j = i + 1;
      let nest = 0;
      while (j < text.length && (text[j] !== "}" || nest > 0)) {
        if (text[j] === "{") nest += 1;
        if (text[j] === "}") nest -= 1;
        j += 1;
      }
      if (j >= text.length) throw new FormatError("expected '}' before end of string");
      const field = text.slice(i + 1, j);
      i = j + 1;
      const m = /^([^!:]*)(?:!([rsa]))?(?::([\s\S]*))?$/.exec(field);
      if (!m) throw new FormatError("Invalid format field");
      const [, name, conv, specRaw] = m;
      const path = /^([^.[]*)((?:\.[^.[]+|\[[^\]]+\])*)$/.exec(name);
      if (!path) throw new FormatError(`Invalid field name '${name}'`);
      let value: PyValue;
      if (path[1] === "") {
        if (manual) throw new FormatError("cannot switch from manual field specification to automatic field numbering");
        if (auto >= args.length) throw new FormatError(`Replacement index ${auto} out of range for positional args tuple`, "IndexError");
        value = args[auto++];
      } else if (/^\d+$/.test(path[1])) {
        manual = true;
        const n = Number(path[1]);
        if (n >= args.length) throw new FormatError(`Replacement index ${n} out of range for positional args tuple`, "IndexError");
        value = args[n];
      } else {
        const v = kwargs.get(path[1]);
        if (v === undefined) throw new FormatError(pyRepr(path[1]), "KeyError");
        value = v;
      }
      for (const part of path[2].match(/\.[^.[]+|\[[^\]]+\]/g) ?? []) {
        if (part.startsWith(".")) value = access.attr(value, part.slice(1));
        else {
          const key = part.slice(1, -1);
          value = access.item(value, /^\d+$/.test(key) ? Number(key) : key);
        }
      }
      if (conv === "r" || conv === "a") value = pyRepr(value);
      else if (conv === "s") value = pyStr(value);
      const spec = specRaw === undefined ? "" : depth < 2 ? render(specRaw, depth + 1) : specRaw;
      out += formatValue(value, spec, custom);
    }
    return out;
  };
  return render(fmt, 0);
}
