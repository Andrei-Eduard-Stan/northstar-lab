// PowerShell syntax colouring for the script editor. Prism only tokenizes:
// React renders each token as text, so no Prism-built HTML reaches the page,
// and the tokens always join back to the input text.
import "./prism-manual";
import Prism from "prismjs";
import "prismjs/components/prism-powershell";
import "prismjs/components/prism-python";
import "prismjs/components/prism-json";
import "prismjs/components/prism-bicep";
import "prismjs/components/prism-hcl";

export type PsTokenKind = "plain" | "comment" | "string" | "variable" | "keyword" | "function" | "number" | "operator" | "punctuation" | "boolean";

export interface PsToken {
  kind: PsTokenKind;
  text: string;
}

const KIND: Record<string, PsTokenKind> = {
  comment: "comment",
  string: "string",
  variable: "variable",
  keyword: "keyword",
  function: "function",
  command: "function",
  number: "number",
  operator: "operator",
  punctuation: "punctuation",
  boolean: "boolean",
  namespace: "keyword",
  "triple-quoted-string": "string",
  "string-interpolation": "string",
  builtin: "function",
  "class-name": "function",
  decorator: "keyword",
  interpolation: "plain",
  property: "variable",
  type: "keyword",
  datatype: "keyword",
  heredoc: "string",
  "interpolated-string": "string",
  "string-literal": "string",
};

export function highlightPowerShell(code: string): PsToken[] {
  return highlightCode(code, "powershell");
}

export type CodeLanguage = "powershell" | "python" | "bicep" | "hcl" | "json" | "plain";

/** The editor language for a file in C:\Lab. */
export function languageOf(name: string): CodeLanguage {
  if (/\.py$/i.test(name)) return "python";
  if (/\.bicep$/i.test(name)) return "bicep";
  if (/\.(tf|tfvars|hcl)$/i.test(name)) return "hcl";
  if (/\.(json|tfstate|tfplan|backup)$/i.test(name) || /^tfplan$/i.test(name)) return "json";
  if (/\.(ps1|psm1)$/i.test(name)) return "powershell";
  return "plain";
}

/** Tokens for the script editor: PowerShell, Python, Bicep, HCL (Terraform) or JSON. */
export function highlightCode(code: string, language: CodeLanguage): PsToken[] {
  const grammar = Prism.languages[language];
  if (!grammar) return [{ kind: "plain", text: code }];
  const out: PsToken[] = [];
  const walk = (stream: Prism.TokenStream, inherited: PsTokenKind) => {
    if (typeof stream === "string") {
      out.push({ kind: inherited, text: stream });
      return;
    }
    if (Array.isArray(stream)) {
      for (const item of stream) walk(item, inherited);
      return;
    }
    const alias = Array.isArray(stream.alias) ? stream.alias[0] : stream.alias;
    const kind = KIND[stream.type] ?? (alias ? KIND[alias] : undefined) ?? inherited;
    walk(stream.content, kind);
  };
  walk(Prism.tokenize(code, grammar), "plain");
  return out;
}
