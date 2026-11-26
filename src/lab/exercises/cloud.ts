// Exercises: Azure administration (AZ-104-inspired), Python automation and
// infrastructure as code. Checks read the simulated subscription, the files
// in C:\Lab, Terraform state, and the audited actions since the start.

import { azureAuthorize, findResourceGroup, getResource, ipFlowVerify, policyCompliance, resourceIdFor, rgScope } from "../azure";
import { cloudGroupsOf, cloudUserBySource } from "../entra";
import { MAIN_BICEP, MAIN_TF } from "../iac-starters";
import { terraformPlanSummary } from "../iac/terraform";
import type { CheckContext, ExerciseDef } from "../learning-types";
import type { AzNsg, AzStorage, AzVm, AzVnet, World } from "../types";
import { iso, MS_PER_DAY } from "../util";
import { did, fail, findFile, list, outcome, parseCsv, peopleIn, setDiff, writtenSince } from "./check-kit";

const SANDBOX = "rg-sandbox-uks";
const OFFICE = "198.51.100.0/26";

function dropResources(draft: World, ids: string[]) {
  const resources = { ...draft.azure.resources };
  for (const id of ids) delete resources[id.toLowerCase()];
  draft.azure = { ...draft.azure, resources };
}

const sandboxId = (world: World, type: string, name: string) => resourceIdFor(world.azure, SANDBOX, type, name);

// ------------------------------------------------------- AZ-104 (inspired)
const rbacScope: ExerciseDef = {
  id: "az-rbac-scope",
  track: "az104",
  title: "Grant Azure access at the right scope",
  level: "Foundation",
  minutes: 20,
  persona: "global",
  summary: "Give an engineer exactly the storage rights they need, on one resource group, with a built-in role.",
  objectives: ["Choose a built-in role by the actions it allows", "Assign it at resource-group scope, not the subscription", "Check effective access before and after"],
  prerequisites: ["Azure > Access control (IAM)"],
  brief:
    "A new infrastructure engineer is taking over the sandbox storage accounts. They need to create and manage storage accounts in rg-sandbox-uks, and nothing else: no virtual machines, no access to other resource groups, and they mustn't be able to grant access to anyone. Their name is on the exercise card.",
  initialState: ["The engineer has no Azure role assignments."],
  requiredOutcome: ["They can create and manage storage accounts in rg-sandbox-uks.", "They can't manage storage elsewhere, create virtual machines, or assign roles."],
  concepts: [
    { title: "Role, principal, scope", body: "An Azure role assignment is three things: what (a role definition's actions), who (a user, group or identity) and where (a management group, subscription, resource group or resource). Access is inherited downwards." },
    { title: "Built-in roles", body: "Storage Account Contributor manages storage accounts; Contributor manages everything except access; Owner adds access management. Pick the narrowest role that does the job." },
    { title: "Groups over individuals", body: "Assigning roles to groups keeps access reviewable as people change jobs. One-off user assignments are fine for a lab; in production, prefer a group." },
  ],
  steps: [
    { title: "Find the engineer", body: "Look up their cloud account.", commands: ["Connect-AzAccount", "Connect-MgGraph -Scopes User.Read.All -NoWelcome", "Get-MgUser -Filter \"department eq 'Infrastructure'\" | Select-Object DisplayName, UserPrincipalName"] },
    { title: "Assign the role", body: "Storage Account Contributor on rg-sandbox-uks.", commands: ["New-AzRoleAssignment -SignInName {{upn}} -RoleDefinitionName 'Storage Account Contributor' -ResourceGroupName rg-sandbox-uks"], gui: "Azure > Access control (IAM) > Add role assignment", completes: ["storage", "scope", "no-access-admin", "no-vms"] },
    { title: "Check effective access", body: "List their assignments.", commands: ["Get-AzRoleAssignment -SignInName {{upn}}"] },
  ],
  hints: ["Storage Account Contributor allows Microsoft.Storage/storageAccounts/* and nothing else of note.", "Scope it with -ResourceGroupName rg-sandbox-uks (or the resource group's IAM page).", "Contributor would also let them create VMs; Owner would let them assign roles."],
  solution: ["New-AzRoleAssignment -SignInName {{upn}} -RoleDefinitionName 'Storage Account Contributor' -ResourceGroupName rg-sandbox-uks"],
  setup(draft, _nowMs, ctx) {
    // An engineer with no Azure access through groups; direct assignments from an earlier attempt are cleared.
    const candidates = peopleIn(draft, "Infrastructure", (u) => u.enabled)
      .map((u) => ({ u, c: cloudUserBySource(draft.entra, u.id) }))
      .filter((x) => x.c && !x.c.deletedAt)
      .filter((x) => {
        const groupIds = new Set(cloudGroupsOf(draft.entra, x.c?.id ?? "").map((g) => g.id));
        return !draft.azure.roleAssignments.some((a) => groupIds.has(a.principalId));
      });
    const pick = candidates[2] ?? candidates[0];
    if (!pick?.c) throw new Error("No synced Infrastructure engineer without group-based Azure access. Reset the lab.");
    draft.azure = { ...draft.azure, roleAssignments: draft.azure.roleAssignments.filter((a) => a.principalId !== pick.c?.id) };
    ctx.user = pick.c.id;
    ctx.upn = pick.c.userPrincipalName;
    ctx.name = `${pick.c.displayName} (${pick.c.userPrincipalName})`;
  },
  details: (_world, ctx) => [
    { label: "Engineer", value: ctx.name },
    { label: "Scope", value: "rg-sandbox-uks" },
  ],
  criteria: [
    {
      id: "storage",
      label: "They can create and manage storage accounts in rg-sandbox-uks",
      check: ({ world, context }) => outcome(azureAuthorize(world, context.user, "Microsoft.Storage/storageAccounts/write", rgScope(world.azure, SANDBOX)).allowed, "storageAccounts/write allowed in rg-sandbox-uks.", "They still can't manage storage accounts in rg-sandbox-uks."),
    },
    {
      id: "scope",
      label: "They can't manage storage in any other resource group",
      check({ world, context }) {
        const elsewhere = world.azure.resourceGroups.filter((g) => g.name !== SANDBOX && azureAuthorize(world, context.user, "Microsoft.Storage/storageAccounts/write", rgScope(world.azure, g.name)).allowed).map((g) => g.name);
        return outcome(!elsewhere.length, "Storage rights stop at rg-sandbox-uks.", `They can also manage storage in ${list(elsewhere)}: the scope is too wide.`);
      },
    },
    {
      id: "no-vms",
      label: "They can't create virtual machines (the role is no broader than needed)",
      check: ({ world, context }) => outcome(!azureAuthorize(world, context.user, "Microsoft.Compute/virtualMachines/write", rgScope(world.azure, SANDBOX)).allowed, "No compute rights.", "They can create VMs in rg-sandbox-uks: the role is broader than storage."),
    },
    {
      id: "no-access-admin",
      label: "They can't assign roles to anyone",
      check: ({ world, context }) => outcome(!azureAuthorize(world, context.user, "Microsoft.Authorization/roleAssignments/write", rgScope(world.azure, SANDBOX)).allowed, "No access-management rights.", "They can assign roles (Owner or User Access Administrator): remove that."),
    },
  ],
};

