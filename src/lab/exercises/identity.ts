// Exercises: PowerShell, Active Directory and hybrid identity, and identity
// and access administration (SC-300-inspired). Every criterion reads the
// resulting directory state or the audited actions since the exercise began.

import { evaluateShareAccess } from "../access";
import { accountState, directGroups, groupBySam, invalidateIndex, userBySam } from "../directory";
import { cloudAdminUpn, cloudGroupByName, cloudUserBySource, evaluateCloudSignIn, licencesOf } from "../entra";
import type { ExerciseDef } from "../learning-types";
import type { UserObject, World } from "../types";
import { iso, MS_PER_DAY, MS_PER_MINUTE } from "../util";
import { did, fail, findFile, ids, list, outcome, parseCsv, peopleIn, setDiff, userById, writtenSince } from "./check-kit";

function removeFromGroups(draft: World, userId: string, keep: (sam: string) => boolean = () => false) {
  for (const g of Object.values(draft.groups)) {
    if (g.memberIds.includes(userId) && !keep(g.sam)) draft.groups[g.id] = { ...g, memberIds: g.memberIds.filter((m) => m !== userId) };
  }
}

/** Delete an account the exercise is about to ask for, so it can't already exist. */
function deleteIfPresent(draft: World, sam: string) {
  const u = userBySam(draft, sam);
  if (!u) return;
  removeFromGroups(draft, u.id);
  const users = { ...draft.users };
  delete users[u.id];
  draft.users = users;
  const cloud = cloudUserBySource(draft.entra, u.id, true);
  if (cloud) {
    const cu = { ...draft.entra.users };
    delete cu[cloud.id];
    draft.entra = { ...draft.entra, users: cu };
  }
  invalidateIndex(draft);
}

// ---------------------------------------------------------------- PowerShell
const unlockPipeline: ExerciseDef = {
  id: "ps-unlock-pipeline",
  track: "powershell",
  title: "Unlock a team's accounts with the pipeline",
  level: "Foundation",
  minutes: 15,
  persona: "support",
  summary: "Find locked-out accounts with Search-ADAccount, filter them and unlock them in one pipeline.",
  objectives: ["Query Active Directory with Search-ADAccount and Get-ADUser", "Filter objects with Where-Object and pass them down the pipeline", "Change only what's asked: unlock without resetting passwords"],
  prerequisites: ["Console basics: running a cmdlet and reading its output", "The IT Support Analyst persona (Account Operators rights on the Staff OUs)"],
  brief:
    "Operations say several of them were locked out this morning after the VPN client update kept retrying an old password. They've all now changed their saved credentials. Unlock every locked Operations account, without resetting anyone's password and without touching other teams.",
  initialState: ["Three Operations accounts are locked out (badPwdCount 5) after repeated failed sign-ins.", "No other Operations account is locked.", "The domain lockout duration is 0: accounts stay locked until someone unlocks them."],
  requiredOutcome: ["Every Operations account that was locked is unlocked.", "The unlocks were made in PowerShell, after the exercise started.", "No passwords were reset and no other accounts were changed."],
  concepts: [
    { title: "Objects, not text", body: "Search-ADAccount -LockedOut returns ADUser objects. Where-Object filters on their properties and Unlock-ADAccount accepts them from the pipeline, so nothing is copied by hand." },
    { title: "Filter left", body: "Ask Active Directory for as little as possible (-LockedOut, -SearchBase, -Filter) before filtering in PowerShell. In big directories this matters; here it also keeps the result easy to read." },
    { title: "Least change", body: "An unlock clears the lockout counter only. Resetting a password when the user knows theirs creates work (a new password to pass on) and risk (a password in a ticket)." },
  ],
  steps: [
    { title: "Find who is locked", body: "List every locked account in the domain, then narrow it to Operations.", commands: ["Search-ADAccount -LockedOut -UsersOnly | Select-Object Name, SamAccountName", "Search-ADAccount -LockedOut -UsersOnly | Get-ADUser -Properties Department | Where-Object Department -eq 'Operations' | Select-Object SamAccountName, Department"] },
    { title: "Preview the change", body: "Add -WhatIf to see exactly which accounts the pipeline would unlock.", commands: ["Search-ADAccount -LockedOut -UsersOnly | Get-ADUser -Properties Department | Where-Object Department -eq 'Operations' | Unlock-ADAccount -WhatIf"] },
    { title: "Unlock them", body: "Run the same pipeline without -WhatIf.", commands: ["Search-ADAccount -LockedOut -UsersOnly | Get-ADUser -Properties Department | Where-Object Department -eq 'Operations' | Unlock-ADAccount"], completes: ["unlocked", "via-ps"] },
    { title: "Verify", body: "Search again: no Operations account should be listed.", commands: ["Search-ADAccount -LockedOut -UsersOnly | Get-ADUser -Properties Department | Where-Object Department -eq 'Operations'"] },
  ],
  hints: ["Search-ADAccount has a -LockedOut switch. Department isn't on its output, so pipe the results to Get-ADUser -Properties Department.", "Where-Object Department -eq 'Operations' keeps the right people; Unlock-ADAccount takes them from the pipeline.", "Use -WhatIf first: it lists each account the command would unlock."],
  solution: ["Search-ADAccount -LockedOut -UsersOnly | Get-ADUser -Properties Department | Where-Object Department -eq 'Operations' | Unlock-ADAccount", "Then repeat the search to confirm nothing is left."],
  setup(draft, nowMs, ctx) {
    const ops = peopleIn(draft, "Operations", (u) => u.enabled);
    if (ops.length < 4) throw new Error("This lab has too few Operations staff for the exercise. Reset the lab to restore them.");
    const targets = [ops[1], ops[3], ops[Math.min(6, ops.length - 1)]];
    for (const u of peopleIn(draft, "Operations")) {
      const locked = targets.some((t) => t.id === u.id);
      draft.users[u.id] = { ...u, lockoutTime: locked ? iso(nowMs - 25 * MS_PER_MINUTE) : null, badPwdCount: locked ? 5 : 0, lastBadPassword: locked ? iso(nowMs - 25 * MS_PER_MINUTE) : u.lastBadPassword };
    }
    ctx.locked = targets.map((t) => t.id).join(",");
  },
  criteria: [
    {
      id: "unlocked",
      label: "Every Operations account that was locked out is unlocked",
      check({ world, context, nowMs }) {
        const still = ids(context, "locked")
          .map((id) => userById(world, id))
          .filter((u): u is UserObject => Boolean(u && accountState(world, u, nowMs).lockedOut));
        return outcome(!still.length, `All ${ids(context, "locked").length} accounts are unlocked.`, `Still locked: ${list(still.map((u) => u.sam))}.`);
      },
    },
    {
      id: "via-ps",
      label: "The unlocks were made in PowerShell after the exercise started",
      check({ actions, context }) {
        const missing = ids(context, "locked").filter((id) => !did(actions, "Unlock-ADAccount", { source: "PowerShell", targetId: id }).length);
        return outcome(!missing.length, "Each account has an Unlock-ADAccount entry from PowerShell in the audit log.", `${missing.length} of the accounts weren't unlocked from PowerShell (${did(actions, "Unlock-ADAccount").length} unlock entries in total since the start).`);
      },
    },
    {
      id: "no-reset",
      label: "No passwords were reset",
      optional: true,
      check: ({ actions }) => {
        const resets = did(actions, "Set-ADAccountPassword");
        return outcome(!resets.length, "No Set-ADAccountPassword since the start.", `Passwords reset: ${list(resets.map((r) => r.target))}. An unlock was enough.`);
      },
    },
    {
      id: "scope",
      label: "No other accounts were unlocked or changed",
      optional: true,
      check({ actions, context }) {
        const allowed = new Set(ids(context, "locked"));
        const other = actions.filter((a) => a.outcome === "Success" && /^(Unlock-ADAccount|Set-ADUser|Set-ADAccountPassword|Disable-ADAccount|Enable-ADAccount)$/.test(a.operation) && a.targetId && !allowed.has(a.targetId));
        return outcome(!other.length, "Only the locked Operations accounts were touched.", `Other accounts changed: ${list(other.map((a) => a.target))}.`);
      },
    },
  ],
};

