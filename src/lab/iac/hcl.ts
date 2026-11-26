// A small HCL (Terraform language) parser: blocks with labels, attributes,
// expressions with operators and conditionals, string templates with ${},
// heredocs, lists, maps, function calls, traversals with [index], and for
// expressions. Evaluation lives in terraform.ts.

export class HclError extends Error {
  constructor(
    message: string,
    public readonly file: string,
    public readonly line: number,
    public readonly summary = "Invalid syntax",
  ) {
    super(message);
  }
}

type TokKind = "ident" | "number" | "string" | "heredoc" | "op" | "newline" | "eof";
interface Tok {
  kind: TokKind;
  value: string;
  line: number;
  parts?: (string | { expr: string; line: number })[];
}

export type HExpr =
  | { k: "lit"; v: unknown }
  | { k: "tpl"; parts: (string | HExpr)[] }
  | { k: "var"; name: string; line: number }
  | { k: "list"; items: HExpr[] }
  | { k: "map"; entries: { key: HExpr; value: HExpr }[] }
  | { k: "un"; op: string; e: HExpr }
  | { k: "bin"; op: string; l: HExpr; r: HExpr }
  | { k: "cond"; c: HExpr; t: HExpr; f: HExpr }
  | { k: "call"; name: string; args: HExpr[]; line: number }
  | { k: "attr"; e: HExpr; name: string; line: number }
  | { k: "index"; e: HExpr; i: HExpr }
  | { k: "splat"; e: HExpr; rest: string[] }
  | { k: "for"; key: string | null; value: string; source: HExpr; body: HExpr; keyExpr: HExpr | null; cond: HExpr | null; map: boolean };

export interface HAttribute {
  name: string;
  expr: HExpr;
  line: number;
}

export interface HBlock {
  type: string;
  labels: string[];
  attrs: HAttribute[];
  blocks: HBlock[];
  line: number;
  file: string;
}

function templateParts(text: string, file: string, startLine: number): (string | { expr: string; line: number })[] {
  const parts: (string | { expr: string; line: number })[] = [];
  let buf = "";
  let j = 0;
  while (j < text.length) {
    if (text.startsWith("$${", j)) {
      buf += "${";
      j += 3;
      continue;
    }
    if (text.startsWith("${", j)) {
      if (buf) parts.push(buf);
      buf = "";
      let depth = 1;
      let k = j + 2;
      let inStr = false;
      while (k < text.length && depth > 0) {
        if (text[k] === '"' && text[k - 1] !== "\\") inStr = !inStr;
        if (!inStr && text[k] === "{") depth += 1;
        if (!inStr && text[k] === "}") depth -= 1;
        k += 1;
      }
      if (depth > 0) throw new HclError("Unterminated template interpolation: the ${ sequence needs a closing }.", file, startLine, "Invalid template");
      parts.push({ expr: text.slice(j + 2, k - 1).trim().replace(/^~|~$/g, ""), line: startLine });
      j = k;
      continue;
    }
    if (text.startsWith("%{", j)) throw new HclError("Template directives (%{ if } and %{ for }) aren't supported in the lab's Terraform.", file, startLine, "Unsupported template directive");
    buf += text[j];
    j += 1;
  }
  if (buf || !parts.length) parts.push(buf);
  return parts;
}