const STORAGE = "stnslabsandbox01";
const storageHarden: ExerciseDef = {
  id: "az-storage-harden",
  track: "az104",
  title: "Harden a storage account",
  level: "Intermediate",
  minutes: 20,
  persona: "azure",
  summary: "Turn off anonymous blob access, require TLS 1.2 and restrict the network to the office, until Azure Policy reports it compliant.",
  objectives: ["Read Azure Policy compliance for a resource", "Change storage account security settings", "Restrict a storage firewall to known addresses"],
  prerequisites: ["Grant Azure access at the right scope"],
  brief:
    "Azure Policy flags the sandbox storage account stnslabsandbox01. Security want it fixed today: no anonymous blob access, nothing older than TLS 1.2, and only the office egress range (198.51.100.0/26) allowed through the storage firewall.",
  initialState: ["stnslabsandbox01 allows anonymous blob access and TLS 1.0, and accepts traffic from any network."],
  requiredOutcome: ["Anonymous blob access is off.", "The minimum TLS version is 1.2.", "The firewall's default action is Deny, with the office range allowed."],
  concepts: [
    { title: "Audit policies", body: "An Audit-effect policy reports non-compliant resources without blocking them. Compliance is re-evaluated when the resource changes." },
    { title: "Storage firewall", body: "With defaultAction Deny, only listed IP ranges, virtual network subnets and trusted Azure services can reach the account's endpoints." },
    { title: "Anonymous access", body: "allowBlobPublicAccess = false stops any container from being made public, whatever its own setting." },
  ],
  steps: [
    { title: "See why it's non-compliant", body: "Check the policy compliance view.", gui: "Azure > Policy and locks" },
    { title: "Fix the settings", body: "Turn off public access and set TLS 1.2.", commands: ["Connect-AzAccount", "Set-AzStorageAccount -ResourceGroupName rg-sandbox-uks -Name stnslabsandbox01 -AllowBlobPublicAccess $false -MinimumTlsVersion TLS1_2"], gui: "Azure > Resources > stnslabsandbox01", completes: ["public", "tls"] },
    { title: "Restrict the network", body: "Default Deny, then allow the office range.", commands: ["Update-AzStorageAccountNetworkRuleSet -ResourceGroupName rg-sandbox-uks -Name stnslabsandbox01 -DefaultAction Deny", "Add-AzStorageAccountNetworkRule -ResourceGroupName rg-sandbox-uks -Name stnslabsandbox01 -IPAddressOrRange 198.51.100.0/26"], completes: ["network"] },
  ],
  hints: ["Set-AzStorageAccount has -AllowBlobPublicAccess and -MinimumTlsVersion.", "The firewall is the account's network rule set: DefaultAction Deny plus an IP rule.", "Azure > Policy and locks shows compliance after each change."],
  solution: ["Set-AzStorageAccount -ResourceGroupName rg-sandbox-uks -Name stnslabsandbox01 -AllowBlobPublicAccess $false -MinimumTlsVersion TLS1_2", "Update-AzStorageAccountNetworkRuleSet -ResourceGroupName rg-sandbox-uks -Name stnslabsandbox01 -DefaultAction Deny", "Add-AzStorageAccountNetworkRule -ResourceGroupName rg-sandbox-uks -Name stnslabsandbox01 -IPAddressOrRange 198.51.100.0/26"],
  setup(draft, _nowMs, ctx) {
    const id = sandboxId(draft, "Microsoft.Storage/storageAccounts", STORAGE);
    const st = getResource(draft.azure, id) as AzStorage | undefined;
    if (!st) throw new Error(`${STORAGE} no longer exists. Reset the lab.`);
    draft.azure = { ...draft.azure, resources: { ...draft.azure.resources, [st.id.toLowerCase()]: { ...st, allowBlobPublicAccess: true, minimumTlsVersion: "TLS1_0", defaultAction: "Allow", ipRules: [], vnetSubnetIds: [] } } };
    ctx.storage = st.id;
  },
  criteria: (() => {
    const st = (c: CheckContext) => getResource(c.world.azure, c.context.storage) as AzStorage | undefined;
    return [
      { id: "public", label: "Anonymous blob access is off", check: (c: CheckContext) => outcome(st(c)?.allowBlobPublicAccess === false, "allowBlobPublicAccess: false.", "Anonymous blob access is still allowed.") },
      { id: "tls", label: "The minimum TLS version is 1.2", check: (c: CheckContext) => outcome(st(c)?.minimumTlsVersion === "TLS1_2", "Minimum TLS 1.2.", `Minimum TLS: ${st(c)?.minimumTlsVersion ?? "unknown"}.`) },
      {
        id: "network",
        label: "Default action Deny, with the office range allowed",
        check(c: CheckContext) {
          const s = st(c);
          if (!s) return fail(`${STORAGE} was deleted.`);
          const ok = s.defaultAction === "Deny" && s.ipRules.some((r) => r === OFFICE || r === "198.51.100.0/26");
          return outcome(ok, `Deny by default; allowed: ${s.ipRules.join(", ")}.`, s.defaultAction !== "Deny" ? "The firewall still allows all networks." : "The office range 198.51.100.0/26 isn't allowed, so the team can't reach it.");
        },
      },
      {
        id: "policy",
        label: "Azure Policy reports it compliant",
        optional: true,
        check(c: CheckContext) {
          const rows = policyCompliance(c.world.azure).filter((r) => r.resourceId.toLowerCase() === c.context.storage.toLowerCase());
          const bad = rows.filter((r) => !r.compliant);
          return outcome(rows.length > 0 && !bad.length, `${rows.length} policies compliant.`, bad.length ? `Non-compliant: ${list(bad.map((r) => r.assignment.displayName))}.` : "No policy results for the account.");
        },
      },
    ];
  })(),
};