const disabledReport: ExerciseDef = {
  id: "ps-disabled-report",
  track: "powershell",
  title: "Report disabled accounts to CSV",
  level: "Intermediate",
  minutes: 20,
  persona: "support",
  summary: "Build an export of every disabled person account with Get-ADUser, Select-Object and Export-Csv.",
  objectives: ["Filter on the server with Get-ADUser -Filter", "Shape output with Select-Object and calculated properties", "Write a CSV other people can open in Excel"],
  prerequisites: ["Pipeline basics (Unlock a team's accounts with the pipeline)"],
  brief:
    "Internal audit want a list of every disabled user account (people only: not service accounts) with SamAccountName, Name, Department and when they last signed in. Save it as C:\\Lab\\DisabledUsers.csv.",
  initialState: [
    "Leavers' accounts are disabled and moved to OU=Leavers; two more staff accounts were disabled this morning.",
    "The built-in Guest and krbtgt accounts are disabled too, and service and admin accounts have their own OUs: none of those belong in the report.",
  ],
  requiredOutcome: ["C:\\Lab\\DisabledUsers.csv exists and was written during the exercise.", "It has SamAccountName, Name and Department columns.", "It lists exactly the disabled person accounts in the directory."],
  concepts: [
    { title: "-Filter runs on the domain controller", body: "Get-ADUser -Filter 'Enabled -eq $false' asks AD for disabled accounts only. Piping every user to Where-Object works too, but moves the whole directory over the network first." },
    { title: "Shaping objects", body: "Select-Object picks properties; a hashtable such as @{n='LastSignIn';e={$_.LastLogonDate}} renames or computes one. Export-Csv -NoTypeInformation writes a clean header row." },
    { title: "Scoping with -SearchBase", body: "-SearchBase limits a query to one OU and everything below it. 'OU=Northstar Labs,DC=northstar,DC=test' leaves out the built-in accounts in CN=Users; a Where-Object on DistinguishedName then drops the Service Accounts and Admin Accounts OUs." },
  ],
  steps: [
    { title: "Count the disabled accounts", body: "See how many accounts are disabled, and where they live.", commands: ["Get-ADUser -Filter 'Enabled -eq $false' | Select-Object SamAccountName, DistinguishedName"] },
    {
      title: "Keep to people",
      body: "Search under OU=Northstar Labs (which leaves out Guest and krbtgt) and drop the service and admin OUs. Leavers are people: keep OU=Leavers.",
      commands: ["Get-ADUser -Filter 'Enabled -eq $false' -SearchBase 'OU=Northstar Labs,DC=northstar,DC=test' -Properties Department, LastLogonDate | Where-Object DistinguishedName -notmatch 'OU=(Service|Admin) Accounts,' | Select-Object SamAccountName, Name, Department, LastLogonDate"],
    },
    {
      title: "Export",
      body: "Write the CSV to C:\\Lab and read it back.",
      commands: [
        "Get-ADUser -Filter 'Enabled -eq $false' -SearchBase 'OU=Northstar Labs,DC=northstar,DC=test' -Properties Department, LastLogonDate | Where-Object DistinguishedName -notmatch 'OU=(Service|Admin) Accounts,' | Select-Object SamAccountName, Name, Department, LastLogonDate | Export-Csv C:\\Lab\\DisabledUsers.csv -NoTypeInformation",
        "Import-Csv C:\\Lab\\DisabledUsers.csv | Format-Table",
      ],
      completes: ["file", "columns", "rows", "lastlogon"],
    },
  ],
  hints: [
    "Get-ADUser -Filter 'Enabled -eq $false' returns disabled accounts. Department and LastLogonDate need -Properties.",
    "Guest and krbtgt live in CN=Users: -SearchBase 'OU=Northstar Labs,DC=northstar,DC=test' leaves them out. Leavers (OU=Leavers) are people and belong in the report.",
    "Export-Csv -Path C:\\Lab\\DisabledUsers.csv -NoTypeInformation",
  ],
  solution: [
    "Get-ADUser -Filter 'Enabled -eq $false' -SearchBase 'OU=Northstar Labs,DC=northstar,DC=test' -Properties Department, LastLogonDate |",
    "    Where-Object DistinguishedName -notmatch 'OU=(Service|Admin) Accounts,' |",
    "    Select-Object SamAccountName, Name, Department, LastLogonDate |",
    "    Export-Csv C:\\Lab\\DisabledUsers.csv -NoTypeInformation",
  ],
  setup(draft, nowMs, ctx) {
    const picks = [...peopleIn(draft, "Compliance", (u) => u.enabled), ...peopleIn(draft, "HR", (u) => u.enabled)];
    if (picks.length < 2) throw new Error("This lab has too few Compliance and HR staff. Reset the lab.");
    const chosen = [picks[2] ?? picks[0], picks[picks.length - 2] ?? picks[1]];
    for (const u of chosen) draft.users[u.id] = { ...u, enabled: false, modified: iso(nowMs) };
    ctx.disabled = chosen.map((u) => u.id).join(",");
  },
  criteria: [
    {
      id: "file",
      label: "C:\\Lab\\DisabledUsers.csv exists and was written during the exercise",
      check({ files, fileSnapshot }) {
        const f = findFile(files, "DisabledUsers.csv");
        if (!f) return fail("C:\\Lab\\DisabledUsers.csv doesn't exist.");
        return outcome(writtenSince(files, f.name, fileSnapshot), `${f.name} was written at ${files.modified(f.name)}.`, `${f.name} is older than this exercise: export it again.`);
      },
    },
    {
      id: "columns",
      label: "The CSV has SamAccountName, Name and Department columns",
      check({ files }) {
        const f = findFile(files, "DisabledUsers.csv");
        if (!f) return fail("No CSV to read.");
        const { header } = parseCsv(f.content);
        const missing = ["SamAccountName", "Name", "Department"].filter((h) => !header.some((x) => x.toLowerCase() === h.toLowerCase()));
        return outcome(!missing.length, `Columns: ${header.join(", ")}.`, `Missing column${missing.length === 1 ? "" : "s"}: ${missing.join(", ")} (found ${header.join(", ") || "none"}).`);
      },
    },
    {
      id: "rows",
      label: "It lists exactly the disabled person accounts",
      check({ world, files }) {
        const f = findFile(files, "DisabledUsers.csv");
        if (!f) return fail("No CSV to read.");
        const { header, rows } = parseCsv(f.content);
        const col = header.find((h) => h.toLowerCase() === "samaccountname");
        if (!col) return fail("There's no SamAccountName column to compare.");
        const expected = Object.values(world.users)
          .filter((u) => u.kind === "user" && u.accountType === "person" && !u.enabled)
          .map((u) => u.sam);
        const { missing, extra } = setDiff(expected, rows.map((r) => r[col]).filter(Boolean));
        return outcome(!missing.length && !extra.length, `All ${expected.length} disabled person accounts, and nothing else.`, [missing.length ? `missing ${list(missing)}` : "", extra.length ? `shouldn't be there: ${list(extra)}` : ""].filter(Boolean).join("; ") + ".");
      },
    },
    {
      id: "lastlogon",
      label: "It includes when each account last signed in",
      optional: true,
      check({ files }) {
        const f = findFile(files, "DisabledUsers.csv");
        const header = f ? parseCsv(f.content).header : [];
        const col = header.find((h) => /last.*(logon|sign)/i.test(h));
        return outcome(Boolean(col), `Column ${col}.`, "No last sign-in column (LastLogonDate).");
      },
    },
  ],
};

