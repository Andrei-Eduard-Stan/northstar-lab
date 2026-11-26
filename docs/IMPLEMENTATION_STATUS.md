# Implementation status

Status as of Phase 6 (advanced engineering), November 2026. **Implemented** means it works end to end and is covered by tests or the end-to-end run; **partial** means it works with stated gaps; **planned** means not built.

## Phase 1: Playable Enterprise Core

| Area | Status | Notes |
| --- | --- | --- |
| Persistent enterprise dataset | Implemented | Seeded, deterministic world saved in browser storage; survives reloads; another tab's changes are picked up before the next write; unreadable data is never overwritten |
| Simulated Active Directory backend | Implemented | Users, groups (global, domain local, universal; security and distribution), computers, OUs, nesting rules, primary groups, protected admin objects, password and lockout policy, account expiry |
| Directory UI | Implemented | OU tree, search, type/status filters, sortable paginated table, row and context menus, resizable details panel with access map, groups, sign-in checks, properties and per-object activity |
| User and group management (UI) | Implemented | New/edit user, reset password (with unlock and *must change*), enable/disable, unlock, add/remove membership, move, delete (confirmed), new group, add members; each shows the equivalent PowerShell |
| PowerShell execution | Implemented (subset) | Northstar's interpreter, not Microsoft PowerShell. See *Language* below |
| AD cmdlets | Implemented | 27 simulated cmdlets including `Get/New/Set/Remove-ADUser`, `Enable/Disable/Unlock-ADAccount`, `Set-ADAccountPassword`, `Get/New/Remove-ADGroup`, `Add/Remove-ADGroupMember`, `Get-ADGroupMember -Recursive`, `Get-ADPrincipalGroupMembership`, `Search-ADAccount`, `Move-ADObject`, `Get-ADComputer`, `Get-ADOrganizationalUnit`, `Get-ADDomain`; a `-Filter` subset, `-Properties`, `-WhatIf`/`-Confirm`. `-LDAPFilter` is not supported yet |
| File share model | Implemented | 8 shares with share and NTFS ACLs, `Get-SmbShare`, `Get-SmbShareAccess`, `Get-Acl`, `Test-LabShareAccess` |
| Script editor and terminal | Implemented | `C:\Lab` virtual folder with starter scripts and a module; highlighted editor, save, run file or selection, rename/delete; docked console on every page; history, tab completion, multi-line input |
| Object and permission validation | Implemented | Seven personas with delegated rights by OU; denials explain the missing right and where it is delegated |
| Troubleshooting scenarios | Implemented | INC-001 (Finance share access after a team move), INC-002 (HR app can't reach its database: a hardening change disabled a scoped firewall rule) and INC-003 (printing fails: a stale static DNS record after the print server moved). Verification reads live state and the audit trail; review feedback; restartable |
| Audit logging | Implemented | Every attempted operation from the UI, console, service desk and Lab Control, with outcome and attribute changes; filterable in Lab Control and via `Get-LabAuditLog` |
| Reset and snapshots | Implemented | Reset to seed baseline; named snapshots (save, restore, delete); lab clock; fault injection (lockout, expired password, disable, silent role-group removal) |
| Automated tests | Implemented | 247 unit/integration tests and a 34-step browser end-to-end run; see TESTING.md |
| Light and dark themes | Implemented | Light, dark or follow the system |

## Phase 2: Windows infrastructure

| Area | Status | Notes |
| --- | --- | --- |
| Addressing and subnets | Implemented | Six subnets across London, Manchester and Edinburgh; every computer has a fixed address (servers) or a deterministic client address; about one laptop in five is off the network |
| Services | Implemented | Role-based service sets (domain controllers, file, print, application, SQL, clients) with status, startup type, dependencies and log-on accounts; start, stop (with -Force for dependents), restart, startup type; a disabled or locked service account makes a start fail with event 7000 |
| Windows Defender Firewall | Implemented | Per-host inbound rules (built-in and custom), enable/disable, Allow/Block, remote address scoping, new and deleted rules, firewall on/off; Block beats Allow; default inbound block |
| DNS | Implemented | AD-integrated zone northstar.test on both DCs: server A records, DC SRV records, aliases; client computers register their own records; static records shadow dynamic ones; add, edit and delete A and CNAME records; CNAME chasing; resolution needs a DC running DNS and reachable on UDP 53 |
| Connectivity | Implemented | Name resolution, ping and TCP tests from any computer's point of view, evaluated through DNS, power state, host firewall and listening services |
| Domain controller dependencies | Implemented | DC locator via SRV records; AD cmdlets need AD Web Services (TCP 9389); directory changes need LDAP (NTDS); sign-in needs a reachable KDC (otherwise 0xC000005E); file share access needs a network path to the server |
| Remoting | Implemented | Invoke-Command with a fresh remote session ($using:, -ArgumentList, PSComputerName), WinRM reachability and 'Connect remotely' rights; -CimSession on firewall cmdlets |
| Event logs | Implemented | System, Application, Security (on the PDC emulator, from directory changes), firewall and DNS audit logs written by the engine; Get-WinEvent with -FilterHashtable; capped at 400 events |
| Device diagnostics | Implemented | Network, DNS registration, automatic services, service accounts, firewall reachability of role ports and application dependencies; Healthy / Degraded / Failed / Offline |
| Infrastructure page | Implemented | Network map with live connection checks, computer list, details with Diagnostics, Services, Firewall, Events and Network tabs (including a connection test from that computer), and a DNS zone editor |
| Lab Control faults | Implemented | Crash a service, disable a firewall rule as Group Policy, break a DNS record, take a computer off or back on the network |
| Upgrade of saved labs | Implemented | Labs and snapshots saved before Phase 2 are upgraded in place (addresses, zone, events, INC-002 and INC-003 added) and re-saved; nothing is reset |
| Storage exhaustion, time sync, Group Policy, DHCP | Planned | Not modelled yet |

## Phase 3: Hybrid identity and Azure

| Area | Status | Notes |
| --- | --- | --- |
| Entra ID tenant | Implemented | `northstarlabs.onmicrosoft.com` with `northstar.test` verified; about 240 synced users and 28 groups, cloud-only admin accounts for each persona, a break-glass account and a guest |
| Entra Connect Sync | Implemented | NS-SYNC01 (ADSync service) and its AD DS connector account; OU filtering (Contractors excluded); 30-minute scheduler on lab time; delta and full cycles; soft-delete and 30-day restore; deletion threshold (50); duplicate-UPN placeholder names and duplicate proxy-address quarantine as sync errors; pending-changes preview; run history; failures from a stopped service, a disabled connector account or no reachable DC |
| Users and lifecycle | Implemented | Synced users are mastered in AD (cloud edits refused with the real Graph error); cloud-only users can be created, blocked, deleted and restored; password reset (cloud-only), session revocation, MFA method removal, usage location |
| Licensing | Implemented | Microsoft 365 E3 and Entra ID P2 (10); group-based licensing through the synced Licence-M365-E3 group; direct assignment needs a usage location; inherited licences can't be removed directly; seat exhaustion shows as an assignment error (CountViolation). INC-012 leaves every E3 seat taken, so new starters (INC-004 too) need leavers' seats reclaimed |
| Directory roles | Implemented | Global, Privileged Role, User, Helpdesk, Authentication, License, Groups, Security, Conditional Access, Application, Hybrid Identity Administrator, Global Reader, Reports Reader; each persona's cloud account holds a realistic set |
| Conditional Access | Implemented | Six policies (MFA for admins, block legacy auth, MFA off-site, block outside the UK with travel and break-glass exclusions, managed device for Northstar HR, report-only MFA for Azure management), named locations, What If, simulated sign-ins with AADSTS codes; clearly labelled as simulated |
| Sign-in logs | Implemented | Latest 300 sign-ins with status, error code, location, client app and per-policy results; readable by roles that can read reports |
| Enterprise apps and app registrations | Implemented | Assignment-required apps (AADSTS50105), assignments; app registrations with client secrets that expire (one already expired, one expiring) |
| Azure subscription | Implemented | Five resource groups; a VNet with two subnets and NSGs, two VMs, a public IP, NICs, two storage accounts, a Log Analytics workspace and Network Watcher |
| Azure RBAC | Implemented | Owner, Contributor, Reader, User Access Administrator, Virtual Machine, Network and Storage Account Contributor; group and user assignments at subscription, resource group and resource scope; reads and writes filtered by RBAC with Azure's AuthorizationFailed error |
| Locks and policy | Implemented | CanNotDelete and ReadOnly locks (a portal rule delete is blocked, a PUT isn't); Deny policies (UK regions only, CostCentre tag on resource groups) and Audit policies with a compliance view |
| Azure networking | Implemented | NSG rule evaluation by priority with default rules and service tags, IP flow verify, effective rules, connectivity tests from the internet, the offices or another VM; on-premises Test-NetConnection to the public IP goes through the office egress |
| Activity log | Implemented | Every Azure request (including refusals, lock and policy blocks) with caller, operation and status |
| Console cmdlets | Implemented | Microsoft Graph (Connect-MgGraph with delegated scopes, users, groups, members, licences, roles, Conditional Access, sign-in logs, deleted items, sessions, auth methods, apps), ADSync (only on NS-SYNC01), Az (accounts, resource groups, resources, VMs, NSG object pattern, VNets, public IPs, NICs, effective rules, IP flow verify, storage and its firewall, RBAC, locks, policy, activity log), plus Test-LabCloudSignIn and Test-LabAzureConnection |
| Identity and Azure pages | Implemented | Identity: users, groups, licences, Conditional Access with What If, sign-in logs, Entra Connect, apps. Azure: resources (VM power, NSG rules, storage firewall, tags), network reachability and tests, access control, policy and locks, activity log |
| Scenarios | Implemented | INC-004 (new starter outside the sync scope and licence group), INC-005 (over-broad NSG deny rule behind a delete lock), INC-006 (executive blocked abroad by Conditional Access) |
| Upgrade of saved labs | Implemented | Labs and snapshots saved by Phase 1 or Phase 2 gain the sync server, licensing group, tenant, subscription and INC-004 to INC-006, keeping their directory changes |
| PIM activation, password writeback, named-location editing | Planned | Not modelled yet. VM and network creation and Bicep arrived in Phase 6 |

## Phase 4: Endpoint administration

| Area | Status | Notes |
| --- | --- | --- |
| Managed devices | Implemented | Every enabled, assigned workstation and laptop (about 240, including NS-ADM01) is enrolled; hardware, serial, OS build (from the AD computer's version), primary user, Intune device ID; leavers' devices are offline with stale check-ins |
| Check-ins | Implemented | Each online device checks in every 8 hours of lab time (staggered), or on Sync or Restart; offline devices queue remote actions and run them when they reconnect; Lab Control's clock moves everything on |
| Configuration profiles | Implemented | Security baseline, HR Client (custom OMA-URI), Edge (plus a conflicting IT pilot), printers for all staff and for Finance; registry, service start-type and printer settings; assignments with include and exclude; per-device state (succeeded, pending, conflict, removal pending); version history with notes; values re-applied at every check-in; removed settings stay on the device (tattooing) |
| Compliance | Implemented | BitLocker, Defender real-time protection, firewall, security intelligence age, minimum OS version, grace period; evaluated only at check-in and stored; Intune state versus the device's state now |
| Conditional Access with compliance | Implemented | CA007 requires a compliant device for Finance (Exchange, Teams, SharePoint); sign-ins fail with AADSTS53000 and name the failing setting |
| Apps | Implemented | Win32, Microsoft 365 Apps and Store apps; required, available and excluded assignments; dependencies with or without automatic install; disk-space failures (0x80070070); 24-hour retry, sooner on sync or when the app changes; apps stay installed when an assignment is removed |
| Scripts and remediations | Implemented | Platform scripts and remediations (detection, fix, detection again) run as SYSTEM through the console's interpreter: they can change only their own device, can't open remote sessions, sign in to the cloud or change AD; scheduled (once, daily, hourly) or on demand; results per device with output |
| Windows Update | Partial | Ring with deferral and deadline, the month's cumulative update, staged installs that finish at restart, 23H2 end of servicing. Feature updates (upgrading a release) are not modelled |
| Device cmdlets | Implemented | HKLM registry provider (Get-ChildItem, Get-Item, Test-Path, New-Item, *-ItemProperty), BitLocker, Defender, printers, Get-CimInstance (OS, computer system, disk, BIOS, products, hotfixes), Get-HotFix, Get-Volume, Delivery Optimization, Restart-Computer, dsregcmd /status, Test-LabHrClient, Test-LabPrint |
| Intune Graph cmdlets | Implemented | Managed devices (list, filter, sync, restart, Defender scan and signatures), compliance policies and per-device states, device configurations, device health scripts and run states, on-demand remediation, mobile apps; scopes checked per cmdlet |
| Intune RBAC | Implemented | Help Desk Operator (support), Policy and Profile Manager plus Application Manager (sysadmin), Endpoint Security Manager (security), Read Only Operator (azure), Intune Administrator directory role (infra), Global Administrator; employee has none. Refusals are audited and change nothing |
| Endpoints page | Implemented | Device list with filters and a device inspector (overview, compliance, configuration, apps, scripts, services, registry, printers, events, user checks), compliance policy editor, profile editor with history and assignments, apps with assignments and failures, scripts with an editor, assignments and results, Windows updates |
| Lab Control faults | Implemented | Suspend BitLocker, turn off real-time protection, fill the disk, change a registry value locally |
| Scenarios | Implemented | INC-007 (profile version brought back an old server URL), INC-008 (BitLocker suspended, CA blocks Finance), INC-009 (baseline disabled the Print Spooler; tattooing), INC-010 (app install fails for lack of disk space) |
| Upgrade of saved labs | Implemented | Labs saved by Phases 1 to 3 gain the endpoint layer, CA007, the Intune roles and INC-007 to INC-010 |
| Autopilot, co-management, macOS, iOS and Android, Win32 app packaging, feature updates | Planned | Not modelled |

## Phase 5: Automation workbench

| Area | Status | Notes |
| --- | --- | --- |
| IT Support PowerShell Toolkit | Implemented | `C:\Lab\ITToolkit.psm1`: `Get-ITDeviceHealth`, `Get-ITAppLogs`, `Test-ITNetwork`, `Set-ITRegistry` (approved paths, `-WhatIf`, read-back verification), `Test-ITPrinter` (`-Repair` as an approved corrective action, refuses a policy-disabled spooler), `Get-ITAccountHealth`, `Get-ITShareAccessReport`. Objects out, `C:\Lab\ITToolkit.log`, meaningful errors, persona rights apply. Editable: the Automation page lists functions from the file (comment-based help and `Export-ModuleMember`), runs examples, shows the log and can restore the shipped version |
| JML assistant | Implemented | HR events (joiner, mover, leaver; JML-5201 to JML-5203 at baseline, more from "Simulate HR event"). Each run executes audited engine operations step by step as the acting persona: create account in the department OU (or Contractors), role group, licence group, spare laptop with Intune enrolment; mover OU, attributes, old-role groups out, new role group in; leaver disable, random password, groups removed, moved to Leavers, cloud sessions revoked, device retired. `-WhatIf` preview checks rights without changing anything. End-state checks read the directory, Entra ID and Intune as they are now |
| Scheduled tasks | Implemented | Task Scheduler on NS-ADM01: `.ps1` or `.py` scripts from `C:\Lab` on daily, hourly or one-time triggers in lab time, run as the account that registered them (logon failure 0x8007052E if it's disabled or locked), history with output, exit codes and errors, missed runs caught up once. `Register-/Get-/Start-/Enable-/Disable-/Unregister-ScheduledTask` and the Automation page |
| Python | Implemented (subset) | A Python 3 subset interpreter in the browser: core language (functions with defaults/`*args`/`**kwargs`, closures, `global`/`nonlocal`, comprehensions, unpacking, slicing, f-strings with format specs, `%` and `str.format`, exceptions with CPython-style tracebacks, `with`), and `json`, `csv`, `re`, `datetime`, `math`, `os`/`os.path`, `sys`, `time`, `collections` (`Counter`, `defaultdict`), `itertools`, `functools`, `statistics`, `random`, `secrets`, `string`, `pathlib`. `python` (and `py`, `python3`) in the console: stdout lines are pipeline output, tracebacks are error records, `$LASTEXITCODE` is set. Runs from the editor (F8, with Python highlighting) and from scheduled tasks. Three starter scripts |
| Microsoft Graph REST simulation | Implemented | `/v1.0` (and `beta`) `me`, `users` (list, get, create, patch, delete, memberOf, revokeSignInSessions, assignLicense), `groups` (members, `$ref` add/remove), `subscribedSkus`, `organization`, `auditLogs/signIns`, `deviceManagement/managedDevices` (sync, reboot, Defender, retire). `$filter`, `$select` (with the real default property set), `$top` (1 to 999), `$orderby`, `$search`, `$count`, paging at 100 with `@odata.nextLink`, advanced queries needing `ConsistencyLevel: eventual`, Graph-shaped errors. Delegated scopes and the caller's roles both gate access; writes are audited. Used by Python's `northstar.connect_graph()` and `Invoke-MgGraphRequest` |
| Reports | Implemented | Device compliance, app deployment, Windows update status, stale accounts, password expiry, privileged access, sign-in failures, licence usage, leaver hygiene. Headline figures, a chart, rows, CSV download or save into `C:\Lab`; persona rights apply (Intune, sign-in log and Entra admin data). `Get-LabReport` in the console and `northstar.report()` in Python |
| Upgrade of saved labs | Implemented | Labs saved by Phases 1 to 4 gain the HR events and scheduled tasks; saved `C:\Lab` folders gain the new starter scripts once (an untouched Phase 1 toolkit is upgraded; edited files are never overwritten) |
| Python classes, generators, packages (requests, pandas), Git, CI/CD pipelines | Not implemented | Clear errors explain the alternative (dicts, `northstar.connect_graph()`, csv) |

## Phase 6: Advanced engineering

| Area | Status | Notes |
| --- | --- | --- |
| Building in Azure | Implemented | Portal forms and Az cmdlets create virtual networks and subnets, NSGs and rules, public IPs (Standard only: Basic was retired), NICs, storage accounts and VMs (quick create makes the missing VNet, NSG and public IP as Azure does, with the image's admin port open to any source). Regional vCPU quota, image and size checks, OS disks, `Remove-AzResource`; RBAC, locks and policy apply as before |
| Bicep | Implemented (subset) | `New-AzResourceGroupDeployment` with `-WhatIf`, template parameters as dynamic parameters (`-<name>FromTemplate` when a name clashes, as in Az), `-TemplateParameterObject`/`-TemplateParameterFile`; `Test-AzResourceGroupDeployment`, `Get-AzResourceGroupDeploymentWhatIfResult`, `Get-AzResourceGroupDeployment`. Params with defaults and decorators, variables, resources (including child and existing), symbolic and property references, string interpolation, common functions, outputs. Incremental mode only. ARM behaviours: omitting `subnets` on a VNet removes them (and fails with InUseSubnetCannotBeDeleted when they're used), AuthorizationFailed, policy denials, BCP compile errors. The Azure page's Deployments tab runs what-if and deploy and lists deployment history |
| Terraform | Implemented (subset) | `terraform` 1.9.8 in the console (NS-ADM01) and on the Deployments tab: init (with a lock file), validate, plan (with `-var`, `-var-file`, `-target`, `-replace`, `-refresh-only`, `-destroy`, `-out`), apply (saved plans, stale-plan detection), destroy, import (CLI and import blocks), state list/show/rm/mv, output (`-raw`, `-json`), fmt, show, taint/untaint. HCL with variables, locals, `count`, `for_each`, dynamic blocks, about 90 functions, unknown and sensitive values. azurerm 4.x (needs `subscription_id`) and 3.x, random provider. Drift from the portal appears in the next plan; partly created resources are tainted. PowerShell's split of `-target=a.b` at the dot is reproduced and explained |
| Learning engine | Implemented | 22 exercises in ten tracks (PowerShell, Windows Server, identity, AZ-104-inspired, SC-300-inspired, networking, endpoint, troubleshooting, Python, infrastructure as code). Free lab, Guided (steps with commands ticked off live) and Assessment (brief only, hints cost 10 points). Each exercise has objectives, prerequisites, starting state, required outcome, concepts, hints and a model answer; starting it applies its state and switches to its persona. Judged on the lab's state, the audit log and the files in `C:\Lab` (written during the exercise), never on typed commands; slow checks (a Terraform plan) run on demand and at submission. Attempts are recorded (last 50) with the evidence and your actions. The Learn page and `Get-/Start-/Test-/Submit-/Stop-LabExercise`, `Get-LabExerciseHint`, `Get-LabExerciseAttempt`. Not official exam content |
| Scenarios | Implemented | INC-011 (payroll app's client secret expired), INC-012 (no free E3 seats: leavers kept theirs), INC-013 (duplicate UPN from a stale cloud-only test account blocks a new starter's sync) |
| App secrets in the console | Implemented | `Add-MgApplicationPassword` (secret shown once) and `Remove-MgApplicationPassword` |
| Upgrade of saved labs | Implemented | Labs saved by Phases 1 to 5 gain learning state and INC-011 to INC-013; `C:\Lab` gains `main.bicep` and `main.tf` once |
| About this simulator panel | Implemented | The ⓘ icon in the header opens a short summary: a training simulator that never connects to real systems, where the lab is saved, and the main limitations (full list in SIMULATION_LIMITATIONS.md) |
| Real PowerShell runner and real VM or tenant integration | Not implemented | Needs a backend App Builder doesn't provide. Design in VM_INTEGRATION.md |
| PIM-style role activation | Not implemented | Planned |

## Language (interpreter)

Implemented: variables and scopes, arithmetic and comparison operators (`-eq -ne -gt -lt -ge -le -like -notlike -match -notmatch -contains -notcontains -in -notin -replace -split -join -is -as -band -bor -shl -shr`, `-f`, `??`), expandable strings and sub-expressions, here-strings, arrays (ranges, slicing, negative indexes), hashtables and `[ordered]`, `[pscustomobject]`, casts, pipelines, script blocks, splatting, calculated properties, `if/elseif/else`, `switch` (`-Wildcard`, `-Regex`, `-Exact`), `foreach`, `for`, `while`, `do/while`, `do/until`, `break`/`continue`, `try/catch/finally` with typed catches, `throw`, `$Error`, `-ErrorAction`, functions and filters, advanced functions (`CmdletBinding`, `Parameter`, `Validate*`, `ShouldProcess`, begin/process/end), scripts with `param()`, dot-sourcing, modules (`.psm1`, `Export-ModuleMember`), redirection (`>`, `>>`, `2>$null`, `*>$null`), `.Where()`/`.ForEach()`, a subset of .NET members and static types.

Not implemented yet (they report a parse error or "not recognized"): `class`, `enum`, `trap`, the ternary operator `? :`, pipeline chains `&&`/`||`, `2>&1`, background jobs (`Start-Job`), interactive remoting (`Enter-PSSession`; `Invoke-Command` works), `Read-Host` and other interactive prompts, `Out-GridView`, `Write-Progress`.

## Planned phases

| Phase | Status |
| --- | --- |
| 2. Windows infrastructure | Implemented (see above); storage exhaustion, time sync and Group Policy remain |
| 3. Hybrid identity and Azure (Entra users, roles, sync, subscriptions, resources) | Implemented (see above); PIM, password writeback and resource creation beyond resource groups and storage remain |
| 4. Endpoint administration (managed devices, compliance, remediations) | Implemented (see above); Autopilot, other platforms and feature updates remain |
| 5. Automation workbench (JML workflows, scheduled tasks, reporting; Python) | Implemented (see above); Python classes and generators, Git and CI/CD remain |
| 6. Advanced engineering (IaC exercises, assessments, optional real VMs) | Implemented (see above); the real PowerShell runner, real VM integration and PIM remain |

Spec test list coverage: tests 1 to 10 are automated (test 6 through the INC-001 to INC-013 remediations, including Intune remediations run as SYSTEM).