const VM = "vm-ops-01";
const vmSsh: ExerciseDef = {
  id: "az-vm-ssh-office",
  track: "az104",
  title: "Deploy a VM reachable only from the office",
  level: "Advanced",
  minutes: 35,
  persona: "azure",
  summary: "Create a small Linux VM and lock its network security down to SSH from one range, then prove it with IP flow verify.",
  objectives: ["Create a VM with the right size and image", "Read the NSG rules a quick-create adds, and tighten them", "Verify reachability with IP flow verify instead of guessing"],
  prerequisites: ["Grant Azure access at the right scope", "Open a firewall port for one subnet only"],
  brief:
    "Operations need a small Linux box, vm-ops-01, in rg-sandbox-uks (UK South) for running scripts. Keep it cheap (a B-series size). They'll SSH in from the office (198.51.100.0/26); nothing else on the internet should be able to reach SSH or RDP.",
  initialState: ["vm-ops-01 doesn't exist.", "A quick-create opens the image's management port to the whole internet."],
  requiredOutcome: ["vm-ops-01 exists: Linux, B-series, created during the exercise.", "SSH (TCP 22) is allowed from 198.51.100.0/26.", "SSH and RDP are denied from the rest of the internet."],
  concepts: [
    { title: "Quick-create defaults", body: "New-AzVM's simple parameter set creates a VNet, subnet, public IP and an NSG that opens the image's admin port (22 or 3389) to any source. Convenient, and too open." },
    { title: "Source scoping", body: "An NSG rule's source can be an address range, a service tag (Internet) or an application security group. Narrow sources make an exposed port much less exposed." },
    { title: "IP flow verify", body: "Network Watcher's IP flow verify evaluates the subnet and NIC NSGs for a 5-tuple and names the rule that decides. It's the quickest way to prove a rule does what you think." },
  ],
  steps: [
    { title: "Create the VM", body: "Quick-create an Ubuntu VM with a B-series size.", commands: ["Connect-AzAccount", "$cred = New-Object System.Management.Automation.PSCredential ('opsadmin', (Read-LabSecret))", "New-AzVM -ResourceGroupName rg-sandbox-uks -Name vm-ops-01 -Location uksouth -Image Ubuntu2204 -Size Standard_B1s -Credential $cred"], gui: "Azure > Resources > Create virtual machine", completes: ["vm", "size"] },
    { title: "Look at the NSG", body: "Find the rule that opens SSH, and its source.", commands: ["Get-AzNetworkSecurityGroup -ResourceGroupName rg-sandbox-uks | Select-Object Name -ExpandProperty SecurityRules"] },
    {
      title: "Restrict SSH to the office",
      body: "Quick-create named the NSG after the VM and the SSH rule vm-ops-0122. Change that rule's source to the office range.",
      commands: ["$nsg = Get-AzNetworkSecurityGroup -ResourceGroupName rg-sandbox-uks -Name vm-ops-01", "Set-AzNetworkSecurityRuleConfig -NetworkSecurityGroup $nsg -Name vm-ops-0122 -Access Allow -Protocol Tcp -Direction Inbound -Priority 1000 -SourceAddressPrefix 198.51.100.0/26 -SourcePortRange * -DestinationAddressPrefix * -DestinationPortRange 22 | Set-AzNetworkSecurityGroup"],
      gui: "Azure > Network > NSG rules",
      completes: ["ssh-office", "closed"],
    },
    {
      title: "Prove it",
      body: "Test from an office address and an internet address.",
      commands: [
        "$vm = Get-AzVM -ResourceGroupName rg-sandbox-uks -Name vm-ops-01",
        "Test-AzNetworkWatcherIPFlow -Location uksouth -TargetVirtualMachineId $vm.Id -Direction Inbound -Protocol TCP -LocalPort 22 -RemoteIPAddress 198.51.100.10 -RemotePort 50000",
        "Test-AzNetworkWatcherIPFlow -Location uksouth -TargetVirtualMachineId $vm.Id -Direction Inbound -Protocol TCP -LocalPort 22 -RemoteIPAddress 203.0.113.200 -RemotePort 50000",
      ],
      gui: "Azure > Network > IP flow verify",
      completes: ["verified"],
    },
  ],
  hints: ["Standard_B1s or Standard_B2s are B-series. -Image Ubuntu2204 is Linux.", "The quick-create NSG allows 22 from any source: edit that rule's source to 198.51.100.0/26.", "Test-AzNetworkWatcherIPFlow shows which rule allows or denies a flow."],
  solution: ["New-AzVM ... -Name vm-ops-01 -Image Ubuntu2204 -Size Standard_B1s -Credential $cred", "Edit the NSG's SSH rule: source 198.51.100.0/26 (Azure > Network, or Set-AzNetworkSecurityRuleConfig ... -SourceAddressPrefix 198.51.100.0/26 | Set-AzNetworkSecurityGroup)", "Test-AzNetworkWatcherIPFlow from 198.51.100.10 (Allow) and 203.0.113.200 (Deny)."],
  setup(draft, _nowMs, ctx) {
    if (!findResourceGroup(draft.azure, SANDBOX)) throw new Error(`${SANDBOX} no longer exists. Reset the lab.`);
    const id = sandboxId(draft, "Microsoft.Compute/virtualMachines", VM);
    dropResources(draft, [id]);
    ctx.vm = id;
  },
  criteria: (() => {
    const vm = (c: CheckContext) => getResource(c.world.azure, c.context.vm) as AzVm | undefined;
    const flow = (c: CheckContext, port: number, ip: string) => {
      const v = vm(c);
      return v ? ipFlowVerify(c.world.azure, v, "Tcp", port, ip) : null;
    };
    return [
      {
        id: "vm",
        label: "vm-ops-01 exists, runs Linux and was created during the exercise",
        check(c: CheckContext) {
          const v = vm(c);
          if (!v) return fail("vm-ops-01 doesn't exist in rg-sandbox-uks.");
          const created = c.actions.some((a) => a.operation === "New-AzVM" && a.outcome === "Success" && a.targetId?.toLowerCase() === v.id.toLowerCase());
          return outcome(v.osType === "Linux" && created, `${v.osType}, ${v.size}.`, v.osType !== "Linux" ? `It's a ${v.osType} VM.` : "It wasn't created during this exercise.");
        },
      },
      { id: "size", label: "It uses a B-series size", check: (c: CheckContext) => outcome(/^Standard_B/i.test(vm(c)?.size ?? ""), `${vm(c)?.size}.`, vm(c) ? `${vm(c)?.size} isn't a burstable B-series size.` : "No VM yet.") },
      {
        id: "ssh-office",
        label: "SSH (TCP 22) is allowed from the office range",
        check(c: CheckContext) {
          const r = flow(c, 22, "198.51.100.10");
          return r ? outcome(r.access === "Allow", `Allowed by ${r.nsgName}/${r.ruleName}.`, `Denied by ${r.nsgName}/${r.ruleName}.`) : fail("No VM yet.");
        },
      },
      {
        id: "closed",
        label: "SSH and RDP are denied from the rest of the internet",
        check(c: CheckContext) {
          const open = [22, 3389].map((p) => ({ p, r: flow(c, p, "203.0.113.200") })).filter((x) => x.r?.access === "Allow");
          if (!vm(c)) return fail("No VM yet.");
          return outcome(!open.length, "Internet sources are denied on 22 and 3389.", `Open to the internet: ${open.map((x) => `${x.p} (${x.r?.nsgName}/${x.r?.ruleName})`).join(", ")}.`);
        },
      },
      {
        id: "verified",
        label: "IP flow verify was used to prove it",
        optional: true,
        check: (c: CheckContext) => outcome(did(c.actions, "Test-AzNetworkWatcherIPFlow").length > 0, "Test-AzNetworkWatcherIPFlow was run.", "Prove NSG changes with IP flow verify."),
      },
    ];
  })(),
};

