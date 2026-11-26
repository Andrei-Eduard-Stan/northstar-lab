// Tokenizer for the lab's Python subset: indentation (INDENT/DEDENT),
// implicit line joining inside brackets, backslash continuation, comments,
// numbers, operators and string literals (including raw, triple-quoted and
// f-strings, whose replacement fields the parser splits out).

export type TokKind = "name" | "number" | "string" | "op" | "newline" | "indent" | "dedent" | "eof";

export interface Tok {
  kind: TokKind;
  value: string;
  line: number;
  /** Strings: an f-string (value is the raw body, unescaped). */
  fstring?: boolean;
  /** Strings: a raw string (no escape processing). */
  raw?: boolean;
  /** Numbers: written as a float literal. */
  float?: boolean;
}

export class PySyntaxError extends Error {
  constructor(
    message: string,
    public readonly line: number,
  ) {
    super(message);
  }
}

const OPERATORS = ["**=", "//=", ">>=", "<<=", "->", "**", "//", "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", ":=", "<<", ">>", "+", "-", "*", "/", "%", "@", "<", ">", "=", "(", ")", "[", "]", "{", "}", ",", ":", ".", ";", "&", "|", "^", "~"];

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', "0": "\0", a: "\x07", b: "\b", f: "\f", v: "\v", "\n": "" };

/** Process backslash escapes in a (non-raw) string body. */
export function unescape(body: string, line: number): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = body[i + 1];
    if (n === undefined) {
      out += "\\";
      break;
    }
    if (n in ESCAPES) {
      out += ESCAPES[n];
      i += 1;
      continue;
    }
    if (n === "x" || n === "u" || n === "U") {
      const len = n === "x" ? 2 : n === "u" ? 4 : 8;
      const hex = body.slice(i + 2, i + 2 + len);
      if (!new RegExp(`^[0-9a-fA-F]{${len}}$`).test(hex)) throw new PySyntaxError(`(unicode error) truncated \\${n} escape`, line);
      out += String.fromCodePoint(parseInt(hex, 16));
      i += 1 + len;
      continue;
    }
    // Unknown escapes keep the backslash, as Python does (with a warning).
    out += `\\${n}`;
    i += 1;
  }
  return out;
}

export function tokenize(source: string): Tok[] {
  const toks: Tok[] = [];
  const indents = [0];
  let depth = 0;
  let i = 0;
  let line = 1;
  let atLineStart = true;
  const n = source.length;

  const push = (kind: TokKind, value: string, extra: Partial<Tok> = {}) => toks.push({ kind, value, line, ...extra });

  while (i < n) {
    if (atLineStart && depth === 0) {
      // Measure indentation; skip blank and comment-only lines entirely.
      let col = 0;
      let j = i;
      while (j < n && (source[j] === " " || source[j] === "\t" || source[j] === "\f")) {
        col = source[j] === "\t" ? (Math.floor(col / 8) + 1) * 8 : col + 1;
        j += 1;
      }
      if (j >= n) {
        i = j;
        break;
      }
      const c = source[j];
      if (c === "\n" || c === "\r" || c === "#") {
        while (j < n && source[j] !== "\n") j += 1;
        i = j + 1;
        line += 1;
        continue;
      }
      if (c === "\\" && (source[j + 1] === "\n" || (source[j + 1] === "\r" && source[j + 2] === "\n"))) {
        i = j;
        atLineStart = false;
        continue;
      }
      const top = indents[indents.length - 1];
      if (col > top) {
        indents.push(col);
        push("indent", "");
      } else if (col < top) {
        while (indents[indents.length - 1] > col) {
          indents.pop();
          push("dedent", "");
        }
        if (indents[indents.length - 1] !== col) throw new PySyntaxError("unindent does not match any outer indentation level", line);
      }
      i = j;
      atLineStart = false;
      continue;
    }
    const c = source[i];
    if (c === " " || c === "\t" || c === "\f" || c === "\r") {
      i += 1;
      continue;
    }
    if (c === "#") {
      while (i < n && source[i] !== "\n") i += 1;
      continue;
    }
    if (c === "\\" && (source[i + 1] === "\n" || (source[i + 1] === "\r" && source[i + 2] === "\n"))) {
      i += source[i + 1] === "\n" ? 2 : 3;
      line += 1;
      continue;
    }
    if (c === "\n") {
      if (depth === 0) {
        if (toks.length && toks[toks.length - 1].kind !== "newline") push("newline", "");
        atLineStart = true;
      }
      i += 1;
      line += 1;
      continue;
    }
    // Strings, with optional prefixes (r, f, b, u in any case and order).
    const prefix = /^([rRfFbBuU]{1,2})?(['"])/.exec(source.slice(i, i + 4));
    if (prefix && (prefix[1] === undefined || /^(r|f|b|u|rf|fr|rb|br)$/i.test(prefix[1]))) {
      const p = (prefix[1] ?? "").toLowerCase();
      const quote = prefix[2];
      let j = i + (prefix[1]?.length ?? 0);
      const triple = source.startsWith(quote.repeat(3), j);
      const delim = triple ? quote.repeat(3) : quote;
      j += delim.length;
      const startLine = line;
      let body = "";
      for (;;) {
        if (j >= n) throw new PySyntaxError(triple ? "unterminated triple-quoted string literal" : "unterminated string literal", startLine);
        const ch = source[j];
        if (ch === "\\") {
          body += ch + (source[j + 1] ?? "");
          if (source[j + 1] === "\n") line += 1;
          j += 2;
          continue;
        }
        if (source.startsWith(delim, j)) {
          j += delim.length;
          break;
        }
        if (ch === "\n") {
          if (!triple) throw new PySyntaxError("unterminated string literal", startLine);
          line += 1;
        }
        body += ch;
        j += 1;
      }
      const raw = p.includes("r");
      if (p.includes("f")) toks.push({ kind: "string", value: body, line: startLine, fstring: true, raw });
      else toks.push({ kind: "string", value: raw ? body : unescape(body, startLine), line: startLine, raw });
      i = j;
      continue;
    }
    if (/[A-Za-z_\u00c0-\uffff]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_\u00c0-\uffff]/.test(source[j])) j += 1;
      push("name", source.slice(i, j));
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(source[i + 1] ?? ""))) {
      const m = /^(0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*\.)/.exec(source.slice(i));
      const text = m ? m[0] : c;
      if (/[jJ]/.test(source[i + text.length] ?? "")) throw new PySyntaxError("complex numbers aren't supported in the lab's Python", line);
      push("number", text.replace(/_/g, ""), { float: /^[^xob]*[.eE]/i.test(text) && !/^0[xob]/i.test(text) });
      i += text.length;
      continue;
    }
    const op = OPERATORS.find((o) => source.startsWith(o, i));
    if (op) {
      if (op === "(" || op === "[" || op === "{") depth += 1;
      if (op === ")" || op === "]" || op === "}") depth = Math.max(0, depth - 1);
      push("op", op);
      i += op.length;
      continue;
    }
    if (c === "$" || c === "?" || c === "`" || c === "!") throw new PySyntaxError(`invalid character '${c}'`, line);
    throw new PySyntaxError(`invalid character '${c}' (U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")})`, line);
  }
  if (toks.length && toks[toks.length - 1].kind !== "newline") push("newline", "");
  while (indents.length > 1) {
    indents.pop();
    push("dedent", "");
  }
  push("eof", "");
  return toks;
}
