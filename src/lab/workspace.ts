// The virtual C:\Lab folder: scripts, modules and reports, saved in this
// browser. The console and the Scripts page share it.

import type { LabStorage, WorkspaceFile } from "./storage";
import { MAIN_BICEP, MAIN_TF } from "./iac-starters";
import { DEVICE_COMPLIANCE_PY, LICENCE_CHECK_PY, STALE_USERS_PY } from "./python-starters";
import { DEVICE_HEALTH_REPORT_PS1, ITTOOLKIT_PSM1 } from "./toolkit-source";

/** Bumped when starter files are added or upgraded; saved workspaces catch up once. */
export const STARTER_VERSION = 7;

/** The Phase 1 starter toolkit, replaced by the full toolkit if it was never edited. */
const LEGACY_ITTOOLKIT = `<#
    IT Support Toolkit (starter module).
    Import with:  Import-Module .\\ITToolkit.psm1 -Force
#>

function Get-ITAccountHealth {
    <#
    .SYNOPSIS
        One-line health check for a user account: sign-in state, lockout, password and groups.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory, ValueFromPipeline)]
        [string]$Identity
    )
    process {
        try {
            $user = Get-ADUser -Identity $Identity -Properties LockedOut, PasswordExpired, LastLogonDate, MemberOf
        }
        catch {
            Write-Error "No account '$Identity': $($_.Exception.Message)"
            return
        }
        $signIn = Test-LabSignIn -Identity $user.SamAccountName

        [pscustomobject]@{
            SamAccountName  = $user.SamAccountName
            Enabled         = $user.Enabled
            LockedOut       = $user.LockedOut
            PasswordExpired = $user.PasswordExpired
            CanSignIn       = $signIn.Result -eq 'Success'
            Reason          = $signIn.Reason
            Groups          = @($user.MemberOf).Count
            LastLogonDate   = $user.LastLogonDate
        }
    }
}

function Get-ITShareAccessReport {
    <#
    .SYNOPSIS
        Effective access for one user across every share on NS-FS01.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [string]$Identity
    )
    Get-SmbShare -CimSession NS-FS01 |
        Where-Object { $_.Name -notlike '*$' } |
        ForEach-Object {
            $result = Test-LabShareAccess -Identity $Identity -Path "\\\\NS-FS01\\$($_.Name)"
            [pscustomobject]@{
                Share  = $_.Name
                Access = $result.EffectiveAccess
            }
        }
}

Export-ModuleMember -Function Get-ITAccountHealth, Get-ITShareAccessReport
`;

export const STARTER_FILES: { name: string; content: string; since?: number }[] = [
  {
    name: "Get-LockedOutUsers.ps1",
    content: `<#
.SYNOPSIS
    Lists locked-out user accounts, optionally for one department.
.EXAMPLE
    .\\Get-LockedOutUsers.ps1 -Department Operations
#>
[CmdletBinding()]
param(
    [string]$Department
)

$locked = Search-ADAccount -LockedOut -UsersOnly

foreach ($account in $locked) {
    $user = Get-ADUser -Identity $account.SamAccountName -Properties Department, LastBadPasswordAttempt, BadLogonCount
    if ($Department -and $user.Department -ne $Department) { continue }

    [pscustomobject]@{
        Name           = $user.Name
        SamAccountName = $user.SamAccountName
        Department     = $user.Department
        BadLogonCount  = $user.BadLogonCount
        LockedSince    = $user.LastBadPasswordAttempt
    }
}
`,
  },
  {
    name: "Find-StaleAccounts.ps1",
    content: `<#
.SYNOPSIS
    Finds enabled user accounts with no sign-in for a number of days.
.EXAMPLE
    .\\Find-StaleAccounts.ps1 -Days 90 -ExportPath .\\stale-accounts.csv
#>
[CmdletBinding()]
param(
    [ValidateRange(7, 365)]
    [int]$Days = 90,

    [string]$ExportPath
)

$cutoff = (Get-Date).AddDays(-$Days)
Write-Verbose "Looking for sign-ins before $($cutoff.ToString('dd MMM yyyy'))"

$stale = Get-ADUser -Filter 'Enabled -eq $true' -Properties LastLogonDate, Department, Title |
    Where-Object { $_.LastLogonDate -and $_.LastLogonDate -lt $cutoff } |
    Sort-Object LastLogonDate |
    Select-Object Name, SamAccountName, Department, Title, LastLogonDate

if ($ExportPath) {
    $stale | Export-Csv -Path $ExportPath -NoTypeInformation
    Write-Host "Saved $(@($stale).Count) accounts to $ExportPath" -ForegroundColor Green
} else {
    $stale
}
`,
  },
  { name: "ITToolkit.psm1", content: ITTOOLKIT_PSM1 },
  { name: "Export-DeviceHealthReport.ps1", content: DEVICE_HEALTH_REPORT_PS1, since: 5 },
  { name: "Get-StaleUsers.py", content: STALE_USERS_PY, since: 6 },
  { name: "Device-Compliance.py", content: DEVICE_COMPLIANCE_PY, since: 6 },
  { name: "Check-Licences.py", content: LICENCE_CHECK_PY, since: 6 },
  { name: "main.bicep", content: MAIN_BICEP, since: 7 },
  { name: "main.tf", content: MAIN_TF, since: 7 },
];