// ---------------------------------------------------------------- Python
const pyExport: ExerciseDef = {
  id: "py-graph-export",
  track: "python",
  title: "Export a department from Microsoft Graph with Python",
  level: "Intermediate",
  minutes: 30,
  persona: "support",
  summary: "Write a Python script that pages through /v1.0/users, filters and writes a CSV with the csv module.",
  objectives: ["Call Microsoft Graph from Python with the northstar module", "Handle paging with @odata.nextLink", "Write CSV correctly with csv.DictWriter"],
  prerequisites: ["Python basics: loops, dicts, functions", "The Get-StaleUsers.py starter in C:\\Lab"],
  brief:
    "Finance's director wants a list of everyone in Finance with an active account and their job titles, as C:\\Lab\\finance_staff.csv with columns userPrincipalName, displayName and jobTitle. Write it as a Python script so it can be re-run every month.",
  initialState: ["Get-StaleUsers.py in C:\\Lab shows how to sign in and page through users."],
  requiredOutcome: ["A Python script written during the exercise produced C:\\Lab\\finance_staff.csv.", "The CSV has userPrincipalName, displayName and jobTitle columns.", "It lists exactly the enabled Finance accounts."],
  concepts: [
    { title: "Paging", body: "Graph returns at most 100 users per page here, with @odata.nextLink pointing at the next page. Loop until there's no nextLink, or you'll silently miss people." },
    { title: "Filter where it's cheapest", body: "$filter=department eq 'Finance' asks Graph to filter; filtering in Python after fetching everyone also works. Either way, check accountEnabled." },
    { title: "csv.DictWriter", body: "DictWriter writes a header row and quotes values that contain commas, which hand-built strings get wrong." },
  ],
  steps: [
    { title: "Read the starter", body: "Open Get-StaleUsers.py: it shows connect_graph, the paging loop and csv output." },
    {
      title: "Write the script",
      body: "Create Export-Finance.py: page through /v1.0/users with $select=userPrincipalName,displayName,jobTitle,department,accountEnabled, keep enabled Finance users, write the CSV.",
      commands: ["python .\\Export-Finance.py", "Import-Csv .\\finance_staff.csv | Measure-Object"],
      completes: ["script", "signed-in", "file", "columns", "rows"],
    },
  ],
  hints: ["graph = northstar.connect_graph(['User.Read.All']); r = graph.get(url).json(); users += r['value']; url = r.get('@odata.nextLink')", "Keep u.get('department') == 'Finance' and u.get('accountEnabled').", "with open('finance_staff.csv', 'w', newline='') as f: w = csv.DictWriter(f, fieldnames=[...]); w.writeheader()"],
  solution: [
    "import csv, northstar",
    "graph = northstar.connect_graph(['User.Read.All'])",
    "url = '/v1.0/users?$select=userPrincipalName,displayName,jobTitle,department,accountEnabled'",
    "rows = []",
    "while url:",
    "    page = graph.get(url).json()",
    "    rows += [u for u in page['value'] if u.get('department') == 'Finance' and u.get('accountEnabled')]",
    "    url = page.get('@odata.nextLink')",
    "with open('finance_staff.csv', 'w', newline='') as f:",
    "    w = csv.DictWriter(f, fieldnames=['userPrincipalName', 'displayName', 'jobTitle'], extrasaction='ignore')",
    "    w.writeheader()",
    "    w.writerows(rows)",
  ],
  criteria: [
    {
      id: "script",
      label: "A Python script was written during the exercise",
      check: ({ files, fileSnapshot }) => {
        const scripts = files.list().filter((n) => /\.py$/i.test(n) && writtenSince(files, n, fileSnapshot));
        return outcome(scripts.length > 0, `${list(scripts)}.`, "No .py file was created or changed since the start.");
      },
    },
    {
      id: "signed-in",
      label: "Python signed in to Microsoft Graph during the exercise",
      check: ({ actions }) => outcome(actions.some((a) => a.source === "Python" && a.outcome === "Success"), "Graph sign-in from Python is in the audit log.", "No Graph sign-in from Python since the start: the CSV must come from a script."),
    },
    {
      id: "file",
      label: "C:\\Lab\\finance_staff.csv was written during the exercise",
      check: ({ files, fileSnapshot }) => {
        const f = findFile(files, "finance_staff.csv");
        return f ? outcome(writtenSince(files, f.name, fileSnapshot), `${f.name} written ${files.modified(f.name)}.`, `${f.name} is older than this exercise.`) : fail("C:\\Lab\\finance_staff.csv doesn't exist.");
      },
    },
    {
      id: "columns",
      label: "It has userPrincipalName, displayName and jobTitle columns",
      check: ({ files }) => {
        const f = findFile(files, "finance_staff.csv");
        if (!f) return fail("No CSV yet.");
        const { header } = parseCsv(f.content);
        const missing = ["userPrincipalName", "displayName", "jobTitle"].filter((h) => !header.includes(h));
        return outcome(!missing.length, `Columns: ${header.join(", ")}.`, `Missing: ${missing.join(", ")} (column names are case-sensitive here).`);
      },
    },
    {
      id: "rows",
      label: "It lists exactly the enabled Finance accounts",
      check: ({ world, files }) => {
        const f = findFile(files, "finance_staff.csv");
        if (!f) return fail("No CSV yet.");
        const { rows } = parseCsv(f.content);
        const expected = Object.values(world.entra.users)
          .filter((u) => !u.deletedAt && u.userType === "Member" && u.accountEnabled && u.department === "Finance")
          .map((u) => u.userPrincipalName);
        const { missing, extra } = setDiff(expected, rows.map((r) => r.userPrincipalName ?? "").filter(Boolean));
        return outcome(!missing.length && !extra.length, `${expected.length} enabled Finance accounts.`, [missing.length ? `missing ${missing.length} (${list(missing, 3)}): check paging` : "", extra.length ? `${extra.length} shouldn't be there (${list(extra, 3)})` : ""].filter(Boolean).join("; ") + ".");
      },
    },
  ],
};

