// Audited diagnostics run from the UI. Like Test-LabSignIn and
// Test-LabShareAccess they evaluate state and record an audit entry, which is
// what a scenario's verification looks for.

import { toast } from "sonner";
import type { UserObject } from "@/lab/types";
import { errorText } from "@/lib/lab-actions";
import { useUiStore } from "@/lib/store";
import { ACCESS_LABEL } from "@/lib/tone";
import { engine, session } from "@/state/lab";

export function testShareAccess(user: UserObject, shareId: string, unc: string, source: "Directory UI" | "Service Desk" = "Directory UI") {
  try {
    const result = engine.testShareAccess(user.id, shareId, { source });
    const notify = result.level === "None" ? toast.error : toast.success;
    notify(`${user.sam} → ${unc}: ${ACCESS_LABEL[result.level]}`, { description: `${result.summary} PowerShell: Test-LabShareAccess -Identity ${user.sam} -Path ${unc}` });
    useUiStore.getState().announce(`${user.sam} on ${unc}: ${ACCESS_LABEL[result.level]}.`);
  } catch (error) {
    toast.error(errorText(error));
  }
}

export function testSignIn(user: UserObject, source: "Directory UI" | "Service Desk" = "Directory UI") {
  try {
    const result = engine.testSignIn(user.id, { source });
    const ok = result.result === "Success";
    (ok ? toast.success : toast.error)(`Sign-in for ${user.sam} would ${ok ? "succeed" : "fail"}`, {
      description: `${ok ? "" : `${result.status} `}${result.reason} PowerShell: Test-LabSignIn -Identity ${user.sam}`,
    });
    useUiStore.getState().announce(`Sign-in for ${user.sam} would ${ok ? "succeed" : "fail"}.`);
  } catch (error) {
    toast.error(errorText(error));
  }
}

/** Open the console and run a command in it, echoed like typed input. */
export function runInConsole(command: string) {
  useUiStore.getState().focusConsole();
  session.run(command);
}
