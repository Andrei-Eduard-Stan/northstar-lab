// Shared plumbing for the simulated Microsoft Graph, Entra Connect and Az
// cmdlets: cloud sessions per console, error formatting in each module's
// style (Graph: Status/ErrorCode; Az: StatusCode/ErrorCode/ErrorMessage),
// and lab hints for why a request was refused.

import { cloudActor } from "../../lab/entra";
import { LabError, type LabErrorCode } from "../../lab/engine";
import type { CloudUser, World } from "../../lab/types";
import type { ErrorCategory } from "../errors";
import type { AzSession, CmdContext, GraphSession } from "../runtime";

export const PS = { source: "PowerShell" } as const;

export const CATEGORY: Record<LabErrorCode, ErrorCategory> = {
  NotFound: "ObjectNotFound",
  AlreadyExists: "ResourceExists",
  InvalidArgument: "InvalidArgument",
  AccessDenied: "PermissionDenied",
  Constraint: "InvalidOperation",
  PasswordPolicy: "InvalidData",
  NotSupported: "NotImplemented",
  Unavailable: "ResourceUnavailable",
};

const HTTP: Record<string, [number, string]> = {
  Authorization_RequestDenied: [403, "Forbidden"],
  AuthorizationFailed: [403, "Forbidden"],
  RequestDisallowedByPolicy: [403, "Forbidden"],
  InvalidAuthenticationToken: [401, "Unauthorized"],
  ScopeLocked: [409, "Conflict"],
  RoleAssignmentExists: [409, "Conflict"],
  StorageAccountAlreadyTaken: [409, "Conflict"],
  ResourceGroupExists: [409, "Conflict"],
  OperationNotAllowed: [409, "Conflict"],
  SecurityRuleConflict: [400, "BadRequest"],
  Request_ResourceNotFound: [404, "NotFound"],
  ResourceNotFound: [404, "NotFound"],
  ResourceGroupNotFound: [404, "NotFound"],
  NotFound: [404, "NotFound"],
  RoleAssignmentNotFound: [404, "NotFound"],
  LockNotFound: [404, "NotFound"],
  NetworkWatcherNotFound: [404, "NotFound"],
  PrincipalNotFound: [400, "BadRequest"],
};

function http(code: string | undefined): [number, string] {
  return (code && HTTP[code]) || [400, "BadRequest"];
}

function hint(error: LabError): string {
  return error.detail ? `\nLab hint: ${error.detail}` : "";
}

/** Error text in the Microsoft Graph PowerShell SDK's shape. */
export function graphMessage(error: LabError): string {
  if (!error.serviceCode) return `${error.message}${hint(error)}`;
  const [status, phrase] = http(error.serviceCode);
  return `${error.message}\n\nStatus: ${status} (${phrase})\nErrorCode: ${error.serviceCode}${hint(error)}`;
}

/** Error text in the Az modules' shape (an ARM error response). */
export function azMessage(error: LabError): string {
  if (!error.serviceCode) return `${error.message}${hint(error)}`;
  const [status, phrase] = http(error.serviceCode);
  return `Operation returned an invalid status code '${phrase}'\nStatusCode: ${status}\nReasonPhrase: ${phrase}\nErrorCode: ${error.serviceCode}\nErrorMessage: ${error.message}${hint(error)}`;
}

/** Run an engine call; LabErrors become terminating errors (or non-terminating with soft). */
export function cloudCall<T>(ctx: CmdContext, style: "graph" | "az" | "plain", fn: () => T, options: { soft?: boolean } = {}): T | undefined {
  try {
    return fn();
  } catch (error) {
    if (error instanceof LabError) {
      const message = style === "graph" ? graphMessage(error) : style === "az" ? azMessage(error) : `${error.message}${hint(error)}`;
      const record = ctx.error(message, { category: CATEGORY[error.code], errorId: `${error.serviceCode ?? error.code},${ctx.name}`, target: error.target });
      if (options.soft) {
        ctx.writeError(record);
        return undefined;
      }
      ctx.terminate(record);
    }
    throw error;
  }
}

/** Terminate with a Graph-shaped error. */
export function graphFail(ctx: CmdContext, code: LabErrorCode, serviceCode: string, message: string, detail?: string): never {
  const error = new LabError(code, message, undefined, detail);
  error.serviceCode = serviceCode;
  return ctx.terminate(ctx.error(graphMessage(error), { category: CATEGORY[code], errorId: `${serviceCode},${ctx.name}` }));
}