/** Add starter files introduced since the workspace was saved; upgrade the toolkit if it was never edited. */
export function upgradeStarters(files: WorkspaceFile[], from: number, modified: string): WorkspaceFile[] {
  let out = files.map((f) => (f.name === "ITToolkit.psm1" && f.content === LEGACY_ITTOOLKIT ? { ...f, content: ITTOOLKIT_PSM1, modified } : f));
  for (const starter of STARTER_FILES) {
    if ((starter.since ?? 1) <= from) continue;
    if (out.some((f) => f.name.toLowerCase() === starter.name.toLowerCase())) continue;
    out = [...out, { name: starter.name, content: starter.content, modified }];
  }
  return out;
}

export type WorkspaceStatus = { status: "ok" } | { status: "error"; message: string };

export class WorkspaceStore {
  private files: WorkspaceFile[];
  private listeners = new Set<() => void>();
  private readonly storage?: LabStorage;
  private blocked = false;
  status: WorkspaceStatus = { status: "ok" };
  version = 0;

  constructor(storage?: LabStorage, clock: () => number = () => Date.now()) {
    this.storage = storage;
    const now = new Date(clock()).toISOString();
    if (!storage) {
      this.files = STARTER_FILES.map((f) => ({ ...f, modified: now }));
      return;
    }
    const loaded = storage.loadWorkspace();
    if (loaded.status === "ok") {
      this.files = loaded.value;
      if ((loaded.rev || 1) < STARTER_VERSION) {
        this.files = upgradeStarters(this.files, loaded.rev || 1, now);
        this.persist();
      }
    } else if (loaded.status === "empty") {
      this.files = STARTER_FILES.map((f) => ({ ...f, modified: now }));
      this.persist();
    } else {
      this.files = [];
      this.blocked = loaded.status === "invalid";
      this.status = { status: "error", message: loaded.status === "invalid" ? "Saved scripts couldn't be loaded; changes stay in memory." : loaded.error };
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.version;

  private notify() {
    this.version += 1;
    for (const l of [...this.listeners]) l();
  }

  private persist(): boolean {
    if (!this.storage || this.blocked) return true;
    const result = this.storage.saveWorkspace(this.files, STARTER_VERSION);
    this.status = result.ok ? { status: "ok" } : { status: "error", message: result.error };
    return result.ok;
  }

  /** Re-read before writing so another tab's edits aren't lost. */
  private refresh() {
    if (!this.storage || this.blocked) return;
    const loaded = this.storage.loadWorkspace();
    if (loaded.status === "ok") this.files = loaded.value;
  }

  reload() {
    this.refresh();
    this.notify();
  }

  list() {
    return [...this.files].sort((a, b) => a.name.localeCompare(b.name));
  }

  read(name: string): string | null {
    return this.files.find((f) => f.name.toLowerCase() === name.toLowerCase())?.content ?? null;
  }

  exists(name: string): boolean {
    return this.files.some((f) => f.name.toLowerCase() === name.toLowerCase());
  }

  validName(name: string): string | null {
    if (!/^\.?[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/.test(name)) return "Use letters, numbers, spaces, dots, dashes or underscores (up to 80 characters).";
    if (!/(\.(ps1|psm1|py|txt|csv|json|log|md|bicep|tf|tfvars|tfstate|tfplan|hcl|backup)|^tfplan)$/i.test(name)) return "Use one of these extensions: .ps1, .psm1, .py, .bicep, .tf, .tfvars, .txt, .csv, .json, .log, .md.";
    return null;
  }

  write(name: string, content: string): { ok: true } | { ok: false; error: string } {
    const problem = this.validName(name);
    if (problem) return { ok: false, error: `'${name}': ${problem}` };
    if (content.length > 500_000) return { ok: false, error: "Files in C:\\Lab are limited to 500,000 characters." };
    this.refresh();
    const modified = new Date().toISOString();
    const existing = this.files.find((f) => f.name.toLowerCase() === name.toLowerCase());
    const previous = this.files;
    this.files = existing
      ? this.files.map((f) => (f === existing ? { ...f, content, modified } : f))
      : [...this.files, { name, content, modified }];
    if (!this.persist()) {
      this.files = previous;
      this.notify();
      return { ok: false, error: this.status.status === "error" ? this.status.message : "Couldn't save the file in this browser." };
    }
    this.notify();
    return { ok: true };
  }

  remove(name: string): boolean {
    this.refresh();
    const before = this.files.length;
    this.files = this.files.filter((f) => f.name.toLowerCase() !== name.toLowerCase());
    if (this.files.length === before) return false;
    this.persist();
    this.notify();
    return true;
  }

  rename(from: string, to: string): { ok: true } | { ok: false; error: string } {
    const content = this.read(from);
    if (content === null) return { ok: false, error: `${from} doesn't exist.` };
    if (from.toLowerCase() !== to.toLowerCase() && this.exists(to)) return { ok: false, error: `${to} already exists.` };
    const written = this.write(to, content);
    if (!written.ok) return written;
    if (from.toLowerCase() !== to.toLowerCase()) this.remove(from);
    return { ok: true };
  }
}
