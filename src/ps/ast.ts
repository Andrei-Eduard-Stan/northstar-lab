// Abstract syntax tree for the supported PowerShell language subset.

export interface SourceText {
  name: string | null;
  text: string;
}

interface Node {
  start: number;
  end: number;
}

export interface TypeName {
  name: string;
  isArray: boolean;
}

export interface AttributeAst extends Node {
  name: string;
  positional: Expr[];
  named: { name: string; value: Expr | null }[];
}

export interface ParamAst extends Node {
  name: string;
  type: TypeName | null;
  defaultValue: Expr | null;
  attributes: AttributeAst[];
}

export interface ParamBlockAst extends Node {
  params: ParamAst[];
  attributes: AttributeAst[];
}

export interface ScriptBlockAst extends Node {
  kind: "ScriptBlock";
  source: SourceText;
  paramBlock: ParamBlockAst | null;
  beginBlock: Stmt[] | null;
  processBlock: Stmt[] | null;
  endBlock: Stmt[] | null;
  /** Comment-based help .SYNOPSIS, when present. */
  synopsis: string | null;
}

// ------------------------------------------------------------ statements
export interface PipelineStmt extends Node {
  kind: "Pipeline";
  elements: PipelineElement[];
}

export interface AssignStmt extends Node {
  kind: "Assign";
  target: Expr;
  op: "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "??=";
  value: Stmt;
}

export interface IfStmt extends Node {
  kind: "If";
  clauses: { condition: Stmt; body: Stmt[] }[];
  elseBody: Stmt[] | null;
}

export interface ForeachStmt extends Node {
  kind: "Foreach";
  variable: string;
  iterable: Stmt;
  body: Stmt[];
  label: string | null;
}

export interface ForStmt extends Node {
  kind: "For";
  init: Stmt | null;
  condition: Stmt | null;
  iterator: Stmt | null;
  body: Stmt[];
  label: string | null;
}

export interface WhileStmt extends Node {
  kind: "While";
  condition: Stmt;
  body: Stmt[];
  label: string | null;
}

export interface DoStmt extends Node {
  kind: "Do";
  body: Stmt[];
  condition: Stmt;
  until: boolean;
  label: string | null;
}

export interface SwitchClause {
  pattern: Expr | "default";
  body: Stmt[];
}

export interface SwitchStmt extends Node {
  kind: "Switch";
  subject: Stmt;
  mode: "exact" | "wildcard" | "regex";
  caseSensitive: boolean;
  clauses: SwitchClause[];
  label: string | null;
}

export interface FunctionStmt extends Node {
  kind: "Function";
  name: string;
  body: ScriptBlockAst;
  isFilter: boolean;
}

export interface ReturnStmt extends Node {
  kind: "Return";
  value: Stmt | null;
}

export interface FlowStmt extends Node {
  kind: "Break" | "Continue";
  label: string | null;
}

export interface ThrowStmt extends Node {
  kind: "Throw";
  value: Stmt | null;
}

export interface ExitStmt extends Node {
  kind: "Exit";
  value: Stmt | null;
}

export interface TryStmt extends Node {
  kind: "Try";
  body: Stmt[];
  catches: { types: string[]; body: Stmt[] }[];
  finallyBody: Stmt[] | null;
}

export type Stmt =
  | PipelineStmt
  | AssignStmt
  | IfStmt
  | ForeachStmt
  | ForStmt
  | WhileStmt
  | DoStmt
  | SwitchStmt
  | FunctionStmt
  | ReturnStmt
  | FlowStmt
  | ThrowStmt
  | ExitStmt
  | TryStmt;

// ------------------------------------------------------------- commands
export type CommandElement =
  | { kind: "param"; name: string; value: Expr | null; start: number; end: number }
  | { kind: "arg"; value: Expr; start: number; end: number }
  | { kind: "splat"; name: string; start: number; end: number };

export interface Redirection {
  stream: "output" | "error" | "all";
  append: boolean;
  /** null target means 2>&1 style merge. */
  target: Expr | null;
}

export interface CommandAst extends Node {
  kind: "Command";
  invocation: "normal" | "call" | "dot";
  name: string | null;
  nameExpr: Expr | null;
  elements: CommandElement[];
  redirections: Redirection[];
}

export interface ExprElement extends Node {
  kind: "ExprElement";
  expr: Expr;
}

export type PipelineElement = CommandAst | ExprElement;

// ---------------------------------------------------------- expressions
export interface ConstExpr extends Node {
  kind: "Const";
  value: string | number | boolean | null;
  bareword?: boolean;
}

export interface ExpandExpr extends Node {
  kind: "Expand";
  parts: (string | Expr)[];
}

export interface VariableExpr extends Node {
  kind: "Variable";
  name: string;
  scope: string | null;
}

export interface ArrayLiteralExpr extends Node {
  kind: "ArrayLiteral";
  items: Expr[];
}

export interface ArrayExpr extends Node {
  kind: "ArrayExpr";
  body: Stmt[];
}

export interface SubExpr extends Node {
  kind: "SubExpr";
  body: Stmt[];
}

export interface ParenExpr extends Node {
  kind: "Paren";
  stmt: Stmt;
}

export interface HashExpr extends Node {
  kind: "Hash";
  entries: { key: Expr; value: Stmt }[];
  ordered: boolean;
}

export interface ScriptBlockExpr extends Node {
  kind: "ScriptBlockExpr";
  block: ScriptBlockAst;
}

export interface TypeExpr extends Node {
  kind: "Type";
  type: TypeName;
}

export interface CastExpr extends Node {
  kind: "Cast";
  type: TypeName;
  operand: Expr;
}

export interface MemberExpr extends Node {
  kind: "Member";
  target: Expr;
  name: Expr;
  isStatic: boolean;
  nullConditional: boolean;
}

export interface InvokeExpr extends Node {
  kind: "Invoke";
  target: Expr;
  name: Expr;
  args: Expr[];
  isStatic: boolean;
  nullConditional: boolean;
}

export interface IndexExpr extends Node {
  kind: "Index";
  target: Expr;
  index: Expr;
}

export type UnaryOp = "-not" | "-bnot" | "-" | "+" | "-split" | "-join" | "++pre" | "--pre" | "++post" | "--post";

export interface UnaryExpr extends Node {
  kind: "Unary";
  op: UnaryOp;
  operand: Expr;
}

export interface BinaryExpr extends Node {
  kind: "Binary";
  op: string;
  left: Expr;
  right: Expr;
}

export type Expr =
  | ConstExpr
  | ExpandExpr
  | VariableExpr
  | ArrayLiteralExpr
  | ArrayExpr
  | SubExpr
  | ParenExpr
  | HashExpr
  | ScriptBlockExpr
  | TypeExpr
  | CastExpr
  | MemberExpr
  | InvokeExpr
  | IndexExpr
  | UnaryExpr
  | BinaryExpr;