function lex(src: string, file: string): Tok[] {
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
    if (c === "#" || (c === "/" && src[i + 1] === "/")) {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) throw new HclError("Unterminated comment: the /* has no matching */.", file, line);
      line += src.slice(i, end).split("\n").length - 1;
      i = end + 2;
      continue;
    }
    if (src.startsWith("<<", i)) {
      const m = /^<<(-?)([A-Za-z_][A-Za-z0-9_]*)\r?\n/.exec(src.slice(i));
      if (!m) throw new HclError("Invalid heredoc: use <<EOT followed by a new line.", file, line);
      const startLine = line;
      let j = i + m[0].length;
      const lines: string[] = [];
      for (;;) {
        const nl = src.indexOf("\n", j);
        const textLine = src.slice(j, nl < 0 ? src.length : nl);
        line += 1;
        if (textLine.trim() === m[2]) {
          j = nl < 0 ? src.length : nl;
          break;
        }
        if (nl < 0) throw new HclError(`Unterminated heredoc: the closing ${m[2]} is missing.`, file, startLine);
        lines.push(textLine);
        j = nl + 1;
      }
      let body = lines;
      if (m[1] === "-") {
        const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)?.[0].length ?? 0));
        body = lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
      }
      const text = body.join("\n") + (body.length ? "\n" : "");
      push("heredoc", text, { parts: templateParts(text, file, startLine), line: startLine });
      i = j;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let text = "";
      for (;;) {
        if (j >= src.length || src[j] === "\n") throw new HclError("Unterminated template string: a quoted string needs a closing quote on the same line.", file, line, "Invalid multi-line string");
        const ch = src[j];
        if (ch === "\\") {
          const n = src[j + 1];
          const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" };
          if (n === "u") {
            text += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16));
            j += 6;
            continue;
          }
          if (!(n in map)) throw new HclError(`The escape sequence \\${n} isn't valid in a quoted string.`, file, line, "Invalid escape sequence");
          text += map[n];
          j += 2;
          continue;
        }
        if (ch === "$" && src[j + 1] === "{") {
          // Copy the interpolation verbatim (quotes inside it don't end the string).
          let depth = 1;
          let k = j + 2;
          let inStr = false;
          while (k < src.length && depth > 0 && src[k] !== "\n") {
            if (src[k] === '"' && src[k - 1] !== "\\") inStr = !inStr;
            if (!inStr && src[k] === "{") depth += 1;
            if (!inStr && src[k] === "}") depth -= 1;
            k += 1;
          }
          text += src.slice(j, k);
          j = k;
          continue;
        }
        if (ch === '"') break;
        text += ch;
        j += 1;
      }
      push("string", text, { parts: templateParts(text, file, line) });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^\d+(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i)) as RegExpExecArray;
      push("number", m[0]);
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(i)) as RegExpExecArray;
      push("ident", m[0]);
      i += m[0].length;
      continue;
    }
    const ops = ["==", "!=", "<=", ">=", "&&", "||", "=>", "...", "{", "}", "[", "]", "(", ")", ",", ".", "=", ":", "?", "!", "<", ">", "+", "-", "*", "/", "%"];
    const op = ops.find((o) => src.startsWith(o, i));
    if (!op) throw new HclError(`The character "${c}" is not valid here.`, file, line, "Invalid character");
    push("op", op);
    i += op.length;
  }
  push("newline", "\n");
  push("eof", "");
  return toks;
}

class Parser {
  private pos = 0;
  constructor(
    private readonly toks: Tok[],
    private readonly file: string,
  ) {}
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
  private eat(v: string) {
    if (!this.isOp(v)) return false;
    this.pos += 1;
    return true;
  }
  private expect(v: string, summary = "Missing expected token") {
    if (!this.eat(v)) throw new HclError(`Expected "${v}" here, but found ${this.describe(this.peek())}.`, this.file, this.peek().line, summary);
  }
  private describe(t: Tok) {
    return t.kind === "newline" ? "a new line" : t.kind === "eof" ? "the end of the file" : `"${t.value}"`;
  }
  private nl() {
    while (this.peek().kind === "newline") this.pos += 1;
  }

  body(closing: string | null): { attrs: HAttribute[]; blocks: HBlock[] } {
    const attrs: HAttribute[] = [];
    const blocks: HBlock[] = [];
    this.nl();
    while (!(closing && this.isOp(closing)) && this.peek().kind !== "eof") {
      const t = this.next();
      if (t.kind !== "ident") throw new HclError(`An argument or block definition is required here, but found ${this.describe(t)}.`, this.file, t.line, "Argument or block definition required");
      if (this.isOp("=")) {
        this.next();
        const expr = this.expr();
        if (!(this.peek().kind === "newline" || this.peek().kind === "eof" || (closing && this.isOp(closing)))) throw new HclError(`An argument definition must end with a newline, but found ${this.describe(this.peek())}.`, this.file, this.peek().line, "Missing newline after argument");
        if (attrs.some((a) => a.name === t.value)) throw new HclError(`The argument "${t.value}" was already set. Each argument may be set only once.`, this.file, t.line, "Attribute redefined");
        attrs.push({ name: t.value, expr, line: t.line });
      } else {
        const labels: string[] = [];
        while (this.peek().kind === "string" || this.peek().kind === "ident") labels.push(this.next().value);
        this.expect("{", "Invalid block definition");
        const inner = this.body("}");
        this.expect("}", "Unclosed configuration block");
        blocks.push({ type: t.value, labels, attrs: inner.attrs, blocks: inner.blocks, line: t.line, file: this.file });
      }
      this.nl();
    }
    return { attrs, blocks };
  }

