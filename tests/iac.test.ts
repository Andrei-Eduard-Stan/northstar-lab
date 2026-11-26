// Infrastructure as code: Bicep through New-AzResourceGroupDeployment and the
// Terraform CLI, both against the simulated Azure subscription with its RBAC,
// Azure Policy and ARM behaviour.

import { describe, expect, test } from "bun:test";
import { findResourceGroup, getResource, rgScope } from "../src/lab/azure";
import type { AzVnet } from "../src/lab/types";
import { makeLab, ps } from "./support";

function azureLab(persona: "azure" | "sysadmin" | "support" = "azure") {
  const l = makeLab();
  l.engine.setPersona(persona);
  l.session.interp.refreshIdentity();
  ps(l.session, "Connect-AzAccount | Out-Null");
  return l;
}

const run = (l: ReturnType<typeof makeLab>, cmd: string) => ps(l.session, cmd);

describe("Bicep deployments", () => {
  test("what-if, deploy, outputs and an idempotent re-run", () => {
    const l = azureLab();
    const preview = run(l, "New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep -prefix web -WhatIf");
    expect(preview.errors).toEqual([]);
    expect(preview.host.join("\n")).toMatch(/\+ Microsoft\.Network\/virtualNetworks\/vnet-web/);
    expect(findResourceGroup(l.engine.world.azure, "rg-sandbox-uks")).toBeTruthy();
    expect(l.engine.world.audit.some((a) => a.operation === "Get-AzResourceGroupDeploymentWhatIfResult" && a.outcome === "Success")).toBe(true);
    expect(run(l, "(Get-AzVirtualNetwork -ResourceGroupName rg-sandbox-uks | Where-Object Name -eq 'vnet-web').Count").out).toEqual(["0"]);

    const deployed = run(l, "$d = New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep -prefix web; $d.ProvisioningState; $d.Outputs.vnetId.Value");
    expect(deployed.errors).toEqual([]);
    expect(deployed.out[0]).toBe("Succeeded");
    expect(deployed.out[1]).toMatch(/\/resourceGroups\/rg-sandbox-uks\/providers\/Microsoft\.Network\/virtualNetworks\/vnet-web$/);
    const vnet = getResource(l.engine.world.azure, deployed.out[1]) as AzVnet;
    expect(vnet.subnets.length).toBeGreaterThan(0);

    const again = run(l, "New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep -prefix web -WhatIf");
    expect(again.host.join("\n")).toMatch(/Resource changes: 0 to create, 0 to modify, \d+ no change\./);
    expect(run(l, "Get-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks | Select-Object -ExpandProperty ProvisioningState").out).toContain("Succeeded");
  });

  test("compile errors and missing parameters stop the deployment before ARM changes anything", () => {
    const l = azureLab();
    l.workspace.write("broken.bicep", "param name string\nresource vnet 'Microsoft.Network/virtualNetworks@2023-09-01' = {\n  name: name\n  location: 'uksouth'\n  properties: {\n");
    const broken = run(l, "New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\broken.bicep -name x");
    expect(broken.errors.join("\n")).toMatch(/broken\.bicep\(\d+\): error BCP\d+/);
    l.workspace.write("needs.bicep", "param name string\nresource vnet 'Microsoft.Network/virtualNetworks@2023-09-01' = {\n  name: name\n  location: 'uksouth'\n  properties: {\n    addressSpace: { addressPrefixes: ['10.77.0.0/16'] }\n  }\n}\n");
    // "name" is also the cmdlet's own -Name (the deployment name), so the template's is -nameFromTemplate, as in Az.
    expect(run(l, "Test-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\needs.bicep -Name dep1").text).toContain("-nameFromTemplate");
    expect(run(l, "Test-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\needs.bicep -nameFromTemplate vnet-needs").out).toEqual([]);
  });

  test("a Reader can't deploy, and Azure Policy still applies to template resources", () => {
    const reader = azureLab("sysadmin");
    const denied = run(reader, "New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\main.bicep -prefix ro");
    expect(denied.errors.join("\n")).toContain("AuthorizationFailed");

    const l = azureLab();
    l.workspace.write("west.bicep", "resource vnet 'Microsoft.Network/virtualNetworks@2023-09-01' = {\n  name: 'vnet-eu'\n  location: 'westeurope'\n  properties: {\n    addressSpace: { addressPrefixes: ['10.78.0.0/16'] }\n  }\n}\n");
    const result = run(l, "New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\west.bicep");
    expect(result.text).toContain("RequestDisallowedByPolicy");
  });
});

