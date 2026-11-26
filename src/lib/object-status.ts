// Status labels for directory objects, derived from modelled account state.

import { accountState } from "@/lab/directory";
import type { DirectoryObject, UserObject, World } from "@/lab/types";
import type { Tone } from "@/lib/tone";

export interface StatusItem {
  label: string;
  tone: Tone;
}

export function userStatuses(world: World, user: UserObject, nowMs: number): StatusItem[] {
  const state = accountState(world, user, nowMs);
  const items: StatusItem[] = [user.enabled ? { label: "Enabled", tone: "success" } : { label: "Disabled", tone: "neutral" }];
  if (state.lockedOut) items.push({ label: "Locked out", tone: "danger" });
  if (state.accountExpired) items.push({ label: "Account expired", tone: "danger" });
  if (state.passwordExpiredByAge) items.push({ label: "Password expired", tone: "warning" });
  else if (state.mustChangePassword && !user.noPassword) items.push({ label: "Must change password", tone: "info" });
  if (user.noPassword) items.push({ label: "No password set", tone: "warning" });
  return items;
}

export function objectStatuses(world: World, obj: DirectoryObject, nowMs: number): StatusItem[] {
  if (obj.kind === "user") return userStatuses(world, obj, nowMs);
  if (obj.kind === "computer") return [obj.enabled ? { label: "Enabled", tone: "success" } : { label: "Disabled", tone: "neutral" }];
  return [];
}

export function objectTypeLabel(obj: DirectoryObject): string {
  if (obj.kind === "user") {
    if (obj.accountType === "service") return "Service account";
    if (obj.accountType === "admin") return "Admin account";
    return "User";
  }
  if (obj.kind === "group") return `${obj.scope === "DomainLocal" ? "Domain local" : obj.scope} ${obj.category.toLowerCase()} group`;
  return obj.role === "DomainController" ? "Domain controller" : obj.role;
}

export function objectName(obj: DirectoryObject): string {
  return obj.kind === "user" ? obj.displayName || obj.cn : obj.cn;
}

export function objectDetail(obj: DirectoryObject): string {
  if (obj.kind === "user") return [obj.title, obj.department].filter(Boolean).join(" · ") || obj.description || "";
  if (obj.kind === "group") return obj.description ?? "";
  return [obj.os, obj.location].filter(Boolean).join(" · ");
}
