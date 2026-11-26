// Infrastructure as code from the console: terraform.exe (the lab's Terraform
// over the .tf files in C:\Lab) and the Az deployment cmdlets for Bicep files:
// New-AzResourceGroupDeployment (with -WhatIf and template parameters as
// dynamic parameters), Test-, Get- and Get-AzResourceGroupDeploymentWhatIfResult.

import { bicepDeploy, bicepWhatIf, formatWhatIf, runWhatIf, type BicepRun } from "../../lab/iac/deploy";
import { runTerraform } from "../../lab/iac/terraform";
import { LabError } from "../../lab/lab-error";
import type { AzDeployment } from "../../lab/types";
import { labPath } from "../../py/files";
import type { CmdContext, CommandDef, Params } from "../runtime";
import { isNull, PSHashtable, PSObject, SecureStringValue, toStr } from "../values";
import { az, requireRg, RESOURCES, T } from "./azure";
import { azSession, cloudCall, PS } from "./cloud-common";
import { command, p } from "./helpers";

const TERRAFORM = "Terraform";

function plain(v: unknown): unknown {
  if (v instanceof SecureStringValue) return v.reveal();
  if (v instanceof PSHashtable) return Object.fromEntries([...v.entries()].map(([k, x]) => [toStr(k), plain(x)]));
  if (Array.isArray(v)) return v.map(plain);
  if (v instanceof PSObject) return Object.fromEntries(v.entries().map(([k, x]) => [k, plain(x)]));
  if (isNull(v)) return null;
  return v;
}

function readLabFile(ctx: CmdContext, path: unknown, what: string): { name: string; content: string } {
  const raw = toStr(path);
  const name = labPath(raw.replace(/^'|'$/g, ""));
  const content = name ? ctx.rt.workspace.read(name) : null;
  if (!name || content === null) {
    return ctx.terminate(ctx.error(`Cannot retrieve the dynamic parameters for the cmdlet. Could not find file '${name ? `C:\\Lab\\${name}` : raw}'. ${what} files are read from C:\\Lab.`, { category: "ObjectNotFound", errorId: "FileNotFound" }));
  }
  return { name, content };
}

/** The deployment run: template file, resource group and parameters from every source. */
function deploymentRun(ctx: CmdContext, params: Params): BicepRun {
  const rg = requireRg(ctx, params.ResourceGroupName);
  const file = readLabFile(ctx, params.TemplateFile, "Template");
  if (/\.json$/i.test(file.name)) ctx.terminate(ctx.error("ARM JSON templates aren't simulated in the lab: deploy a .bicep file.", { category: "NotImplemented", errorId: "TemplateNotSupported" }));
  if (!/\.bicep$/i.test(file.name)) ctx.terminate(ctx.error(`'${file.name}' isn't a Bicep file (.bicep).`, { category: "InvalidArgument", errorId: "InvalidTemplateFile" }));
  const values: Record<string, unknown> = {};
  if (!isNull(params.TemplateParameterFile) && params.TemplateParameterFile !== undefined) {
    const pf = readLabFile(ctx, params.TemplateParameterFile, "Parameter");
    try {
      const json = JSON.parse(pf.content) as { parameters?: Record<string, { value?: unknown }> };
      for (const [k, v] of Object.entries(json.parameters ?? {})) values[k] = v?.value;
    } catch {
      ctx.terminate(ctx.error(`${pf.name} isn't a valid deployment parameters file: it needs { "parameters": { "name": { "value": ... } } }.`, { category: "InvalidData", errorId: "InvalidParameterFile" }));
    }
  }
  if (params.TemplateParameterObject instanceof PSHashtable) Object.assign(values, plain(params.TemplateParameterObject));
  // A template parameter named like one of the cmdlet's own (name, mode...) is exposed as -<name>FromTemplate, as in Az.
  for (const [k, v] of Object.entries((params.__dynamic as Record<string, unknown> | undefined) ?? {})) {
    const base = k.replace(/FromTemplate$/i, "");
    values[base !== k && CMDLET_PARAM_NAMES.has(base.toLowerCase()) ? base : k] = plain(v);
  }
  const name = toStr(params.Name ?? "") || file.name.replace(/\.[^.]+$/, "");
  return { source: file.content, file: file.name, resourceGroup: rg.name, params: values, name };
}

function table(rows: { name: string; type: string; value: string }[]): string {
  if (!rows.length) return "";
  const lines = ["Name             Type                       Value", "===============  =========================  ==========", ...rows.map((r) => `${r.name.padEnd(15)}  ${r.type.padEnd(25)}  ${r.value}`)];
  return `\n${lines.join("\n")}`;
}

