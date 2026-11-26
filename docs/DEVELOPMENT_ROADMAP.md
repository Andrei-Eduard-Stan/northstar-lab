# Development roadmap

Each phase is finished only when its features work end to end, its acceptance tests pass and IMPLEMENTATION_STATUS.md says so.

## Done: Phase 0 (architecture) and Phase 1 (playable enterprise core)

See ARCHITECTURE.md and IMPLEMENTATION_STATUS.md.

## Done: Phase 2 (Windows infrastructure)

Services, host firewalls, addressing, DNS, connectivity, remoting, event logs, device diagnostics, the domain controller dependency chain, the Infrastructure page, infrastructure faults and the INC-002 and INC-003 scenarios. Still open from Phase 2: storage exhaustion (volumes and free space), time synchronisation, Group Policy processing and DHCP.

## Done: Phase 3 (hybrid identity and Azure)

Entra ID synced from the directory through Entra Connect (scope, scheduler, sync errors, deletion threshold), cloud-only admins and directory roles, group-based licensing, Conditional Access with What If and sign-in logs, enterprise apps and app registrations, and an Azure subscription with RBAC, locks, policy, NSGs, VMs, storage and the activity log, in the UI and through simulated Graph, ADSync and Az cmdlets, with INC-004 to INC-006. Still open from Phase 3: PIM-style role activation, password writeback, editable named locations and policy conditions, creating VMs and networks, and more cloud scenarios (expired app secret, licence seats exhausted, sync errors from duplicate UPNs).

## Done: Phase 4 (endpoint administration)

About 240 managed Windows 11 devices with 8-hourly check-ins, configuration profiles (registry, services, printers) with version history, conflicts and tattooing, a compliance policy feeding Conditional Access (CA007), app deployment with dependencies and disk-space failures, Windows Update rings, platform scripts and remediations that run as SYSTEM through the interpreter, Intune RBAC, the Endpoints page with a device inspector, device and Intune Graph cmdlets, endpoint faults and INC-007 to INC-010. Still open from Phase 4: feature updates, Autopilot and other platforms.

## Done: Phase 5 (automation workbench)

The IT Support PowerShell Toolkit as an editable module with logging, approved corrective actions and verification; the JML assistant for joiners, movers and leavers across AD, Entra ID and Intune with `-WhatIf` previews and end-state checks; Task Scheduler with `.ps1` and `.py` tasks on the lab clock; a Python 3 subset with a standard library and the `northstar` module; a Microsoft Graph-style REST API shared by Python and `Invoke-MgGraphRequest`; and nine built-in reports with CSV export. Still open from Phase 5: Python classes and generators, Git and CI/CD exercises.

## Done: Phase 6 (advanced engineering)

Building in Azure (VNets, NSGs, public IPs, NICs, storage and VMs from the portal and Az cmdlets), Bicep deployments with what-if, a Terraform CLI with plan, apply, drift, import and state commands against the same Azure model, a learning engine with 22 guided and assessed exercises in ten tracks, and INC-011 to INC-013. Still open from Phase 6: the real PowerShell runner and real VM or tenant integration (design in VM_INTEGRATION.md, needs a backend), PIM-style role activation, Terraform modules and remote backends, ARM JSON templates and Bicep modules.

## Next priority: finish the Phase 1 edges

1. Language gaps people hit first: `trap`, ternary `? :`, `&&`/`||`, `2>&1`, `class`/`enum`, `Write-Progress` (as console output).
2. `-LDAPFilter` subset and `Set-ADUser -Add/-Remove/-Clear` for multi-valued attributes.
3. Three more directory scenarios (stale lockout, service account password expiry, leaver never disabled), plus a scenario picker in the Service Desk.
4. Command palette (`Ctrl+K`) to jump to any object, page or command.


## Later: real execution (optional)

- **Real PowerShell runner.** A small local service that runs `pwsh` 7 in a locked-down container with a Northstar module whose cmdlets call the same engine operations over an API. See VM_INTEGRATION.md.
- **Real VM or tenant integration.** Selected exercises switch to Windows Server and client VMs or a test Azure tenant that you provide, with the simulator's verification wrapped around them. See VM_INTEGRATION.md.
