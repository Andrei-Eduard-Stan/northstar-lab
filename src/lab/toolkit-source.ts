// PowerShell sources shipped in C:\Lab: the IT Support Toolkit module and the
// script the "Daily device health report" scheduled task runs. Written in the
// lab's PowerShell subset and tested through the interpreter.

export const ITTOOLKIT_PSM1 = String.raw`<#
    IT Support Toolkit for Northstar Labs
    Import with:  Import-Module .\ITToolkit.psm1 -Force
    Get-Command -Module ITToolkit lists the functions; Get-Help <name> -Full shows each one.

    Every function returns objects, writes to C:\Lab\ITToolkit.log, and turns
    failures (unreachable devices, missing rights) into clear errors. Changes
    are limited to the approved lists below, can be previewed with -WhatIf,
    and are read back afterwards to verify them.
#>

$script:LogPath = 'C:\Lab\ITToolkit.log'

# Approved corrective actions. Extend these lists through change control.
$script:ApprovedRegistryPaths = @('HKLM:\SOFTWARE\Northstar\*')
$script:ApprovedServices = @('Spooler', 'W32Time', 'WinRM')

function Write-ITLog {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Message,
        [ValidateSet('INFO', 'WARN', 'ERROR', 'CHANGE')][string]$Level = 'INFO'
    )
    $line = '{0} [{1}] {2}: {3}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $env:USERNAME, $Message
    Add-Content -Path $script:LogPath -Value $line
    Write-Verbose $line
}

function Get-ITDeviceHealth {
    <#
    .SYNOPSIS
        Checks devices: automatic services, free disk space, BitLocker, Defender and last restart.
    .DESCRIPTION
        Connects to each device with Invoke-Command (you need remote rights on its OU) and returns
        one object per device: Status is Healthy, Attention or Unreachable, with the findings.
    .EXAMPLE
        Get-ITDeviceHealth -ComputerName NS-LT-0014, NS-WS-0003
    .EXAMPLE
        Get-ADComputer -Filter "Name -like 'NS-LT-00*'" | Select-Object -ExpandProperty Name | Get-ITDeviceHealth | Where-Object Status -ne 'Healthy'
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory, ValueFromPipeline, ValueFromPipelineByPropertyName)]
        [Alias('Name', 'DeviceName')]
        [string[]]$ComputerName,

        [ValidateRange(1, 100)]
        [int]$MinimumFreeGB = 5
    )
    process {
        foreach ($computer in $ComputerName) {
            try {
                $data = Invoke-Command -ComputerName $computer -ErrorAction Stop -ScriptBlock {
                    $os = Get-CimInstance -ClassName Win32_OperatingSystem
                    $volume = Get-Volume -DriveLetter C
                    $bitlocker = Get-BitLockerVolume -MountPoint 'C:'
                    $defender = Get-MpComputerStatus
                    $stopped = @(Get-Service | Where-Object { $_.StartType -eq 'Automatic' -and $_.Status -ne 'Running' } | ForEach-Object { $_.Name })
                    [pscustomobject]@{
                        Build        = $os.BuildNumber
                        LastBoot     = $os.LastBootUpTime
                        FreeGB       = [math]::Round($volume.SizeRemaining / 1GB, 1)
                        BitLocker    = $bitlocker.ProtectionStatus
                        RealTime     = $defender.RealTimeProtectionEnabled
                        SignatureAge = $defender.AntivirusSignatureAge
                        Stopped      = $stopped
                    }
                }
            }
            catch {
                $reason = $_.Exception.Message
                Write-ITLog -Level WARN -Message "Get-ITDeviceHealth $computer - $reason"
                [pscustomobject]@{
                    ComputerName = $computer
                    Status       = 'Unreachable'
                    FreeGB       = $null
                    BitLocker    = $null
                    Findings     = @($reason)
                    CheckedAt    = Get-Date
                }
                continue
            }
            $findings = @()
            if ($data.FreeGB -lt $MinimumFreeGB) { $findings += "Low disk space: $($data.FreeGB) GB free (minimum $MinimumFreeGB)" }
            if ($data.BitLocker -ne 'On') { $findings += 'BitLocker protection is off or suspended' }
            if (-not $data.RealTime) { $findings += 'Microsoft Defender real-time protection is off' }
            if ($data.SignatureAge -gt 3) { $findings += "Defender security intelligence is $($data.SignatureAge) days old" }
            foreach ($name in $data.Stopped) { $findings += "Automatic service not running: $name" }
            $status = if ($findings.Count -eq 0) { 'Healthy' } else { 'Attention' }
            Write-ITLog -Message "Get-ITDeviceHealth $computer - $status ($($findings.Count) findings)"
            [pscustomobject]@{
                ComputerName = $computer
                Status       = $status
                FreeGB       = $data.FreeGB
                BitLocker    = $data.BitLocker
                Findings     = $findings
                CheckedAt    = Get-Date
            }
        }
    }
}

function Get-ITAppLogs {
    <#
    .SYNOPSIS
        Recent Application log events on a device, filtered by app (event provider) and level.
    .EXAMPLE
        Get-ITAppLogs -ComputerName NS-LT-0072 -Provider 'Northstar HR Client' -Level Error
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory, ValueFromPipelineByPropertyName)]
        [Alias('Name')]
        [string]$ComputerName,

        [string]$Provider,

        [ValidateSet('All', 'Error', 'Warning', 'Information')]
        [string]$Level = 'All',

        [ValidateRange(1, 100)]
        [int]$Newest = 20
    )
    process {
        try {
            $events = Invoke-Command -ComputerName $ComputerName -ErrorAction Stop -ScriptBlock { Get-WinEvent -LogName Application -MaxEvents 200 }
        }
        catch {
            Write-ITLog -Level WARN -Message "Get-ITAppLogs $ComputerName - $($_.Exception.Message)"
            Write-Error -Message "Can't read the Application log on $($ComputerName): $($_.Exception.Message)" -Category ConnectionError
            return
        }
        $events |
            Where-Object { (-not $Provider -or $_.ProviderName -like "*$Provider*") -and ($Level -eq 'All' -or $_.LevelDisplayName -eq $Level) } |
            Select-Object -First $Newest -Property TimeCreated, Id, LevelDisplayName, ProviderName, Message
    }
}

function Test-ITNetwork {
    <#
    .SYNOPSIS
        Tests name resolution and connections from a device to the services its user needs.
    .EXAMPLE
        Test-ITNetwork -ComputerName NS-LT-0072
    .EXAMPLE
        Test-ITNetwork -ComputerName NS-WS-0003 -Target NS-PRT01 -Port 445
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory, ValueFromPipelineByPropertyName)]
        [Alias('Name')]
        [string]$ComputerName,

        [string[]]$Target = @('NS-DC01', 'NS-FS01', 'NS-PRT01', 'hr.northstar.test'),

        [ValidateRange(0, 65535)]
        [int]$Port = 0
    )
    process {
        try {
            $results = Invoke-Command -ComputerName $ComputerName -ErrorAction Stop -ScriptBlock {
                foreach ($t in $using:Target) {
                    $resolved = @(Resolve-DnsName -Name $t -ErrorAction SilentlyContinue).Count -gt 0
                    if ($using:Port -gt 0) {
                        $test = Test-NetConnection -ComputerName $t -Port $using:Port
                        $ok = $test.TcpTestSucceeded
                    }
                    else {
                        $test = Test-NetConnection -ComputerName $t
                        $ok = $test.PingSucceeded
                    }
                    [pscustomobject]@{
                        Source    = $env:COMPUTERNAME
                        Target    = $t
                        Resolved  = $resolved
                        Address   = $test.RemoteAddress
                        Port      = $using:Port
                        Succeeded = [bool]$ok
                    }
                }
            }
        }
        catch {
            Write-ITLog -Level WARN -Message "Test-ITNetwork $ComputerName - $($_.Exception.Message)"
            Write-Error -Message "Can't run tests on $($ComputerName): $($_.Exception.Message)" -Category ConnectionError
            return
        }
        $failed = @($results | Where-Object { -not $_.Succeeded }).Count
        Write-ITLog -Message "Test-ITNetwork $ComputerName - $failed of $(@($results).Count) tests failed"
        $results | Select-Object Source, Target, Resolved, Address, Port, Succeeded
    }
}

function Set-ITRegistry {
    <#
    .SYNOPSIS
        Sets an approved registry value on a device, then reads it back to verify.
    .DESCRIPTION
        Only paths on the toolkit's approved list can be changed (HKLM:\SOFTWARE\Northstar\* by default).
        Values a configuration profile manages come back at the device's next check-in: fix the profile instead.
    .EXAMPLE
        Set-ITRegistry -ComputerName NS-LT-0072 -Path HKLM:\SOFTWARE\Northstar\HRClient -Name TimeoutSeconds -Value 60 -Type DWord -WhatIf
    #>
    [CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'Medium')]
    param(
        [Parameter(Mandatory)][string]$ComputerName,
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)]$Value,
        [ValidateSet('String', 'DWord')][string]$Type = 'String'
    )
    $approved = $false
    foreach ($pattern in $script:ApprovedRegistryPaths) {
        if ($Path -like $pattern) { $approved = $true }
    }
    if (-not $approved) {
        Write-ITLog -Level ERROR -Message "Set-ITRegistry refused on $ComputerName - $Path is not approved"
        Write-Error -Message "$Path isn't on the toolkit's approved list ($($script:ApprovedRegistryPaths -join ', ')). Change it with a configuration profile, or get the path approved." -Category PermissionDenied
        return
    }
    try {
        $before = Invoke-Command -ComputerName $ComputerName -ErrorAction Stop -ScriptBlock {
            Get-ItemPropertyValue -Path $using:Path -Name $using:Name -ErrorAction SilentlyContinue
        }
    }
    catch {
        Write-Error -Message "Can't reach $($ComputerName): $($_.Exception.Message)" -Category ConnectionError
        return
    }
    if (-not $PSCmdlet.ShouldProcess("$ComputerName $Path\$Name", "Set to '$Value' (now '$before')")) { return }
    try {
        Invoke-Command -ComputerName $ComputerName -ErrorAction Stop -ScriptBlock {
            Set-ItemProperty -Path $using:Path -Name $using:Name -Value $using:Value -Type $using:Type -ErrorAction Stop
        }
    }
    catch {
        Write-ITLog -Level ERROR -Message "Set-ITRegistry failed on $ComputerName - $($_.Exception.Message)"
        Write-Error -Message "Couldn't set $Name on $($ComputerName): $($_.Exception.Message)" -Category PermissionDenied
        return
    }
    $after = Invoke-Command -ComputerName $ComputerName -ScriptBlock { Get-ItemPropertyValue -Path $using:Path -Name $using:Name }
    $verified = "$after" -eq "$Value"
    Write-ITLog -Level CHANGE -Message "Set-ITRegistry $ComputerName $Path\$Name from '$before' to '$after' (verified: $verified)"
    [pscustomobject]@{
        ComputerName = $ComputerName
        Path         = $Path
        Name         = $Name
        Before       = $before
        After        = $after
        Verified     = $verified
    }
}

function Test-ITPrinter {
    <#
    .SYNOPSIS
        Checks that a device can print. With -Repair, starts a stopped Print Spooler (an approved action) and checks again.
    .EXAMPLE
        Test-ITPrinter -ComputerName NS-WS-0083
    .EXAMPLE
        Test-ITPrinter -ComputerName NS-WS-0083 -Repair -WhatIf
    #>
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory, ValueFromPipelineByPropertyName)]
        [Alias('Name')]
        [string]$ComputerName,

        [string]$Printer,

        [switch]$Repair
    )
    process {
        try {
            $spooler = Invoke-Command -ComputerName $ComputerName -ErrorAction Stop -ScriptBlock { Get-Service -Name Spooler }
        }
        catch {
            Write-Error -Message "Can't reach $($ComputerName): $($_.Exception.Message)" -Category ConnectionError
            return
        }
        $actions = @()
        if ($Repair -and $spooler.Status -ne 'Running') {
            if ($script:ApprovedServices -notcontains 'Spooler') {
                $actions += 'Not repaired: starting the Print Spooler is not an approved action.'
            }
            elseif ($spooler.StartType -eq 'Disabled') {
                $actions += 'Not repaired: the Print Spooler is disabled, probably by a configuration profile. Check the device''s profiles first.'
            }
            elseif ($PSCmdlet.ShouldProcess($ComputerName, 'Start the Print Spooler')) {
                Invoke-Command -ComputerName $ComputerName -ScriptBlock { Start-Service -Name Spooler }
                Write-ITLog -Level CHANGE -Message "Test-ITPrinter started the Print Spooler on $ComputerName"
                $actions += 'Started the Print Spooler'
                $spooler = Invoke-Command -ComputerName $ComputerName -ScriptBlock { Get-Service -Name Spooler }
            }
        }
        if ($Printer) { $test = Test-LabPrint -ComputerName $ComputerName -Printer $Printer }
        else { $test = Test-LabPrint -ComputerName $ComputerName }
        Write-ITLog -Message "Test-ITPrinter $ComputerName - can print: $($test.Succeeded)"
        [pscustomobject]@{
            ComputerName     = $ComputerName
            SpoolerStatus    = "$($spooler.Status)"
            SpoolerStartType = "$($spooler.StartType)"
            DeviceReady      = $test.DeviceReady
            CanPrint         = $test.Succeeded
            Summary          = $test.Summary
            Actions          = $actions
        }
    }
}

function Get-ITAccountHealth {
    <#
    .SYNOPSIS
        One-line health check for a user account: sign-in state, lockout, password and groups.
    .EXAMPLE
        Get-ITAccountHealth -Identity pshah
    .EXAMPLE
        Get-ADUser -Filter "Department -eq 'Finance'" | Select-Object -ExpandProperty SamAccountName | Get-ITAccountHealth | Where-Object CanSignIn -eq $false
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
    .EXAMPLE
        Get-ITShareAccessReport -Identity dokafor | Format-Table
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [string]$Identity
    )
    Get-SmbShare -CimSession NS-FS01 |
        Where-Object { $_.Name -notlike '*$' } |
        ForEach-Object {
            $result = Test-LabShareAccess -Identity $Identity -Path "\\NS-FS01\$($_.Name)"
            [pscustomobject]@{
                Share  = $_.Name
                Access = $result.EffectiveAccess
            }
        }
}

Export-ModuleMember -Function Get-ITDeviceHealth, Get-ITAppLogs, Test-ITNetwork, Set-ITRegistry, Test-ITPrinter, Get-ITAccountHealth, Get-ITShareAccessReport
`;

