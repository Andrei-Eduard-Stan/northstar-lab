// The narrow interface the cloud operation modules (Entra ID, Entra Connect,
// Azure) use to change the world through the engine's pipeline: authorise the
// acting persona's cloud account, apply to a copy-on-write draft, audit
// (and, for Azure, write the activity log), then commit.

import type { OpContext, PendingEvent, WhatIf } from "./lab-error";
import type { PersonaId, Right } from "./permissions";
import type { AttributeChange, AuditEntry, AuditSource, CloudUser, DirectoryObject, World } from "./types";

export interface CloudMeta {
  operation: string;
  target: string;
  targetId?: string;
  source: AuditSource;
  whatIf?: boolean;
  /** Azure requests: the Resource Manager operation and resource written to the activity log. */
  arm?: { operation: string; resourceId: string };
}

export interface CloudOutcome<T> {
  result: T;
  message: string;
  changes?: AttributeChange[];
  data?: AuditEntry["data"];
  events?: PendingEvent[];
}

export type CloudVerdict = { allowed: true } | { allowed: false; serviceCode: string; message: string; hint: string };

export type CloudCheck = (world: World, actor: CloudUser) => CloudVerdict;

export interface OnPremMeta {
  operation: string;
  target: string;
  targetId?: string;
  source: AuditSource;
  whatIf?: boolean;
  scope: "directory" | "infra";
}

export interface OnPremOutcome<T> {
  result: T;
  message: string;
  changes?: AttributeChange[];
  data?: AuditEntry["data"];
  events?: PendingEvent[];
}

export interface CloudGate {
  world(): World;
  now(): number;
  personaId(): PersonaId;
  /** The acting persona's cloud sign-in name. */
  actorUpn(): string;
  cloudMutate<T>(meta: CloudMeta, check: CloudCheck, apply: (draft: World, now: number, actor: CloudUser) => CloudOutcome<T>): T | WhatIf;
  /** On-premises changes (the sync server) go through the directory pipeline and AD rights. */
  onPremMutate<T>(
    meta: OnPremMeta,
    checks: (world: World) => { right: Right; containerId: string; object?: DirectoryObject }[],
    apply: (draft: World, now: number) => OnPremOutcome<T>,
  ): T | WhatIf;
  /** Audit-only record (tests, evaluations, reads that leave evidence); `extra` may append to the draft's sign-in or activity log. */
  cloudRecord(meta: CloudMeta, outcome: AuditEntry["outcome"], message: string, data?: AuditEntry["data"], extra?: (draft: World, now: number) => void, activity?: { status: "Succeeded" | "Failed"; errorCode?: string }): void;
  labAction(operation: string, target: string, mutateDraft: (draft: World, now: number) => string): string;
}

export type { OpContext };