function typeOf(v: unknown): string {
  if (typeof v === "number") return "Int";
  if (typeof v === "boolean") return "Bool";
  if (Array.isArray(v)) return "Array";
  if (typeof v === "object" && v !== null) return "Object";
  return "String";
}

function deploymentObject(dep: AzDeployment, parameters: Record<string, unknown>): PSObject {
  const outRows = Object.entries(dep.outputs).map(([name, value]) => ({ name, type: "String", value: JSON.stringify(value) }));
  const outputs = PSObject.from(Object.fromEntries(Object.entries(dep.outputs).map(([k, v]) => [k, PSObject.from({ Type: "String", Value: v }, ["Microsoft.Azure.Commands.ResourceManager.Cmdlets.SdkModels.DeploymentVariable"], { toStringValue: v })])), ["System.Collections.Generic.Dictionary"], { toStringValue: table(outRows) });
  const paramRows = Object.entries(parameters).map(([name, value]) => ({ name, type: /password|secret|key/i.test(name) ? "SecureString" : typeOf(value), value: /password|secret|key/i.test(name) ? "null" : JSON.stringify(value) }));
  const paramObj = PSObject.from(Object.fromEntries(Object.entries(parameters).map(([k, v]) => [k, PSObject.from({ Type: typeOf(v), Value: /password|secret|key/i.test(k) ? null : v }, [], {})])), ["System.Collections.Generic.Dictionary"], { toStringValue: table(paramRows) });
  return PSObject.from(
    {
      DeploymentName: dep.name,
      ResourceGroupName: dep.resourceGroup,
      ProvisioningState: dep.state,
      Timestamp: new Date(dep.at),
      Mode: "Incremental",
      TemplateLink: null,
      Parameters: paramObj,
      Outputs: outputs,
      DeploymentDebugLogLevel: null,
      Id: dep.id,
      CorrelationId: dep.id.length ? `${dep.at.replace(/\D/g, "").slice(0, 8)}-0000-4000-8000-${dep.at.replace(/\D/g, "").slice(-12).padStart(12, "0")}` : "",
    },
    [T("ResourceManager.Cmdlets.SdkModels.PSResourceGroupDeployment")],
    { view: "list", display: ["DeploymentName", "ResourceGroupName", "ProvisioningState", "Timestamp", "Mode", "TemplateLink", "Parameters", "Outputs", "DeploymentDebugLogLevel"] },
  );
}

function whatIfHost(ctx: CmdContext, lines: string[]) {
  for (const line of lines) {
    const t = line.trim();
    const fg = t.startsWith("+ ") ? "Green" : t.startsWith("~ ") ? "Magenta" : t.startsWith("- ") ? "Red" : t.startsWith("! ") || t.startsWith("Unsupported") ? "Yellow" : t.startsWith("= ") ? "DarkGray" : undefined;
    ctx.writeHost(line, fg ? { fg } : undefined);
  }
}

const CMDLET_PARAM_NAMES = new Set(["resourcegroupname", "templatefile", "name", "deploymentname", "templateparameterobject", "templateparameterfile", "mode", "force", "whatif", "confirm", "verbose", "debug", "erroraction", "warningaction", "outvariable"]);

const COMMON_PARAMS = [p.str("ResourceGroupName", { mandatory: true }), p.str("TemplateFile", { mandatory: true }), p.str("Name", { aliases: ["DeploymentName"] }), p.hash("TemplateParameterObject"), p.str("TemplateParameterFile"), p.str("Mode", { validateSet: ["Incremental", "Complete"] })];