const FN = "Get-ITUserSummary";
function functionBody(source: string, name: string): string | null {
  const m = new RegExp(`function\\s+${name}\\b[^{]*\\{`, "i").exec(source);
  if (!m) return null;
  let depth = 1;
  let i = m.index + m[0].length;
  while (i < source.length && depth > 0) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") depth -= 1;
    i += 1;
  }
  return source.slice(m.index, i);
}

const toolkitFunction: ExerciseDef = {
  id: "ps-toolkit-function",
  track: "powershell",
  title: "Add an advanced function to the IT toolkit",
  level: "Advanced",
  minutes: 35,
  persona: "support",
  summary: "Write Get-ITUserSummary in ITToolkit.psm1: [CmdletBinding()], a mandatory pipeline parameter, help and an exported object.",
  objectives: ["Write an advanced function with [CmdletBinding()] and parameter attributes", "Accept pipeline input with ValueFromPipeline and a process block", "Document it with comment-based help and export it from the module"],
  prerequisites: ["Report disabled accounts to CSV", "The IT toolkit (Automation > IT toolkit)"],
  brief:
    "Service desk want one command that summarises a user for a ticket: name, department, whether the account is enabled or locked, and how many groups they're in. Add Get-ITUserSummary to C:\\Lab\\ITToolkit.psm1 so it works with Get-ADUser output piped in, has help, and is exported with the toolkit's other functions.",
  initialState: ["ITToolkit.psm1 is the shipped toolkit (Get-ITAccountHealth and friends)."],
  requiredOutcome: ["ITToolkit.psm1 defines Get-ITUserSummary and exports it.", "The function is an advanced function with a mandatory Identity parameter that accepts pipeline input.", "It has comment-based help (.SYNOPSIS and .EXAMPLE)."],
  concepts: [
    { title: "Advanced functions", body: "[CmdletBinding()] gives a function the common parameters (-Verbose, -ErrorAction) and makes it behave like a compiled cmdlet. [Parameter(Mandatory, ValueFromPipeline)] makes PowerShell prompt for a missing value and bind piped objects." },
    { title: "begin, process, end", body: "With pipeline input, the process block runs once per object. Code outside a process block runs once, with only the last object." },
    { title: "Export-ModuleMember", body: "Only exported functions are visible after Import-Module. Keep helpers private by leaving them out." },
  ],
  steps: [
    { title: "Open the module", body: "Open ITToolkit.psm1 in the Terminal editor and look at Get-ITAccountHealth: it already has the pattern you need." },
    { title: "Write the function", body: "Add Get-ITUserSummary above the Export-ModuleMember line, with [CmdletBinding()], a param block and a process block that outputs a [pscustomobject].", completes: ["defined", "advanced", "pipeline"] },
    { title: "Document and export it", body: "Add comment-based help (.SYNOPSIS, .EXAMPLE) and add the name to Export-ModuleMember.", completes: ["help", "exported"] },
    { title: "Try it", body: "Re-import the module and pipe a user into it.", commands: ["Import-Module .\\ITToolkit.psm1 -Force", "Get-ADUser dokafor | Get-ITUserSummary", "Get-Help Get-ITUserSummary -Examples"] },
  ],
  hints: ["Copy the shape of Get-ITAccountHealth: [CmdletBinding()] then param( [Parameter(Mandatory, ValueFromPipeline)] [string]$Identity ).", "Put the work in process { } so every piped user is handled.", "Export-ModuleMember -Function ... lists what the module exposes: add Get-ITUserSummary to it."],
  solution: [
    "function Get-ITUserSummary {",
    "    <#",
    "    .SYNOPSIS",
    "        One-line summary of a user for a ticket.",
    "    .EXAMPLE",
    "        Get-ADUser dokafor | Get-ITUserSummary",
    "    #>",
    "    [CmdletBinding()]",
    "    param(",
    "        [Parameter(Mandatory, ValueFromPipeline, ValueFromPipelineByPropertyName)]",
    "        [Alias('SamAccountName')]",
    "        [string]$Identity",
    "    )",
    "    process {",
    "        $u = Get-ADUser -Identity $Identity -Properties Department, LockedOut, MemberOf",
    "        [pscustomobject]@{ Name = $u.Name; Department = $u.Department; Enabled = $u.Enabled; LockedOut = $u.LockedOut; Groups = @($u.MemberOf).Count }",
    "    }",
    "}",
    "Export-ModuleMember -Function Get-ITAccountHealth, ..., Get-ITUserSummary",
  ],
  criteria: [
    {
      id: "defined",
      label: "ITToolkit.psm1 defines Get-ITUserSummary",
      check({ files }) {
        const f = findFile(files, "ITToolkit.psm1");
        if (!f) return fail("C:\\Lab\\ITToolkit.psm1 is missing (restore it from Automation > IT toolkit).");
        return outcome(Boolean(functionBody(f.content, FN)), "function Get-ITUserSummary is in the module.", "The module has no function Get-ITUserSummary.");
      },
    },
    {
      id: "advanced",
      label: "It's an advanced function ([CmdletBinding()])",
      check({ files }) {
        const body = functionBody(findFile(files, "ITToolkit.psm1")?.content ?? "", FN);
        return outcome(Boolean(body && /\[CmdletBinding\(\s*[^)]*\)\]/i.test(body)), "[CmdletBinding()] is present.", "No [CmdletBinding()] attribute in the function.");
      },
    },
    {
      id: "pipeline",
      label: "A mandatory Identity parameter takes pipeline input, handled in a process block",
      check({ files }) {
        const body = functionBody(findFile(files, "ITToolkit.psm1")?.content ?? "", FN) ?? "";
        const attr = /\[Parameter\(([^\]]*)\)\][\s\S]{0,200}?\$Identity\b/i.exec(body)?.[1] ?? "";
        const mandatory = /Mandatory/i.test(attr);
        const pipe = /ValueFromPipeline/i.test(attr);
        const proc = /\bprocess\s*\{/i.test(body);
        return outcome(mandatory && pipe && proc, "Identity is Mandatory, accepts pipeline input, and the work is in process { }.", [!mandatory ? "Identity isn't Mandatory" : "", !pipe ? "Identity doesn't accept pipeline input (ValueFromPipeline)" : "", !proc ? "there's no process block" : ""].filter(Boolean).join("; ") + ".");
      },
    },
    {
      id: "help",
      label: "It has comment-based help with .SYNOPSIS and .EXAMPLE",
      check({ files }) {
        const source = findFile(files, "ITToolkit.psm1")?.content ?? "";
        const body = functionBody(source, FN) ?? "";
        const start = source.search(new RegExp(`function\\s+${FN}\\b`, "i"));
        const before = start > 0 ? source.slice(Math.max(0, start - 600), start) : "";
        const text = body + before.slice(before.lastIndexOf("<#"));
        return outcome(/\.SYNOPSIS/i.test(text) && /\.EXAMPLE/i.test(text), "Help has .SYNOPSIS and .EXAMPLE.", "Add a <# .SYNOPSIS ... .EXAMPLE ... #> block to the function.");
      },
    },
    {
      id: "exported",
      label: "The module exports it",
      check({ files }) {
        const source = findFile(files, "ITToolkit.psm1")?.content ?? "";
        const statements = source.match(/Export-ModuleMember[\s\S]*?(?:\n\s*\n|$)/gi) ?? [];
        const ok = statements.some((s) => new RegExp(`\\b${FN}\\b|\\*`, "i").test(s));
        return outcome(ok, "Get-ITUserSummary is in Export-ModuleMember.", statements.length ? "Export-ModuleMember doesn't list Get-ITUserSummary." : "The module has no Export-ModuleMember line.");
      },
    },
    {
      id: "object",
      label: "It outputs objects ([pscustomobject]) rather than text",
      optional: true,
      check({ files }) {
        const body = functionBody(findFile(files, "ITToolkit.psm1")?.content ?? "", FN) ?? "";
        return outcome(/\[pscustomobject\]/i.test(body) && !/Write-Host/i.test(body), "Returns [pscustomobject] output.", /Write-Host/i.test(body) ? "Write-Host output can't be piped or exported: return an object instead." : "No [pscustomobject] output found.");
      },
    },
  ],
};