// ------------------------------------------------------ Infrastructure as code
const bicepNetwork: ExerciseDef = {
  id: "iac-bicep-network",
  track: "iac",
  title: "Deploy a network with Bicep",
  level: "Foundation",
  minutes: 20,
  persona: "azure",
  summary: "Preview a Bicep file with what-if, deploy it with a parameter, and read its outputs.",
  objectives: ["Read a Bicep file: parameters, variables, resources, outputs", "Preview changes with what-if before deploying", "Deploy to a resource group and use the outputs"],
  prerequisites: ["Plan subnets that fit, with nothing wasted"],
  brief:
    "Deploy the network in C:\\Lab\\learn-network.bicep to rg-sandbox-uks with the prefix learn, so the resources are named vnet-learn and nsg-learn-web. Preview it first.",
  initialState: ["learn-network.bicep (a VNet with two subnets and an NSG on the web subnet) is in C:\\Lab.", "Nothing called vnet-learn or nsg-learn-web exists."],
  requiredOutcome: ["A Bicep deployment to rg-sandbox-uks succeeded during the exercise.", "vnet-learn has snet-web (10.43.1.0/24) and snet-app (10.43.2.0/24).", "snet-web is protected by nsg-learn-web, which allows HTTPS."],
  concepts: [
    { title: "Declarative deployments", body: "A Bicep file describes the end state. Resource Manager compares it with what exists and creates or updates resources to match (incremental mode leaves other resources alone)." },
    { title: "What-if", body: "What-if shows the changes a deployment would make (+ create, ~ modify, = no change) without making them. Always read it before deploying to a shared resource group." },
    { title: "Implicit dependencies", body: "Referencing nsg.id inside the VNet makes Resource Manager deploy the NSG first: no dependsOn needed." },
  ],
  steps: [
    { title: "Read the file", body: "Open learn-network.bicep in the Terminal editor: find the prefix parameter and the outputs." },
    { title: "Preview", body: "Sign in and run what-if.", commands: ["Connect-AzAccount", "New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\learn-network.bicep -prefix learn -WhatIf"], gui: "Azure > Deployments > What-if", completes: ["whatif"] },
    { title: "Deploy", body: "Deploy it and read an output.", commands: ["$d = New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\learn-network.bicep -prefix learn", "$d.Outputs.vnetId.Value"], gui: "Azure > Deployments > Deploy", completes: ["deployed", "vnet", "nsg"] },
  ],
  hints: ["Template parameters are passed as parameters of the cmdlet: -prefix learn.", "-WhatIf previews; the same command without it deploys.", "Azure > Deployments shows the deployment and its outputs."],
  solution: ["New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\learn-network.bicep -prefix learn -WhatIf", "New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\learn-network.bicep -prefix learn"],
  files: [{ name: "learn-network.bicep", content: MAIN_BICEP }],
  setup(draft, _nowMs, ctx) {
    if (!findResourceGroup(draft.azure, SANDBOX)) throw new Error(`${SANDBOX} no longer exists. Reset the lab.`);
    const vnet = sandboxId(draft, "Microsoft.Network/virtualNetworks", "vnet-learn");
    const nsg = sandboxId(draft, "Microsoft.Network/networkSecurityGroups", "nsg-learn-web");
    const inUse = Object.values(draft.azure.resources).some((r) => r.type === "Microsoft.Network/networkInterfaces" && r.subnetId.toLowerCase().startsWith(`${vnet.toLowerCase()}/`));
    if (inUse) throw new Error("vnet-learn has network interfaces in it. Delete them (or reset the lab) before starting this exercise.");
    dropResources(draft, [vnet, nsg]);
    ctx.vnet = vnet;
    ctx.nsg = nsg;
  },
  criteria: [
    {
      id: "deployed",
      label: "A Bicep deployment to rg-sandbox-uks succeeded during the exercise",
      check({ world, startedAt }) {
        const deps = (world.azure.deployments ?? []).filter((d) => d.source === "Bicep" && d.resourceGroup.toLowerCase() === SANDBOX && d.at >= startedAt);
        const ok = deps.find((d) => d.state === "Succeeded");
        return outcome(Boolean(ok), `Deployment ${ok?.name} succeeded.`, deps.length ? `${deps.length} deployment${deps.length === 1 ? "" : "s"}, none succeeded.` : "No Bicep deployment to rg-sandbox-uks yet.");
      },
    },
    {
      id: "vnet",
      label: "vnet-learn has snet-web (10.43.1.0/24) and snet-app (10.43.2.0/24)",
      check({ world, context }) {
        const v = getResource(world.azure, context.vnet) as AzVnet | undefined;
        if (!v) return fail("vnet-learn doesn't exist (was the prefix learn?).");
        const want = [
          ["snet-web", "10.43.1.0/24"],
          ["snet-app", "10.43.2.0/24"],
        ].filter(([n, p]) => !v.subnets.some((s) => s.name === n && s.prefix === p));
        return outcome(!want.length, `${v.subnets.map((s) => `${s.name} ${s.prefix}`).join(", ")}.`, `Missing ${want.map((w) => w.join(" ")).join(", ")}.`);
      },
    },
    {
      id: "nsg",
      label: "snet-web is protected by nsg-learn-web, which allows HTTPS",
      check({ world, context }) {
        const v = getResource(world.azure, context.vnet) as AzVnet | undefined;
        const n = getResource(world.azure, context.nsg) as AzNsg | undefined;
        const web = v?.subnets.find((s) => s.name === "snet-web");
        const attached = Boolean(web?.nsgId && n && web.nsgId.toLowerCase() === n.id.toLowerCase());
        const https = Boolean(n?.rules.some((r) => r.access === "Allow" && r.direction === "Inbound" && r.destinationPortRange.split(",").includes("443")));
        return outcome(attached && https, "nsg-learn-web is on snet-web and allows 443.", !n ? "nsg-learn-web doesn't exist." : !attached ? "snet-web has no NSG (or a different one)." : "nsg-learn-web has no inbound HTTPS rule.");
      },
    },
    {
      id: "whatif",
      label: "What-if was run before deploying",
      optional: true,
      check({ actions }) {
        const wi = did(actions, "Get-AzResourceGroupDeploymentWhatIfResult")[0];
        const dep = did(actions, /^(New-AzResourceGroupDeployment|terraform apply)$/)[0];
        return outcome(Boolean(wi && (!dep || wi.seq < dep.seq)), "A what-if ran before the deployment.", "Run a what-if before deploying to a shared resource group.");
      },
    },
  ],
};