  expr(): HExpr {
    const c = this.binary(0);
    if (this.eat("?")) {
      this.nl();
      const t = this.expr();
      this.nl();
      this.expect(":");
      this.nl();
      return { k: "cond", c, t, f: this.expr() };
    }
    return c;
  }

  private static PREC: [string[], number][] = [
    [["||"], 1],
    [["&&"], 2],
    [["==", "!="], 3],
    [["<", ">", "<=", ">="], 4],
    [["+", "-"], 5],
    [["*", "/", "%"], 6],
  ];

  private binary(min: number): HExpr {
    let left = this.unary();
    for (;;) {
      const t = this.peek();
      const entry = t.kind === "op" ? Parser.PREC.find(([ops]) => ops.includes(t.value)) : undefined;
      if (!entry || entry[1] <= min) return left;
      this.next();
      this.nl();
      left = { k: "bin", op: t.value, l: left, r: this.binary(entry[1]) };
    }
  }

  private unary(): HExpr {
    if (this.eat("!")) return { k: "un", op: "!", e: this.unary() };
    if (this.eat("-")) return { k: "un", op: "-", e: this.unary() };
    return this.postfix();
  }

  private postfix(): HExpr {
    let e = this.primary();
    for (;;) {
      if (this.isOp(".")) {
        this.next();
        if (this.eat("*")) {
          const rest: string[] = [];
          while (this.isOp(".") && this.peek(1).kind === "ident") {
            this.next();
            rest.push(this.next().value);
          }
          e = { k: "splat", e, rest };
          continue;
        }
        const t = this.next();
        if (t.kind === "number") e = { k: "index", e, i: { k: "lit", v: Number(t.value) } };
        else if (t.kind === "ident") e = { k: "attr", e, name: t.value, line: t.line };
        else throw new HclError(`An attribute name is required after a dot, but found ${this.describe(t)}.`, this.file, t.line, "Invalid attribute name");
      } else if (this.isOp("[")) {
        this.next();
        if (this.isOp("*") && this.peek(1).kind === "op" && this.peek(1).value === "]") {
          this.next();
          this.next();
          const rest: string[] = [];
          while (this.isOp(".") && this.peek(1).kind === "ident") {
            this.next();
            rest.push(this.next().value);
          }
          e = { k: "splat", e, rest };
          continue;
        }
        this.nl();
        const i = this.expr();
        this.nl();
        this.expect("]");
        e = { k: "index", e, i };
      } else return e;
    }
  }

  template(t: Tok): HExpr {
    const parts = (t.parts ?? [t.value]).map((p) => (typeof p === "string" ? p : new Parser(lex(p.expr, this.file).map((x) => ({ ...x, line: p.line })), this.file).expr()));
    if (parts.length === 1 && typeof parts[0] !== "string") return parts[0];
    return { k: "tpl", parts };
  }