// ------------------------------------------------- Active Directory / hybrid
const NEW_SAM = "mokonkwo";
const newStarter: ExerciseDef = {
  id: "ad-new-starter",
  track: "identity",
  title: "Create a new starter's account correctly",
  level: "Foundation",
  minutes: 20,
  persona: "support",
  summary: "Create a user in the right OU with the attributes, manager and role group the business asked for, then sync it.",
  objectives: ["Create a user with New-ADUser (or the Directory page) in the correct OU", "Set organisational attributes and the manager", "Grant access through the role group, not one-off permissions", "Understand what Entra Connect synchronises"],
  prerequisites: ["The Directory page or Get-ADUser basics"],
  brief:
    "HR: Maya Okonkwo starts Monday as an Accounts Payable Analyst in Finance, reporting to the Accounts Payable Lead. Username mokonkwo. She needs what the rest of Finance has, and must set her own password when she first signs in.",
  initialState: ["No account called mokonkwo exists.", "Finance staff are in OU=Finance,OU=Staff and get their access through the Finance-Staff role group."],
  requiredOutcome: ["mokonkwo exists in OU=Finance,OU=Staff, enabled, with Department Finance, Title Accounts Payable Analyst and the right manager.", "She is a member of Finance-Staff.", "She must change her password at first sign-in."],
  concepts: [
    { title: "OUs decide policy and sync", body: "The OU controls which Group Policy applies, who can administer the account, and whether Entra Connect synchronises it. A user created in the default Users container gets none of that." },
    { title: "Role groups (AGDLP)", body: "Accounts go into a Global role group (Finance-Staff); role groups are nested into Domain Local resource groups that hold permissions. New starters get access by joining one group." },
    { title: "Must change password", body: "ChangePasswordAtLogon (pwdLastSet = 0) forces a new password at first sign-in, so the temporary one only exists until then." },
  ],
  steps: [
    { title: "Find her manager", body: "Look up the Accounts Payable Lead.", commands: ["Get-ADUser -Filter \"Title -eq 'Accounts Payable Lead'\" -Properties Title | Select-Object Name, SamAccountName"] },
    { title: "Create the account", body: "Create the user in the Finance OU with the attributes HR gave you. Read-LabSecret makes a temporary password you never see.", commands: ["$mgr = Get-ADUser -Filter \"Title -eq 'Accounts Payable Lead'\"", "New-ADUser -Name 'Maya Okonkwo' -GivenName Maya -Surname Okonkwo -SamAccountName mokonkwo -UserPrincipalName mokonkwo@northstar.test -Path 'OU=Finance,OU=Staff,OU=Northstar Labs,DC=northstar,DC=test' -Department Finance -Title 'Accounts Payable Analyst' -Manager $mgr -AccountPassword (Read-LabSecret) -ChangePasswordAtLogon $true -Enabled $true"], gui: "Directory > New user", completes: ["exists", "attributes", "password"] },
    { title: "Add the role group", body: "Give her Finance access the standard way.", commands: ["Add-ADGroupMember -Identity Finance-Staff -Members mokonkwo"], completes: ["group"] },
    {
      title: "Sync to Entra ID",
      body: "Entra Connect runs a delta sync every 30 minutes. The service desk can't start one on NS-SYNC01, so wait for the schedule: Lab Control > Advance clock (30 minutes), then check her cloud account. (An Infrastructure administrator could run the command below.)",
      commands: ["Invoke-Command -ComputerName NS-SYNC01 { Start-ADSyncSyncCycle -PolicyType Delta }"],
      gui: "Lab Control > Advance clock 30 minutes",
      completes: ["synced"],
    },
  ],
  hints: ["Get-ADUser -Filter \"Title -eq 'Accounts Payable Lead'\" finds her manager.", "New-ADUser -Path takes the OU's distinguished name: OU=Finance,OU=Staff,OU=Northstar Labs,DC=northstar,DC=test.", "-ChangePasswordAtLogon $true, -Enabled $true, and Add-ADGroupMember Finance-Staff."],
  solution: ["$mgr = Get-ADUser -Filter \"Title -eq 'Accounts Payable Lead'\"", "New-ADUser -Name 'Maya Okonkwo' -GivenName Maya -Surname Okonkwo -SamAccountName mokonkwo -UserPrincipalName mokonkwo@northstar.test -Path 'OU=Finance,OU=Staff,OU=Northstar Labs,DC=northstar,DC=test' -Department Finance -Title 'Accounts Payable Analyst' -Manager $mgr -AccountPassword (Read-LabSecret) -ChangePasswordAtLogon $true -Enabled $true", "Add-ADGroupMember Finance-Staff -Members mokonkwo", "Wait for the next scheduled delta sync (or ask Infrastructure to run Start-ADSyncSyncCycle -PolicyType Delta on NS-SYNC01)."],
  setup(draft, _nowMs, ctx) {
    deleteIfPresent(draft, NEW_SAM);
    const lead = Object.values(draft.users).find((u) => u.kind === "user" && u.title === "Accounts Payable Lead" && u.enabled) ?? peopleIn(draft, "Finance", (u) => /lead|manager|controller|head/i.test(u.title ?? ""))[0];
    if (!lead) throw new Error("There's no Finance lead to be the manager. Reset the lab.");
    ctx.manager = lead.id;
  },
  criteria: [
    {
      id: "exists",
      label: "mokonkwo exists in OU=Finance,OU=Staff and is enabled",
      check({ world, actions }) {
        const u = userBySam(world, NEW_SAM);
        if (!u) return fail("There's no account mokonkwo.");
        const created = did(actions, "New-ADUser").some((a) => a.targetId === u.id || /mokonkwo|CN=Maya Okonkwo,/i.test(a.target));
        if (!created) return fail("mokonkwo wasn't created during this exercise.");
        return outcome(u.parentId === "ou-staff-finance" && u.enabled, "Enabled, in OU=Finance,OU=Staff.", `${u.parentId !== "ou-staff-finance" ? "It's not in OU=Finance,OU=Staff" : "The account is disabled"}.`);
      },
    },
    {
      id: "attributes",
      label: "Department, title and manager match HR's request",
      check({ world, context }) {
        const u = userBySam(world, NEW_SAM);
        if (!u) return fail("There's no account mokonkwo.");
        const wrong = [u.department !== "Finance" ? `Department is ${u.department ?? "empty"}` : "", u.title !== "Accounts Payable Analyst" ? `Title is ${u.title ?? "empty"}` : "", u.managerId !== context.manager ? `Manager is ${u.managerId ? (world.users[u.managerId]?.cn ?? "someone else") : "empty"}, expected ${world.users[context.manager]?.cn ?? "the AP Lead"}` : ""].filter(Boolean);
        return outcome(!wrong.length, "Department Finance, Title Accounts Payable Analyst, manager set.", `${wrong.join("; ")}.`);
      },
    },
    {
      id: "group",
      label: "She's a member of the Finance-Staff role group",
      check({ world }) {
        const u = userBySam(world, NEW_SAM);
        const g = groupBySam(world, "Finance-Staff");
        return outcome(Boolean(u && g?.memberIds.includes(u.id)), "Member of Finance-Staff.", u ? "Not a member of Finance-Staff." : "There's no account mokonkwo.");
      },
    },
    {
      id: "password",
      label: "She must change her password at first sign-in",
      check({ world, nowMs }) {
        const u = userBySam(world, NEW_SAM);
        return outcome(Boolean(u && accountState(world, u, nowMs).mustChangePassword), "ChangePasswordAtLogon is set.", u ? "She can keep the temporary password: set ChangePasswordAtLogon." : "There's no account mokonkwo.");
      },
    },
    {
      id: "access",
      label: "She can open the Finance share through her group membership",
      optional: true,
      check({ world, nowMs }) {
        const u = userBySam(world, NEW_SAM);
        if (!u) return fail("There's no account mokonkwo.");
        const e = evaluateShareAccess(world, u.id, "share-finance", nowMs);
        // Permissions, not sign-in: she can't authenticate until she sets her own password, which is correct.
        const granted = e.shareLevel !== "None" && e.ntfsLevel !== "None";
        const later = e.authenticated ? "" : " She'll get it after she sets her password at first sign-in.";
        return outcome(granted, `Share ${e.shareLevel}, NTFS ${e.ntfsLevel} on ${e.unc} through her groups.${later}`, `Her groups grant nothing on ${e.unc} yet.`);
      },
    },
    {
      id: "synced",
      label: "Her Microsoft 365 account exists (synchronised by Entra Connect)",
      optional: true,
      check({ world }) {
        const u = userBySam(world, NEW_SAM);
        const c = u ? cloudUserBySource(world.entra, u.id) : undefined;
        return outcome(Boolean(c), `Synchronised as ${c?.userPrincipalName}.`, "No cloud account yet: the next delta sync (every 30 minutes) creates it.");
      },
    },
  ],
};