/** Terminate with an Az-shaped error. */
export function azFail(ctx: CmdContext, code: LabErrorCode, serviceCode: string, message: string, detail?: string): never {
  const error = new LabError(code, message, undefined, detail);
  error.serviceCode = serviceCode;
  return ctx.terminate(ctx.error(azMessage(error), { category: CATEGORY[code], errorId: `${serviceCode},${ctx.name}` }));
}

export function world(ctx: CmdContext): World {
  return ctx.rt.engine.world;
}

/** The acting persona's cloud account (terminating if it's gone). */
export function actor(ctx: CmdContext): CloudUser {
  const a = cloudActor(world(ctx), ctx.rt.engine.personaId);
  if (!a) ctx.terminate(ctx.error(`The ${ctx.rt.engine.personaRole()} persona's cloud account (${ctx.rt.engine.cloudActorName()}) no longer exists, so it can't sign in. Restore it or reset the lab.`, { category: "PermissionDenied", errorId: "AccountNotFound" }));
  return a as CloudUser;
}

const SCOPE_CANON = [
  "User.Read",
  "User.Read.All",
  "User.ReadWrite.All",
  "Group.Read.All",
  "Group.ReadWrite.All",
  "GroupMember.Read.All",
  "GroupMember.ReadWrite.All",
  "Directory.Read.All",
  "Directory.ReadWrite.All",
  "AuditLog.Read.All",
  "Organization.Read.All",
  "Policy.Read.All",
  "Policy.ReadWrite.ConditionalAccess",
  "RoleManagement.Read.Directory",
  "RoleManagement.ReadWrite.Directory",
  "UserAuthenticationMethod.Read.All",
  "UserAuthenticationMethod.ReadWrite.All",
  "Application.Read.All",
  "Application.ReadWrite.All",
  "LicenseAssignment.ReadWrite.All",
  "DeviceManagementManagedDevices.Read.All",
  "DeviceManagementManagedDevices.ReadWrite.All",
  "DeviceManagementManagedDevices.PrivilegedOperations.All",
  "DeviceManagementConfiguration.Read.All",
  "DeviceManagementConfiguration.ReadWrite.All",
  "DeviceManagementApps.Read.All",
  "DeviceManagementApps.ReadWrite.All",
];

export function canonicalScope(scope: string): string | undefined {
  return SCOPE_CANON.find((s) => s.toLowerCase() === scope.trim().toLowerCase());
}

/** The console's Graph session for the acting persona, holding one of `anyOf` scopes. */
export function graphSession(ctx: CmdContext, anyOf: string[] = []): GraphSession {
  const s = ctx.rt.cloudSession().graph;
  const upn = ctx.rt.engine.cloudActorName();
  if (!s) ctx.terminate(ctx.error("Authentication needed. Please call Connect-MgGraph.", { category: "PermissionDenied", errorId: "AuthenticationNeeded" }));
  const session = s as GraphSession;
  if (session.persona !== ctx.rt.engine.personaId) {
    ctx.terminate(ctx.error(`Authentication needed. Please call Connect-MgGraph.\nLab hint: you switched persona, and this console's Graph session belongs to ${session.account}. Connect again to work as ${upn}.`, { category: "PermissionDenied", errorId: "AuthenticationNeeded" }));
  }
  if (anyOf.length && !anyOf.some((need) => session.scopes.some((have) => have.toLowerCase() === need.toLowerCase()))) {
    graphFail(ctx, "AccessDenied", "Authorization_RequestDenied", "Insufficient privileges to complete the operation.", `This session's delegated scopes are ${session.scopes.join(", ")}. Reconnect with Connect-MgGraph -Scopes ${anyOf[0]} (or another of: ${anyOf.join(", ")}).`);
  }
  return session;
}

/** The console's Az session for the acting persona (optionally requiring a subscription in context). */
export function azSession(ctx: CmdContext, needSubscription = true): AzSession {
  const s = ctx.rt.cloudSession().az;
  if (!s) ctx.terminate(ctx.error("Run Connect-AzAccount to login.", { category: "PermissionDenied", errorId: "AzureContextNotFound" }));
  const session = s as AzSession;
  if (session.persona !== ctx.rt.engine.personaId) {
    ctx.terminate(ctx.error(`Run Connect-AzAccount to login.\nLab hint: you switched persona, and this console's Azure context belongs to ${session.account}. Connect again to work as ${ctx.rt.engine.cloudActorName()}.`, { category: "PermissionDenied", errorId: "AzureContextNotFound" }));
  }
  if (needSubscription && !session.subscriptionId) {
    ctx.terminate(ctx.error("No subscription found in the context. Please ensure that the credentials you provided are authorized to access an Azure subscription, then run Connect-AzAccount to login.", { category: "PermissionDenied", errorId: "NoSubscriptionInContext" }));
  }
  return session;
}

export function isoDate(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}