const newDeployment = command({
  name: "New-AzResourceGroupDeployment",
  module: RESOURCES,
  kind: "Simulated",
  synopsis: "Deploys a Bicep file from C:\\Lab to a resource group, or previews the changes with -WhatIf.",
  description:
    "Compiles the Bicep file, compares it with the resource group (what-if) and applies the changes through the same audited Azure operations as the portal, so RBAC (Microsoft.Resources/deployments/write first), locks, Azure Policy and quotas apply. The deployment is recorded and appears under Azure > Deployments. Template parameters can be passed as parameters of the cmdlet (-prefix web), in -TemplateParameterObject or in a -TemplateParameterFile JSON file.",
  notes: "Incremental mode only: resources in the group that the file doesn't mention are left alone. A virtual network declared without a subnets property manages its subnets as an empty list, as in ARM, so a redeploy tries to delete subnets that are in use.",
  examples: [
    { code: "New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep -WhatIf", remarks: "Shows what would be created, modified or left unchanged." },
    { code: "$d = New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep -prefix web\n$d.Outputs.vnetId.Value", remarks: "Deploys with a template parameter, then reads an output." },
  ],
  params: [...COMMON_PARAMS, p.sw("Force")],
  supportsShouldProcess: true,
  dynamicParams: true,
  end(ctx, params) {
    azSession(ctx);
    const run = deploymentRun(ctx, params);
    if (toStr(params.Mode ?? "Incremental") === "Complete") return ctx.terminate(ctx.error("Complete mode deletes resources the template doesn't declare; the lab simulates Incremental mode only.", { category: "NotImplemented", errorId: "CompleteModeNotSupported" }));
    if (ctx.whatIf) {
      const wi = cloudCall(ctx, "az", () => runWhatIf(ctx.rt.engine, run, PS));
      if (wi) whatIfHost(ctx, formatWhatIf(ctx.rt.engine, run, wi.steps));
      return;
    }
    const dep = cloudCall(ctx, "az", () => bicepDeploy(ctx.rt.engine, run, PS));
    if (!dep) return;
    if (dep.state === "Failed") {
      const failed = dep.resources.filter((r) => r.status === "Failed");
      const time = new Date(dep.at).toTimeString().slice(0, 8);
      ctx.writeError(
        ctx.error(`${time} - The deployment '${dep.name}' failed with error(s). Showing ${failed.length} out of ${failed.length} error(s).\n${failed.map((f) => `Status Message: ${(f.message ?? "").replace(/^(\w+): ([\s\S]*)$/, "$2 (Code:$1)")}`).join("\n")}\nCorrelationId: ${dep.id.split("/").pop()}`, { category: "InvalidOperation", errorId: "DeploymentFailed,Microsoft.Azure.Commands.ResourceManager.Cmdlets.Implementation.NewAzureResourceGroupDeploymentCmdlet" }),
      );
    }
    ctx.emit(deploymentObject(dep, run.params ?? {}));
  },
});

const testDeployment = command({
  name: "Test-AzResourceGroupDeployment",
  module: RESOURCES,
  kind: "Simulated",
  synopsis: "Validates a Bicep deployment without deploying it: compile errors, missing parameters and permission problems.",
  examples: [{ code: "Test-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep", remarks: "No output means the deployment is valid." }],
  params: COMMON_PARAMS,
  dynamicParams: true,
  end(ctx, params) {
    azSession(ctx);
    const run = deploymentRun(ctx, params);
    const errors: PSObject[] = [];
    const err = (code: string, message: string, target = "") => errors.push(PSObject.from({ Code: code, Message: message, Target: target, Details: [] }, [T("ResourceManager.Cmdlets.SdkModels.PSResourceManagerError")], { view: "list" }));
    try {
      const wi = bicepWhatIf(ctx.rt.engine, run);
      for (const s of wi.steps) if (s.problem) err("InvalidTemplateDeployment", s.problem, s.id);
      const access = ctx.rt.engine.azure.canDeploy(run.resourceGroup);
      if (!access.allowed) err("AuthorizationFailed", access.message.replace(/^AuthorizationFailed: /, ""), run.resourceGroup);
    } catch (error) {
      if (error instanceof LabError) err(error.serviceCode ?? "InvalidTemplate", error.message);
      else throw error;
    }
    for (const e of errors) ctx.emit(e);
  },
});