const leastPrivilegeShare: ExerciseDef = {
  id: "ad-least-privilege-share",
  track: "identity",
  title: "Grant read-only access the least-privilege way",
  level: "Intermediate",
  minutes: 20,
  persona: "support",
  summary: "Give one person read access to a share through the right resource group, and prove they can't write.",
  objectives: ["Trace share and NTFS permissions to the groups that grant them", "Choose the read-only resource group over a broader one", "Verify effective access rather than assuming it"],
  prerequisites: ["Create a new starter's account correctly"],
  brief:
    "Operations are helping Finance with month-end stock reconciliation. One Operations analyst needs to read files on \\\\NS-FS01\\Finance for the next two weeks, but must not be able to change anything there. The details are on the exercise card.",
  initialState: ["The analyst has no access to the Finance share.", "Finance-Share-RO and Finance-Share-RW are the share's resource groups."],
  requiredOutcome: ["The analyst's effective access to \\\\NS-FS01\\Finance is Read.", "Access comes from group membership (Finance-Share-RO), not a direct permission entry.", "No write access."],
  concepts: [
    { title: "Effective access", body: "SMB access is the most restrictive of the share permission and the NTFS permission. Both are granted to groups, so a user's access is the sum of their groups' permissions, nesting included." },
    { title: "Why not add the user to the ACL?", body: "Permissions granted to a named user are invisible when you read group memberships, survive role changes, and are forgotten. Groups make access reviewable." },
    { title: "Time-bound access", body: "AD can't expire a membership by itself (without PAM). Record the end date in the ticket and remove the membership when the work is over." },
  ],
  steps: [
    { title: "See who has access", body: "Read the share's permissions and the groups behind them.", commands: ["Get-SmbShareAccess -Name Finance -CimSession NS-FS01", "(Get-Acl \\\\NS-FS01\\Finance).Access | Select-Object IdentityReference, FileSystemRights"] },
    { title: "Check the analyst now", body: "Confirm they have no access before you change anything.", commands: ["Test-LabShareAccess -Identity {{sam}} -Path \\\\NS-FS01\\Finance"] },
    { title: "Add the read-only group", body: "Grant read access with the RO resource group.", commands: ["Add-ADGroupMember -Identity Finance-Share-RO -Members {{sam}}"], completes: ["read", "via-group"] },
    { title: "Verify", body: "Test again: Read, not Modify.", commands: ["Test-LabShareAccess -Identity {{sam}} -Path \\\\NS-FS01\\Finance"], completes: ["verified"] },
  ],
  hints: ["Get-Acl on the share path shows which groups hold Read and which hold Modify.", "Finance-Share-RO grants read; Finance-Staff and Finance-Share-RW would grant more than asked.", "Test-LabShareAccess shows the effective level and which group grants it."],
  solution: ["Add-ADGroupMember Finance-Share-RO -Members {{sam}}", "Test-LabShareAccess -Identity {{sam}} -Path \\\\NS-FS01\\Finance  # EffectiveAccess: Read", "Note the end date in the ticket and remove the membership after month-end."],
  setup(draft, nowMs, ctx) {
    const picks = peopleIn(draft, "Operations", (u) => u.enabled && !u.lockoutTime);
    const analyst = picks.find((u) => /analyst/i.test(u.title ?? "")) ?? picks[0];
    if (!analyst) throw new Error("No Operations staff to pick. Reset the lab.");
    removeFromGroups(draft, analyst.id, (sam) => !/^(Finance-|Payroll-)/i.test(sam));
    ctx.user = analyst.id;
    ctx.sam = analyst.sam;
    ctx.until = iso(nowMs + 14 * MS_PER_DAY).slice(0, 10);
  },
  details: (world, ctx) => [
    { label: "Analyst", value: `${world.users[ctx.user]?.cn ?? ctx.sam} (${ctx.sam})` },
    { label: "Access needed", value: `Read only, until ${ctx.until}` },
    { label: "Share", value: "\\\\NS-FS01\\Finance" },
  ],
  criteria: [
    {
      id: "read",
      label: "Effective access to \\\\NS-FS01\\Finance is Read",
      check({ world, context, nowMs }) {
        const u = userById(world, context.user);
        if (!u) return fail("The analyst's account no longer exists.");
        const e = evaluateShareAccess(world, u.id, "share-finance", nowMs);
        return outcome(e.level === "Read", `${u.sam}: ${e.level} (share ${e.shareLevel}, NTFS ${e.ntfsLevel}).`, e.level === "None" ? `${u.sam} still has no access.` : `${u.sam} has ${e.level}: more than read-only.`);
      },
    },
    {
      id: "via-group",
      label: "Access comes from Finance-Share-RO membership, not a direct permission",
      check({ world, context }) {
        const g = groupBySam(world, "Finance-Share-RO");
        const share = world.shares["share-finance"];
        const direct = share ? [...share.shareAcl, ...share.ntfsAcl].some((ace) => ace.principal.kind === "object" && ace.principal.id === context.user) : false;
        const member = Boolean(g?.memberIds.includes(context.user));
        return outcome(member && !direct, "Member of Finance-Share-RO; no permission entry names the user.", direct ? "A permission entry names the user directly: grant access through the group instead." : "Not a member of Finance-Share-RO.");
      },
    },
    {
      id: "not-rw",
      label: "Not in a group that grants write access",
      check({ world, context }) {
        const groups = directGroups(world, context.user).map((g) => g.sam);
        const broad = groups.filter((s) => /^(Finance-Share-RW|Finance-Staff|Finance-Payroll|Payroll-Share-RW)$/i.test(s));
        return outcome(!broad.length, `Groups: ${list(groups) || "none"}.`, `Also in ${list(broad)}, which gives more than read access.`);
      },
    },
    {
      id: "verified",
      label: "Effective access was tested after the change",
      optional: true,
      check({ actions }) {
        const change = did(actions, "Add-ADGroupMember").at(-1);
        const test = actions.find((a) => a.operation === "Test-LabShareAccess" && (!change || a.seq > change.seq));
        return outcome(Boolean(test), "Test-LabShareAccess was run after the change.", "Verify with Test-LabShareAccess (or the access map) after changing groups.");
      },
    },
  ],
};

