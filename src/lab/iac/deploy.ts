// Resource group deployments of Bicep files: what-if (a plan against the
// subscription) and deploy (apply through the audited Azure operations, then
// record the deployment and its outputs).

import { findResourceGroup, rgScope } from "../azure";
import type { LabEngine } from "../engine";
import { LabError, type OpContext } from "../lab-error";
import type { AzDeployment } from "../types";
import { iso } from "../util";
import { BicepError, compileBicep } from "./bicep";
import { applySteps, plan, type IacStep } from "./model";

export interface BicepRun {
  source: string;
  file: string;
  resourceGroup: string;
  params?: Record<string, unknown>;
  name?: string;
}

export function compileError(error: unknown, file: string): LabError {
  if (error instanceof BicepError) {
    const e = new LabError("InvalidArgument", `${file}(${error.line}): error ${error.code}: ${error.message}`);
    e.serviceCode = "InvalidTemplate";
    return e;
  }
  return error instanceof LabError ? error : new LabError("InvalidArgument", String(error));
}

/** What-if: the changes a deployment would make, without making them. */
export function bicepWhatIf(engine: LabEngine, run: BicepRun): { steps: IacStep[]; warnings: string[] } {
  try {
    const compiled = compileBicep(run.source, engine.world.azure, run.resourceGroup, run.params ?? {});
    return { steps: plan(engine.world.azure, compiled.specs), warnings: compiled.warnings };
  } catch (error) {
    throw compileError(error, run.file);
  }
}

/** The deployment name ARM uses: -Name, else the template file's base name. */
export function deploymentNameOf(run: BicepRun): string {
  return run.name ?? run.file.replace(/\.[^.]+$/, "");
}

/**
 * What-if as the portal and Az PowerShell run it: compile locally, then ask ARM
 * (deployments/whatIf/action, which a Reader lacks). The ARM call is audited.
 */
export function runWhatIf(engine: LabEngine, run: BicepRun, ctx: OpContext): { steps: IacStep[]; warnings: string[] } {
  const result = bicepWhatIf(engine, run);
  engine.azure.recordWhatIf(run.resourceGroup, deploymentNameOf(run), { source: ctx.source });
  return result;
}

export function formatWhatIf(engine: LabEngine, run: BicepRun, steps: IacStep[]): string[] {
  const az = engine.world.azure;
  const rg = findResourceGroup(az, run.resourceGroup);
  const sym: Record<string, string> = { Create: "+", Modify: "~", NoChange: "=", Delete: "-", Replace: "!" };
  const lines = ["Note: The result may contain false positive predictions (noise).", "", "Resource and property changes are indicated with these symbols:", "  + Create", "  ~ Modify", "  = Nochange", "  ! Unsupported", "", "The deployment will update the following scope:", "", `Scope: ${rg ? rgScope(az, rg.name) : run.resourceGroup}`, ""];
  for (const s of steps) {
    const label = s.problem ? "!" : sym[s.action];
    lines.push(`  ${label} ${s.type}/${s.type.endsWith("/subnets") ? s.id.split("/").slice(-3, -2)[0] + "/" : ""}${s.name}`);
    for (const c of s.changes) lines.push(`      ${s.action === "Create" ? "+" : "~"} ${c.property}: ${s.action === "Create" ? c.after : `"${c.before}" => "${c.after}"`}`);
    if (s.problem) lines.push(`      Unsupported: ${s.problem}`);
  }
  const count = (a: string) => steps.filter((s) => s.action === a && !s.problem).length;
  lines.push("", `Resource changes: ${count("Create")} to create, ${count("Modify")} to modify, ${count("NoChange")} no change${steps.some((s) => s.problem) ? `, ${steps.filter((s) => s.problem).length} unsupported` : ""}.`);
  return lines;
}

/** Deploy a Bicep file to a resource group and record the deployment. */
export function bicepDeploy(engine: LabEngine, run: BicepRun, ctx: OpContext): AzDeployment {
  const access = engine.azure.canDeploy(run.resourceGroup);
  if (!access.allowed) {
    const e = new LabError("AccessDenied", access.message);
    e.serviceCode = "AuthorizationFailed";
    throw e;
  }
  let compiled: ReturnType<typeof compileBicep>;
  try {
    compiled = compileBicep(run.source, engine.world.azure, run.resourceGroup, run.params ?? {});
  } catch (error) {
    throw compileError(error, run.file);
  }
  const steps = plan(engine.world.azure, compiled.specs);
  const results = applySteps(engine, steps, { ...ctx });
  const rg = findResourceGroup(engine.world.azure, run.resourceGroup);
  const name = deploymentNameOf(run);
  const failed = results.filter((r) => r.status === "Failed");
  let outputs: Record<string, string> = {};
  try {
    outputs = failed.length ? {} : compiled.outputs(engine.world.azure);
  } catch {
    outputs = {};
  }
  const dep: AzDeployment = {
    id: `${rgScope(engine.world.azure, rg?.name ?? run.resourceGroup)}/providers/Microsoft.Resources/deployments/${name}`,
    name,
    resourceGroup: rg?.name ?? run.resourceGroup,
    source: "Bicep",
    file: run.file,
    at: iso(engine.now()),
    by: engine.cloudActorName(),
    state: failed.length ? "Failed" : "Succeeded",
    resources: results.map((r) => ({ id: r.id, action: r.action === "Replace" ? "Modify" : r.action === "Delete" ? "Modify" : r.action, status: r.status, message: r.message })),
    error: failed.length ? `At least one resource deployment operation failed. ${failed.map((f) => `${f.address}: ${f.message}`).join(" | ")}` : undefined,
    outputs,
  };
  engine.azure.recordDeployment(dep, ctx);
  return dep;
}
