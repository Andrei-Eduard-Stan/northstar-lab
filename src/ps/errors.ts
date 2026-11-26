// Errors and control-flow signals used by the interpreter.

import { ErrorRecordValue, type ErrorPosition } from "./values";

/** A terminating error: catchable by try/catch, otherwise ends the statement. */
export class PSRuntimeException extends Error {
  readonly record: ErrorRecordValue;
  constructor(record: ErrorRecordValue) {
    super(record.message);
    this.name = "PSRuntimeException";
    this.record = record;
  }
}

export class BreakSignal {
  readonly label: string | null;
  constructor(label: string | null) {
    this.label = label;
  }
}

export class ContinueSignal {
  readonly label: string | null;
  constructor(label: string | null) {
    this.label = label;
  }
}

export class ReturnSignal {}

export class ExitSignal {
  readonly code: number;
  constructor(code: number) {
    this.code = code;
  }
}

/** Thrown by Select-Object -First to stop upstream commands. */
export class StopUpstreamSignal {
  readonly owner: object;
  constructor(owner: object) {
    this.owner = owner;
  }
}

/** Resource guard (time, steps, depth): not catchable by scripts. */
export class LimitExceeded extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LimitExceeded";
  }
}

export type ErrorCategory =
  | "NotSpecified"
  | "ObjectNotFound"
  | "InvalidArgument"
  | "InvalidOperation"
  | "InvalidData"
  | "PermissionDenied"
  | "ResourceExists"
  | "ParserError"
  | "NotImplemented"
  | "InvalidType"
  | "ResourceUnavailable"
  | "SecurityError"
  | "OperationStopped"
  | "ReadError"
  | "WriteError"
  | "OpenError"
  | "OperationTimeout";

export function makeError(
  message: string,
  options: {
    category?: ErrorCategory;
    errorId?: string;
    exceptionType?: string;
    exceptionTypes?: string[];
    target?: unknown;
    command?: string | null;
    position?: ErrorPosition | null;
  } = {},
): ErrorRecordValue {
  return new ErrorRecordValue({
    message,
    category: options.category ?? "NotSpecified",
    errorId: options.errorId,
    exceptionType: options.exceptionType,
    exceptionTypes: options.exceptionTypes,
    targetObject: options.target,
    commandName: options.command ?? null,
    position: options.position ?? null,
  });
}

export function terminating(message: string, options: Parameters<typeof makeError>[1] = {}): PSRuntimeException {
  return new PSRuntimeException(makeError(message, options));
}

/** ConciseView rendering (PowerShell 7) of an error record. */
export function renderError(record: ErrorRecordValue, detailed: boolean): string[] {
  // A native program's stderr (python.exe, terraform.exe) is shown as it was written.
  if (record.errorId === "NativeCommandError") return [record.message];
  const label =
    record.commandName ??
    (record.category === "ParserError"
      ? "ParserError"
      : record.category === "OperationStopped"
        ? "Exception"
        : record.category === "NotSpecified"
          ? record.reason === "RuntimeException"
            ? "Exception"
            : record.reason
          : record.category);
  const info = record.lineInfo();
  if (!detailed || !info || !record.position) {
    return [`${label}: ${record.message}`];
  }
  const where = record.position.scriptName ? `${record.position.scriptName}:${info.line}` : "";
  const gutter = String(info.line).length + 1;
  const pad = " ".repeat(Math.max(4, gutter));
  const extentLength = Math.max(1, Math.min(record.position.end - record.position.start, info.lineText.length - info.column + 1));
  const lines = [`${label}: ${where}`, `Line |`];
  lines.push(`${String(info.line).padStart(pad.length)} |  ${info.lineText}`);
  lines.push(`${pad} |  ${" ".repeat(Math.max(0, info.column - 1))}${"~".repeat(extentLength)}`);
  for (const messageLine of record.message.split("\n")) lines.push(`${pad} | ${messageLine}`);
  return lines;
}
