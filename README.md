# Northstar Labs

A self-contained enterprise IT training lab: one persistent, fictional company (`northstar.test`) that you administer through a directory UI, an infrastructure view (servers, services, firewalls, DNS, event logs, a live network map), a simulated Entra ID tenant synced from the directory, a simulated Azure subscription, an Intune-style endpoint manager for about 240 Windows 11 devices, a PowerShell-style console and script editor with Python and Terraform, Bicep and Terraform deployments to the Azure model, a service desk with troubleshooting scenarios, a Learn page with guided and assessed exercises, and Lab Control (snapshots, reset, clock, fault injection, audit log). Every screen reads and writes the same simulated world, so a change made in one place is visible everywhere.

This covers **Phases 1 to 6**: the playable enterprise core, Windows infrastructure, hybrid identity and Azure, endpoint administration, the automation workbench and advanced engineering (infrastructure as code and the learning engine). See [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) for exactly what works, and [docs/SIMULATION_LIMITATIONS.md](docs/SIMULATION_LIMITATIONS.md) for what is simulated or missing.

## What runs where

- Everything runs **in your browser**. There is no server, container, VM or cloud tenant behind it, and nothing connects to a real directory, network, Microsoft Entra tenant, Intune tenant, device or Azure subscription. Sign-ins, MFA, Conditional Access and device management are simulated.
- The console runs a **PowerShell language subset in Northstar's own TypeScript interpreter**. It is not Microsoft PowerShell. Active Directory, infrastructure, device (registry, BitLocker, Defender, printers, CIM), Microsoft Graph including Intune, ADSync, Az and lab cmdlets are simulated against the lab model; see [docs/COMMAND_REFERENCE.md](docs/COMMAND_REFERENCE.md).
- State is saved in the browser's local storage (per browser profile, not synced or shared).

## Using it (Windows 11 or Arch Linux)

Open the published app link in a current browser: Microsoft Edge or Chrome on Windows 11; Firefox or Chromium on Arch Linux. No installation is needed.

First workflow to try (the Phase 1 acceptance example):

1. **Directory → New user**: create Alice Morgan in *Staff › Finance*. Untick *User must change password at next logon* if you want her to be able to sign in straight away.
2. Open the **Console** (``Ctrl+` ``) and run:
   ```powershell
   Get-ADUser -Identity "amorgan" -Properties Department,Enabled
   Add-ADGroupMember -Identity "Finance-Share-RW" -Members "amorgan"
   Get-ADPrincipalGroupMembership -Identity "amorgan"
   ```
3. Back in the directory, Alice's **Groups** tab shows the new membership and her **Access** map shows Modify on `\\NS-FS01\Finance`.

Then work the tickets in the **Service Desk**: INC-001 (file share access), INC-002 (HR app can't reach its database) and INC-003 (printing). The last two need the **Infrastructure** page or remoting, for example:

```powershell
Invoke-Command -ComputerName NS-APP01 { Test-NetConnection NS-SQL01 -Port 1433 }
Resolve-DnsName NS-PRT01
Test-LabDevice NS-SQL01
```

INC-004 to INC-006 are hybrid and cloud tickets: a new starter who can't use Teams (Identity › Entra Connect and licensing), the careers site down (Azure › Network and the NSG rules) and an executive blocked abroad (Identity › Sign-in logs and Conditional Access). For example:

```powershell
Invoke-Command -ComputerName NS-SYNC01 { Start-ADSyncSyncCycle -PolicyType Delta }
Connect-MgGraph -Scopes AuditLog.Read.All -NoWelcome; Get-MgAuditLogSignIn -Filter "status/errorCode ne 0" -Top 5
Connect-AzAccount; Get-AzNetworkSecurityGroup -Name nsg-snet-web -ResourceGroupName rg-network-uks
```

The **Acting as** menu switches between seven personas (standard employee to global administrator) with different delegated rights; denied operations fail with the reason and are audited.

## Working on the source

The source is a Vite + React + TypeScript app. The simulation engine (`src/lab`) and interpreter (`src/ps`) have no package dependencies, so their tests need only [Bun](https://bun.sh):

| | Windows 11 (PowerShell) | Arch Linux |
| --- | --- | --- |
| Install Bun | `winget install Oven-sh.Bun` | `sudo pacman -S bun` if your repositories carry it, otherwise the AUR `bun-bin` package |
| Run engine and interpreter tests | `bun test tests/` | `bun test tests/` |
| Regenerate the command reference | `bun tools/generate-command-reference.ts` | same |

The UI itself is built and published by Microsoft App Builder; running the full UI outside App Builder (`bun install`, `bun run dev`) depends on the template's packages and is untested. The end-to-end script in `tests/e2e/` runs against any running copy of the app; see [docs/TESTING.md](docs/TESTING.md).

## Documentation

- [ARCHITECTURE.md](docs/ARCHITECTURE.md): technology decisions, data model, module boundaries, security model
- [IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md): implemented, partial and planned, by area
- [SIMULATION_LIMITATIONS.md](docs/SIMULATION_LIMITATIONS.md): where the lab differs from real Windows, AD and PowerShell
- [COMMAND_REFERENCE.md](docs/COMMAND_REFERENCE.md): every command, generated from the interpreter
- [LAB_SCENARIOS.md](docs/LAB_SCENARIOS.md): troubleshooting scenarios and how they're judged
- [TESTING.md](docs/TESTING.md): test suites, how to run them, latest results
- [DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md): what each phase delivered and what's still open
- [VM_INTEGRATION.md](docs/VM_INTEGRATION.md): design for an optional real PowerShell runner and real VM or tenant exercises (not built)
- [INTERVIEW_PREP_INTEGRATION.md](docs/INTERVIEW_PREP_INTEGRATION.md): curated IT Operations interview path and offline Obsidian/ChatGPT assessment exports

## Troubleshooting

- **"Your latest lab changes couldn't be saved"** in the status bar: browser storage is full. Delete snapshots in Lab Control (each is about 0.5 MB).
- **"Saved lab data couldn't be loaded"**: the saved state is unreadable; it is left untouched and changes stay in the tab. *Lab Control → Reset lab* starts saving again.
- **A command says "not recognized"**: it isn't implemented yet; `Get-Command` lists what is.
- **A user has "No access" everywhere**: check the Sign-in tab. Disabled, locked, expired or *must change password* accounts can't authenticate, so every share evaluates to no access.
- **AD cmdlets say "Unable to contact the server"**: no domain controller answers on Active Directory Web Services. Check ADWS and NTDS on NS-DC01/NS-DC02 in Infrastructure (a Domain Admins task).
- **Directory changes fail with "The server is not operational"**: NTDS is stopped (or DNS is down) on both domain controllers.
- **`Invoke-Command` says "Access is denied"**: the acting persona has no 'Connect remotely' right on that computer; switch persona (Lab Control shows who holds which right).
- **Start again**: *Lab Control → Reset lab* restores the seeded baseline (snapshots and C:\Lab scripts are kept). Clearing the site's data in the browser removes everything.