// ------------------------------------------------------ SC-300 (inspired)
const caEnforce: ExerciseDef = {
  id: "sc300-ca-enforce",
  track: "sc300",
  title: "Enforce a report-only Conditional Access policy",
  level: "Intermediate",
  minutes: 25,
  persona: "security",
  summary: "Review CA006 (MFA for Azure management), test it with What If and switch it on without locking out break-glass accounts.",
  objectives: ["Read a Conditional Access policy's assignments and grant controls", "Use What If to predict a sign-in before enforcing", "Keep emergency-access accounts excluded"],
  prerequisites: ["The Identity page's Conditional Access tab"],
  brief:
    "CA006 \"Require MFA for Azure management\" has been in report-only mode since August. The security lead wants it enforced today. Before you switch it on, make sure it still excludes the break-glass accounts and check what it will do to an Azure administrator's sign-in.",
  initialState: ["CA006 is in report-only mode (enabledForReportingButNotEnforced).", "CA-Exclusion-BreakGlass holds the emergency-access accounts."],
  requiredOutcome: ["CA006 is enabled.", "It still applies to all users and to Microsoft Azure Management.", "CA-Exclusion-BreakGlass is still excluded."],
  concepts: [
    { title: "Report-only mode", body: "A report-only policy is evaluated at every sign-in and logged (reportOnlySuccess / reportOnlyFailure) but never enforced. It shows the impact before anyone is blocked." },
    { title: "Break-glass accounts", body: "Two cloud-only emergency accounts, excluded from every Conditional Access policy and monitored, so a broken policy or MFA outage can't lock everyone out of the tenant." },
    { title: "What If", body: "What If evaluates the policies for a user, app, location and device without a real sign-in. It's the safe way to check a change." },
  ],
  steps: [
    { title: "Read the policy", body: "Look at CA006's users, apps, exclusions and grant.", gui: "Identity > Conditional Access > CA006", commands: ["Connect-MgGraph -Scopes Policy.Read.All, Policy.ReadWrite.ConditionalAccess -NoWelcome", "Get-MgIdentityConditionalAccessPolicy | Where-Object DisplayName -like 'CA006*' | Format-List DisplayName, State"] },
    { title: "Test with What If", body: "Evaluate an Azure administrator signing in to Microsoft Azure Management.", gui: "Identity > Conditional Access > What If", commands: ["Test-LabCloudSignIn -UserPrincipalName az-admin@northstarlabs.onmicrosoft.com -Application azure"], completes: ["whatif"] },
    {
      title: "Enforce it",
      body: "Change the state from report-only to On, then run What If again.",
      gui: "Identity > Conditional Access > CA006 > State: On",
      commands: ["$p = Get-MgIdentityConditionalAccessPolicy | Where-Object DisplayName -like 'CA006*'", "Update-MgIdentityConditionalAccessPolicy -ConditionalAccessPolicyId $p.Id -State enabled", "Test-LabCloudSignIn -UserPrincipalName az-admin@northstarlabs.onmicrosoft.com -Application azure"],
      completes: ["enabled", "scope", "breakglass", "effect"],
    },
  ],
  hints: ["The exclusions are under the policy's users: CA-Exclusion-BreakGlass must stay.", "What If (Test-LabCloudSignIn, or the What If tool) shows report-only and enforced results.", "Only the state needs to change: from report-only to enabled."],
  solution: ["Identity > Conditional Access > CA006: confirm Users = All users excluding CA-Exclusion-BreakGlass, Apps = Microsoft Azure Management, Grant = require MFA.", "Run What If for an Azure administrator: CA006 shows reportOnlyInterrupted (MFA).", "Set the state to On. What If now shows MFA required."],
  setup(draft, _nowMs, ctx) {
    const bg = cloudGroupByName(draft.entra, "CA-Exclusion-BreakGlass");
    const policy = draft.entra.policies.find((p) => p.name.startsWith("CA006"));
    if (!bg || !policy) throw new Error("CA006 or the break-glass exclusion group is missing. Reset the lab.");
    draft.entra = { ...draft.entra, policies: draft.entra.policies.map((p) => (p.id === policy.id ? { ...p, state: "enabledForReportingButNotEnforced", includeUsers: "all", includeApps: ["azure"], excludeGroupIds: [...new Set([...p.excludeGroupIds, bg.id])], grant: "mfa" } : p)) };
    ctx.policy = policy.id;
    ctx.breakglass = bg.id;
  },
  criteria: [
    {
      id: "enabled",
      label: "CA006 is enabled (enforced)",
      check({ world, context }) {
        const p = world.entra.policies.find((x) => x.id === context.policy);
        return outcome(p?.state === "enabled", "State: enabled.", p ? `State: ${p.state}.` : "CA006 was deleted.");
      },
    },
    {
      id: "scope",
      label: "It still applies to all users and Microsoft Azure Management, requiring MFA",
      check({ world, context }) {
        const p = world.entra.policies.find((x) => x.id === context.policy);
        if (!p) return fail("CA006 was deleted.");
        const ok = p.includeUsers === "all" && Array.isArray(p.includeApps) && p.includeApps.includes("azure") && p.grant === "mfa";
        return outcome(ok, "All users, Microsoft Azure Management, require MFA.", "The policy's users, apps or grant were changed: only the state should change.");
      },
    },
    {
      id: "breakglass",
      label: "CA-Exclusion-BreakGlass is still excluded",
      check({ world, context }) {
        const p = world.entra.policies.find((x) => x.id === context.policy);
        return outcome(Boolean(p?.excludeGroupIds.includes(context.breakglass)), "Break-glass accounts are excluded.", "The break-glass exclusion was removed: an MFA outage could now lock everyone out.");
      },
    },
    {
      id: "effect",
      label: "An Azure administrator's sign-in to Azure management now requires MFA",
      optional: true,
      check({ world }) {
        const e = evaluateCloudSignIn(world, { upn: cloudAdminUpn("az-admin"), app: "azure", location: "london", clientApp: "browser", device: "hybrid" });
        return outcome(e.mfaRequired, "What If: MFA required by policy.", `What If: ${e.reason}`);
      },
    },
    {
      id: "whatif",
      label: "What If was used before the policy was switched on",
      optional: true,
      check({ actions }) {
        const change = did(actions, "Update-MgIdentityConditionalAccessPolicy")[0];
        const test = actions.find((a) => /^(Invoke-LabCaWhatIf|Test-LabCloudSignIn)$/.test(a.operation) && (!change || a.seq < change.seq));
        return outcome(Boolean(test), "A What If evaluation ran before the change.", "No What If before enforcing: test policy changes first.");
      },
    },
  ],
};

