// Shared constants for the Identity (Entra ID) pages.

import type { PolicyOutcome } from "@/lab/entra";
import type { Tone } from "@/lib/tone";

export const ENTRA = { source: "Entra admin center" } as const;

export const APP_CHOICES = [
  { key: "exchange", label: "Office 365 Exchange Online" },
  { key: "teams", label: "Microsoft Teams" },
  { key: "sharepoint", label: "Office 365 SharePoint Online" },
  { key: "hr", label: "Northstar HR" },
  { key: "azure", label: "Microsoft Azure Management" },
  { key: "graph", label: "Microsoft Graph Command Line Tools" },
];

export const OUTCOME_TONE: Record<PolicyOutcome, Tone> = {
  notApplied: "neutral",
  notEnabled: "neutral",
  success: "success",
  failure: "danger",
  reportOnlySuccess: "info",
  reportOnlyFailure: "warning",
  reportOnlyInterrupted: "warning",
};

export function signInTone(status: "Success" | "Failure" | "Interrupted"): Tone {
  return status === "Success" ? "success" : status === "Interrupted" ? "warning" : "danger";
}