  private primary(): HExpr {
    const t = this.next();
    if (t.kind === "number") return { k: "lit", v: Number(t.value) };
    if (t.kind === "string" || t.kind === "heredoc") return this.template(t);
    if (t.kind === "ident") {
      if (t.value === "true" || t.value === "false") return { k: "lit", v: t.value === "true" };
      if (t.value === "null") return { k: "lit", v: null };
      if (this.isOp("(")) {
        this.next();
        const args: HExpr[] = [];
        this.nl();
        while (!this.isOp(")")) {
          args.push(this.expr());
          this.nl();
          if (this.eat("...")) this.nl();
          if (!this.eat(",")) break;
          this.nl();
        }
        this.expect(")");
        return { k: "call", name: t.value, args, line: t.line };
      }
      return { k: "var", name: t.value, line: t.line };
    }
    if (t.kind === "op" && t.value === "(") {
      this.nl();
      const e = this.expr();
      this.nl();
      this.expect(")");
      return e;
    }
    if (t.kind === "op" && t.value === "[") {
      this.nl();
      if (this.peek().kind === "ident" && this.peek().value === "for") return this.forExpr(false);
      const items: HExpr[] = [];
      while (!this.isOp("]")) {
        if (this.peek().kind === "eof") throw new HclError('Expected "]" to close the list.', this.file, t.line, "Missing item separator");
        items.push(this.expr());
        this.nl();
        if (!this.eat(",")) break;
        this.nl();
      }
      this.nl();
      this.expect("]", "Missing item separator");
      return { k: "list", items };
    }
    if (t.kind === "op" && t.value === "{") {
      this.nl();
      if (this.peek().kind === "ident" && this.peek().value === "for") return this.forExpr(true);
      const entries: { key: HExpr; value: HExpr }[] = [];
      while (!this.isOp("}")) {
        if (this.peek().kind === "eof") throw new HclError('Expected "}" to close the map.', this.file, t.line, "Missing attribute separator");
        const keyTok = this.peek();
        const key: HExpr = keyTok.kind === "ident" && !(this.peek(1).kind === "op" && this.peek(1).value === "(") ? (this.next(), { k: "lit", v: keyTok.value }) : this.expr();
        if (!this.eat("=") && !this.eat(":")) throw new HclError('Expected "=" or ":" after a map key.', this.file, keyTok.line, "Missing key/value separator");
        this.nl();
        entries.push({ key, value: this.expr() });
        this.eat(",");
        this.nl();
      }
      this.expect("}");
      return { k: "map", entries };
    }
    throw new HclError(`Expected the start of an expression, but found ${this.describe(t)}.`, this.file, t.line, "Invalid expression");
  }

  private forExpr(map: boolean): HExpr {
    this.next(); // for
    const first = this.next().value;
    let key: string | null = null;
    let value = first;
    if (this.eat(",")) {
      key = first;
      value = this.next().value;
    }
    if (this.next().value !== "in") throw new HclError('Expected "in" in the for expression.', this.file, this.peek().line, "Invalid 'for' expression");
    const source = this.expr();
    this.expect(":");
    this.nl();
    let keyExpr: HExpr | null = null;
    let body = this.expr();
    if (map) {
      this.expect("=>");
      keyExpr = body;
      body = this.expr();
    }
    this.nl();
    let cond: HExpr | null = null;
    if (this.peek().kind === "ident" && this.peek().value === "if") {
      this.next();
      cond = this.expr();
    }
    this.nl();
    this.expect(map ? "}" : "]");
    return { k: "for", key, value, source, body, keyExpr, cond, map };
  }
}

/** Parse every .tf file into top-level blocks (attributes at the top level are an error, as in Terraform). */
export function parseHcl(files: { name: string; content: string }[]): HBlock[] {
  const out: HBlock[] = [];
  for (const f of files) {
    const parser = new Parser(lex(f.content, f.name), f.name);
    const body = parser.body(null);
    if (body.attrs.length) throw new HclError(`An argument named "${body.attrs[0].name}" is not expected here: top-level definitions are blocks (resource, variable, output, ...).`, f.name, body.attrs[0].line, "Unsupported argument");
    out.push(...body.blocks);
  }
  return out;
}

/** Parse a .tfvars file (attributes only). */
export function parseTfvars(name: string, content: string): HAttribute[] {
  const parser = new Parser(lex(content, name), name);
  const body = parser.body(null);
  if (body.blocks.length) throw new HclError("A .tfvars file can only set variables (name = value).", name, body.blocks[0].line, "Unexpected block");
  return body.attrs;
}

/** Parse a template (templatefile): literal text with ${...} interpolations. */
export function parseTemplate(text: string, file: string): HExpr {
  const parser = new Parser([{ kind: "eof", value: "", line: 1 }], file);
  return parser.template({ kind: "string", value: text, line: 1, parts: templateParts(text, file, 1) });
}