describe("Terraform", () => {
  function tfLab() {
    const l = azureLab();
    run(l, "$env:ARM_SUBSCRIPTION_ID = (Get-AzContext).Subscription.Id");
    expect(run(l, "terraform init").text).toContain("Terraform has been successfully initialized!");
    return l;
  }

  test("azurerm 4.x needs a subscription id", () => {
    const l = azureLab();
    run(l, "terraform init");
    expect(run(l, "terraform plan").errors.join("\n")).toContain("`subscription_id` is a required provider property");
  });

  test("plan, apply, a clean plan, outputs and state", () => {
    const l = tfLab();
    const plan = run(l, "terraform plan");
    expect(plan.text).toMatch(/Plan: \d+ to add, 0 to change, 0 to destroy\./);
    const apply = run(l, "terraform apply -auto-approve");
    expect(apply.text).toMatch(/Apply complete! Resources: \d+ added, 0 changed, 0 destroyed\./);
    expect(findResourceGroup(l.engine.world.azure, "rg-tf-lab")?.tags.CostCentre).toBe("IT-LAB");
    expect(run(l, "terraform plan").text).toContain("No changes. Your infrastructure matches the configuration.");
    expect(run(l, "terraform output -raw resource_group_id").out[0]).toMatch(/\/resourceGroups\/rg-tf-lab$/);
    expect(run(l, "terraform state list").out).toContain("azurerm_resource_group.lab");
    expect(l.engine.world.audit.some((a) => a.source === "Infrastructure as code" && a.outcome === "Success")).toBe(true);
  });

  test("a portal change is drift: the next plan puts it back", () => {
    const l = tfLab();
    run(l, "terraform apply -auto-approve");
    const rg = findResourceGroup(l.engine.world.azure, "rg-tf-lab");
    l.engine.azure.setResourceGroupTags("rg-tf-lab", { ...rg?.tags, Owner: "Someone" }, { source: "Azure portal" });
    const plan = run(l, "terraform plan");
    expect(plan.text).toContain("Objects have changed outside of Terraform");
    expect(plan.text).toMatch(/Plan: 0 to add, 1 to change, 0 to destroy\./);
  });

  test("import brings an existing object back under management without changes", () => {
    const l = tfLab();
    run(l, "terraform apply -auto-approve");
    const id = rgScope(l.engine.world.azure, "rg-tf-lab");
    expect(run(l, "terraform state rm azurerm_resource_group.lab").text).toContain("Successfully removed 1 resource instance(s).");
    expect(run(l, "terraform plan").text).toMatch(/azurerm_resource_group\.lab will be created/);
    expect(run(l, `terraform import azurerm_resource_group.lab ${id}`).text).toContain("Import successful!");
    expect(run(l, "terraform plan").text).toContain("No changes.");
  });

  test("Azure Policy denies a resource group without a CostCentre tag", () => {
    const l = tfLab();
    l.workspace.write("untagged.tf", 'resource "azurerm_resource_group" "untagged" {\n  name     = "rg-untagged-uks"\n  location = "uksouth"\n}\n');
    // Unquoted, PowerShell splits the argument at the dot; Terraform says so.
    expect(run(l, "terraform plan -target=azurerm_resource_group.untagged").text).toContain("Quote the whole argument");
    const apply = run(l, "terraform apply -auto-approve '-target=azurerm_resource_group.untagged'");
    expect(apply.text).toContain("RequestDisallowedByPolicy");
    expect(findResourceGroup(l.engine.world.azure, "rg-untagged-uks")).toBeUndefined();
  });

  test("fmt, validate and destroy", () => {
    const l = tfLab();
    l.workspace.write("extra.tf", 'output "where" {\n  value = var.location\n}\nvariable "unused" {\ntype = string\ndefault = "x"\n}\n');
    expect(run(l, "terraform fmt").out).toContain("extra.tf");
    expect(l.workspace.read("extra.tf")).toContain('  type    = string');
    expect(run(l, "terraform validate").text).toContain("Success! The configuration is valid.");
    run(l, "terraform apply -auto-approve");
    expect(run(l, "terraform destroy -auto-approve").text).toMatch(/Destroy complete! Resources: \d+ destroyed\./);
    expect(findResourceGroup(l.engine.world.azure, "rg-tf-lab")).toBeUndefined();
  });
});
