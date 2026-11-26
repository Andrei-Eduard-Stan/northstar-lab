// Runs a LabEngine operation from the UI. The engine validates, authorises and
// audits; this reports the outcome (toast + screen-reader announcement) and
// shows the equivalent PowerShell so GUI work maps to the console.

import { toast } from "sonner";
import { LabError } from "@/lab/lab-error";
import { useUiStore } from "@/lib/store";

export function errorText(error: unknown): string {
  // Cloud errors carry the service's error code (Graph or Azure Resource Manager) and a lab hint.
  if (error instanceof LabError && error.serviceCode) return `${error.serviceCode}: ${error.message}${error.detail ? ` ${error.detail}` : ""}`;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function labAction(run: () => unknown, done: { message: string; command?: string }): boolean {
  try {
    run();
  } catch (error) {
    toast.error(errorText(error));
    return false;
  }
  toast.success(done.message, done.command ? { description: `PowerShell: ${done.command}` } : undefined);
  useUiStore.getState().announce(done.message);
  return true;
}

/** Like labAction, but returns the error text for inline display in a form instead of a toast. */
export function formAction(run: () => unknown, done: { message: string; command?: string }): string | null {
  try {
    run();
  } catch (error) {
    return errorText(error);
  }
  toast.success(done.message, done.command ? { description: `PowerShell: ${done.command}` } : undefined);
  useUiStore.getState().announce(done.message);
  return null;
}
