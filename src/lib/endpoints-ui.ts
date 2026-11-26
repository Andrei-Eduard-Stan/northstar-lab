// Labels and badge tones for the Endpoints page (kept out of component files).

import type { AppStatus, ComplianceState, ProfileStatus, UpdateState } from "@/lab/endpoints";
import { ALL_DEVICES, ALL_USERS } from "@/lab/endpoints";
import type { DeviceScript, ProfileSetting, ScriptRunRecord, World } from "@/lab/types";
import type { Tone } from "@/lib/tone";

export const INTUNE = { source: "Intune admin center" } as const;

export const COMPLIANCE_TONE: Record<ComplianceState, Tone> = { Compliant: "success", NonCompliant: "danger", InGracePeriod: "warning", NotEvaluated: "neutral" };
export const COMPLIANCE_LABEL: Record<ComplianceState, string> = { Compliant: "Compliant", NonCompliant: "Not compliant", InGracePeriod: "In grace period", NotEvaluated: "Not evaluated" };
export const APP_STATE_TONE: Record<AppStatus["state"], Tone> = { Installed: "success", Failed: "danger", Pending: "warning", Available: "neutral" };
export const PROFILE_STATE_TONE: Record<ProfileStatus["state"], Tone> = { Succeeded: "success", Pending: "warning", Conflict: "danger", "Removal pending": "neutral" };
export const SCRIPT_STATUS_TONE: Record<ScriptRunRecord["status"], Tone> = {
  Success: "success",
  WithoutIssues: "success",
  IssueFixed: "success",
  Failed: "danger",
  IssueRemains: "warning",
  RemediationFailed: "danger",
  Error: "danger",
};
export const UPDATE_TONE: Record<UpdateState, Tone> = { "Up to date": "success", Deferred: "info", Installing: "info", "Restart required": "warning", "End of servicing": "danger" };
export const SCHEDULE_LABEL: Record<DeviceScript["schedule"], string> = { once: "Once", daily: "Daily", hourly: "Hourly" };

export function targetName(world: World, id: string): string {
  if (id === ALL_USERS) return "All users";
  if (id === ALL_DEVICES) return "All devices";
  return world.entra.groups[id]?.displayName ?? id;
}

/** Assignment targets: Intune's virtual groups, then Entra security groups. */
export function targetChoices(world: World): { id: string; label: string }[] {
  const groups = Object.values(world.entra.groups)
    .filter((g) => g.securityEnabled)
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
    .map((g) => ({ id: g.id, label: g.displayName }));
  return [{ id: ALL_USERS, label: "All users" }, { id: ALL_DEVICES, label: "All devices" }, ...groups];
}

export function settingTarget(s: ProfileSetting): string {
  if (s.kind === "registry") return `${s.key}\\${s.name}`;
  if (s.kind === "service") return `Service: ${s.service}`;
  return s.printer;
}

export function settingValueText(s: ProfileSetting): string {
  if (s.kind === "registry") return `${String(s.value)} (${s.type})`;
  if (s.kind === "service") return s.startType;
  return "Deployed";
}