const getWhatIf = command({
  name: "Get-AzResourceGroupDeploymentWhatIfResult",
  module: RESOURCES,
  kind: "Simulated",
  synopsis: "Runs a what-if for a Bicep deployment and returns the predicted changes as objects (and prints the formatted result).",
  examples: [{ code: "$r = Get-AzResourceGroupDeploymentWhatIfResult -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep\n$r.Changes | Select-Object ChangeType, RelativeResourceId", remarks: "The changes as objects." }],
  params: COMMON_PARAMS,
  dynamicParams: true,
  end(ctx, params) {
    azSession(ctx);
    const run = deploymentRun(ctx, params);
    const wi = cloudCall(ctx, "az", () => runWhatIf(ctx.rt.engine, run, PS));
    if (!wi) return;
    whatIfHost(ctx, formatWhatIf(ctx.rt.engine, run, wi.steps));
    const changes = wi.steps.map((s) =>
      PSObject.from({ ChangeType: s.problem ? "Unsupported" : s.action, RelativeResourceId: s.id.replace(/^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\//i, ""), FullyQualifiedResourceId: s.id, UnsupportedReason: s.problem ?? null, Delta: s.changes.map((c) => `${c.property}: ${c.before} -> ${c.after}`) }, [T("ResourceManager.Cmdlets.SdkModels.Deployments.PSWhatIfChange")], { view: "table", display: ["ChangeType", "RelativeResourceId"], toStringValue: `${s.action} ${s.name}` }),
    );
    ctx.emit(PSObject.from({ Status: "Succeeded", Changes: changes, Error: null }, [T("ResourceManager.Cmdlets.SdkModels.Deployments.PSWhatIfOperationResult")], { view: "list" }));
  },
});

const getDeployment = command({
  name: "Get-AzResourceGroupDeployment",
  module: RESOURCES,
  kind: "Simulated",
  synopsis: "Lists the deployments recorded for a resource group (newest first), or one deployment by name.",
  examples: [{ code: "Get-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks | Select-Object DeploymentName, ProvisioningState, Timestamp", remarks: "Deployment history." }],
  params: [p.str("ResourceGroupName", { mandatory: true, position: 0 }), p.str("Name", { aliases: ["DeploymentName"] })],
  end(ctx, params) {
    azSession(ctx);
    const rg = requireRg(ctx, params.ResourceGroupName);
    let deps = (az(ctx).deployments ?? []).filter((d) => d.resourceGroup.toLowerCase() === rg.name.toLowerCase());
    if (params.Name !== undefined) {
      deps = deps.filter((d) => d.name.toLowerCase() === toStr(params.Name).toLowerCase()).slice(0, 1);
      if (!deps.length) return ctx.terminate(ctx.error(`Deployment '${toStr(params.Name)}' could not be found.`, { category: "ObjectNotFound", errorId: "DeploymentNotFound" }));
    }
    for (const d of deps) ctx.emit(deploymentObject(d, {}));
  },
});

const terraform = command({
  name: "terraform",
  module: TERRAFORM,
  kind: "Simulated",
  synopsis: "Runs the lab's Terraform (v1.9.8 with the azurerm and random providers) on the .tf files in C:\\Lab.",
  description:
    "init, validate, fmt, plan, apply, destroy, import, output, show, state (list, show, rm, mv), taint, untaint, providers and version. The azurerm provider manages resource groups, virtual networks, subnets, network security groups and rules, public IPs, network interfaces, Linux and Windows virtual machines and storage accounts in the simulated subscription, through the same audited operations as the portal, so RBAC, locks, Azure Policy and quotas apply. Terraform signs in as your persona. State is C:\\Lab\\terraform.tfstate.",
  notes: "The console can't answer prompts: use apply -auto-approve, or plan -out=main.tfplan then apply main.tfplan. azurerm 4.x needs the subscription ID: set $env:ARM_SUBSCRIPTION_ID = (Get-AzContext).Subscription.Id, or subscription_id in the provider block. Modules, remote backends, provisioners and other providers aren't simulated.",
  examples: [
    { code: "Set-Location C:\\Lab\n$env:ARM_SUBSCRIPTION_ID = (Get-AzContext).Subscription.Id\nterraform init\nterraform plan", remarks: "Plans the starter main.tf." },
    { code: "terraform apply -auto-approve", remarks: "Creates or updates the resources and writes terraform.tfstate." },
    { code: "terraform import azurerm_resource_group.lab /subscriptions/<id>/resourceGroups/rg-tf-lab", remarks: "Brings an existing resource under Terraform's management." },
  ],
  params: [p.strs("Arguments")],
  rawArgs: true,
  end(ctx, params) {
    const args = ((params.Arguments as string[] | undefined) ?? []).slice();
    if (ctx.rt.computer.toUpperCase() !== "NS-ADM01") {
      return ctx.terminate(ctx.error(`terraform: The term 'terraform' is not recognized as a name of a cmdlet, function, script file, or executable program on ${ctx.rt.computer}. Terraform is installed on NS-ADM01 only.`, { category: "ObjectNotFound", errorId: "CommandNotFoundException" }));
    }
    const r = runTerraform(
      {
        engine: ctx.rt.engine,
        files: {
          list: () => ctx.rt.workspace.list(),
          read: (n) => ctx.rt.workspace.read(n),
          write: (n, c) => ctx.rt.workspace.write(n, c),
          remove: (n) => ctx.rt.workspace.remove(n),
        },
        env: (n) => {
          const v = ctx.variable(`env:${n}`);
          return v === undefined || isNull(v) ? null : toStr(v);
        },
        inLab: /^c:\\lab\\?$/i.test(ctx.rt.location),
      },
      args,
    );
    for (const line of r.stdout) ctx.emit(line);
    if (r.stderr.length) ctx.writeError(ctx.error(r.stderr.join("\n"), { category: "NotSpecified", errorId: "NativeCommandError" }));
    ctx.rt.setExitCode(r.exitCode);
  },
});

export const IAC_COMMANDS: CommandDef[] = [newDeployment, testDeployment, getWhatIf, getDeployment, terraform];
