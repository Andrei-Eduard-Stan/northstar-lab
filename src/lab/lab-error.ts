// Errors and shared operation types for the lab engine and its cloud modules.

import type { AuditSource } from "./types";

export type LabErrorCode =
  | "NotFound"
  | "AlreadyExists"
  | "InvalidArgument"
  | "AccessDenied"
  | "Constraint"
  | "PasswordPolicy"
  | "NotSupported"
  | "Unavailable";

/** A Windows event an operation should write (applied with the audit entry). */
export interface PendingEvent {
  computerId: string;
  key: string;
  params: string[];
}

export class LabError extends Error {
  readonly code: LabErrorCode;
  readonly target?: string;
  readonly detail?: string;
  /** Events still written when the operation fails (for example a service logon failure). */
  events?: PendingEvent[];
  /** Cloud error code (Microsoft Graph or Azure Resource Manager), e.g. Authorization_RequestDenied or ScopeLocked. */
  serviceCode?: string;
  constructor(code: LabErrorCode, message: string, target?: string, detail?: string) {
    super(message);
    this.name = "LabError";
    this.code = code;
    this.target = target;
    this.detail = detail;
  }
}

export interface OpContext {
  source: AuditSource;
  whatIf?: boolean;
}

export interface WhatIf {
  whatIf: true;
  operation: string;
  target: string;
}

export function isWhatIf(value: unknown): value is WhatIf {
  return typeof value === "object" && value !== null && (value as WhatIf).whatIf === true;
}

/** A cloud service error: the lab code plus the Graph or Resource Manager error code. */
export function cloudError(code: LabErrorCode, serviceCode: string, message: string, target?: string, detail?: string): LabError {
  const error = new LabError(code, message, target, detail);
  error.serviceCode = serviceCode;
  return error;
}
