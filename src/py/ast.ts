// Syntax tree for the lab's Python subset.

export type Expr =
  | { k: "name"; id: string; line: number }
  | { k: "const"; value: null | boolean | number | string; float?: boolean; line: number }
  | { k: "fstr"; parts: FPart[]; line: number }
  | { k: "list"; items: Expr[]; line: number }
  | { k: "tuple"; items: Expr[]; line: number }
  | { k: "set"; items: Expr[]; line: number }
  | { k: "dict"; entries: { key: Expr | null; value: Expr }[]; line: number }
  | { k: "starred"; value: Expr; line: number }
  | { k: "unary"; op: "-" | "+" | "not" | "~"; operand: Expr; line: number }
  | { k: "bin"; op: string; left: Expr; right: Expr; line: number }
  | { k: "bool"; op: "and" | "or"; values: Expr[]; line: number }
  | { k: "compare"; left: Expr; ops: string[]; rights: Expr[]; line: number }
  | { k: "ifexp"; test: Expr; body: Expr; orelse: Expr; line: number }
  | { k: "lambda"; params: Param[]; body: Expr; line: number }
  | { k: "call"; func: Expr; args: Arg[]; line: number }
  | { k: "attr"; value: Expr; attr: string; line: number }
  | { k: "index"; value: Expr; index: Expr; line: number }
  | { k: "slice"; lower: Expr | null; upper: Expr | null; step: Expr | null; line: number }
  | { k: "comp"; kind: "list" | "set" | "gen" | "dict"; elt: Expr; value?: Expr; gens: Comprehension[]; line: number };

export type FPart = string | { expr: Expr; conversion: "r" | "s" | "a" | null; spec: FPart[] | null; debug?: string };

export interface Comprehension {
  target: Expr;
  iter: Expr;
  ifs: Expr[];
}

export interface Arg {
  kind: "pos" | "kw" | "star" | "dstar";
  name?: string;
  value: Expr;
}

export interface Param {
  name: string;
  kind: "pos" | "varargs" | "kwonly" | "varkw";
  default: Expr | null;
}

export type Stmt =
  | { k: "expr"; value: Expr; line: number }
  | { k: "assign"; targets: Expr[]; value: Expr; line: number }
  | { k: "augassign"; target: Expr; op: string; value: Expr; line: number }
  | { k: "annassign"; target: Expr; value: Expr | null; line: number }
  | { k: "if"; test: Expr; body: Stmt[]; orelse: Stmt[]; line: number }
  | { k: "while"; test: Expr; body: Stmt[]; orelse: Stmt[]; line: number }
  | { k: "for"; target: Expr; iter: Expr; body: Stmt[]; orelse: Stmt[]; line: number }
  | { k: "def"; name: string; params: Param[]; body: Stmt[]; decorators: Expr[]; doc: string | null; line: number }
  | { k: "return"; value: Expr | null; line: number }
  | { k: "pass"; line: number }
  | { k: "break"; line: number }
  | { k: "continue"; line: number }
  | { k: "raise"; exc: Expr | null; cause: Expr | null; line: number }
  | { k: "try"; body: Stmt[]; handlers: Handler[]; orelse: Stmt[]; finalbody: Stmt[]; line: number }
  | { k: "with"; items: { expr: Expr; target: Expr | null }[]; body: Stmt[]; line: number }
  | { k: "import"; names: { name: string; asname: string | null }[]; line: number }
  | { k: "from"; module: string; names: { name: string; asname: string | null }[]; line: number }
  | { k: "global"; names: string[]; line: number }
  | { k: "nonlocal"; names: string[]; line: number }
  | { k: "del"; targets: Expr[]; line: number }
  | { k: "assert"; test: Expr; msg: Expr | null; line: number };

export interface Handler {
  type: Expr | null;
  name: string | null;
  body: Stmt[];
  line: number;
}