interface StateJson {
  resources?: { mode: string; type: string; name: string; instances: { attributes: Record<string, unknown> }[] }[];
}

function readState(c: CheckContext): StateJson | null {
  const f = findFile(c.files, "terraform.tfstate");
  if (!f) return null;
  try {
    return JSON.parse(f.content) as StateJson;
  } catch {
    return null;
  }
}

const stateIds = (st: StateJson | null, type: string) => (st?.resources ?? []).filter((r) => r.mode === "managed" && r.type === type).flatMap((r) => r.instances.map((i) => String(i.attributes.id ?? "")));

function planCheck(relevantTo: (c: CheckContext, change: { address: string; id: string }) => boolean, label: string) {
  return {
    id: "plan-clean",
    label,
    slow: true,
    check(c: CheckContext) {
      const plan = terraformPlanSummary(c.engine, { list: () => c.files.list().map((name) => ({ name, content: c.files.read(name) ?? "" })), read: (n) => c.files.read(n) });
      if (plan.error) return fail(`terraform plan failed: ${plan.error}`);
      const relevant = plan.changes.filter((x) => relevantTo(c, x));
      return outcome(!relevant.length, "terraform plan: no changes.", `terraform plan still wants to change ${list(relevant.map((x) => `${x.address} (${x.action})`), 4)}.`);
    },
  };
}