const APP_NAME = "Northstar HR Integration";
const secretRotation: ExerciseDef = {
  id: "sc300-secret-rotation",
  track: "sc300",
  title: "Rotate an application's client secret",
  level: "Foundation",
  minutes: 15,
  persona: "global",
  summary: "Add a new client secret before the old one expires, with a sensible lifetime, then retire the old one.",
  objectives: ["Find app registrations with expiring credentials", "Create a client secret with an appropriate lifetime", "Retire the old secret once the new one is in use"],
  prerequisites: ["The Identity page's App registrations section"],
  brief:
    "The HR integration's client secret expires on 2 December. When it expires the nightly HR feed fails with AADSTS7000222. Create a replacement secret now (the HR system's admin will paste it in tonight) and plan the old one's removal.",
  initialState: ["Northstar HR Integration has one client secret, expiring in a few days."],
  requiredOutcome: ["The app has a new client secret valid for at least 6 months, created during the exercise."],
  concepts: [
    { title: "Secrets expire on purpose", body: "A client secret is a password for an application. Short lifetimes limit the damage if one leaks; rotation is routine work, best tracked with an expiry report." },
    { title: "Overlap, then remove", body: "Create the new secret first, update the application, confirm it works, then remove the old secret. Removing first causes an outage." },
    { title: "Better than secrets", body: "Certificates or managed identities (for Azure-hosted apps) avoid storing secrets at all." },
  ],
  steps: [
    { title: "Find expiring secrets", body: "List app registrations and their secret expiry dates.", gui: "Identity > App registrations", commands: ["Connect-MgGraph -Scopes Application.ReadWrite.All -NoWelcome", "Get-MgApplication | Select-Object DisplayName, @{n='Expires';e={$_.PasswordCredentials.EndDateTime}}"] },
    {
      title: "Add a secret",
      body: "Create a 12-month secret. Copy the value: it's shown once.",
      gui: "Identity > App registrations > Northstar HR Integration > New client secret",
      commands: ["$app = Get-MgApplication -Filter \"displayName eq 'Northstar HR Integration'\"", "$new = Add-MgApplicationPassword -ApplicationId $app.Id -PasswordCredential @{ DisplayName = 'HR feed 2027'; EndDateTime = (Get-Date).AddMonths(12) }", "$new.SecretText"],
      completes: ["new-secret", "lifetime"],
    },
    {
      title: "Retire the old secret",
      body: "After the HR admin confirms the feed works with the new secret, delete the expiring one.",
      commands: ["$app = Get-MgApplication -ApplicationId $app.Id", "$old = $app.PasswordCredentials | Where-Object DisplayName -eq 'HR feed connector'", "Remove-MgApplicationPassword -ApplicationId $app.Id -KeyId $old.KeyId"],
      completes: ["old-removed"],
    },
  ],
  hints: ["The App registrations list shows each secret's expiry.", "New client secret: 12 months is a common choice; 24 months is the maximum the portal suggests.", "Remove the old secret only after the new one is in use."],
  solution: ["Identity > App registrations > Northstar HR Integration > New client secret (12 months). Give the value to the HR system's admin.", "Once the nightly feed has run with the new secret, delete the expiring secret."],
  setup(draft, nowMs, ctx) {
    const app = draft.entra.appRegistrations.find((a) => a.name === APP_NAME);
    if (!app) throw new Error(`${APP_NAME} no longer exists. Reset the lab.`);
    const secret = { id: `${app.id.slice(0, 8)}-0000-4000-8000-${String(nowMs).slice(-12)}`, displayName: "HR feed connector", expires: iso(nowMs + 12 * MS_PER_DAY) };
    draft.entra = { ...draft.entra, appRegistrations: draft.entra.appRegistrations.map((a) => (a.id === app.id ? { ...a, secrets: [secret] } : a)) };
    ctx.app = app.id;
    ctx.old = secret.id;
  },
  criteria: [
    {
      id: "new-secret",
      label: "A new client secret, valid for at least 6 months, was added",
      check({ world, context, nowMs }) {
        const app = world.entra.appRegistrations.find((a) => a.id === context.app);
        if (!app) return fail(`${APP_NAME} was deleted.`);
        const fresh = app.secrets.filter((s) => s.id !== context.old && Date.parse(s.expires) >= nowMs + 175 * MS_PER_DAY);
        return outcome(fresh.length > 0, `New secret expires ${fresh[0]?.expires.slice(0, 10)}.`, "No new secret with at least 6 months' validity.");
      },
    },
    {
      id: "lifetime",
      label: "The new secret's lifetime is 12 months or less",
      optional: true,
      check({ world, context, nowMs }) {
        const app = world.entra.appRegistrations.find((a) => a.id === context.app);
        const fresh = (app?.secrets ?? []).filter((s) => s.id !== context.old);
        const longest = Math.max(0, ...fresh.map((s) => Date.parse(s.expires)));
        return outcome(fresh.length > 0 && longest <= nowMs + 370 * MS_PER_DAY, "12 months or less.", fresh.length ? "Longer than 12 months: shorter lifetimes limit the damage of a leak." : "No new secret yet.");
      },
    },
    {
      id: "old-removed",
      label: "The expiring secret was removed after the new one existed",
      optional: true,
      check({ world, context, actions }) {
        const app = world.entra.appRegistrations.find((a) => a.id === context.app);
        const added = did(actions, "Add-MgApplicationPassword")[0];
        const removed = did(actions, "Remove-MgApplicationPassword")[0];
        const gone = Boolean(app && !app.secrets.some((s) => s.id === context.old));
        return outcome(gone && Boolean(added && removed && removed.seq > added.seq), "Old secret removed after the new one was added.", gone ? "The old secret was removed before a new one existed: that's an outage." : "The expiring secret is still there (fine until the new one is in use).");
      },
    },
  ],
};

// A hybrid-identity view of licences, used by the troubleshooting wrapper too.
export function hasActiveE3(world: World, userId: string): boolean {
  const c = cloudUserBySource(world.entra, userId);
  return Boolean(c && licencesOf(world.entra, c.id).some((l) => l.sku.skuPartNumber === "SPE_E3" && l.active));
}

export const IDENTITY_EXERCISES: ExerciseDef[] = [unlockPipeline, disabledReport, toolkitFunction, newStarter, leastPrivilegeShare, caEnforce, secretRotation];