export const DEVICE_HEALTH_REPORT_PS1 = String.raw`<#
.SYNOPSIS
    Daily device health report (run by the "Daily device health report" scheduled task).
    Checks laptops with the IT Support Toolkit and writes DeviceHealth-<date>.csv to C:\Lab.
.EXAMPLE
    .\Export-DeviceHealthReport.ps1 -First 10
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 100)]
    [int]$First = 20
)

Import-Module .\ITToolkit.psm1 -Force

$devices = Get-ADComputer -Filter "Name -like 'NS-LT-*'" | Sort-Object Name | Select-Object -First $First -ExpandProperty Name
$results = @($devices | Get-ITDeviceHealth)
$file = 'DeviceHealth-{0}.csv' -f (Get-Date -Format 'yyyyMMdd')
$results |
    Select-Object ComputerName, Status, FreeGB, BitLocker, @{ Name = 'Findings'; Expression = { $_.Findings -join '; ' } }, CheckedAt |
    Export-Csv -Path $file -NoTypeInformation

$attention = @($results | Where-Object Status -ne 'Healthy')
Write-Output ('Checked {0} laptops: {1} healthy, {2} need attention.' -f $results.Count, ($results.Count - $attention.Count), $attention.Count)
Write-Output "Report written to C:\Lab\$file"
`;