const tfChange: ExerciseDef = {
  id: "iac-terraform-change",
  track: "iac",
  title: "Change infrastructure through Terraform",
  level: "Intermediate",
  minutes: 30,
  persona: "azure",
  summary: "Deploy the Terraform starter, then tighten a security rule in code and apply it, leaving no drift.",
  objectives: ["Run the Terraform workflow: init, plan, apply", "Change a resource by editing configuration, not the portal", "Read a plan's in-place update and confirm there's no drift afterwards"],
  prerequisites: ["Deploy a network with Bicep"],
  brief:
    "Using the Terraform configuration in C:\\Lab\\main.tf, deploy the lab network. Then security ask that HTTPS to the web subnet comes only from the office egress range 198.51.100.0/26, not the whole internet. Make the change in Terraform, so the code stays the source of truth.",
  initialState: ["main.tf (the Terraform starter) is in C:\\Lab.", "The provider needs $env:ARM_SUBSCRIPTION_ID (see the comments in main.tf)."],
  requiredOutcome: ["Terraform state tracks the resource group and the web NSG.", "nsg-tf-lab-web's HTTPS rule allows only 198.51.100.0/26.", "Terraform made the change, and a plan shows no further changes."],
  concepts: [
    { title: "State", body: "terraform.tfstate maps each resource in the code to a real object id. Plan compares code, state and the real objects; apply makes reality match the code." },
    { title: "In-place updates", body: "Changing a rule's source is an update in place (~). Changing a name or location forces replacement (-/+): read the plan before applying." },
    { title: "Drift", body: "A change made in the portal is drift: the next plan wants to undo it. Making changes in code keeps the configuration the source of truth." },
  ],
  steps: [
    { title: "Initialise and deploy", body: "Set the subscription, init, plan and apply.", commands: ["Connect-AzAccount", "$env:ARM_SUBSCRIPTION_ID = (Get-AzContext).Subscription.Id", "terraform init", "terraform plan", "terraform apply -auto-approve"], gui: "Azure > Deployments > Terraform", completes: ["state"] },
    { title: "Edit the rule", body: "In main.tf, change the HTTPS rule's source_address_prefix from Internet to 198.51.100.0/26." },
    { title: "Plan and apply the change", body: "The plan should show one in-place update to the NSG.", commands: ["terraform plan", "terraform apply -auto-approve"], completes: ["rule", "via-terraform"] },
    { title: "Check for drift", body: "A final plan should report no changes.", commands: ["terraform plan"], completes: ["plan-clean"] },
  ],
  hints: ["azurerm 4.x needs the subscription: $env:ARM_SUBSCRIPTION_ID = (Get-AzContext).Subscription.Id, then terraform init.", "The rule is the security_rule block in azurerm_network_security_group.web: change source_address_prefix.", "terraform plan should show ~ update in-place for the NSG only."],
  solution: ["terraform init; terraform apply -auto-approve", "Edit main.tf: source_address_prefix = \"198.51.100.0/26\"", "terraform plan  # ~ azurerm_network_security_group.web", "terraform apply -auto-approve; terraform plan  # No changes"],
  files: [{ name: "main.tf", content: MAIN_TF }],
  setup(draft, _nowMs, ctx) {
    const id = resourceIdFor(draft.azure, "rg-tf-lab", "Microsoft.Network/networkSecurityGroups", "nsg-tf-lab-web");
    const n = getResource(draft.azure, id) as AzNsg | undefined;
    if (n) draft.azure = { ...draft.azure, resources: { ...draft.azure.resources, [n.id.toLowerCase()]: { ...n, rules: n.rules.map((r) => (r.name === "Allow-HTTPS-Inbound" ? { ...r, sourceAddressPrefix: "Internet" } : r)) } } };
    ctx.nsg = id;
  },
  criteria: [
    {
      id: "state",
      label: "Terraform state tracks the resource group and the web NSG",
      check(c) {
        const st = readState(c);
        if (!st) return fail("C:\\Lab\\terraform.tfstate doesn't exist yet: run terraform apply.");
        const nsg = stateIds(st, "azurerm_network_security_group").some((id) => id.toLowerCase() === c.context.nsg.toLowerCase());
        const rg = stateIds(st, "azurerm_resource_group").some((id) => /\/resourceGroups\/rg-tf-lab$/i.test(id));
        return outcome(nsg && rg, "rg-tf-lab and nsg-tf-lab-web are in state.", "The state doesn't have rg-tf-lab and nsg-tf-lab-web (was the prefix changed?).");
      },
    },
    {
      id: "rule",
      label: "nsg-tf-lab-web's HTTPS rule allows only 198.51.100.0/26",
      check({ world, context }) {
        const n = getResource(world.azure, context.nsg) as AzNsg | undefined;
        const https = n?.rules.filter((r) => r.access === "Allow" && r.direction === "Inbound" && r.destinationPortRange.split(",").includes("443")) ?? [];
        if (!n) return fail("nsg-tf-lab-web doesn't exist yet.");
        const wide = https.filter((r) => r.sourceAddressPrefix.split(",").some((s) => s.trim() !== OFFICE));
        return outcome(https.length > 0 && !wide.length, "HTTPS only from 198.51.100.0/26.", https.length ? `HTTPS still allowed from ${list(wide.map((r) => r.sourceAddressPrefix))}.` : "No HTTPS rule.");
      },
    },
    {
      id: "via-terraform",
      label: "Terraform made the rule change (not the portal or PowerShell)",
      check({ actions, context }) {
        const changes = did(actions, /^(Set-AzNetworkSecurityGroup|New-AzNetworkSecurityGroup|Set-AzNetworkSecurityRuleConfig)$/, { targetId: context.nsg }).concat(actions.filter((a) => a.outcome === "Success" && a.targetId?.toLowerCase() === context.nsg.toLowerCase() && /SecurityGroup|SecurityRule/.test(a.operation)));
        const byTf = changes.filter((a) => a.source === "Infrastructure as code");
        const other = changes.filter((a) => a.source !== "Infrastructure as code");
        return outcome(byTf.length > 0 && !other.length, "Changed by Terraform.", other.length ? `Changed outside Terraform (${list([...new Set(other.map((a) => a.source))])}): that's drift.` : "Terraform hasn't changed the NSG during the exercise.");
      },
    },
    planCheck(() => true, "terraform plan reports no changes"),
  ],
};

