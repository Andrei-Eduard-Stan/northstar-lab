# Architecture

## Phase 0 assessment

The spec suggests a web UI over a typed API, a simulation engine, real PowerShell 7 with simulated cmdlets, and persistent state. Northstar Labs is built and published with Microsoft App Builder, which hosts a single-page React app in the browser and provides no server process, container runtime or PowerShell host. That constraint drove three decisions:

| Decision | Choice | Why | Reversible? |
| --- | --- | --- | --- |
| Where the simulation runs | In the browser, as a TypeScript engine (`src/lab`) | No backend is available; a pure engine is also deterministic and fast to test | Yes: the engine has no browser dependencies and could run behind an API |
| How PowerShell runs | A PowerShell **language subset** implemented in TypeScript (`src/ps`) | Real `pwsh` can't run in the browser; WebAssembly .NET would be tens of MB and still lack the AD module | Yes: see the roadmap's real-PowerShell runner |
| Where state lives | Browser local storage, versioned and validated | The only persistence available without a connector; keeps the lab private to the browser profile | Yes: storage is behind the `LabStorage` interface |

What this means honestly: language behaviour is an approximation of PowerShell 7 that is checked by tests, not Microsoft's engine; enterprise behaviour is a model, not Windows.

## Layers

```
src/pages, src/components      UI: Directory, Infrastructure, Identity, Azure, Endpoints, Service Desk,
        │                      Terminal, Automation, Reports, Lab Control, console dock
        │  reads via useWorld(); writes only through LabEngine operations
src/state/lab.ts               singletons: LabEngine, WorkspaceStore (C:\Lab), PsSession (console)
        │
src/ps                         PowerShell interpreter: parser → AST → evaluator, value model, formatting,
        │                      commands (core language, workspace, simulated AD/SMB/lab/cloud/Intune,
        │                      python, Invoke-MgGraphRequest)
        │  simulated cmdlets call LabEngine operations, never mutate the world directly
src/py                         Python 3 subset: lexer, parser, tree-walking evaluator, standard
        │                      library, the northstar module (Graph client, reports, lab clock)
src/lab                        simulation engine: world model, generator, directory queries,
                               delegation and authorisation, sign-in and share evaluation,
                               scenarios, snapshots, storage
```

