// Entra ID and Entra Connect operations. Cloud changes are authorised against
// the acting persona's directory roles in the simulated tenant; sync changes
// run on NS-SYNC01 and need on-premises rights. Synced objects are mastered in
// Active Directory, so most of their attributes can't be changed here.

import type { CloudCheck, CloudGate } from "./cloud-gate";
import { userBySam } from "./directory";
import {
  appendSignIn,
  applySyncRun,
  cloudGroupsOf,
  DIRECTORY_ROLES,
  directoryRolesOf,
  entraAuthorize,
  evaluateCloudSignIn,
  licencesOf,
  principalName,
  signInEntry,
  skuCounts,
  SYNC_SERVER_NAME,
  syncServerProblem,
  type CloudSignInEvaluation,
  type EntraPermission,
  type SignInRequest,
} from "./entra";
import { cloudError, LabError, type OpContext, type WhatIf } from "./lab-error";
import type { AppRegistration, AuthMethodType, CaPolicy, CaState, CloudGroup, CloudUser, DirectoryRoleAssignment, EnterpriseApp, SyncConfig, SyncRun, World } from "./types";
import { iso, MS_PER_DAY, newGuid } from "./util";

export const ON_PREM_MASTERED = "Unable to update the specified properties for on-premises mastered Directory Sync objects or objects currently undergoing migration.";
export const INSUFFICIENT_PRIVILEGES = "Insufficient privileges to complete the operation.";
const UPN_PATTERN = /^[A-Za-z0-9._'-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const PASSWORD_COMPLEXITY = "The specified password does not comply with password complexity requirements. Please provide a different password.";

export const AUTH_METHOD_LABEL: Record<AuthMethodType, string> = {
  microsoftAuthenticator: "Microsoft Authenticator",
  phone: "Phone (SMS or voice)",
  fido2: "FIDO2 security key",
};

function needs(perm: EntraPermission, targetUserId?: string): CloudCheck {
  return (world, actor) => {
    const r = entraAuthorize(world.entra, actor.id, perm, targetUserId);
    return r.allowed ? { allowed: true } : { allowed: false, serviceCode: "Authorization_RequestDenied", message: INSUFFICIENT_PRIVILEGES, hint: r.reason };
  };
}

/** Entra ID password rules: 8 to 256 characters and three of four character types. */
export function cloudPasswordProblem(password: string, upn?: string): string | null {
  if (password.length < 8 || password.length > 256) return `The password is ${password.length} characters; Entra ID needs 8 to 256.`;
  const classes = [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (classes < 3) return "Use at least three of: upper case, lower case, digits, symbols.";
  const prefix = upn?.split("@")[0]?.toLowerCase() ?? "";
  if (prefix.length >= 3 && password.toLowerCase().includes(prefix)) return "The password must not contain the user name.";
  return null;
}

/** A random temporary password that meets the Entra ID rules (shown once, never stored). */
export function generateTemporaryPassword(): string {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!#$%*+-?@"];
  const bytes = new Uint32Array(14);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b, i) => {
    const set = sets[i < 4 ? i : b % sets.length];
    return set[(b >>> 8) % set.length];
  });
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = bytes[i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

function liveUser(world: World, id: string): CloudUser {
  const u = world.entra.users[id] as CloudUser | undefined;
  if (!u || u.deletedAt) throw cloudError("NotFound", "Request_ResourceNotFound", `Resource '${id}' does not exist or one of its queried reference-property objects are not present.`, id);
  return u;
}

function groupOf(world: World, id: string): CloudGroup {
  const g = world.entra.groups[id] as CloudGroup | undefined;
  if (!g) throw cloudError("NotFound", "Request_ResourceNotFound", `Resource '${id}' does not exist or one of its queried reference-property objects are not present.`, id);
  return g;
}

function syncedGuard(source: "synced" | "cloud", what: string): void {
  if (source === "synced") {
    throw cloudError("Constraint", "Request_BadRequest", ON_PREM_MASTERED, what, `${what} is synchronised from Active Directory, so change it there (Directory page or the AD cmdlets); Entra Connect copies the change on the next sync.`);
  }
}

export interface NewCloudUserInput {
  displayName: string;
  userPrincipalName: string;
  password: string;
  usageLocation?: string | null;
  department?: string;
  jobTitle?: string;
  accountEnabled?: boolean;
}

export interface CloudUserChanges {
  displayName?: string;
  jobTitle?: string;
  department?: string;
  officeLocation?: string;
  usageLocation?: string | null;
  accountEnabled?: boolean;
}

const CHANGE_LABEL: Record<keyof CloudUserChanges, string> = {
  displayName: "DisplayName",
  jobTitle: "JobTitle",
  department: "Department",
  officeLocation: "OfficeLocation",
  usageLocation: "UsageLocation",
  accountEnabled: "AccountEnabled",
};

/** Attributes Entra ID masters for synced users (everything else comes from AD). */
const CLOUD_MASTERED: (keyof CloudUserChanges)[] = ["usageLocation"];

const text = (v: unknown) => (v === undefined || v === null ? "" : typeof v === "boolean" ? (v ? "True" : "False") : String(v));

export class EntraOps {
  constructor(private readonly gate: CloudGate) {}

  private requireDomain(world: World, upn: string): void {
    if (!UPN_PATTERN.test(upn)) throw cloudError("InvalidArgument", "Request_BadRequest", `Invalid value specified for property 'userPrincipalName' of resource 'User'.`, upn, "Use the form name@domain, with letters, digits, dots, dashes, underscores or apostrophes before the @.");
    const domain = upn.split("@")[1].toLowerCase();
    if (!world.entra.verifiedDomains.some((d) => d.toLowerCase() === domain)) {
      throw cloudError("InvalidArgument", "Request_BadRequest", "The domain portion of the userPrincipalName property is invalid. You must use one of the verified domain names in your organization.", upn, `Verified domains: ${world.entra.verifiedDomains.join(", ")}.`);
    }
  }

  private assertUpnFree(world: World, upn: string, exceptId?: string): void {
    const n = upn.toLowerCase();
    const clash = Object.values(world.entra.users).find((u) => u.id !== exceptId && u.userPrincipalName.toLowerCase() === n);
    if (clash) throw cloudError("AlreadyExists", "Request_BadRequest", "Another object with the same value for property userPrincipalName already exists.", upn, clash.deletedAt ? "A deleted user still holds this name. Restore it, or wait until it's purged (30 days)." : undefined);
  }

  // ------------------------------------------------------------- users
  createUser(input: NewCloudUserInput, ctx: OpContext): CloudUser | WhatIf {
    const upn = input.userPrincipalName.trim();
    const displayName = input.displayName.trim();
    return this.gate.cloudMutate({ operation: "New-MgUser", target: upn, source: ctx.source, whatIf: ctx.whatIf }, needs("users.write"), (draft, now) => {
      if (!displayName) throw cloudError("InvalidArgument", "Request_BadRequest", "Property 'displayName' is required.", upn);
      this.requireDomain(draft, upn);
      this.assertUpnFree(draft, upn);
      const problem = cloudPasswordProblem(input.password, upn);
      if (problem) throw cloudError("PasswordPolicy", "Request_BadRequest", PASSWORD_COMPLEXITY, upn, problem);
      const location = input.usageLocation?.trim().toUpperCase() || null;
      if (location && !/^[A-Z]{2}$/.test(location)) throw cloudError("InvalidArgument", "Request_BadRequest", "Invalid value specified for property 'usageLocation' of resource 'User'.", upn, "Use a two-letter country code such as GB.");
      const user: CloudUser = {
        id: newGuid(),
        userPrincipalName: upn,
        displayName,
        mail: null,
        department: input.department?.trim() || undefined,
        jobTitle: input.jobTitle?.trim() || undefined,
        usageLocation: location,
        accountEnabled: input.accountEnabled ?? true,
        userType: "Member",
        source: "cloud",
        licences: [],
        authMethods: [],
        passwordChangedAt: iso(now),
        created: iso(now),
      };
      draft.entra.users[user.id] = user;
      return { result: user, message: `Cloud-only user ${upn} created.`, data: { objectId: user.id } };
    });
  }

  updateUser(id: string, changes: CloudUserChanges, ctx: OpContext): CloudUser | WhatIf {
    const before = this.gate.world().entra.users[id];
    const keys = (Object.keys(changes) as (keyof CloudUserChanges)[]).filter((k) => changes[k] !== undefined);
    return this.gate.cloudMutate(
      { operation: "Update-MgUser", target: before?.userPrincipalName ?? id, targetId: id, source: ctx.source, whatIf: ctx.whatIf },
      needs("users.write", keys.some((k) => k !== "usageLocation") ? id : undefined),
      (draft) => {
        const u = liveUser(draft, id);
        if (keys.length === 0) throw cloudError("InvalidArgument", "Request_BadRequest", "Specify at least one property to update.", u.userPrincipalName);
        if (u.source === "synced" && keys.some((k) => !CLOUD_MASTERED.includes(k))) syncedGuard("synced", u.userPrincipalName);
        const next: CloudUser = { ...u };
        const audit: { attribute: string; before: string; after: string }[] = [];
        for (const k of keys) {
          let value = changes[k];
          if (k === "usageLocation") {
            const v = typeof value === "string" ? value.trim().toUpperCase() : null;
            if (v && !/^[A-Z]{2}$/.test(v)) throw cloudError("InvalidArgument", "Request_BadRequest", "Invalid value specified for property 'usageLocation' of resource 'User'.", u.userPrincipalName, "Use a two-letter country code such as GB.");
            value = v || null;
          } else if (typeof value === "string") {
            value = value.trim();
            if (k === "displayName" && !value) throw cloudError("InvalidArgument", "Request_BadRequest", "Property 'displayName' can't be empty.", u.userPrincipalName);
          }
          if (text(u[k]) === text(value)) continue;
          audit.push({ attribute: CHANGE_LABEL[k], before: text(u[k]), after: text(value) });
          (next as unknown as Record<string, unknown>)[k] = value === "" ? undefined : value;
        }
        draft.entra.users[id] = next;
        return { result: next, message: audit.length ? `Updated ${u.userPrincipalName}.` : `No changes for ${u.userPrincipalName}.`, changes: audit };
      },
    );
  }

  deleteUser(id: string, ctx: OpContext): CloudUser | WhatIf {
    const before = this.gate.world().entra.users[id];
    return this.gate.cloudMutate({ operation: "Remove-MgUser", target: before?.userPrincipalName ?? id, targetId: id, source: ctx.source, whatIf: ctx.whatIf }, needs("users.delete", id), (draft, now, actor) => {
      const u = liveUser(draft, id);
      if (u.id === actor.id) throw cloudError("Constraint", "Request_BadRequest", "You can't delete the account you're signed in with.", u.userPrincipalName);
      if (u.source === "synced") {
        throw cloudError("Constraint", "Request_BadRequest", ON_PREM_MASTERED, u.userPrincipalName, "Synced users are deleted from Active Directory (or by moving them out of the sync scope); the next sync soft-deletes them here.");
      }
      const next = { ...u, deletedAt: iso(now) };
      draft.entra.users[id] = next;
      return { result: next, message: `${u.userPrincipalName} deleted. It can be restored for 30 days.` };
    });
  }

  restoreUser(id: string, ctx: OpContext): CloudUser | WhatIf {
    const before = this.gate.world().entra.users[id];
    return this.gate.cloudMutate({ operation: "Restore-MgDirectoryDeletedItem", target: before?.userPrincipalName ?? id, targetId: id, source: ctx.source, whatIf: ctx.whatIf }, needs("users.delete"), (draft) => {
      const u = draft.entra.users[id] as CloudUser | undefined;
      if (!u || !u.deletedAt) throw cloudError("NotFound", "Request_ResourceNotFound", `Resource '${id}' does not exist or one of its queried reference-property objects are not present.`, id, "Only deleted users (within 30 days) can be restored.");
      if (u.source === "synced") {
        throw cloudError("Constraint", "Request_BadRequest", ON_PREM_MASTERED, u.userPrincipalName, "This user was synchronised from Active Directory. Put the AD account back in the sync scope and run a sync: Entra Connect restores the same cloud object with its licences and memberships.");
      }
      this.assertUpnFree(draft, u.userPrincipalName, u.id);
      const next: CloudUser = { ...u, deletedAt: null };
      draft.entra.users[id] = next;
      return { result: next, message: `${u.userPrincipalName} restored.` };
    });
  }

  resetPassword(id: string, password: string, ctx: OpContext & { forceChange?: boolean }): CloudUser | WhatIf {
    const before = this.gate.world().entra.users[id];
    return this.gate.cloudMutate({ operation: "Reset user password", target: before?.userPrincipalName ?? id, targetId: id, source: ctx.source, whatIf: ctx.whatIf }, needs("users.resetPassword", id), (draft, now) => {
      const u = liveUser(draft, id);
      if (u.source === "synced") {
        throw cloudError("Constraint", "Request_BadRequest", ON_PREM_MASTERED, u.userPrincipalName, "Password writeback isn't enabled in this tenant, so a synced user's password is reset in Active Directory. Password hash sync copies it to Entra ID within about two minutes.");
      }
      const problem = cloudPasswordProblem(password, u.userPrincipalName);
      if (problem) throw cloudError("PasswordPolicy", "Request_BadRequest", PASSWORD_COMPLEXITY, u.userPrincipalName, problem);
      const next: CloudUser = { ...u, passwordChangedAt: iso(now), sessionsRevokedAt: iso(now) };
      draft.entra.users[id] = next;
      return { result: next, message: `Password reset for ${u.userPrincipalName}${ctx.forceChange === false ? "" : "; they must change it at next sign-in"}. Existing sessions were revoked.` };
    });
  }

  revokeSessions(id: string, ctx: OpContext): CloudUser | WhatIf {
    const before = this.gate.world().entra.users[id];
    return this.gate.cloudMutate({ operation: "Revoke-MgUserSignInSession", target: before?.userPrincipalName ?? id, targetId: id, source: ctx.source, whatIf: ctx.whatIf }, needs("users.revoke", id), (draft, now) => {
      const u = liveUser(draft, id);
      const next: CloudUser = { ...u, sessionsRevokedAt: iso(now) };
      draft.entra.users[id] = next;
      return { result: next, message: `Refresh tokens and sessions revoked for ${u.userPrincipalName}. Apps ask them to sign in again within about an hour (simulated).` };
    });
  }

  removeAuthMethods(id: string, methods: AuthMethodType[] | "all", ctx: OpContext): CloudUser | WhatIf {
    const before = this.gate.world().entra.users[id];
    return this.gate.cloudMutate({ operation: "Remove authentication methods", target: before?.userPrincipalName ?? id, targetId: id, source: ctx.source, whatIf: ctx.whatIf }, needs("auth.manage", id), (draft) => {
      const u = liveUser(draft, id);
      const removing = methods === "all" ? u.authMethods : u.authMethods.filter((m) => methods.includes(m));
      if (removing.length === 0) throw cloudError("NotFound", "Request_ResourceNotFound", `${u.userPrincipalName} has no ${methods === "all" ? "" : `${methods.map((m) => AUTH_METHOD_LABEL[m]).join(" or ")} `}authentication method registered.`, u.userPrincipalName);
      const next: CloudUser = { ...u, authMethods: u.authMethods.filter((m) => !removing.includes(m)) };
      draft.entra.users[id] = next;
      return {
        result: next,
        message: next.authMethods.length ? `Removed ${removing.map((m) => AUTH_METHOD_LABEL[m]).join(", ")} for ${u.userPrincipalName}.` : `Removed every authentication method for ${u.userPrincipalName}; they must register MFA again at next sign-in.`,
        changes: [{ attribute: "AuthenticationMethods", before: u.authMethods.join(", "), after: next.authMethods.join(", ") }],
      };
    });
  }

  // ------------------------------------------------------------- licences
  setLicence(id: string, skuPartNumber: string, assign: boolean, ctx: OpContext): CloudUser | WhatIf {
    const before = this.gate.world().entra.users[id];
    return this.gate.cloudMutate({ operation: "Set-MgUserLicense", target: `${before?.userPrincipalName ?? id}: ${assign ? "+" : "-"}${skuPartNumber}`, targetId: id, source: ctx.source, whatIf: ctx.whatIf }, needs("licences.write"), (draft) => {
      const u = liveUser(draft, id);
      const t = draft.entra;
      const sku = t.skus.find((s) => s.skuPartNumber.toLowerCase() === skuPartNumber.toLowerCase() || s.skuId === skuPartNumber.toLowerCase());
      if (!sku) throw cloudError("InvalidArgument", "Request_BadRequest", `License ${skuPartNumber} does not correspond to a valid company License.`, u.userPrincipalName, `This tenant has: ${t.skus.map((s) => s.skuPartNumber).join(", ")}.`);
      const current = licencesOf(t, u.id).find((l) => l.sku.skuPartNumber === sku.skuPartNumber);
      if (assign) {
        if (!u.usageLocation) throw cloudError("Constraint", "Request_BadRequest", "License assignment cannot be done for user with invalid usage location.", u.userPrincipalName, "Set the user's usage location (for example GB) first; licences depend on where the service is used.");
        if (u.licences.includes(sku.skuPartNumber)) throw cloudError("AlreadyExists", "Request_BadRequest", `User already has a direct assignment of ${sku.skuPartNumber}.`, u.userPrincipalName);
        if (!current && skuCounts(t, sku).assigned >= sku.seats) throw cloudError("Constraint", "Request_BadRequest", `Subscription with SKU ${sku.skuId} does not have any available licenses.`, u.userPrincipalName, `All ${sku.seats} ${sku.name} licences are in use.`);
        const next: CloudUser = { ...u, licences: [...u.licences, sku.skuPartNumber] };
        draft.entra.users[id] = next;
        return { result: next, message: `${sku.name} assigned directly to ${u.userPrincipalName}.`, changes: [{ attribute: "AssignedLicenses", before: u.licences.join(", "), after: next.licences.join(", ") }] };
      }
      if (!u.licences.includes(sku.skuPartNumber)) {
        if (current && !current.direct) {
          const groups = current.groupIds.map((g) => t.groups[g]?.displayName ?? g).join(", ");
          throw cloudError("Constraint", "Request_BadRequest", "User license is inherited from a group membership and it cannot be removed directly from the user.", u.userPrincipalName, `${sku.name} comes from ${groups}. Remove the user from the group instead.`);
        }
        throw cloudError("NotFound", "Request_BadRequest", `User does not have a license for ${sku.skuPartNumber}.`, u.userPrincipalName);
      }
      const next: CloudUser = { ...u, licences: u.licences.filter((l) => l !== sku.skuPartNumber) };
      draft.entra.users[id] = next;
      return { result: next, message: `Direct ${sku.name} assignment removed from ${u.userPrincipalName}.`, changes: [{ attribute: "AssignedLicenses", before: u.licences.join(", "), after: next.licences.join(", ") }] };
    });
  }

  // ------------------------------------------------------------- groups
  addGroupMember(groupId: string, memberId: string, ctx: OpContext): CloudGroup | WhatIf {
    const w = this.gate.world();
    const g0 = w.entra.groups[groupId];
    const memberName = principalName(w.entra, memberId);
    return this.gate.cloudMutate({ operation: "New-MgGroupMember", target: `${g0?.displayName ?? groupId} + ${memberName}`, targetId: groupId, source: ctx.source, whatIf: ctx.whatIf }, needs("groups.write"), (draft) => {
      const g = groupOf(draft, groupId);
      syncedGuard(g.source, g.displayName);
      const user = draft.entra.users[memberId] as CloudUser | undefined;
      const nested = draft.entra.groups[memberId] as CloudGroup | undefined;
      if ((!user || user.deletedAt) && !nested) throw cloudError("NotFound", "Request_ResourceNotFound", `Resource '${memberId}' does not exist or one of its queried reference-property objects are not present.`, g.displayName);
      if (g.memberIds.includes(memberId)) throw cloudError("AlreadyExists", "Request_BadRequest", "One or more added object references already exist for the following modified properties: 'members'.", g.displayName);
      if (nested && (nested.id === g.id || cloudGroupsOf(draft.entra, g.id).some((x) => x.id === nested.id))) throw cloudError("Constraint", "Request_BadRequest", `Adding ${nested.displayName} to ${g.displayName} would create a membership loop.`, g.displayName);
      const next: CloudGroup = { ...g, memberIds: [...g.memberIds, memberId] };
      draft.entra.groups[g.id] = next;
      return { result: next, message: `${memberName} added to ${g.displayName}.`, data: { memberId } };
    });
  }

  removeGroupMember(groupId: string, memberId: string, ctx: OpContext): CloudGroup | WhatIf {
    const w = this.gate.world();
    const g0 = w.entra.groups[groupId];
    const memberName = principalName(w.entra, memberId);
    return this.gate.cloudMutate({ operation: "Remove-MgGroupMemberDirectoryObjectByRef", target: `${g0?.displayName ?? groupId} - ${memberName}`, targetId: groupId, source: ctx.source, whatIf: ctx.whatIf }, needs("groups.write"), (draft) => {
      const g = groupOf(draft, groupId);
      syncedGuard(g.source, g.displayName);
      if (!g.memberIds.includes(memberId)) throw cloudError("NotFound", "Request_ResourceNotFound", `Resource '${memberId}' does not exist or one of its queried reference-property objects are not present.`, g.displayName, `${memberName} isn't a direct member of ${g.displayName}.`);
      const next: CloudGroup = { ...g, memberIds: g.memberIds.filter((m) => m !== memberId) };
      draft.entra.groups[g.id] = next;
      return { result: next, message: `${memberName} removed from ${g.displayName}.`, data: { memberId } };
    });
  }

  // ------------------------------------------------------------- roles
  assignRole(principalId: string, role: string, ctx: OpContext): DirectoryRoleAssignment | WhatIf {
    const u0 = this.gate.world().entra.users[principalId];
    return this.gate.cloudMutate({ operation: "New-MgRoleManagementDirectoryRoleAssignment", target: `${u0?.userPrincipalName ?? principalId}: ${role}`, targetId: principalId, source: ctx.source, whatIf: ctx.whatIf }, needs("roles.write"), (draft, now) => {
      const u = liveUser(draft, principalId);
      const def = DIRECTORY_ROLES.find((r) => r.name.toLowerCase() === role.trim().toLowerCase());
      if (!def) throw cloudError("NotFound", "Request_ResourceNotFound", `The role '${role}' doesn't exist.`, role, `Roles: ${DIRECTORY_ROLES.map((r) => r.name).join(", ")}.`);
      if (directoryRolesOf(draft.entra, u.id).includes(def.name)) throw cloudError("AlreadyExists", "Request_BadRequest", "A conflicting object with one or more of the specified property values is present in the directory.", u.userPrincipalName, `${u.userPrincipalName} already holds ${def.name}.`);
      const a: DirectoryRoleAssignment = { id: newGuid(), role: def.name, principalId: u.id, created: iso(now) };
      draft.entra.roleAssignments = [...draft.entra.roleAssignments, a];
      return { result: a, message: `${def.name} assigned to ${u.userPrincipalName}.` };
    });
  }

  removeRole(assignmentId: string, ctx: OpContext): DirectoryRoleAssignment | WhatIf {
    const a0 = this.gate.world().entra.roleAssignments.find((a) => a.id === assignmentId);
    const who = a0 ? this.gate.world().entra.users[a0.principalId]?.userPrincipalName : undefined;
    return this.gate.cloudMutate({ operation: "Remove-MgRoleManagementDirectoryRoleAssignment", target: a0 ? `${who ?? a0.principalId}: ${a0.role}` : assignmentId, targetId: a0?.principalId, source: ctx.source, whatIf: ctx.whatIf }, needs("roles.write"), (draft, _now, actor) => {
      const a = draft.entra.roleAssignments.find((x) => x.id === assignmentId);
      if (!a) throw cloudError("NotFound", "Request_ResourceNotFound", `Resource '${assignmentId}' does not exist or one of its queried reference-property objects are not present.`, assignmentId);
      if (a.role === "Global Administrator") {
        const left = draft.entra.roleAssignments.filter((x) => x.role === "Global Administrator" && x.id !== a.id && !draft.entra.users[x.principalId]?.deletedAt);
        if (left.length === 0) throw cloudError("Constraint", "Request_BadRequest", "The last Global Administrator assignment can't be removed.", a.role);
        if (a.principalId === actor.id) throw cloudError("Constraint", "Request_BadRequest", "You can't remove your own Global Administrator role here; ask another Global Administrator.", a.role);
      }
      draft.entra.roleAssignments = draft.entra.roleAssignments.filter((x) => x.id !== a.id);
      return { result: a, message: `${a.role} removed from ${draft.entra.users[a.principalId]?.userPrincipalName ?? a.principalId}.` };
    });
  }

  // --------------------------------------------------- Conditional Access
  updatePolicy(policyId: string, changes: { state?: CaState; excludeGroupIds?: string[] }, ctx: OpContext): CaPolicy | WhatIf {
    const p0 = this.gate.world().entra.policies.find((p) => p.id === policyId);
    return this.gate.cloudMutate({ operation: "Update-MgIdentityConditionalAccessPolicy", target: p0?.name ?? policyId, targetId: policyId, source: ctx.source, whatIf: ctx.whatIf }, needs("policies.write"), (draft, now) => {
      const p = draft.entra.policies.find((x) => x.id === policyId);
      if (!p) throw cloudError("NotFound", "Request_ResourceNotFound", `Conditional Access policy '${policyId}' wasn't found.`, policyId);
      const next: CaPolicy = { ...p, modified: iso(now) };
      const audit: { attribute: string; before: string; after: string }[] = [];
      if (changes.state && changes.state !== p.state) {
        if (!["enabled", "disabled", "enabledForReportingButNotEnforced"].includes(changes.state)) throw cloudError("InvalidArgument", "Request_BadRequest", `'${changes.state}' isn't a policy state. Use enabled, disabled or enabledForReportingButNotEnforced.`, p.name);
        audit.push({ attribute: "State", before: p.state, after: changes.state });
        next.state = changes.state;
      }
      if (changes.excludeGroupIds) {
        const ids = [...new Set(changes.excludeGroupIds)];
        const missing = ids.find((id) => !draft.entra.groups[id]);
        if (missing) throw cloudError("NotFound", "Request_ResourceNotFound", `Group '${missing}' wasn't found.`, p.name);
        const name = (id: string) => draft.entra.groups[id]?.displayName ?? id;
        if (ids.join() !== p.excludeGroupIds.join()) {
          audit.push({ attribute: "Conditions.Users.ExcludeGroups", before: p.excludeGroupIds.map(name).join(", "), after: ids.map(name).join(", ") });
          next.excludeGroupIds = ids;
        }
      }
      if (audit.length === 0) throw cloudError("InvalidArgument", "Request_BadRequest", "Nothing to change.", p.name);
      draft.entra.policies = draft.entra.policies.map((x) => (x.id === p.id ? next : x));
      return { result: next, message: `Conditional Access policy '${p.name}' updated.`, changes: audit };
    });
  }

  // ------------------------------------------------------------- apps
  setAppAssignment(appKey: string, principalId: string, assign: boolean, ctx: OpContext): EnterpriseApp | WhatIf {
    const w = this.gate.world();
    const app0 = w.entra.apps.find((a) => a.key === appKey);
    const pName = principalName(w.entra, principalId);
    return this.gate.cloudMutate({ operation: assign ? "New-MgServicePrincipalAppRoleAssignedTo" : "Remove-MgServicePrincipalAppRoleAssignedTo", target: `${app0?.name ?? appKey}: ${pName}`, source: ctx.source, whatIf: ctx.whatIf }, needs("apps.assign"), (draft) => {
      const app = draft.entra.apps.find((a) => a.key === appKey);
      if (!app) throw cloudError("NotFound", "Request_ResourceNotFound", `Enterprise application '${appKey}' wasn't found.`, appKey);
      if (!draft.entra.users[principalId] && !draft.entra.groups[principalId]) throw cloudError("NotFound", "Request_ResourceNotFound", `Resource '${principalId}' does not exist or one of its queried reference-property objects are not present.`, app.name);
      const has = app.assignedPrincipalIds.includes(principalId);
      if (assign && has) throw cloudError("AlreadyExists", "Request_BadRequest", "Permission being assigned already exists on the object.", app.name);
      if (!assign && !has) throw cloudError("NotFound", "Request_ResourceNotFound", `${pName} isn't assigned to ${app.name}.`, app.name);
      const next: EnterpriseApp = { ...app, assignedPrincipalIds: assign ? [...app.assignedPrincipalIds, principalId] : app.assignedPrincipalIds.filter((x) => x !== principalId) };
      draft.entra.apps = draft.entra.apps.map((a) => (a.key === appKey ? next : a));
      return { result: next, message: `${pName} ${assign ? "assigned to" : "removed from"} ${app.name}.` };
    });
  }

  addAppSecret(appRegistrationId: string, displayName: string, months: number, ctx: OpContext): { app: AppRegistration; secretText: string } | WhatIf {
    const r0 = this.gate.world().entra.appRegistrations.find((r) => r.id === appRegistrationId);
    return this.gate.cloudMutate({ operation: "Add-MgApplicationPassword", target: r0?.name ?? appRegistrationId, targetId: appRegistrationId, source: ctx.source, whatIf: ctx.whatIf }, needs("apps.assign"), (draft, now) => {
      const reg = draft.entra.appRegistrations.find((r) => r.id === appRegistrationId);
      if (!reg) throw cloudError("NotFound", "Request_ResourceNotFound", `Application '${appRegistrationId}' wasn't found.`, appRegistrationId);
      if (![3, 6, 12, 24].includes(months)) throw cloudError("InvalidArgument", "Request_BadRequest", "Choose an expiry of 3, 6, 12 or 24 months.", reg.name);
      const name = displayName.trim() || "Client secret";
      const secret = { id: newGuid(), displayName: name.slice(0, 60), expires: iso(now + Math.round(months * 30.4 * MS_PER_DAY)) };
      const next: AppRegistration = { ...reg, secrets: [...reg.secrets, secret] };
      draft.entra.appRegistrations = draft.entra.appRegistrations.map((r) => (r.id === reg.id ? next : r));
      const secretText = `${generateTemporaryPassword()}${generateTemporaryPassword()}`.replace(/[^A-Za-z0-9]/g, "~").slice(0, 28);
      return { result: { app: next, secretText }, message: `Client secret '${secret.displayName}' added to ${reg.name}; expires ${secret.expires.slice(0, 10)}.` };
    });
  }

  removeAppSecret(appRegistrationId: string, secretId: string, ctx: OpContext): AppRegistration | WhatIf {
    const r0 = this.gate.world().entra.appRegistrations.find((r) => r.id === appRegistrationId);
    return this.gate.cloudMutate({ operation: "Remove-MgApplicationPassword", target: r0?.name ?? appRegistrationId, targetId: appRegistrationId, source: ctx.source, whatIf: ctx.whatIf }, needs("apps.assign"), (draft) => {
      const reg = draft.entra.appRegistrations.find((r) => r.id === appRegistrationId);
      const secret = reg?.secrets.find((s) => s.id === secretId);
      if (!reg || !secret) throw cloudError("NotFound", "Request_ResourceNotFound", "That client secret no longer exists.", appRegistrationId);
      const next: AppRegistration = { ...reg, secrets: reg.secrets.filter((s) => s.id !== secretId) };
      draft.entra.appRegistrations = draft.entra.appRegistrations.map((r) => (r.id === reg.id ? next : r));
      return { result: next, message: `Client secret '${secret.displayName}' removed from ${reg.name}.` };
    });
  }

  // ---------------------------------------------------------- sign-ins
  /** Simulate the user signing in (recorded in the sign-in log and the audit trail). */
  testSignIn(req: SignInRequest, ctx: OpContext): CloudSignInEvaluation {
    const e = evaluateCloudSignIn(this.gate.world(), req);
    this.gate.cloudRecord(
      { operation: "Test-LabCloudSignIn", target: `${req.upn} -> ${e.app?.name ?? req.app}`, targetId: e.user?.id, source: ctx.source },
      "Success",
      `${e.signIn}${e.errorCode ? ` (AADSTS${e.errorCode})` : ""}: ${e.reason}`,
      signInData(req, e),
      (draft, now) => appendSignIn(draft, signInEntry(e, iso(now), 0)),
    );
    return e;
  }

  /**
   * The acting persona signs in to an admin tool (Connect-MgGraph,
   * Connect-AzAccount): Conditional Access is evaluated for its own cloud
   * account, and the attempt lands in the sign-in log. Simulated: no prompt
   * or token is involved.
   */
  signInAsActor(app: "graph" | "azure", ctx: OpContext & { operation: string }): CloudSignInEvaluation & { upn: string } {
    const world = this.gate.world();
    const upn = this.gate.actorUpn();
    const req: SignInRequest = { upn, app, location: "london", clientApp: "modern", device: "hybrid" };
    const e = evaluateCloudSignIn(world, req);
    this.gate.cloudRecord(
      { operation: ctx.operation, target: `${upn} -> ${e.app?.name ?? app}`, targetId: e.user?.id, source: ctx.source },
      e.access ? "Success" : "Failed",
      e.access ? `Signed in to ${e.app?.name ?? app}${e.mfaRequired ? " after MFA (simulated)" : ""}.` : e.reason,
      signInData(req, e),
      (draft, now) => appendSignIn(draft, signInEntry(e, iso(now), 0)),
    );
    return { ...e, upn };
  }

  /** Conditional Access What If: evaluates policies without a sign-in (audited, not in the sign-in log). */
  whatIf(req: SignInRequest, ctx: OpContext): CloudSignInEvaluation {
    const e = evaluateCloudSignIn(this.gate.world(), req);
    this.gate.cloudRecord({ operation: "Invoke-LabCaWhatIf", target: `${req.upn} -> ${e.app?.name ?? req.app}`, targetId: e.user?.id, source: ctx.source }, "Success", `${e.signIn}${e.errorCode ? ` (AADSTS${e.errorCode})` : ""}: ${e.reason}`, signInData(req, e));
    return e;
  }

  // ------------------------------------------------------- Entra Connect
  private syncServer(world: World) {
    const server = world.computers[world.entra.sync.serverId];
    if (!server) throw new LabError("NotFound", `The sync server ${SYNC_SERVER_NAME} no longer exists. Reset the lab to restore it.`, SYNC_SERVER_NAME);
    return server;
  }

  runSync(kind: SyncRun["kind"], ctx: OpContext): SyncRun | WhatIf {
    const server = this.syncServer(this.gate.world());
    return this.gate.onPremMutate(
      { operation: "Start-ADSyncSyncCycle", target: `${server.cn} (${kind})`, targetId: server.id, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "sync.run", containerId: server.parentId, object: server }],
      (draft, now) => {
        const problem = syncServerProblem(draft);
        if (problem) throw new LabError("Unavailable", `Connection to the ADSync service failed. ${problem}`, server.cn);
        const run = applySyncRun(draft, now, kind, "Manual");
        return {
          result: run,
          message: `${kind} sync cycle on ${server.cn}: ${run.status}. ${run.message}`,
          data: { runId: run.id, kind, status: run.status, adds: run.adds, updates: run.updates, deletes: run.deletes, errors: run.errors },
        };
      },
    );
  }

  setScheduler(changes: { enabled?: boolean; intervalMinutes?: number }, ctx: OpContext): SyncConfig | WhatIf {
    const server = this.syncServer(this.gate.world());
    return this.gate.onPremMutate(
      { operation: "Set-ADSyncScheduler", target: server.cn, targetId: server.id, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "sync.configure", containerId: server.parentId, object: server }],
      (draft, now) => {
        const problem = syncServerProblem(draft);
        if (problem) throw new LabError("Unavailable", `Connection to the ADSync service failed. ${problem}`, server.cn);
        const s = draft.entra.sync;
        const audit: { attribute: string; before: string; after: string }[] = [];
        const next: SyncConfig = { ...s };
        if (changes.intervalMinutes !== undefined) {
          const m = changes.intervalMinutes;
          if (!Number.isInteger(m) || m < 30 || m > 7 * 24 * 60) throw new LabError("InvalidArgument", "The sync cycle interval must be at least 30 minutes (00:30:00) and at most 7 days.", server.cn);
          if (m !== s.intervalMinutes) audit.push({ attribute: "CustomizedSyncCycleInterval", before: `${s.intervalMinutes} min`, after: `${m} min` });
          next.intervalMinutes = m;
        }
        if (changes.enabled !== undefined && changes.enabled !== s.schedulerEnabled) {
          audit.push({ attribute: "SyncCycleEnabled", before: text(s.schedulerEnabled), after: text(changes.enabled) });
          next.schedulerEnabled = changes.enabled;
          if (changes.enabled && Date.parse(s.nextRunAt) < now) next.nextRunAt = iso(now + 2 * 60_000);
        }
        if (audit.length === 0) throw new LabError("InvalidArgument", "Nothing to change.", server.cn);
        draft.entra = { ...draft.entra, sync: next };
        return { result: next, message: `Sync scheduler on ${server.cn} updated.`, changes: audit };
      },
    );
  }

  setSyncScope(include: string[], exclude: string[], ctx: OpContext): SyncConfig | WhatIf {
    const server = this.syncServer(this.gate.world());
    return this.gate.onPremMutate(
      { operation: "Set-ADSyncConnectorScope", target: server.cn, targetId: server.id, source: ctx.source, whatIf: ctx.whatIf, scope: "infra" },
      () => [{ right: "sync.configure", containerId: server.parentId, object: server }],
      (draft) => {
        const ids = [...new Set(include)];
        const ex = [...new Set(exclude)].filter((id) => !ids.includes(id));
        const missing = [...ids, ...ex].find((id) => !draft.containers[id]);
        if (missing) throw new LabError("NotFound", `The container '${missing}' doesn't exist.`, server.cn);
        if (ids.length === 0) throw new LabError("InvalidArgument", "Select at least one OU to synchronise.", server.cn);
        const s = draft.entra.sync;
        const name = (id: string) => draft.containers[id]?.name ?? id;
        const next: SyncConfig = { ...s, scope: { include: ids, exclude: ex } };
        draft.entra = { ...draft.entra, sync: next };
        return {
          result: next,
          message: `Sync scope on ${server.cn} updated. The change applies on the next sync cycle.`,
          changes: [
            { attribute: "Included OUs", before: s.scope.include.map(name).join(", "), after: ids.map(name).join(", ") },
            { attribute: "Excluded OUs", before: s.scope.exclude.map(name).join(", "), after: ex.map(name).join(", ") },
          ].filter((c) => c.before !== c.after),
        };
      },
    );
  }

  // ------------------------------------------------------------- lab control
  injectCloudFault(kind: "disableConnector" | "schedulerOff"): string {
    return this.gate.labAction("Invoke-LabFault", kind === "disableConnector" ? "AD DS connector account" : "Entra Connect scheduler", (draft) => {
      if (kind === "schedulerOff") {
        if (!draft.entra.sync.schedulerEnabled) throw new LabError("Constraint", "The sync scheduler is already off.");
        draft.entra = { ...draft.entra, sync: { ...draft.entra.sync, schedulerEnabled: false } };
        return "Someone left the Entra Connect scheduler disabled after maintenance (Set-ADSyncScheduler -SyncCycleEnabled $false).";
      }
      const connector = userBySam(draft, draft.entra.sync.connectorSam);
      if (!connector) throw new LabError("NotFound", "The connector account no longer exists.");
      if (!connector.enabled) throw new LabError("Constraint", `${connector.sam} is already disabled.`);
      draft.users[connector.id] = { ...connector, enabled: false };
      return `${connector.sam} (the AD DS connector account) was disabled during an account clean-up.`;
    });
  }
}

function signInData(req: SignInRequest, e: CloudSignInEvaluation) {
  return { upn: req.upn, userId: e.user?.id ?? null, app: req.app, location: req.location, clientApp: req.clientApp, device: req.device, result: e.signIn, access: e.access, errorCode: e.errorCode };
}