const LEGACY_RG = "rg-legacy-uks";
const tfImport: ExerciseDef = {
  id: "iac-terraform-import",
  track: "iac",
  title: "Bring existing resources under Terraform",
  level: "Advanced",
  minutes: 35,
  persona: "azure",
  summary: "Write configuration for resources that already exist and import them into state, without recreating anything.",
  objectives: ["Write configuration that matches existing resources exactly", "Import with import blocks or terraform import", "Reach a plan with no changes, without destroying anything"],
  prerequisites: ["Change infrastructure through Terraform"],
  brief:
    "rg-legacy-uks and its virtual network vnet-legacy were built by hand last year. The platform team want them managed by Terraform from now on. Add them to the Terraform configuration in C:\\Lab and import them, without recreating either.",
  initialState: ["rg-legacy-uks (UK South, tags CostCentre=IT-LAB and Owner=Operations) exists.", "vnet-legacy (10.90.0.0/16, one subnet snet-legacy 10.90.1.0/24) exists in it.", "Neither is in Terraform state."],
  requiredOutcome: ["Terraform state tracks rg-legacy-uks and vnet-legacy.", "Neither was deleted or recreated.", "terraform plan shows no changes for them."],
  concepts: [
    { title: "Import", body: "Importing writes an existing object's id into state at a resource address. It doesn't write configuration: the resource block must already describe the object." },
    { title: "Import blocks", body: "Terraform 1.5+ lets you declare import { to = ..., id = ... } in code; the plan shows \"will be imported\" and apply records it. terraform import ADDRESS ID does the same immediately." },
    { title: "Match before you apply", body: "If the configuration differs from the real object (a missing tag, a different address space), the first plan wants to change it. Adjust the code until the plan is clean." },
  ],
  steps: [
    { title: "Inspect what exists", body: "Read the resource group and VNet settings.", commands: ["Connect-AzAccount", "$env:ARM_SUBSCRIPTION_ID = (Get-AzContext).Subscription.Id", "Get-AzResourceGroup rg-legacy-uks", "Get-AzVirtualNetwork -ResourceGroupName rg-legacy-uks"] },
    { title: "Write the configuration", body: "In a new file legacy.tf, add azurerm_resource_group.legacy and azurerm_virtual_network.legacy (with its subnet block) matching the real settings. Every .tf file in C:\\Lab is one configuration, so if main.tf isn't deployed yet the plan shows its resources too: apply them as well, or limit the run with -target." },
    { title: "Import", body: "Use import blocks (or terraform import) with the resource ids.", commands: ["terraform plan", "terraform apply -auto-approve"], completes: ["rg-in-state", "vnet-in-state"] },
    { title: "Confirm", body: "terraform plan should show no changes for the legacy resources.", commands: ["terraform plan"], completes: ["plan-clean"] },
  ],
  hints: ["Get-AzResourceGroup shows the location and tags; Get-AzVirtualNetwork shows the address space and subnets. Your config must match them.", "import { to = azurerm_resource_group.legacy\n  id = \"{{rg}}\" }", "Inline subnet { } blocks on the VNet describe its subnets; leave them out and Terraform doesn't manage them."],
  solution: [
    "resource \"azurerm_resource_group\" \"legacy\" {",
    "  name     = \"rg-legacy-uks\"",
    "  location = \"uksouth\"",
    "  tags     = { CostCentre = \"IT-LAB\", Owner = \"Operations\" }",
    "}",
    "resource \"azurerm_virtual_network\" \"legacy\" {",
    "  name                = \"vnet-legacy\"",
    "  resource_group_name = azurerm_resource_group.legacy.name",
    "  location            = azurerm_resource_group.legacy.location",
    "  address_space       = [\"10.90.0.0/16\"]",
    "  subnet {",
    "    name             = \"snet-legacy\"",
    "    address_prefixes = [\"10.90.1.0/24\"]",
    "  }",
    "  tags = { CostCentre = \"IT-LAB\", Owner = \"Operations\" }",
    "}",
    "import { to = azurerm_resource_group.legacy  id = \"{{rg}}\" }  and  import { to = azurerm_virtual_network.legacy  id = \"{{vnet}}\" }",
  ],
  setup(draft, nowMs, ctx) {
    const az = draft.azure;
    const tags = { CostCentre: "IT-LAB", Owner: "Operations" };
    const created = iso(nowMs - 400 * MS_PER_DAY);
    const rgs = az.resourceGroups.filter((g) => g.name.toLowerCase() !== LEGACY_RG);
    const vnetId = resourceIdFor(az, LEGACY_RG, "Microsoft.Network/virtualNetworks", "vnet-legacy");
    const resources = Object.fromEntries(Object.entries(az.resources).filter(([, r]) => r.resourceGroup.toLowerCase() !== LEGACY_RG));
    resources[vnetId.toLowerCase()] = { id: vnetId, name: "vnet-legacy", type: "Microsoft.Network/virtualNetworks", resourceGroup: LEGACY_RG, location: "uksouth", tags: { ...tags }, created, addressSpace: ["10.90.0.0/16"], subnets: [{ name: "snet-legacy", prefix: "10.90.1.0/24", nsgId: null }] };
    draft.azure = { ...az, resourceGroups: [...rgs, { name: LEGACY_RG, location: "uksouth", tags: { ...tags }, created }], resources };
    ctx.rg = rgScope(draft.azure, LEGACY_RG);
    ctx.vnet = vnetId;
    ctx.created = created;
  },
  criteria: [
    {
      id: "rg-in-state",
      label: "Terraform state tracks rg-legacy-uks",
      check: (c) => outcome(stateIds(readState(c), "azurerm_resource_group").some((id) => id.toLowerCase() === c.context.rg.toLowerCase()), "rg-legacy-uks is in state.", "rg-legacy-uks isn't in terraform.tfstate."),
    },
    {
      id: "vnet-in-state",
      label: "Terraform state tracks vnet-legacy",
      check: (c) => outcome(stateIds(readState(c), "azurerm_virtual_network").some((id) => id.toLowerCase() === c.context.vnet.toLowerCase()), "vnet-legacy is in state.", "vnet-legacy isn't in terraform.tfstate."),
    },
    {
      id: "not-recreated",
      label: "Neither was deleted or recreated",
      check({ world, context, actions }) {
        const rg = findResourceGroup(world.azure, LEGACY_RG);
        const v = getResource(world.azure, context.vnet);
        const deleted = actions.filter((a) => a.outcome === "Success" && /^Remove-/.test(a.operation) && (a.targetId?.toLowerCase() === context.vnet.toLowerCase() || /rg-legacy-uks|vnet-legacy/i.test(a.target)));
        const ok = Boolean(rg && v && rg.created === context.created && v.created === context.created && !deleted.length);
        return outcome(ok, "Both are the original objects.", !rg || !v ? "rg-legacy-uks or vnet-legacy no longer exists." : "They were deleted and recreated: import should keep the originals.");
      },
    },
    planCheck((c, x) => [c.context.rg, c.context.vnet].some((id) => x.id.toLowerCase() === id.toLowerCase() || x.id.toLowerCase().startsWith(`${c.context.vnet.toLowerCase()}/`)), "terraform plan shows no changes for them"),
  ],
};

export const CLOUD_EXERCISES: ExerciseDef[] = [rbacScope, storageHarden, vmSsh, pyExport, bicepNetwork, tfChange, tfImport];