Import rules (enforced by the build's no-import-cycle lint): `src/lab` imports nothing from `src/ps`, `src/py` or the UI; `src/py` imports `src/lab`; `src/ps` imports `src/lab` and `src/py` (the `python` command); the UI imports all of them. Commands import only types from the interpreter. Script runners the engine needs (device scripts as SYSTEM, scheduled tasks) are injected by the console session at start-up.

## Data model (`src/lab/types.ts`)

One `World` object holds the whole enterprise:

- `domain`, `policy`: `northstar.test` / `NORTHSTAR`, SID prefix, password and lockout policy (12 characters, complexity, 90-day age, lockout after 5 attempts until an admin unlocks).
- `containers`: domain root, built-in containers and the OU tree (Staff by department, Groups by role/resource/distribution/admin, Admin Accounts, Service Accounts, Workstations, Laptops, Servers, Leavers).
- `users`, `groups`, `computers`: directory objects with stable GUIDs, SIDs and RIDs, account state (enabled, lockout, password last set, expiry, logon counts) and attributes. Group membership is stored on groups (`memberIds`), like the `member` attribute.
- `shares`: file shares on `NS-FS01` with separate share and NTFS ACLs that reference groups, users or well-known identities.
- `tickets`: service desk tickets, notes, hints, verification results and reviews.
- `audit`: an append-only log (capped at 1,500 entries) of every attempted operation with actor, persona, source, outcome and attribute changes.
- `clockOffsetMs`: the lab clock, so time-dependent rules (password age, expiry) can be exercised.
- `entra`, `azure` (schema 3, Phase 3): the Entra ID tenant (users, groups, role assignments, licence SKUs, Conditional Access policies and named locations, enterprise apps, app registrations, the sign-in log capped at 300, and the Entra Connect configuration, errors and run history) and the Azure subscription (resource groups, resources keyed by lower-case resource ID, role assignments, locks, policy assignments and the activity log capped at 300). Synced cloud objects are copies of AD objects as of the last sync, with stable IDs derived from the AD objectGUID.
- `subnets`, `hosts`, `dnsZones`, `dnsRecords`, `events` (schema 2, Phase 2): the network and the infrastructure. Each computer has an `ipv4` address. `hosts` stores only each computer's deviations from its role's defaults (service status and startup type, firewall rule changes and custom rules, firewall on/off, power state), so 246 computers cost a few kilobytes. DNS stores server, DC locator (SRV) and alias records; client computers' own A records are derived. Events are stored as a template key plus parameters and capped at 400.

The baseline is generated from a seed (`20261116`) by a deterministic PRNG: 254 user accounts (about 232 active staff across 7 departments plus an executive team, in 3 offices, leavers, admin and service accounts), 34 groups following AGDLP, 246 computers and 8 shares, plus seeded misconfigurations and the INC-001 root cause. The same seed always produces the same world.

## The mutation pipeline (`LabEngine.mutate`)

Every change, from any interface, goes through one path:

1. **Sync**: pick up a newer revision another tab saved.
2. **Identity**: the acting persona's account must exist and be usable (the console session is already signed in, so a missing KDC doesn't block it). Directory changes also need a domain controller answering LDAP, or they fail with "The server is not operational".
3. **Authorise**: the required rights (for example `user.enable` on the object's OU) are checked against delegations granted to the actor's groups, including nesting. Protected (`adminCount`) objects need Domain Admins. A denial is audited and the world is unchanged.
4. **Validate and apply** on a copy-on-write draft: uniqueness, password policy, nesting rules by group scope, built-in object protection. A failure is audited; the world is unchanged.
5. **Audit** the success with attribute-level before/after values, and write the Windows events the change causes (security events on the PDC emulator for directory changes; service, firewall and DNS events on the affected server). A failure can still write events (a service logon failure writes event 7000).
6. **Commit**: invalidate indexes, persist (once per console command via `batch()`), notify subscribers so every screen re-renders.

`-WhatIf` runs steps 1–3 and reports without applying. Lab Control actions (reset, restore, clock, faults, scenario restart) bypass persona rights by design and are audited as `lab-operator`.

## Infrastructure model (`src/lab/infra.ts`)

- **Effective state** = role template (`hostRole`: domain controller, file, print, application, SQL, admin workstation, client) plus `hosts` deviations.
- **Connectivity** (`testConnection`): resolve the name through a reachable DNS server (a DC running DNS with UDP 53 allowed from the source), find the computer at that address, require it online, evaluate its inbound firewall (Block wins, then Allow, else default block), then require a running service listening on the port.
- **DC locator** (`locateDomainController`): SRV lookup, then the first DC (same site first) that is online, runs the needed services (LDAP: NTDS; AD Web Services: NTDS and ADWS; Kerberos: NTDS, Kdc, Netlogon) and answers on the port.
- **Diagnostics** (`diagnoseComputer`): DNS registration, automatic services, service accounts, firewall reachability of the role's ports from the right sources, and application dependencies (NS-APP01 to NS-SQL01).
- **Upgrade** (`src/lab/upgrade.ts`): a schema 1 world (saved before Phase 2) gets addresses, the zone, seed events and the INC-002/INC-003 scenarios added around its existing directory; a schema 1 or 2 world gets the sync server, licensing group, tenant (after an initial sync of its current directory), subscription and INC-004 to INC-006. A schema 1 to 3 world also gets the endpoint layer, CA007, the Intune roles and INC-007 to INC-010. It's saved straight back.

## Hybrid identity and Azure (`src/lab/entra.ts`, `src/lab/azure.ts`)

- **Cloud pipeline** (`LabEngine.cloudMutate`, used by `src/lab/entra-ops.ts` and `src/lab/azure-ops.ts` through a narrow `CloudGate`): the acting persona's *cloud* account (cloud-only admins; the employee persona uses its synced account) must exist and be enabled; Entra changes are authorised against its directory roles (`entraAuthorize`), Azure changes against RBAC on the request scope (`azureAuthorize`, including group assignments); then the change runs on the draft, where Azure applies locks and Deny policies; success or failure is audited, and every Azure request is written to the activity log. Errors carry the service's error code (`Authorization_RequestDenied`, `AuthorizationFailed`, `ScopeLocked`, `RequestDisallowedByPolicy` …) and a lab hint.
- **Sync** (`planSync`, `applySyncRun`): computes what the next cycle would change from AD and the OU filter (adds, attribute updates, membership, soft deletes and restores, purges after 30 days), with duplicate-attribute resiliency and the deletion threshold. Runs need NS-SYNC01 online with ADSync running, a usable connector account and a DC answering LDAP from the sync server. The scheduler runs in `LabEngine.runDueJobs()`: before each console command, every 30 seconds while the app is open, and after the lab clock moves (one catch-up cycle, never a backlog).
- **Licensing** (`licenceUsage`): direct and group-based demand per SKU, seats given in creation order, the rest in error; cached per tenant object, which changes on every write.
- **Sign-in evaluation** (`evaluateCloudSignIn`): account found, enabled, app assignment, then Conditional Access (exclusions, apps, client apps, locations by IP range or country; block beats device beats MFA; report-only never enforces), then the service plan licence. Returns the AADSTS code and step-by-step reasons.
- **Azure networking** (`evaluateNsg`, `ipFlowVerify`, `azureFlow`): subnet NSG then NIC NSG, rules by priority with default rules and service tags, Standard public IPs closed by default, then the guest's listening ports.

## Endpoint management (`src/lab/endpoints.ts`, `src/lab/endpoint-ops.ts`)

- **Device records** (`world.endpoints.devices`) hang off AD computer objects and hold only what differs from the computer's derived facts (hardware, serial and base OS build come from a hash of its name and its AD version): the last check-in, state changes (BitLocker, real-time protection, OS build, free space) stored as `{ value, at, previous }`, app install outcomes that aren't implied by assignments, local registry values, printers, queued remote actions and script results.
- **Applied settings** are computed, not copied: a device applies the newest version of each profile in scope that existed at its last check-in. Registry values from profiles win over local values written before that check-in; service start types are enforced into `hosts` at each check-in (and stay when the setting is removed, as Windows does). Conflicting values from two profiles apply neither.
- **Check-in** (`checkInDevice`): enforce service settings, install required apps that are pending or due a retry (dependencies first, disk space checked), stage the ring's cumulative update, evaluate and store compliance. `LabEngine.runDeviceSweep()` (inside `runDueJobs`) checks in every online device that is due, runs queued remote actions first and due scripts after.
- **Scripts as SYSTEM**: the engine holds an injected `DeviceScriptRunner` (`src/ps/device-runner.ts`, registered by the console session) so the lab never imports the console. A run sets `LabEngine.systemContext()`; `mutate` then allows only infrastructure changes to that one device (no persona rights check, device events instead of audit entries), and cloud operations, remoting and directory changes are refused. Scheduled results are stored compactly (version, time, status, indexes into a shared output table).
- **Intune operations** (`EndpointOps`, through `CloudGate`): authorised against Intune roles and the Intune Administrator and Global Administrator directory roles (`intuneAuthorize`), audited with the Graph cmdlet name; offline devices get the action queued. Conditional Access reads the stored compliance of the user's primary device (`signInDeviceCompliance` in `entra.ts`).
- **Events** on workstations and laptops are kept per device (14 each, compact tuples) so device chatter can't push server and domain controller events out of the shared log.

## Automation (`src/lab/jml.ts`, `src/lab/tasks.ts`, `src/lab/reports.ts`, `src/lab/graph-rest.ts`)

- **JML assistant** (`LabEngine.runJml`): an HR event's plan is a list of steps, each a normal engine operation (create user, move, update, group membership, disable, password reset, `Set-ADComputer`, Entra session revocation, Intune enrol or retire) run as the acting persona with source "JML assistant", so delegation applies step by step and every step is audited. `-WhatIf` runs the same steps through the engine's WhatIf path; steps that need the account a joiner run would create can't be checked in a preview and show "Would run". Status is Completed when no step failed and the end-state checks (`checkJml`, which read the world as it is now) pass, apart from cloud checks that wait for the next sync.
- **Task Scheduler**: `automation.tasks` hold the script, arguments, trigger (lab-time `HH:mm`, daily, hourly or once), the persona they run as and up to 10 history entries. `runTaskSweep` in `runDueJobs` runs due tasks once each (catch-up never replays a backlog). A run first checks that the task's account can sign in (0x8007052E otherwise), then calls an injected `TaskScriptRunner` (`src/ps/task-runner.ts`): a fresh interpreter with the real `C:\Lab` workspace, `& '.\script.ps1'` or `python '.\script.py'`, as that persona with audit source "Scheduled task".
- **Reports**: pure functions from the world to columns, rows, headline figures and a breakdown, with a `reportAccess` check per data source (any enabled domain account for AD data; an Intune role for device data; sign-in-log access; an Entra admin role for licences and privileged access).
- **Graph REST** (`GraphApi`): routes `/v1.0/...` requests to read models and to the same `EntraOps`/`EndpointOps` operations the admin centers use. `connect()` signs in through Conditional Access like `Connect-MgGraph`; each request checks the session's delegated scopes, then the operation checks roles. Collections support `$filter` (the shared OData evaluator in `src/lab/odata-filter.ts`), `$select` with Graph's default property sets, `$orderby`, `$search`, `$count` and paging through `$skiptoken` links; errors use Graph's JSON error shape with a lab hint.

## Infrastructure as code (`src/lab/iac`)

- **One Azure model, three front ends.** The portal forms, the Az cmdlets, Bicep and Terraform all end in the same `AzureOps` operations, so RBAC, locks, Azure Policy, quotas and the activity log apply to each. `model.ts` turns a desired resource (a "spec") into a plan step (Create, Modify, NoChange, Delete, Replace or Unsupported) against the current subscription and applies steps through `AzureOps`.
- **Bicep** (`bicep.ts`, `deploy.ts`): a lexer, parser and evaluator for the subset in SIMULATION_LIMITATIONS.md produce specs and lazily evaluated outputs; references such as `vnet.properties.subnets[1].id` resolve against the deployed resource. What-if is audited as the ARM `deployments/whatIf/action`; deployments are recorded with their resources and outputs.
- **Terraform** (`hcl.ts`, `tf-eval.ts`, `tf-config.ts`, `tf-azurerm.ts`, `tf-render.ts`, `terraform.ts`): HCL parser; an evaluator with unknown and sensitive marks and about 90 functions; config loading (variables, locals, `count`, `for_each`, dynamic blocks, import blocks); provider schemas mapping azurerm and random resources to specs and back; a planner that refreshes state, detects drift, plans and applies in dependency order and re-evaluates unknowns from applied attributes; and Terraform-shaped output. State, the lock file and saved plans are files in `C:\Lab`.

## Learning (`src/lab/learning.ts`, `src/lab/exercises`)

- **Exercises are data plus checks.** Each `ExerciseDef` has its brief, objectives, starting state text, guided steps (with the criteria each step completes), hints, model answer, an optional `setup` that changes a draft world and records context (the analyst it picked, the device it broke), optional `details` for the exercise card and `criteria`. Troubleshooting exercises wrap a service desk scenario: its setup plants the ticket and its verification becomes the criteria.
- **Checks read outcomes, not commands.** A criterion gets the world, the engine, the audit entries since the exercise started (the learner's actions), the setup's context and a read-only view of `C:\Lab` with the file timestamps taken at the start. Slow criteria (a Terraform plan) run only on demand and at submission.
- **State** lives in `world.learning`: the active exercise (mode, start time and audit sequence, hints used, context, file snapshot) and the last 50 attempts with results, evidence and actions. Starting, hints, submitting and abandoning are Lab Control actions in the audit log. Score: required criteria count twice, optional ones once, minus 10 per hint in Assessment mode; an attempt passes when every required criterion does.

## Python (`src/py`)

- **Values**: ints are JS numbers, floats are boxed (`PyFloat`) so `2` and `2.0` divide and print like Python; str, list, tuple, dict (insertion-ordered, hashed keys), set, range, functions, native objects and exceptions with a type hierarchy (`KeyError` is a `LookupError` is an `Exception`).
- **Evaluator**: lexical scopes with `global`/`nonlocal`, Python parameter binding (defaults, `*args`, keyword-only, `**kwargs`), comprehensions in their own scope, exceptions as JS errors carrying a traceback of (function, line) frames, `with` over context managers. Limits: 2,000,000 steps, 10 seconds and 120 call levels; a runaway script stops with a message and can't be caught by `except`.
- **Formatting** follows CPython: float repr, round-half-even, the format-spec mini-language, `%` formatting and `str.format`. Unit tests compare output with CPython.
- **Host**: `runPython` gives the interpreter `C:\Lab` (paths outside it raise `PermissionError`, errno 13), the lab clock and the `northstar` module, and streams stdout/stderr lines to the console. It's sandboxed the same way as the PowerShell interpreter: no `eval`, no network, no processes, no DOM.

## Evaluation models (`src/lab/access.ts`)

- **Sign-in** first needs a reachable KDC (otherwise 0xC000005E, no logon servers), then evaluates the account like a domain controller would (exists, enabled, not locked, not expired, password not expired, no *must change*) and returns the NTSTATUS sub-status a 4625 event would carry.
- **Share access** first needs a network path from the user's device to the file server (DNS, power, firewall, the Server service), then builds the user's token (user SID, transitive groups via BFS including the primary group, Everyone, Authenticated Users), evaluates the share ACL and the NTFS ACL separately (Deny caps Allow), and takes the more restrictive. An account that can't authenticate gets no access.

## The interpreter (`src/ps`)

- **Parser**: mode-aware (expression vs argument mode), producing an AST with source positions; incomplete input is reported so the console can show a `>>` continuation prompt.
- **Evaluator**: scopes (global/script/function/module), pipelines with begin/process/end and upstream stopping, statement- vs script-terminating errors, `$Error`, `-ErrorAction`, try/catch/finally with typed catches, advanced functions (`CmdletBinding`, `Parameter`, `Validate*`, `ShouldProcess`), modules (`.psm1`, `Export-ModuleMember`), scripts with `param()`.
- **Values**: PowerShell-like objects (`PSCustomObject`, hashtables, ordered dictionaries, arrays, `List[T]`, typed `ADUser`/`ADGroup` objects) with a subset of .NET members and static types (`[math]`, `[regex]`, `[datetime]`, `[guid]`, `[string]` …).
- **Formatting**: Out-Default table/list views sized to the console width, like PowerShell 7's formatter.
- **Limits**: 4,000,000 evaluation steps, 8 seconds, 100 call levels and 1,000,000-element ranges per command; exceeding one stops the command with an error and leaves the console usable.

## Security model

- **Sandbox by construction.** Scripts are parsed and evaluated by the interpreter; nothing is passed to JavaScript `eval`/`Function`. The only capabilities exposed are the command table, the lab engine and the `C:\Lab` workspace. There is no command or type for network access, the DOM, browser storage, processes or the host file system (`Invoke-WebRequest`, `Start-Process`, `Add-Type`, `[System.IO.File]` all fail). Tests assert this.
- **No credentials.** Passwords entered in the UI or via `ConvertTo-SecureString` are checked against policy and discarded; they are never stored in the world, snapshots, history or audit log. Console history skips lines that look like they contain secrets.
- **No real systems.** The lab has no connector, tenant or network access; all names and data are fictional.
- **Simulated authorisation, not security.** Personas demonstrate delegation; they are not a security boundary. Anyone with the browser profile can switch persona or edit local storage.

## Definition of done for the first release (Phase 1)

- [x] Persistent, deterministic enterprise dataset in the browser, surviving reloads, with a reset to baseline
- [x] User and group management from the directory UI (create, edit, enable/disable, unlock, reset password, move, delete, membership)
- [x] Interpreter running real PowerShell syntax with simulated `Get-ADUser`, `New-ADUser`, `Disable-ADAccount`, group cmdlets and more
- [x] Script editor and terminal sharing one session and the `C:\Lab` workspace
- [x] Object and permission validation with useful errors, audited
- [x] One troubleshooting scenario judged from state and history (INC-001)
- [x] Audit log, snapshots and reset
- [x] Automated unit, integration and end-to-end tests, all passing
- [x] Documentation that states what is implemented, partial and planned
