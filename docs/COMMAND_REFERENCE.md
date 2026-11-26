# Command reference

Generated from the interpreter's command table by `bun tools/generate-command-reference.ts`. Do not edit by hand.

Northstar Labs runs a **PowerShell language subset in its own TypeScript interpreter**, inside the browser. It is not Microsoft PowerShell and does not load Microsoft modules.

- **Language** commands are interpreter built-ins that behave like their PowerShell 7 namesakes for the parameters listed.
- **Workspace** commands read and write the virtual `C:\Lab` folder kept in browser storage. Nothing outside `C:\Lab` exists.
- **Simulated** commands mirror the names, parameters, output shape and common errors of the ActiveDirectory and SmbShare modules, but act on the lab's simulated directory. Lab-only commands (`*-Lab*`) have no Microsoft equivalent.

Every command also accepts the common parameters `-ErrorAction`, `-ErrorVariable`, `-OutVariable`, `-Verbose` and `-WarningAction`. Parameters in **bold** are mandatory within their parameter set (so `-Identity` and `-Filter` are alternatives, not both required). In the console, `Get-Help <name> -Examples` shows the examples below.

## PowerShell language and utility cmdlets (interpreter built-ins) (53)

| Command | Module | Synopsis | Parameters |
| --- | --- | --- | --- |
| `Add-Member` | Northstar.Core | Adds a note property to an object. | -MemberType <string> {NoteProperty, AliasProperty, ScriptProperty} -Name <string> -Value <object> -NotePropertyName <string> -NotePropertyValue <object> -NotePropertyMembers <hashtable> -PassThru -Force **-InputObject <object>** |
| `Clear-Host` | Northstar.Core | Clears the console display. | (none) |
| `Clear-Variable` | Northstar.Core | Sets a variable to $null. | **-Name <string[]>** |
| `Compare-Object` | Northstar.Core | Compares two sets of objects. | **-ReferenceObject <object[]>** **-DifferenceObject <object[]>** -Property <object[]> -IncludeEqual -ExcludeDifferent -PassThru |
| `ConvertFrom-Csv` | Northstar.Core | Converts CSV text to objects. | **-InputObject <object[]>** -Delimiter <string> -Header <string[]> |
| `ConvertFrom-Json` | Northstar.Core | Converts JSON text to objects. | **-InputObject <string>** -AsHashtable |
| `ConvertTo-Csv` | Northstar.Core | Converts objects to CSV text. | **-InputObject <object>** -NoTypeInformation -Delimiter <string> |
| `ConvertTo-Json` | Northstar.Core | Converts objects to JSON text. | **-InputObject <object>** -Depth <int> -Compress -AsArray |
| `ConvertTo-SecureString` | Northstar.Core | Creates a SecureString for password parameters. The value stays in memory and is never saved. | **-String <string>** -AsPlainText -Force -Key <object> |
| `Export-ModuleMember` | Northstar.Core | Chooses which functions a module exports. | -Function <string[]> -Variable <string[]> -Alias <string[]> -Cmdlet <string[]> |
| `ForEach-Object` | Northstar.Core | Runs a script block (or reads a member) for each object in the pipeline. | **-Process <object>** -Begin <scriptblock> -End <scriptblock> -ArgumentList <object[]> -InputObject <object> -MemberName <string> |
| `Format-List` | Northstar.Core | Formats output as a list of properties, one per line. | -Property <object[]> -InputObject <object> |
| `Format-Table` | Northstar.Core | Formats output as a table. | -Property <object[]> -InputObject <object> -AutoSize -HideTableHeaders -Wrap -GroupBy <object> |
| `Get-Alias` | Northstar.Core | Lists command aliases. | -Name <string[]> -Definition <string[]> |
| `Get-Command` | Northstar.Core | Lists available commands. Source shows whether a command is a language built-in or a simulated lab command. | -Name <string[]> -Module <string[]> -Verb <string> -Noun <string> -CommandType <string[]> |
| `Get-Credential` | Northstar.Core | Prompts for a credential (not available: the lab never handles credentials). | -Prompt <object> -AsSecureString -Message <object> -UserName <object> |
| `Get-Date` | Northstar.Core | Gets the current lab date and time (or converts a date). | -Date <datetime> -Format <string> -Year <int> -Month <int> -Day <int> -Hour <int> -Minute <int> -Second <int> |
| `Get-ExecutionPolicy` | Northstar.Core | Gets the lab's script execution policy. | -Scope <string> -List |
| `Get-Help` | Northstar.Core | Shows help for a command. | -Name <string> -Full -Examples -Detailed -Parameter <string> |
| `Get-History` | Northstar.Core | Lists commands entered in this console session. | -Count <int> |
| `Get-Member` | Northstar.Core | Lists the properties and methods of objects. | -Name <string[]> -MemberType <string> -InputObject <object> |
| `Get-Module` | Northstar.Core | Lists modules imported into the session (and the built-in ones with -ListAvailable). | -Name <string[]> -ListAvailable |
| `Get-Random` | Northstar.Core | Gets a random number, or random items from a list. | -Maximum <object> -Minimum <object> -InputObject <object> -Count <int> |
| `Get-Variable` | Northstar.Core | Gets variables in the console session. | -Name <string[]> -ValueOnly |
| `Group-Object` | Northstar.Core | Groups objects that have the same property values. | -Property <object[]> -NoElement -AsHashTable -AsString -InputObject <object> |
| `Import-Module` | Northstar.Core | Imports a .psm1 module from C:\Lab into the session. | **-Name <string[]>** -Force -PassThru -Global |
| `Invoke-Expression` | Northstar.Core | Runs a string as PowerShell code inside this console's interpreter. | **-Command <string>** |
| `Measure-Object` | Northstar.Core | Counts objects and calculates sums, averages, minimums and maximums. | -Property <string[]> -Sum -Average -Maximum -Minimum -AllStats -InputObject <object> |
| `New-Alias` | Northstar.Core | Creates an alias for this session. | **-Name <string>** **-Value <string>** |
| `New-Object` | Northstar.Core | Creates an object (PSObject, ArrayList, List, Hashtable). | **-TypeName <string>** -ArgumentList <object[]> -Property <hashtable> |
| `New-TimeSpan` | Northstar.Core | Creates a time interval. | -Start <datetime> -End <datetime> -Days <int> -Hours <int> -Minutes <int> -Seconds <int> |
| `New-Variable` | Northstar.Core | Creates a variable. | **-Name <string>** -Value <object> -Scope <string> -PassThru |
| `Out-Host` | Northstar.Core | Sends objects to the console display. | -InputObject <object> -Paging |
| `Out-Null` | Northstar.Core | Discards its input. | -InputObject <object> |
| `Out-String` | Northstar.Core | Converts objects to the text the console would show. | -InputObject <object> -Stream -Width <int> |
| `Read-Host` | Northstar.Core | Reads input from the console (not available: the console doesn't prompt). | -Prompt <object> -AsSecureString -Message <object> -UserName <object> |
| `Remove-Module` | Northstar.Core | Removes an imported module from the session. | **-Name <string[]>** |
| `Remove-Variable` | Northstar.Core | Removes a variable. | **-Name <string[]>** |
| `Select-Object` | Northstar.Core | Selects properties, or the first/last/unique objects. | -Property <object[]> -ExcludeProperty <string[]> -ExpandProperty <string> -First <int> -Last <int> -Skip <int> -Unique -InputObject <object> |
| `Select-String` | Northstar.Core | Finds text in strings or in files in C:\Lab. | **-Pattern <string[]>** -Path <string[]> -SimpleMatch -CaseSensitive -NotMatch -InputObject <object> |
| `Set-Alias` | Northstar.Core | Creates or changes an alias for this session. | **-Name <string>** **-Value <string>** |
| `Set-ExecutionPolicy` | Northstar.Core | Sets the lab's script execution policy (Restricted blocks .ps1 scripts). | **-ExecutionPolicy <string> {Restricted, AllSigned, RemoteSigned, Unrestricted, Bypass, Default, Undefined}** -Scope <string> -Force -WhatIf -Confirm |
| `Set-Variable` | Northstar.Core | Sets a variable's value. | **-Name <string>** -Value <object> -Scope <string> -PassThru |
| `Sort-Object` | Northstar.Core | Sorts objects by property values. | -Property <object[]> -Descending -Unique -CaseSensitive -Top <int> -Bottom <int> -InputObject <object> |
| `Start-Sleep` | Northstar.Core | Accepted for script compatibility; returns immediately (scripts run synchronously in the browser). | -Seconds <object> -Milliseconds <int> |
| `Where-Object` | Northstar.Core | Filters objects from the pipeline. | **-FilterScript <scriptblock>** **-Property <string>** -Value <object> -EQ -NE -GT -GE -LT -LE -Like -NotLike -Match -NotMatch -Contains -NotContains -In -NotIn -CEQ -CNE -CLike -CMatch -Is -IsNot -Not -InputObject <object> |
| `Write-Debug` | Northstar.Core | Writes a debug message when $DebugPreference is Continue. | **-Message <string>** |
| `Write-Error` | Northstar.Core | Writes a non-terminating error. | -Message <string> -Category <string> -ErrorId <string> -TargetObject <object> -ErrorRecord <object> |
| `Write-Host` | Northstar.Core | Writes text straight to the console, not to the pipeline. | -Object <object> -ForegroundColor <string> {Black, DarkBlue, DarkGreen, DarkCyan, DarkRed, DarkMagenta, DarkYellow, Gray, DarkGray, Blue, Green, Cyan, Red, Magenta, Yellow, White} -BackgroundColor <string> {Black, DarkBlue, DarkGreen, DarkCyan, DarkRed, DarkMagenta, DarkYellow, Gray, DarkGray, Blue, Green, Cyan, Red, Magenta, Yellow, White} -NoNewline -Separator <object> |
| `Write-Information` | Northstar.Core | Writes to the information stream. | **-MessageData <object>** -Tags <string[]> |
| `Write-Output` | Northstar.Core | Writes objects to the pipeline. | **-InputObject <object[]>** -NoEnumerate |
| `Write-Verbose` | Northstar.Core | Writes a verbose message (shown with -Verbose or $VerbosePreference = 'Continue'). | **-Message <string>** |
| `Write-Warning` | Northstar.Core | Writes a warning message. | **-Message <string>** |

## C:\Lab workspace cmdlets (virtual file system in browser storage) (17)

| Command | Module | Synopsis | Parameters |
| --- | --- | --- | --- |
| `Add-Content` | Northstar.Workspace | Appends text to a file in C:\Lab. | **-Path <string>** -Value <object[]> -NoNewline -Force -WhatIf -Confirm |
| `Copy-Item` | Northstar.Workspace | Copies a file within C:\Lab. | **-Path <string>** **-Destination <string>** -Force |
| `Export-Csv` | Northstar.Workspace | Saves objects to a CSV file in C:\Lab. | **-Path <string>** **-InputObject <object>** -NoTypeInformation -Append -Delimiter <string> -Force |
| `Get-ChildItem` | Northstar.Workspace | Lists files in the lab workspace (C:\Lab). | -Path <string[]> -Filter <string> -Name -File -Recurse -Include <string[]> |
| `Get-Content` | Northstar.Workspace | Reads a file in C:\Lab line by line. | **-Path <string[]>** -TotalCount <int> -Tail <int> -Raw |
| `Get-Item` | Northstar.Workspace | Gets a file in C:\Lab. | **-Path <string[]>** |
| `Get-Location` | Northstar.Workspace | Gets the current location (always C:\Lab here). | (none) |
| `Import-Csv` | Northstar.Workspace | Reads a CSV file in C:\Lab as objects. | **-Path <string>** -Delimiter <string> -Header <string[]> |
| `Join-Path` | Northstar.Workspace | Combines a path and a child path. | **-Path <string>** **-ChildPath <string>** |
| `New-Item` | Northstar.Workspace | Creates a file in C:\Lab. | **-Path <string>** -Name <string> -ItemType <string> -Value <object> -Force |
| `Out-File` | Northstar.Workspace | Saves the console text of objects to a file in C:\Lab. | **-FilePath <string>** -InputObject <object> -Append -Encoding <string> -Width <int> -NoNewline -Force |
| `Remove-Item` | Northstar.Workspace | Deletes a file in C:\Lab. | **-Path <string[]>** -Force -Recurse -WhatIf -Confirm |
| `Rename-Item` | Northstar.Workspace | Renames a file in C:\Lab. | **-Path <string>** **-NewName <string>** -Force |
| `Set-Content` | Northstar.Workspace | Writes text to a file in C:\Lab, replacing its contents. | **-Path <string>** -Value <object[]> -NoNewline -Force -WhatIf -Confirm |
| `Set-Location` | Northstar.Workspace | Changes location. Only C:\Lab exists in the lab workspace. | -Path <string> |
| `Split-Path` | Northstar.Workspace | Returns part of a path. | **-Path <string>** -Leaf -Parent -Extension -LeafBase |
| `Test-Path` | Northstar.Workspace | Checks whether a path exists in C:\Lab. | **-Path <string[]>** |

## Simulated enterprise cmdlets (act on the Northstar lab model) (227)

| Command | Module | Synopsis | Parameters |
| --- | --- | --- | --- |
| `Set-ADComputer` | ActiveDirectory | Changes a computer account's managedBy (device owner) and description. | **-Identity <object>** -ManagedBy <object> -Description <object> -PassThru -WhatIf -Confirm |
| `Get-ADSyncRunProfileResult` | ADSync | Shows recent sync run history (newest first). | -NumberRequested <int> |
| `Get-ADSyncScheduler` | ADSync | Shows the Entra Connect sync scheduler: interval, next run and whether it's enabled. | (none) |
| `Set-ADSyncScheduler` | ADSync | Turns the sync scheduler on or off, or changes its interval (30 minutes minimum). | -SyncCycleEnabled <bool> -CustomizedSyncCycleInterval <timespan> -WhatIf -Confirm |
| `Start-ADSyncSyncCycle` | ADSync | Starts an Entra Connect sync cycle (Delta or Initial) on NS-SYNC01. | -PolicyType <string> {Delta, Initial} -WhatIf -Confirm |
| `Connect-AzAccount` | Az.Accounts | Signs the console in to Azure as the acting persona's cloud account and selects its subscription. | -Tenant <string> -Subscription <string> -UseDeviceAuthentication |
| `Disconnect-AzAccount` | Az.Accounts | Signs the console out of Azure. | (none) |
| `Get-AzContext` | Az.Accounts | Shows the Azure context: account, tenant and subscription. | (none) |
| `Get-AzSubscription` | Az.Accounts | Lists the subscriptions the signed-in account can access. | (none) |
| `Get-AzDisk` | Az.Compute | Gets managed disks, attached or not. | -ResourceGroupName <string> -DiskName <string> |
| `Get-AzVM` | Az.Compute | Gets virtual machines; -Status adds the power state. | -ResourceGroupName <string> -Name <string> -Status |
| `Get-AzVMUsage` | Az.Compute | Shows compute quota usage in a region (Total Regional vCPUs). | **-Location <string>** |
| `New-AzVM` | Az.Compute | Creates a virtual machine with the simple parameter set, creating missing networking (VNet, subnet, NSG, public IP) as Azure does. | **-Name <string>** **-ResourceGroupName <string>** -Location <string> -Image <string> -Size <string> **-Credential <object>** -VirtualNetworkName <string> -SubnetName <string> -SecurityGroupName <string> -PublicIpAddressName <string> -OpenPorts <object[]> -VM <object> -WhatIf -Confirm |
| `Remove-AzDisk` | Az.Compute | Deletes a managed disk. Azure refuses while something still uses it. | **-Name <string>** **-ResourceGroupName <string>** -Force -WhatIf -Confirm |
| `Remove-AzVM` | Az.Compute | Deletes a virtual machine (its NIC, disk and public IP stay). Azure refuses while something still uses it. | **-Name <string>** **-ResourceGroupName <string>** -Force -WhatIf -Confirm |
| `Restart-AzVM` | Az.Compute | Restarts a running virtual machine. | **-ResourceGroupName <string>** **-Name <string>** -WhatIf -Confirm |
| `Start-AzVM` | Az.Compute | Starts a virtual machine. | **-ResourceGroupName <string>** **-Name <string>** -WhatIf -Confirm |
| `Stop-AzVM` | Az.Compute | Stops a virtual machine (deallocates it unless -StayProvisioned). | **-ResourceGroupName <string>** **-Name <string>** -StayProvisioned -Force -WhatIf -Confirm |
| `Get-AzActivityLog` | Az.Monitor | Reads the subscription's activity log: who changed what, and whether it worked (newest first). | -ResourceGroupName <string> -ResourceId <string> -StartTime <datetime> -EndTime <datetime> -Caller <string> -Status <string> -MaxRecord <int> |
| `Add-AzNetworkSecurityRuleConfig` | Az.Network | Adds a rule to an NSG object in memory. Save it with Set-AzNetworkSecurityGroup. | **-NetworkSecurityGroup <object>** **-Name <string>** -Description <string> -Protocol <string> {Tcp, Udp, Icmp, *} -SourcePortRange <string[]> -DestinationPortRange <string[]> -SourceAddressPrefix <string[]> -DestinationAddressPrefix <string[]> -Access <string> {Allow, Deny} -Priority <int> -Direction <string> {Inbound, Outbound} |
| `Add-AzVirtualNetworkSubnetConfig` | Az.Network | Adds a subnet to a virtual network object in memory; Set-AzVirtualNetwork saves it. | **-VirtualNetwork <object>** **-Name <string>** **-AddressPrefix <string[]>** -NetworkSecurityGroup <object> -NetworkSecurityGroupId <string> |
| `Get-AzEffectiveNetworkSecurityGroup` | Az.Network | Shows the NSG rules in effect on a network interface (subnet and NIC NSGs), in processing order. | **-NetworkInterfaceName <string>** **-ResourceGroupName <string>** |
| `Get-AzNetworkInterface` | Az.Network | Gets network interfaces: private IP, subnet, public IP and NSG. | -Name <string> -ResourceGroupName <string> |
| `Get-AzNetworkSecurityGroup` | Az.Network | Gets network security groups (NSGs) and their rules. | -Name <string> -ResourceGroupName <string> |
| `Get-AzNetworkSecurityRuleConfig` | Az.Network | Reads rules from an NSG object (custom rules, or the default rules with -DefaultRules). | **-NetworkSecurityGroup <object>** -Name <string> -DefaultRules |
| `Get-AzPublicIpAddress` | Az.Network | Gets public IP addresses and what they're attached to. | -Name <string> -ResourceGroupName <string> |
| `Get-AzVirtualNetwork` | Az.Network | Gets virtual networks, their address space and subnets. | -Name <string> -ResourceGroupName <string> |
| `New-AzNetworkInterface` | Az.Network | Creates a network interface in a subnet, optionally with a public IP and its own NSG. | **-Name <string>** **-ResourceGroupName <string>** **-Location <string>** **-SubnetId <string>** -PublicIpAddressId <string> -NetworkSecurityGroupId <string> -PrivateIpAddress <string> -Tag <hashtable> -WhatIf -Confirm |
| `New-AzNetworkSecurityGroup` | Az.Network | Creates a network security group with optional rules. | **-Name <string>** **-ResourceGroupName <string>** **-Location <string>** -SecurityRules <object[]> -Tag <hashtable> -Force -WhatIf -Confirm |
| `New-AzNetworkSecurityRuleConfig` | Az.Network | Creates a security rule configuration (in memory) for New-AzNetworkSecurityGroup. | **-Name <string>** -Description <string> -Protocol <string> {Tcp, Udp, Icmp, *} -SourcePortRange <string[]> -DestinationPortRange <string[]> -SourceAddressPrefix <string[]> -DestinationAddressPrefix <string[]> -Access <string> {Allow, Deny} -Priority <int> -Direction <string> {Inbound, Outbound} |
| `New-AzPublicIpAddress` | Az.Network | Creates a Standard public IP address (static). | **-Name <string>** **-ResourceGroupName <string>** **-Location <string>** -Sku <string> {Standard, Basic} -AllocationMethod <string> {Static, Dynamic} -Tag <hashtable> -WhatIf -Confirm |
| `New-AzVirtualNetwork` | Az.Network | Creates a virtual network with an address space and subnets. | **-Name <string>** **-ResourceGroupName <string>** **-Location <string>** **-AddressPrefix <string[]>** -Subnet <object[]> -Tag <hashtable> -Force -WhatIf -Confirm |
| `New-AzVirtualNetworkSubnetConfig` | Az.Network | Creates a subnet configuration (in memory) for New-AzVirtualNetwork. | **-Name <string>** **-AddressPrefix <string[]>** -NetworkSecurityGroup <object> -NetworkSecurityGroupId <string> |
| `Remove-AzNetworkInterface` | Az.Network | Deletes a network interface. Azure refuses while something still uses it. | **-Name <string>** **-ResourceGroupName <string>** -Force -WhatIf -Confirm |
| `Remove-AzNetworkSecurityGroup` | Az.Network | Deletes a network security group. Azure refuses while something still uses it. | **-Name <string>** **-ResourceGroupName <string>** -Force -WhatIf -Confirm |
| `Remove-AzNetworkSecurityRuleConfig` | Az.Network | Removes a rule from an NSG object in memory. Save it with Set-AzNetworkSecurityGroup. | **-NetworkSecurityGroup <object>** **-Name <string>** |
| `Remove-AzPublicIpAddress` | Az.Network | Deletes a public IP address. Azure refuses while something still uses it. | **-Name <string>** **-ResourceGroupName <string>** -Force -WhatIf -Confirm |
| `Remove-AzVirtualNetwork` | Az.Network | Deletes a virtual network. Azure refuses while something still uses it. | **-Name <string>** **-ResourceGroupName <string>** -Force -WhatIf -Confirm |
| `Remove-AzVirtualNetworkSubnetConfig` | Az.Network | Removes a subnet from a virtual network object in memory; Set-AzVirtualNetwork saves it. | **-VirtualNetwork <object>** **-Name <string>** |
| `Set-AzNetworkSecurityGroup` | Az.Network | Saves an NSG object (PUT): its rule list replaces the one in Azure. | **-NetworkSecurityGroup <object>** -WhatIf -Confirm |
| `Set-AzNetworkSecurityRuleConfig` | Az.Network | Changes a rule on an NSG object in memory. Save it with Set-AzNetworkSecurityGroup. | **-NetworkSecurityGroup <object>** **-Name <string>** -Description <string> -Protocol <string> {Tcp, Udp, Icmp, *} -SourcePortRange <string[]> -DestinationPortRange <string[]> -SourceAddressPrefix <string[]> -DestinationAddressPrefix <string[]> -Access <string> {Allow, Deny} -Priority <int> -Direction <string> {Inbound, Outbound} |
| `Set-AzVirtualNetwork` | Az.Network | Saves a changed virtual network object (address space and subnets). | **-VirtualNetwork <object>** -WhatIf -Confirm |
| `Test-AzNetworkWatcherIPFlow` | Az.Network | Network Watcher IP flow verify: would this inbound packet be allowed, and by which rule? | -Location <string> -NetworkWatcherName <string> -ResourceGroupName <string> **-TargetVirtualMachineId <string>** **-Direction <string> {Inbound, Outbound}** **-Protocol <string> {TCP, UDP}** -LocalIPAddress <string> **-LocalPort <string>** **-RemoteIPAddress <string>** -RemotePort <string> |
| `Get-AzPolicyState` | Az.PolicyInsights | Shows compliance results for Azure Policy (Audit and Deny policies). | -ResourceGroupName <string> -Filter <string> -Top <int> |
| `Get-AzPolicyAssignment` | Az.Resources | Lists Azure Policy assignments and their effects. | -Name <string> |
| `Get-AzResource` | Az.Resources | Lists resources you can read, by resource group, name or type. | -ResourceGroupName <string> -Name <string> -ResourceType <string> -ResourceId <string> |
| `Get-AzResourceGroup` | Az.Resources | Gets resource groups you can read. | -Name <string> -Location <string> -Tag <hashtable> |
| `Get-AzResourceGroupDeployment` | Az.Resources | Lists the deployments recorded for a resource group (newest first), or one deployment by name. | **-ResourceGroupName <string>** -Name <string> |
| `Get-AzResourceGroupDeploymentWhatIfResult` | Az.Resources | Runs a what-if for a Bicep deployment and returns the predicted changes as objects (and prints the formatted result). | **-ResourceGroupName <string>** **-TemplateFile <string>** -Name <string> -TemplateParameterObject <hashtable> -TemplateParameterFile <string> -Mode <string> {Incremental, Complete} |
| `Get-AzResourceLock` | Az.Resources | Lists resource locks (CanNotDelete, ReadOnly) at or under a scope. | -ResourceGroupName <string> -LockName <string> -Scope <string> |
| `Get-AzRoleAssignment` | Az.Resources | Lists Azure role assignments at a scope, including inherited ones. | -ResourceGroupName <string> -Scope <string> -SignInName <string> -ObjectId <string> -RoleDefinitionName <string> |
| `Get-AzRoleDefinition` | Az.Resources | Lists Azure RBAC role definitions and their actions. | -Name <string> |
| `New-AzResourceGroup` | Az.Resources | Creates a resource group (Azure Policy may require tags or locations). | **-Name <string>** **-Location <string>** -Tag <hashtable> -Force -WhatIf -Confirm |
| `New-AzResourceGroupDeployment` | Az.Resources | Deploys a Bicep file from C:\Lab to a resource group, or previews the changes with -WhatIf. | **-ResourceGroupName <string>** **-TemplateFile <string>** -Name <string> -TemplateParameterObject <hashtable> -TemplateParameterFile <string> -Mode <string> {Incremental, Complete} -Force -WhatIf -Confirm |
| `New-AzResourceLock` | Az.Resources | Locks a resource group or resource against deletion (CanNotDelete) or any change (ReadOnly). | **-LockName <string>** **-LockLevel <string> {CanNotDelete, ReadOnly}** -ResourceGroupName <string> -Scope <string> -LockNotes <string> -Force -WhatIf -Confirm |
| `New-AzRoleAssignment` | Az.Resources | Assigns an Azure role to a user or group at a scope. | -SignInName <string> -ObjectId <string> -GroupName <string> **-RoleDefinitionName <string>** -ResourceGroupName <string> -Scope <string> -WhatIf -Confirm |
| `Remove-AzResource` | Az.Resources | Deletes a resource by ID. Dependencies and locks are enforced as in Azure. | **-ResourceId <string>** -Force -WhatIf -Confirm |
| `Remove-AzResourceGroup` | Az.Resources | Deletes a resource group and everything in it (resource locks block this). | **-Name <string>** -Force -WhatIf -Confirm |
| `Remove-AzResourceLock` | Az.Resources | Removes a resource lock (Owner or User Access Administrator). | -LockId <string> -LockName <string> -ResourceGroupName <string> -Scope <string> -Force -WhatIf -Confirm |
| `Remove-AzRoleAssignment` | Az.Resources | Removes an Azure role assignment. | -SignInName <string> -ObjectId <string> -GroupName <string> **-RoleDefinitionName <string>** -ResourceGroupName <string> -Scope <string> -WhatIf -Confirm |
| `Set-AzResourceGroup` | Az.Resources | Replaces a resource group's tags. | **-Name <string>** **-Tag <hashtable>** -WhatIf -Confirm |
| `Test-AzResourceGroupDeployment` | Az.Resources | Validates a Bicep deployment without deploying it: compile errors, missing parameters and permission problems. | **-ResourceGroupName <string>** **-TemplateFile <string>** -Name <string> -TemplateParameterObject <hashtable> -TemplateParameterFile <string> -Mode <string> {Incremental, Complete} |
| `Add-AzStorageAccountNetworkRule` | Az.Storage | Allows public IP addresses or ranges through a storage account's firewall. | **-ResourceGroupName <string>** **-Name <string>** **-IPAddressOrRange <string[]>** -WhatIf -Confirm |
| `Get-AzStorageAccount` | Az.Storage | Gets storage accounts. | -ResourceGroupName <string> -Name <string> |
| `Get-AzStorageAccountNetworkRuleSet` | Az.Storage | Shows a storage account's firewall: default action, IP rules and virtual network rules. | **-ResourceGroupName <string>** **-Name <string>** |
| `New-AzStorageAccount` | Az.Storage | Creates a storage account (names are global across Azure: 3-24 lower-case letters and digits). | **-ResourceGroupName <string>** **-Name <string>** **-Location <string>** **-SkuName <string>** -Kind <string> -WhatIf -Confirm |
| `Remove-AzStorageAccount` | Az.Storage | Deletes a storage account and all its data. | **-ResourceGroupName <string>** **-Name <string>** -Force -WhatIf -Confirm |
| `Remove-AzStorageAccountNetworkRule` | Az.Storage | Stops allowing public IP addresses or ranges through a storage account's firewall. | **-ResourceGroupName <string>** **-Name <string>** **-IPAddressOrRange <string[]>** -WhatIf -Confirm |
| `Set-AzStorageAccount` | Az.Storage | Changes a storage account's public blob access or minimum TLS version. | **-ResourceGroupName <string>** **-Name <string>** -AllowBlobPublicAccess <bool> -MinimumTlsVersion <string> {TLS1_0, TLS1_1, TLS1_2} -WhatIf -Confirm |
| `Update-AzStorageAccountNetworkRuleSet` | Az.Storage | Sets the storage firewall's default action (Allow all networks, or Deny except rules). | **-ResourceGroupName <string>** **-Name <string>** **-DefaultAction <string> {Allow, Deny}** -WhatIf -Confirm |
| `Get-BitLockerVolume` | BitLocker | Shows BitLocker encryption and protection status of C:. | -MountPoint <object[]> |
| `Resume-BitLocker` | BitLocker | Resumes suspended BitLocker protection on C:. | **-MountPoint <object[]>** -WhatIf -Confirm |
| `Suspend-BitLocker` | BitLocker | Suspends BitLocker protection on C: for a number of restarts (0 = until resumed). | **-MountPoint <object[]>** -RebootCount <int> -WhatIf -Confirm |
| `Get-CimInstance` | CimCmdlets | Reads hardware and software inventory (Win32_OperatingSystem, Win32_ComputerSystem, Win32_LogicalDisk, Win32_BIOS, Win32_Product, Win32_QuickFixEngineering). | **-ClassName <string>** -Filter <string> -ComputerName <object[]> -Namespace <string> |
| `Get-MpComputerStatus` | Defender | Shows Microsoft Defender Antivirus status: real-time protection and security intelligence age. | (none) |
| `Set-MpPreference` | Defender | Changes Microsoft Defender settings (the lab models -DisableRealtimeMonitoring). | -DisableRealtimeMonitoring <object> -WhatIf -Confirm |
| `Start-MpScan` | Defender | Runs a Microsoft Defender scan (QuickScan or FullScan). | -ScanType <string> |
| `Update-MpSignature` | Defender | Updates Microsoft Defender security intelligence. | -UpdateSource <string> |
| `Delete-DeliveryOptimizationCache` | DeliveryOptimization | Deletes the Delivery Optimization cache (downloaded update and app content) to free disk space. | -Force -SkipFilesInUse -IncludePinnedFiles -WhatIf -Confirm |
| `Get-DeliveryOptimizationPerfSnap` | DeliveryOptimization | Shows Delivery Optimization's cache size and download mode. | (none) |
| `Add-MgApplicationPassword` | Microsoft.Graph.Applications | Adds a client secret to an app registration. The secret value is shown once, in SecretText. | **-ApplicationId <string>** -PasswordCredential <hashtable> -WhatIf -Confirm |
| `Get-MgApplication` | Microsoft.Graph.Applications | Lists app registrations and their client secrets' expiry dates. | -ApplicationId <string> -Filter <string> |
| `Get-MgServicePrincipal` | Microsoft.Graph.Applications | Lists enterprise applications (service principals), including whether assignment is required. | -ServicePrincipalId <string> -Filter <string> |
| `Remove-MgApplicationPassword` | Microsoft.Graph.Applications | Removes a client secret from an app registration by its KeyId. | **-ApplicationId <string>** **-KeyId <string>** -WhatIf -Confirm |
| `Connect-MgGraph` | Microsoft.Graph.Authentication | Signs the console in to Microsoft Graph as the acting persona's cloud account, with delegated scopes. | -Scopes <string[]> -NoWelcome -TenantId <string> -ContextScope <string> {CurrentUser, Process} |
| `Disconnect-MgGraph` | Microsoft.Graph.Authentication | Signs the console out of Microsoft Graph. | (none) |
| `Get-MgContext` | Microsoft.Graph.Authentication | Shows the Microsoft Graph session: account, tenant and delegated scopes. | (none) |
| `Invoke-MgGraphRequest` | Microsoft.Graph.Authentication | Sends a raw HTTP request to the simulated Microsoft Graph with this console's Graph session (Connect-MgGraph first). | **-Uri <string>** -Method <string> {GET, POST, PATCH, PUT, DELETE} -Body <object> -Headers <hashtable> -OutputType <string> {HashTable, PSObject, Json, HttpResponseMessage} -ContentType <string> |
| `Get-MgBetaDeviceManagementDeviceHealthScript` | Microsoft.Graph.Beta.DeviceManagement | Lists remediations and platform scripts (the lab lists both). | -DeviceHealthScriptId <string> |
| `Get-MgBetaDeviceManagementDeviceHealthScriptDeviceRunState` | Microsoft.Graph.Beta.DeviceManagement | Shows the last result of a script or remediation on each device in scope. | **-DeviceHealthScriptId <string>** -Filter <string> -Top <int> -All |
| `Initialize-MgBetaDeviceManagementManagedDeviceOnDemandProactiveRemediation` | Microsoft.Graph.Beta.DeviceManagement | Runs a remediation (device health script) on one device now: detection, remediation if needed, detection again. | **-ManagedDeviceId <string>** **-ScriptPolicyId <string>** -PassThru -WhatIf -Confirm |
| `Get-MgDeviceManagementDeviceCompliancePolicy` | Microsoft.Graph.DeviceManagement | Lists Intune compliance policies. | -DeviceCompliancePolicyId <string> |
| `Get-MgDeviceManagementDeviceConfiguration` | Microsoft.Graph.DeviceManagement | Lists Intune configuration profiles with their assignments and current version. | -DeviceConfigurationId <string> |
| `Get-MgDeviceManagementManagedDevice` | Microsoft.Graph.DeviceManagement | Lists Intune managed devices (or one by -ManagedDeviceId; the lab also accepts the device name). | -ManagedDeviceId <string> -Filter <string> -Top <int> -All -Property <string[]> |
| `Get-MgDeviceManagementManagedDeviceCompliancePolicyState` | Microsoft.Graph.DeviceManagement | Shows each compliance setting's result on a device (as of its last check-in). | **-ManagedDeviceId <string>** |
| `Invoke-MgScanDeviceManagementManagedDeviceWindowsDefender` | Microsoft.Graph.DeviceManagement | Runs a Microsoft Defender scan on a device (-QuickScan, or a full scan). | **-ManagedDeviceId <string>** -QuickScan -PassThru -WhatIf -Confirm |
| `Restart-MgDeviceManagementManagedDeviceNow` | Microsoft.Graph.DeviceManagement | Restarts a managed device. | **-ManagedDeviceId <string>** -PassThru -WhatIf -Confirm |
| `Sync-MgDeviceManagementManagedDevice` | Microsoft.Graph.DeviceManagement | Asks a device to check in with Intune now (profiles, apps, compliance, scripts). | **-ManagedDeviceId <string>** -PassThru -WhatIf -Confirm |
| `Update-MgDeviceManagementManagedDeviceWindowsDefenderSignature` | Microsoft.Graph.DeviceManagement | Updates Microsoft Defender security intelligence on a device. | **-ManagedDeviceId <string>** -PassThru -WhatIf -Confirm |
| `Get-MgDeviceAppManagementMobileApp` | Microsoft.Graph.Devices.CorporateManagement | Lists apps deployed with Intune, with assignments and install counts. | -MobileAppId <string> |
| `Get-MgGroup` | Microsoft.Graph.Groups | Gets Entra ID groups (synced from AD or cloud-only). | -GroupId <string> -Filter <string> -Property <string[]> -Top <int> -All |
| `Get-MgGroupMember` | Microsoft.Graph.Groups | Lists a group's direct members (users or groups) as directory objects. | **-GroupId <string>** -Top <int> -All |
| `New-MgGroupMember` | Microsoft.Graph.Groups | Adds a user or group to a cloud group. | **-GroupId <string>** **-DirectoryObjectId <string>** -WhatIf -Confirm |
| `Remove-MgGroupMemberDirectoryObjectByRef` | Microsoft.Graph.Groups | Removes a member from a cloud group. | **-GroupId <string>** **-DirectoryObjectId <string>** -WhatIf -Confirm |
| `Get-MgDirectoryDeletedItemAsUser` | Microsoft.Graph.Identity.DirectoryManagement | Lists deleted users that can still be restored. | -DirectoryObjectId <string> |
| `Get-MgDirectoryRole` | Microsoft.Graph.Identity.DirectoryManagement | Lists activated directory roles (roles with at least one member). | -DirectoryRoleId <string> -Filter <string> |
| `Get-MgDirectoryRoleMember` | Microsoft.Graph.Identity.DirectoryManagement | Lists the members of an activated directory role. | **-DirectoryRoleId <string>** |
| `Get-MgOrganization` | Microsoft.Graph.Identity.DirectoryManagement | Gets the tenant: name, id, verified domains and directory sync status. | (none) |
| `Get-MgSubscribedSku` | Microsoft.Graph.Identity.DirectoryManagement | Lists the tenant's licence subscriptions with seats used. | (none) |
| `Restore-MgDirectoryDeletedItem` | Microsoft.Graph.Identity.DirectoryManagement | Restores a deleted cloud-only user. | **-DirectoryObjectId <string>** -WhatIf -Confirm |
| `Get-MgIdentityConditionalAccessPolicy` | Microsoft.Graph.Identity.SignIns | Lists Conditional Access policies and their conditions. | -ConditionalAccessPolicyId <string> -Filter <string> |
| `Get-MgUserAuthenticationMethod` | Microsoft.Graph.Identity.SignIns | Lists a user's registered authentication methods (password, Authenticator, phone, FIDO2). | **-UserId <string>** |
| `Update-MgIdentityConditionalAccessPolicy` | Microsoft.Graph.Identity.SignIns | Changes a Conditional Access policy's state (enabled, disabled or report-only). | **-ConditionalAccessPolicyId <string>** **-State <string> {enabled, disabled, enabledForReportingButNotEnforced}** -WhatIf -Confirm |
| `Get-MgAuditLogSignIn` | Microsoft.Graph.Reports | Reads the Entra ID sign-in log (newest first). | -SignInId <string> -Filter <string> -Top <int> -All |
| `Get-MgUser` | Microsoft.Graph.Users | Gets Entra ID users: one by id or UPN, or a filtered list. | -UserId <string> -Filter <string> -Search <string> -Property <string[]> -Top <int> -All -ConsistencyLevel <string> {eventual} |
| `Get-MgUserLicenseDetail` | Microsoft.Graph.Users | Lists a user's active licences and their service plans. | **-UserId <string>** |
| `Get-MgUserMemberOf` | Microsoft.Graph.Users | Lists the groups and directory roles a user is a direct member of. | **-UserId <string>** -All |
| `New-MgUser` | Microsoft.Graph.Users | Creates a cloud-only Entra ID user. | **-DisplayName <string>** **-UserPrincipalName <string>** **-MailNickname <string>** -AccountEnabled **-PasswordProfile <hashtable>** -UsageLocation <string> -Department <string> -JobTitle <string> -WhatIf -Confirm |
| `Remove-MgUser` | Microsoft.Graph.Users | Deletes a cloud-only user (restorable for 30 days). | **-UserId <string>** -PassThru -WhatIf -Confirm |
| `Set-MgUserLicense` | Microsoft.Graph.Users | Adds or removes direct licence assignments for a user. | **-UserId <string>** **-AddLicenses <object[]>** **-RemoveLicenses <object[]>** -WhatIf -Confirm |
| `Update-MgUser` | Microsoft.Graph.Users | Changes an Entra ID user's properties, or resets a cloud-only user's password with -PasswordProfile. | **-UserId <string>** -DisplayName <string> -JobTitle <string> -Department <string> -OfficeLocation <string> -UsageLocation <string> -AccountEnabled <bool> -PasswordProfile <hashtable> -PassThru -WhatIf -Confirm |
| `Revoke-MgUserSignInSession` | Microsoft.Graph.Users.Actions | Invalidates a user's refresh tokens and session cookies, so apps ask them to sign in again. | **-UserId <string>** -WhatIf -Confirm |
| `Get-HotFix` | Microsoft.PowerShell.Management | Lists installed Windows updates (hotfixes). | -Id <string[]> -ComputerName <object[]> |
| `Get-ItemProperty` | Microsoft.PowerShell.Management | Gets the values of a registry key (HKLM:) on the computer the command runs on. | **-Path <string[]>** -Name <string[]> |
| `Get-ItemPropertyValue` | Microsoft.PowerShell.Management | Gets one registry value's data. | **-Path <string[]>** **-Name <string[]>** |
| `New-ItemProperty` | Microsoft.PowerShell.Management | Creates a registry value (HKLM:) on the computer the command runs on. | **-Path <string[]>** **-Name <string>** -Value <object> -PropertyType <string> -Force -WhatIf -Confirm |
| `Remove-ItemProperty` | Microsoft.PowerShell.Management | Deletes a registry value (HKLM:) on the computer the command runs on. | **-Path <string[]>** **-Name <string[]>** -Force -WhatIf -Confirm |
| `Restart-Computer` | Microsoft.PowerShell.Management | Restarts a computer: staged updates finish, BitLocker's reboot count runs down, automatic services start. | -ComputerName <object[]> -Force -Wait -WhatIf -Confirm |
| `Set-ItemProperty` | Microsoft.PowerShell.Management | Sets a registry value (HKLM:) on the computer the command runs on. | **-Path <string[]>** **-Name <string>** -Value <object> -Type <string> -PassThru -Force -WhatIf -Confirm |
| `Add-ADGroupMember` | Northstar.ActiveDirectory | Adds users, computers or groups to a group. | **-Identity <object>** **-Members <object[]>** -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Add-ADPrincipalGroupMembership` | Northstar.ActiveDirectory | Adds one account to several groups. | **-Identity <object>** **-MemberOf <object[]>** -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Clear-ADAccountExpiration` | Northstar.ActiveDirectory | Removes an account's expiry date. | **-Identity <object>** -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Disable-ADAccount` | Northstar.ActiveDirectory | Disables an Active Directory user or computer account. | **-Identity <object>** -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Enable-ADAccount` | Northstar.ActiveDirectory | Enables an Active Directory user or computer account. | **-Identity <object>** -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Get-ADComputer` | Northstar.ActiveDirectory | Gets one or more Active Directory computers. | **-Identity <object>** **-Filter <object>** **-LDAPFilter <string>** -Properties <string[]> -SearchBase <string> -SearchScope <string> {Base, OneLevel, Subtree} -ResultSetSize <int> -Server <string> -Credential <object> -AuthType <string> |
| `Get-ADDefaultDomainPasswordPolicy` | Northstar.ActiveDirectory | Gets the domain password and lockout policy. | -Identity <object> -Server <string> -Credential <object> -AuthType <string> |
| `Get-ADDomain` | Northstar.ActiveDirectory | Gets the domain's settings. | -Identity <object> -Server <string> -Credential <object> -AuthType <string> |
| `Get-ADDomainController` | Northstar.ActiveDirectory | Gets domain controllers, or finds one the way Windows does (-Discover: DNS SRV lookup, then a reachable DC). | -Identity <string> -Filter <object> -Discover -Service <string[]> -Server <string> |
| `Get-ADGroup` | Northstar.ActiveDirectory | Gets one or more Active Directory groups. | **-Identity <object>** **-Filter <object>** **-LDAPFilter <string>** -Properties <string[]> -SearchBase <string> -SearchScope <string> {Base, OneLevel, Subtree} -ResultSetSize <int> -Server <string> -Credential <object> -AuthType <string> |
| `Get-ADGroupMember` | Northstar.ActiveDirectory | Lists the members of a group (with -Recursive, the users and computers in nested groups too). | **-Identity <object>** -Recursive -Server <string> -Credential <object> -AuthType <string> |
| `Get-ADOrganizationalUnit` | Northstar.ActiveDirectory | Gets organisational units. | **-Identity <object>** **-Filter <object>** -SearchBase <string> -SearchScope <string> {Base, OneLevel, Subtree} -Properties <string[]> -Server <string> -Credential <object> -AuthType <string> |
| `Get-ADPrincipalGroupMembership` | Northstar.ActiveDirectory | Lists the groups a user, computer or group is a direct member of (including its primary group). | **-Identity <object>** -Server <string> -Credential <object> -AuthType <string> |
| `Get-ADUser` | Northstar.ActiveDirectory | Gets one or more Active Directory users. | **-Identity <object>** **-Filter <object>** **-LDAPFilter <string>** -Properties <string[]> -SearchBase <string> -SearchScope <string> {Base, OneLevel, Subtree} -ResultSetSize <int> -Server <string> -Credential <object> -AuthType <string> |
| `Move-ADObject` | Northstar.ActiveDirectory | Moves a user, group or computer to another OU. | **-Identity <object>** **-TargetPath <string>** -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `New-ADGroup` | Northstar.ActiveDirectory | Creates an Active Directory group. | **-Name <string>** **-GroupScope <string> {DomainLocal, Global, Universal}** -GroupCategory <string> {Security, Distribution} -Path <string> -Description <string> -SamAccountName <string> -DisplayName <string> -ManagedBy <object> -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `New-ADOrganizationalUnit` | Northstar.ActiveDirectory | Creates an organisational unit. | **-Name <string>** -Path <string> -Description <string> -ProtectedFromAccidentalDeletion <bool> -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `New-ADUser` | Northstar.ActiveDirectory | Creates an Active Directory user. | **-Name <string>** -Path <string> -GivenName <string> -Surname <string> -DisplayName <string> -Department <string> -Title <string> -Office <string> -Company <string> -City <string> -Manager <object> -EmailAddress <string> -EmployeeID <string> -Description <string> -OfficePhone <string> -UserPrincipalName <string> -SamAccountName <string> -PasswordNeverExpires <bool> -ChangePasswordAtLogon <bool> -Enabled <bool> -AccountPassword <securestring> -AccountExpirationDate <datetime> -PassThru -OtherAttributes <hashtable> -Instance <object> -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Remove-ADComputer` | Northstar.ActiveDirectory | Deletes an Active Directory computer. | **-Identity <object>** -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Remove-ADGroup` | Northstar.ActiveDirectory | Deletes an Active Directory group. | **-Identity <object>** -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Remove-ADGroupMember` | Northstar.ActiveDirectory | Removes members from a group. | **-Identity <object>** **-Members <object[]>** -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Remove-ADPrincipalGroupMembership` | Northstar.ActiveDirectory | Removes one account from several groups. | **-Identity <object>** **-MemberOf <object[]>** -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Remove-ADUser` | Northstar.ActiveDirectory | Deletes an Active Directory user. | **-Identity <object>** -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Search-ADAccount` | Northstar.ActiveDirectory | Finds locked-out, disabled, expired, inactive or password-expired accounts. | **-LockedOut** **-AccountDisabled** **-AccountExpired** **-AccountExpiring** **-AccountInactive** **-PasswordExpired** **-PasswordNeverExpires** -TimeSpan <timespan> -DateTime <datetime> -UsersOnly -ComputersOnly -SearchBase <string> -SearchScope <string> {Base, OneLevel, Subtree} -ResultSetSize <int> -Server <string> -Credential <object> -AuthType <string> |
| `Set-ADAccountExpiration` | Northstar.ActiveDirectory | Sets the date an account expires. | **-Identity <object>** -DateTime <datetime> -TimeSpan <timespan> -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Set-ADAccountPassword` | Northstar.ActiveDirectory | Resets an account's password (checked against the domain policy, never stored). | **-Identity <object>** -NewPassword <securestring> -OldPassword <securestring> -Reset -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Set-ADUser` | Northstar.ActiveDirectory | Changes attributes of an Active Directory user. | **-Identity <object>** -GivenName <string> -Surname <string> -DisplayName <string> -Department <string> -Title <string> -Office <string> -Company <string> -City <string> -Manager <object> -EmailAddress <string> -EmployeeID <string> -Description <string> -OfficePhone <string> -UserPrincipalName <string> -SamAccountName <string> -PasswordNeverExpires <bool> -ChangePasswordAtLogon <bool> -Enabled <bool> -CannotChangePassword <bool> -Replace <hashtable> -Clear <string[]> -Add <hashtable> -Remove <hashtable> -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Unlock-ADAccount` | Northstar.ActiveDirectory | Unlocks a locked-out Active Directory account. | **-Identity <object>** -PassThru -Server <string> -Credential <object> -AuthType <string> -WhatIf -Confirm |
| `Get-WinEvent` | Northstar.Diagnostics | Reads event logs on a computer (System, Application, Security, the firewall log and the DNS server audit log). | -LogName <string[]> -MaxEvents <int> -FilterHashtable <hashtable> -ComputerName <string> -ListLog <string[]> -Oldest |
| `Resolve-DnsName` | Northstar.DnsClient | Looks up a name in DNS from the computer the command runs on. | **-Name <string>** -Type <string> {A, A_AAAA, CNAME, SRV, NS, ANY} -Server <string> |
| `Add-DnsServerResourceRecordA` | Northstar.DnsServer | Adds a static host (A) record to a zone. | **-ZoneName <string>** **-Name <string>** **-IPv4Address <string>** -TimeToLive <object> -ComputerName <string> -PassThru -CreatePtr -AllowUpdateAny -WhatIf -Confirm |
| `Add-DnsServerResourceRecordCName` | Northstar.DnsServer | Adds an alias (CNAME) record to a zone. | **-ZoneName <string>** **-Name <string>** **-HostNameAlias <string>** -TimeToLive <object> -ComputerName <string> -PassThru -WhatIf -Confirm |
| `Get-DnsServerResourceRecord` | Northstar.DnsServer | Lists records in a zone on a DNS server (static and dynamic). | **-ZoneName <string>** -Name <string> -RRType <string> {A, CNAME, SRV, NS} -ComputerName <string> |
| `Get-DnsServerZone` | Northstar.DnsServer | Lists the zones on a DNS server. | -Name <string> -ComputerName <string> |
| `Remove-DnsServerResourceRecord` | Northstar.DnsServer | Removes records from a zone (use -Force to skip the confirmation). | **-ZoneName <string>** **-Name <string>** **-RRType <string> {A, CNAME, SRV, NS}** -RecordData <string> -ComputerName <string> -Force -WhatIf -Confirm |
| `dsregcmd` | Northstar.Lab | Shows the device's join state (dsregcmd /status): domain joined, Microsoft Entra hybrid joined, Intune enrolled. | -Option <string> |
| `Get-LabAuditLog` | Northstar.Lab | Reads the lab's audit log (every change, denial and verification test). | -Last <int> -Actor <string> -Operation <string> -Outcome <string> {Success, Denied, Failed} -Target <string> |
| `Get-LabHrEvent` | Northstar.Lab | Lists joiner, mover and leaver events from the HR system, waiting for the JML assistant. | -Id <string> -Status <string> |
| `Get-LabJmlCheck` | Northstar.Lab | Checks the end state an HR event should leave (account, OU, groups, licence, devices, cloud sessions). | **-Id <string>** |
| `Get-LabJmlPlan` | Northstar.Lab | Shows the steps the JML assistant would take for an HR event (without checking rights; use Invoke-LabJml -WhatIf for that). | **-Id <string>** |
| `Get-LabReport` | Northstar.Lab | Lists the built-in reports, or runs one and returns its rows as objects (pipe to Export-Csv). | -Name <string> -Area <string> -Summary |
| `Get-LabTicket` | Northstar.Lab | Lists service desk tickets. | -Id <string> -Status <string> |
| `Invoke-LabJml` | Northstar.Lab | Runs the JML assistant for an HR event, step by step with your persona's rights. -WhatIf previews the plan and checks each step without changing anything. | **-Id <string>** -WhatIf -Confirm |
| `Read-LabSecret` | Northstar.Lab | Generates a random password that meets the lab's and Azure's complexity rules, as a SecureString you never see. | (none) |
| `Test-LabAzureConnection` | Northstar.Lab | Tests a TCP connection to an Azure VM from the internet, an office, or another VM, and explains the result. | **-VMName <string>** **-Port <int>** -From <string> |
| `Test-LabCloudSignIn` | Northstar.Lab | Simulates a user signing in to a Microsoft 365 app from a location, and shows how Entra ID decided. | **-UserPrincipalName <string>** -Application <string> {exchange, teams, sharepoint, hr, azure, graph} -Location <string> {london, manchester, edinburgh, home, france, us} -ClientApp <string> {browser, modern, eas, legacy} -Device <string> {hybrid, unmanaged} |
| `Test-LabDevice` | Northstar.Lab | Runs device diagnostics: network, DNS registration, services, service accounts, firewall and application dependencies. | -ComputerName <string[]> |
| `Test-LabHrClient` | Northstar.Lab | Runs the Northstar HR Client's connection check on a managed device, as if the user opened it. Recorded in the audit log. | -ComputerName <string> |
| `Test-LabPrint` | Northstar.Lab | Sends a test page from a device: printer mapped, local Print Spooler, connection to the print server, queue. Recorded in the audit log. | -ComputerName <string> -Printer <string> |
| `Test-LabShareAccess` | Northstar.Lab | Works out a user's effective access to a file share, and which groups grant it. | **-Identity <object>** **-Path <string>** |
| `Test-LabSignIn` | Northstar.Lab | Evaluates whether an account could sign in right now, and why not. | **-Identity <object>** |
| `whoami` | Northstar.Lab | Shows the account you're acting as (switch persona in the top bar). | -Groups -Upn -Fqdn -All |
| `Get-LabExercise` | Northstar.Learning | Lists the lab's learning exercises, or shows one exercise's brief, objectives and status. | -Id <string> -Track <string> {powershell, windows-server, identity, az104, sc300, networking, endpoint, troubleshooting, python, iac} -Active |
| `Get-LabExerciseAttempt` | Northstar.Learning | Lists your recorded exercise attempts, newest first. | -Exercise <string> -First <int> |
| `Get-LabExerciseHint` | Northstar.Learning | Shows the next hint for the exercise in progress. In Assessment mode each hint costs points. | -WhatIf -Confirm |
| `Start-LabExercise` | Northstar.Learning | Starts an exercise: applies its starting state, switches to its persona and puts its files in C:\Lab. | **-Id <string>** -Mode <string> {Guided, Assessment} -WhatIf -Confirm |
| `Stop-LabExercise` | Northstar.Learning | Abandons the exercise in progress. The attempt is recorded as abandoned and the lab is left as it is. | -WhatIf -Confirm |
| `Submit-LabExercise` | Northstar.Learning | Finishes the exercise in progress: every criterion is checked against the lab and the attempt is recorded with a review. | -WhatIf -Confirm |
| `Test-LabExercise` | Northstar.Learning | Checks the exercise in progress against the lab's current state, criterion by criterion. | -Full |
| `Get-Service` | Northstar.Management | Gets the services on the computer the command runs on. | -Name <string[]> -DisplayName <string[]> -Exclude <string[]> -DependentServices -RequiredServices |
| `hostname` | Northstar.Management | Shows the name of the computer the command runs on. | (none) |
| `Invoke-Command` | Northstar.Management | Runs a script block on one or more computers over simulated PowerShell remoting (WinRM). | -ComputerName <object[]> -ScriptBlock <scriptblock> -ArgumentList <object[]> -HideComputerName -ThrottleLimit <int> |
| `Restart-Service` | Northstar.Management | Stops and then starts one or more services on the computer the command runs on. | -Name <string[]> -DisplayName <string[]> -InputObject <object[]> -Force -PassThru -WhatIf -Confirm |
| `Set-Service` | Northstar.Management | Changes a service's startup type, or starts or stops it. | **-Name <string>** -StartupType <string> {Automatic, AutomaticDelayedStart, Manual, Disabled} -Status <string> {Running, Stopped} -Force -PassThru -WhatIf -Confirm |
| `Start-Service` | Northstar.Management | Starts one or more services on the computer the command runs on. | -Name <string[]> -DisplayName <string[]> -InputObject <object[]> -PassThru -WhatIf -Confirm |
| `Stop-Service` | Northstar.Management | Stops one or more services on the computer the command runs on. | -Name <string[]> -DisplayName <string[]> -InputObject <object[]> -Force -PassThru -WhatIf -Confirm |
| `Test-Connection` | Northstar.Management | Sends ICMP echo requests (ping) from the computer the command runs on. | **-TargetName <string[]>** -Count <int> -Quiet |
| `Disable-NetFirewallRule` | Northstar.NetSecurity | Disables Windows Defender Firewall rules on a computer (-CimSession). | -DisplayName <string[]> -Name <string[]> -DisplayGroup <string[]> -InputObject <object[]> -CimSession <string> -PassThru -WhatIf -Confirm |
| `Enable-NetFirewallRule` | Northstar.NetSecurity | Enables Windows Defender Firewall rules on a computer (-CimSession). | -DisplayName <string[]> -Name <string[]> -DisplayGroup <string[]> -InputObject <object[]> -CimSession <string> -PassThru -WhatIf -Confirm |
| `Get-NetFirewallAddressFilter` | Northstar.NetSecurity | Shows the remote addresses firewall rules piped to it apply to. | -AssociatedNetFirewallRule <object[]> |
| `Get-NetFirewallPortFilter` | Northstar.NetSecurity | Shows the protocol and ports of firewall rules piped to it. | -AssociatedNetFirewallRule <object[]> |
| `Get-NetFirewallProfile` | Northstar.NetSecurity | Shows whether Windows Defender Firewall is on (the lab models one setting for all profiles). | -Name <string[]> -All -CimSession <string> |
| `Get-NetFirewallRule` | Northstar.NetSecurity | Lists Windows Defender Firewall rules on a computer (-CimSession for another computer). | -DisplayName <string[]> -Name <string[]> -DisplayGroup <string[]> -InputObject <object[]> -CimSession <string> -Enabled <string> {True, False} -Direction <string> {Inbound, Outbound} -Action <string> {Allow, Block} -All |
| `New-NetFirewallRule` | Northstar.NetSecurity | Creates an inbound Windows Defender Firewall rule on a computer. | **-DisplayName <string>** -Name <string> -Direction <string> {Inbound, Outbound} -Protocol <string> {TCP, UDP, ICMPv4, Any} -LocalPort <string[]> -RemoteAddress <string[]> -Action <string> {Allow, Block} -Enabled <string> {True, False} -Group <string> -CimSession <string> -WhatIf -Confirm |
| `Remove-NetFirewallRule` | Northstar.NetSecurity | Deletes Windows Defender Firewall rules on a computer. | -DisplayName <string[]> -Name <string[]> -DisplayGroup <string[]> -InputObject <object[]> -CimSession <string> -WhatIf -Confirm |
| `Set-NetFirewallProfile` | Northstar.NetSecurity | Turns Windows Defender Firewall on or off on a computer. | -Profile <string[]> **-Enabled <string> {True, False}** -CimSession <string> -WhatIf -Confirm |
| `Set-NetFirewallRule` | Northstar.NetSecurity | Changes whether a firewall rule is enabled, its action or the remote addresses it allows. | -DisplayName <string[]> -Name <string[]> -DisplayGroup <string[]> -InputObject <object[]> -CimSession <string> -Enabled <string> {True, False} -Action <string> {Allow, Block} -RemoteAddress <string[]> -PassThru -WhatIf -Confirm |
| `Get-NetIPConfiguration` | Northstar.NetTCPIP | Shows the IPv4 address, gateway and DNS servers of the computer the command runs on. | -CimSession <string> |
| `ipconfig` | Northstar.NetTCPIP | Shows the IP configuration of the computer the command runs on (ipconfig, ipconfig /all, /flushdns, /registerdns). | -Option <string> |
| `Test-NetConnection` | Northstar.NetTCPIP | Tests name resolution, ping and a TCP port from the computer the command runs on. | -ComputerName <string> -Port <int> -CommonTCPPort <string> {HTTP, RDP, SMB, WINRM} -InformationLevel <string> {Detailed, Quiet} |
| `Get-Acl` | Northstar.SmbShare | Shows the NTFS permissions on a share's folder (UNC paths on NS-FS01). | **-Path <string[]>** |
| `Get-SmbShare` | Northstar.SmbShare | Lists SMB shares on a computer (the local admin workstation unless you pass -CimSession). | -Name <string[]> -CimSession <string> |
| `Get-SmbShareAccess` | Northstar.SmbShare | Shows a share's share-level permissions. | **-Name <string>** -CimSession <string> |
| `Add-Printer` | PrintManagement | Adds a printer connection (\\server\queue). | **-ConnectionName <string>** |
| `Get-Printer` | PrintManagement | Lists printers on the computer: connections deployed by Intune or added locally. | -Name <string[]> |
| `Remove-Printer` | PrintManagement | Removes a printer connection. | **-Name <string>** -WhatIf -Confirm |
| `python` | Python | Runs a Python script from C:\Lab with the lab's Python 3 subset (python .\script.py args, or python -c "code"). | -Arguments <string[]> |
| `Disable-ScheduledTask` | ScheduledTasks | Disables a task. | **-TaskName <string[]>** -TaskPath <string> |
| `Enable-ScheduledTask` | ScheduledTasks | Enables a task. | **-TaskName <string[]>** -TaskPath <string> |
| `Get-ScheduledTask` | ScheduledTasks | Lists the lab's scheduled tasks (on NS-ADM01, running C:\Lab scripts on lab time). | -TaskName <string[]> -TaskPath <string> |
| `Get-ScheduledTaskInfo` | ScheduledTasks | Shows a task's last run time and result, and its next run time. | **-TaskName <string[]>** |
| `New-ScheduledTaskAction` | ScheduledTasks | Describes what a task runs. The lab runs C:\Lab scripts: -Execute pwsh.exe -Argument '-File C:\Lab\Script.ps1'. | **-Execute <string>** -Argument <string> -WorkingDirectory <string> |
| `New-ScheduledTaskTrigger` | ScheduledTasks | Describes when a task runs: -Daily -At 7am, or -Once -At <time> (add -RepetitionInterval (New-TimeSpan -Hours 1) for hourly). | -Daily -Once **-At <object>** -RepetitionInterval <object> -DaysInterval <int> |
| `Register-ScheduledTask` | ScheduledTasks | Registers a task that runs a C:\Lab script on lab time as your persona's account. | **-TaskName <string>** **-Action <object>** **-Trigger <object>** -Description <string> -TaskPath <string> -User <string> -Force -WhatIf -Confirm |
| `Start-ScheduledTask` | ScheduledTasks | Runs a task now, as its account. The result is in Get-ScheduledTaskInfo. | **-TaskName <string[]>** -TaskPath <string> |
| `Unregister-ScheduledTask` | ScheduledTasks | Deletes a task. | **-TaskName <string[]>** -TaskPath <string> -WhatIf -Confirm |
| `Get-Volume` | Storage | Shows the C: volume: size and free space. | -DriveLetter <string[]> |
| `terraform` | Terraform | Runs the lab's Terraform (v1.9.8 with the azurerm and random providers) on the .tf files in C:\Lab. | -Arguments <string[]> |

## Examples

### Add-ADGroupMember

```powershell
Add-ADGroupMember -Identity Finance-Staff -Members dokafor
```

Role-based: Finance-Staff is nested in Finance-Share-RW.

```powershell
Add-ADGroupMember Finance-Share-RW -Members (Get-ADUser amorgan)
```

Members accepts names or AD objects.

### Add-AzNetworkSecurityRuleConfig

```powershell
Get-AzNetworkSecurityGroup -Name nsg-snet-web -ResourceGroupName rg-network-uks |
  Add-AzNetworkSecurityRuleConfig -Name Deny-Scanner -Priority 105 -Direction Inbound -Access Deny -Protocol * -SourceAddressPrefix 192.0.2.66 -SourcePortRange * -DestinationAddressPrefix * -DestinationPortRange * |
  Set-AzNetworkSecurityGroup
```

Read, change, then PUT the whole NSG back.

### Add-AzVirtualNetworkSubnetConfig

```powershell
Get-AzVirtualNetwork -Name vnet-lab -ResourceGroupName rg-sandbox-uks | Add-AzVirtualNetworkSubnetConfig -Name snet-db -AddressPrefix 10.60.2.0/24 | Set-AzVirtualNetwork
```

Adds a subnet.

### Add-DnsServerResourceRecordA

```powershell
Add-DnsServerResourceRecordA -ZoneName northstar.test -Name intranet -IPv4Address 10.10.10.30 -ComputerName NS-DC01
```

Adds intranet.northstar.test.

### Add-MgApplicationPassword

```powershell
$app = Get-MgApplication -Filter "displayName eq 'Northstar HR Integration'"
$s = Add-MgApplicationPassword -ApplicationId $app.Id -PasswordCredential @{ DisplayName = 'HR feed 2027'; EndDateTime = (Get-Date).AddMonths(12) }
$s.SecretText
```

A 12-month secret; copy SecretText now, it can't be read again.

### Compare-Object

```powershell
Compare-Object (Get-ADPrincipalGroupMembership pshah).Name (Get-ADPrincipalGroupMembership dokafor).Name
```

Groups one user has that the other doesn't (<= only in the first, => only in the second).

### Connect-AzAccount

```powershell
Connect-AzAccount
```

Then Get-AzContext shows the account and subscription.

### Connect-MgGraph

```powershell
Connect-MgGraph -Scopes 'User.Read.All','AuditLog.Read.All' -NoWelcome
```

Read users and sign-in logs.

```powershell
Connect-MgGraph -Scopes 'GroupMember.ReadWrite.All'
```

Change group membership (if your roles allow it).

### Disable-ADAccount

```powershell
Disable-ADAccount dokafor
```

Sign-in then fails with status 0xC0000072 (Test-LabSignIn shows why).

```powershell
Get-ADUser -Filter "Department -eq 'Finance'" | Disable-ADAccount -WhatIf
```

Preview a bulk change.

### Disable-NetFirewallRule

```powershell
Disable-NetFirewallRule -DisplayName 'SQL Server (TCP-In)' -CimSession NS-SQL01
```

Disables the rule on the database server.

### Enable-ADAccount

```powershell
Enable-ADAccount amorgan
```

Fails if the account has no password yet: reset it first.

### Enable-NetFirewallRule

```powershell
Enable-NetFirewallRule -DisplayName 'SQL Server (TCP-In)' -CimSession NS-SQL01
```

Enables the rule on the database server.

### Export-Csv

```powershell
Search-ADAccount -LockedOut -UsersOnly | Export-Csv .\locked.csv
```

The file appears under Scripts, where you can download it.

### ForEach-Object

```powershell
Search-ADAccount -LockedOut -UsersOnly | ForEach-Object { Unlock-ADAccount -Identity $_ -WhatIf }
```

Runs the block once per object; $_ is the current object.

```powershell
Get-ADUser -Filter * | ForEach-Object SamAccountName
```

Member name syntax.

### Format-List

```powershell
Get-ADUser dokafor -Properties * | Format-List *
```

Shows every property of an object.

### Format-Table

```powershell
Get-ADUser -Filter * -Properties Department | Format-Table Name, Department -AutoSize
```

Shows only the columns you name.

### Get-Acl

```powershell
Get-Acl \\NS-FS01\Finance | Format-List
```

Owner and access rules.

```powershell
(Get-Acl \\NS-FS01\Finance).Access | Format-Table IdentityReference, FileSystemRights, AccessControlType, IsInherited
```

One row per access rule.

### Get-ADComputer

```powershell
Get-ADComputer -Filter "OperatingSystem -like '*Server*'" -Properties OperatingSystem
```

Server computer objects.

```powershell
Get-ADComputer NS-FS01 -Properties *
```

Everything modelled about the file server's computer object.

### Get-ADDomainController

```powershell
Get-ADDomainController -Filter *
```

Both domain controllers (needs AD Web Services).

```powershell
Get-ADDomainController -Discover -Service KDC
```

Which DC this computer would use for Kerberos right now.

### Get-ADGroup

```powershell
Get-ADGroup Finance-Share-RW -Properties Members, Description
```

A group with its direct members.

```powershell
Get-ADGroup -Filter "GroupScope -eq 'DomainLocal'" -Properties *
```

Filter syntax is PowerShell-like: attribute, operator (-eq, -like, -ne, -gt...), value.

### Get-ADGroupMember

```powershell
Get-ADGroupMember Finance-Share-RW
```

Direct members: here the Finance-Staff group (AGDLP nesting).

```powershell
Get-ADGroupMember Finance-Share-RW -Recursive | Select-Object Name, SamAccountName
```

Everyone who effectively gets the group's access.

### Get-ADOrganizationalUnit

```powershell
Get-ADOrganizationalUnit -Filter * | Select-Object Name, DistinguishedName
```

Every OU in the domain.

### Get-ADPrincipalGroupMembership

```powershell
Get-ADPrincipalGroupMembership dokafor | Select-Object Name, GroupScope
```

Direct memberships; nested ones are not expanded.

### Get-ADUser

```powershell
Get-ADUser -Identity dokafor -Properties Department, MemberOf
```

One user by sAMAccountName, with two extra attributes.

```powershell
Get-ADUser -Filter "Department -eq 'Finance' -and Enabled -eq $true"
```

Enabled Finance users.

```powershell
Get-ADUser -Filter 'Name -like "Dan*"' -SearchBase 'OU=Staff,OU=Northstar Labs,DC=northstar,DC=test'
```

Wildcard search within an OU.

### Get-AzActivityLog

```powershell
Get-AzActivityLog -ResourceGroupName rg-network-uks -StartTime (Get-Date).AddHours(-2) | Format-Table EventTimestamp,Caller,OperationName,Status
```

Recent network changes.

### Get-AzNetworkSecurityGroup

```powershell
$nsg = Get-AzNetworkSecurityGroup -Name nsg-snet-web -ResourceGroupName rg-network-uks
$nsg.SecurityRules | Sort-Object Priority | Format-Table Name,Priority,Access,SourceAddressPrefix,DestinationPortRange
```

Rules in the order Azure processes them.

### Get-AzPolicyState

```powershell
Get-AzPolicyState -Filter "ComplianceState eq 'NonCompliant'" | Format-Table ResourceId,PolicyAssignmentName
```

What's out of policy.

### Get-AzResourceGroupDeployment

```powershell
Get-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks | Select-Object DeploymentName, ProvisioningState, Timestamp
```

Deployment history.

### Get-AzResourceGroupDeploymentWhatIfResult

```powershell
$r = Get-AzResourceGroupDeploymentWhatIfResult -ResourceGroupName rg-sandbox-uks -TemplateFile .\main.bicep
$r.Changes | Select-Object ChangeType, RelativeResourceId
```

The changes as objects.

### Get-AzRoleAssignment

```powershell
Get-AzRoleAssignment -ResourceGroupName rg-network-uks | Format-Table DisplayName,RoleDefinitionName,Scope
```

Who can manage the core network.

```powershell
Get-AzRoleAssignment -SignInName infra-admin@northstarlabs.onmicrosoft.com
```

One person's direct assignments (group assignments show under the group).

### Get-BitLockerVolume

```powershell
Invoke-Command NS-LT-0042 { Get-BitLockerVolume -MountPoint C: }
```

ProtectionStatus Off on an encrypted drive means protection is suspended.

### Get-CimInstance

```powershell
Get-CimInstance Win32_OperatingSystem -ComputerName NS-LT-0042 | Select-Object Caption, BuildNumber, LastBootUpTime
```

OS build and last restart of a device.

```powershell
Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'" | Select-Object @{n='FreeGB';e={[math]::Round($_.FreeSpace/1GB,1)}}
```

Free space on C:.

### Get-Command

```powershell
Get-Command -Module Northstar.ActiveDirectory
```

The simulated Active Directory cmdlets.

```powershell
Get-Command *-ADGroup*
```

Wildcards match names.

### Get-Date

```powershell
(Get-Date).AddDays(-90)
```

A cut-off date for inactive accounts.

```powershell
Get-Date -Format 'yyyy-MM-dd HH:mm'
```

Formatted text.

### Get-DnsServerResourceRecord

```powershell
Get-DnsServerResourceRecord -ZoneName northstar.test -Name ns-prt01 -ComputerName NS-DC01
```

A Timestamp of 0 means a static record that dynamic updates can't change.

### Get-Help

```powershell
Get-Help Get-ADUser -Examples
```

Shows worked examples.

### Get-ItemProperty

```powershell
Get-ItemProperty -Path HKLM:\SOFTWARE\Northstar\HRClient
```

The HR Client's settings on NS-ADM01.

```powershell
Invoke-Command NS-LT-0042 { Get-ItemProperty HKLM:\SOFTWARE\Northstar\HRClient -Name ServerUrl }
```

One value on another device.

### Get-ItemPropertyValue

```powershell
Get-ItemPropertyValue HKLM:\SOFTWARE\Northstar\HRClient -Name ServerUrl
```

Just the URL.

### Get-LabAuditLog

```powershell
Get-LabAuditLog -Last 10
```

The ten most recent entries.

```powershell
Get-LabAuditLog -Target dokafor* | Format-List
```

Everything that happened to one account.

### Get-LabExercise

```powershell
Get-LabExercise
```

Every exercise, with your best score.

```powershell
Get-LabExercise -Track az104
```

One track.

```powershell
Get-LabExercise az-rbac-scope
```

One exercise in detail.

```powershell
Get-LabExercise -Active
```

The exercise in progress, with its brief.

### Get-LabExerciseAttempt

```powershell
Get-LabExerciseAttempt -First 5
```

The last five.

```powershell
Get-LabExerciseAttempt -Exercise az-* | Format-List Title, Outcome, Score, NotMet
```

What was missing in the Azure attempts.

### Get-LabExerciseHint

```powershell
Get-LabExerciseHint
```

The next hint.

### Get-LabReport

```powershell
Get-LabReport
```

Lists the reports and whether your persona can run them.

```powershell
Get-LabReport -Name stale-accounts | Export-Csv .\stale.csv
```

Saves the stale accounts report in C:\Lab.

```powershell
Get-LabReport -Name device-compliance | Group-Object Department | Sort-Object Count -Descending
```

Non-compliant devices by department.

### Get-Member

```powershell
Get-ADUser dokafor | Get-Member
```

Shows what you can read from an AD user object.

### Get-MgApplication

```powershell
Get-MgApplication | ForEach-Object { foreach ($s in $_.PasswordCredentials) { [pscustomobject]@{ App = $_.DisplayName; Secret = $s.DisplayName; Expires = $s.EndDateTime } } }
```

Secrets and when they expire.

### Get-MgAuditLogSignIn

```powershell
Get-MgAuditLogSignIn -Filter "status/errorCode ne 0" -Top 10 | Format-Table CreatedDateTime,UserPrincipalName,AppDisplayName,@{n='Error';e={$_.Status.ErrorCode}}
```

Recent failures with their error codes.

```powershell
(Get-MgAuditLogSignIn -Top 1 -Filter "userPrincipalName eq 'pshah@northstar.test'").AppliedConditionalAccessPolicies
```

Which policies applied.

### Get-MgBetaDeviceManagementDeviceHealthScriptDeviceRunState

```powershell
Get-MgBetaDeviceManagementDeviceHealthScriptDeviceRunState -DeviceHealthScriptId rem-spooler | Group-Object RemediationState
```

How the spooler remediation is doing across devices.

### Get-MgDeviceManagementManagedDevice

```powershell
Get-MgDeviceManagementManagedDevice -Filter "complianceState eq 'noncompliant'" | Select-Object DeviceName, UserPrincipalName, LastSyncDateTime
```

Devices that aren't compliant.

```powershell
Get-MgDeviceManagementManagedDevice -Filter "deviceName eq 'NS-LT-0042'"
```

One device by name.

### Get-MgDirectoryRoleMember

```powershell
$role = Get-MgDirectoryRole -Filter "displayName eq 'Global Administrator'"
Get-MgDirectoryRoleMember -DirectoryRoleId $role.Id | ForEach-Object { $_.AdditionalProperties.userPrincipalName }
```

Who holds Global Administrator.

### Get-MgGroup

```powershell
Get-MgGroup -Filter "startswith(displayName,'CA-')"
```

Conditional Access exclusion groups.

```powershell
Get-MgGroup -Filter "onPremisesSyncEnabled eq true" -All
```

Groups synced from Active Directory.

### Get-MgGroupMember

```powershell
Get-MgGroupMember -GroupId (Get-MgGroup -Filter "displayName eq 'CA-Exclusion-Travel'").Id | ForEach-Object { $_.AdditionalProperties.userPrincipalName }
```

Who is excluded from the country block.

### Get-MgIdentityConditionalAccessPolicy

```powershell
Get-MgIdentityConditionalAccessPolicy | Format-List DisplayName,State,Conditions,GrantControls
```

Each policy's conditions and controls.

### Get-MgUser

```powershell
Get-MgUser -UserId pshah@northstar.test -Property DisplayName,AccountEnabled,UsageLocation,OnPremisesSyncEnabled | Format-List DisplayName,AccountEnabled,UsageLocation,OnPremisesSyncEnabled
```

Properties outside the default set need -Property.

```powershell
Get-MgUser -Filter "startswith(displayName,'Leon')"
```

Server-side filter.

```powershell
Get-MgUser -All -Property UserPrincipalName,Department | Group-Object Department
```

Every user, not just the first page.

### Get-MgUserAuthenticationMethod

```powershell
Get-MgUserAuthenticationMethod -UserId pshah@northstar.test | ForEach-Object { $_.AdditionalProperties['@odata.type'] }
```

Which methods are registered.

### Get-NetFirewallRule

```powershell
Get-NetFirewallRule -CimSession NS-SQL01 -Enabled False
```

Disabled rules on the database server.

```powershell
Get-NetFirewallRule -DisplayName 'SQL*' -CimSession NS-SQL01 | Get-NetFirewallPortFilter
```

Which ports the SQL rules open.

### Get-Service

```powershell
Get-Service | Where-Object Status -eq 'Stopped'
```

Stopped services on NS-ADM01.

```powershell
Invoke-Command -ComputerName NS-SQL01 { Get-Service MSSQL*, SQL* }
```

SQL Server services on the database server.

### Get-SmbShare

```powershell
Get-SmbShare -CimSession NS-FS01
```

Shares on the file server, including the hidden admin shares.

### Get-SmbShareAccess

```powershell
Get-SmbShareAccess -Name Finance -CimSession NS-FS01
```

Share permissions (NTFS permissions are separate: Get-Acl).

### Get-WinEvent

```powershell
Get-WinEvent -LogName System -MaxEvents 10 -ComputerName NS-SQL01
```

Recent system events on the database server.

```powershell
Get-WinEvent -ComputerName NS-DC01 -FilterHashtable @{ LogName = 'Security'; Id = 4740 }
```

Account lockouts recorded on the PDC emulator.

### Group-Object

```powershell
Get-ADUser -Filter * -Properties Department | Group-Object Department | Sort-Object Count -Descending
```

Headcount by department.

### Import-Module

```powershell
Import-Module .\ITToolkit.psm1 -Force
```

Loads (or reloads) your module's exported functions.

### Initialize-MgBetaDeviceManagementManagedDeviceOnDemandProactiveRemediation

```powershell
Initialize-MgBetaDeviceManagementManagedDeviceOnDemandProactiveRemediation -ManagedDeviceId NS-LT-0042 -ScriptPolicyId rem-bitlocker
```

The lab accepts device names and script ids or names.

### Invoke-Command

```powershell
Invoke-Command -ComputerName NS-APP01 { Test-NetConnection NS-SQL01 -Port 1433 }
```

Tests the database port from the application server's point of view.

```powershell
$svc = 'Spooler'; Invoke-Command NS-PRT01 { Get-Service $using:svc }
```

Passes a local variable into the remote block.

### Invoke-LabJml

```powershell
Invoke-LabJml -Id JML-5203 -WhatIf
```

Preview the leaver steps and whether you're allowed to do each one.

```powershell
Invoke-LabJml -Id JML-5203 | Format-Table System, Action, Status, Message
```

Run it.

### Invoke-MgGraphRequest

```powershell
Invoke-MgGraphRequest -Uri 'v1.0/users?$top=5&$select=displayName,department'
```

The first five users.

```powershell
$r = Invoke-MgGraphRequest -Uri 'v1.0/users'; $r.value.Count; $r.'@odata.nextLink'
```

100 users per page, and the link to the next page.

```powershell
Invoke-MgGraphRequest -Method PATCH -Uri 'v1.0/users/<id>' -Body @{ jobTitle = 'Analyst' }
```

Updates a user (needs User.ReadWrite.All).

### Measure-Object

```powershell
Search-ADAccount -LockedOut -UsersOnly | Measure-Object
```

Count of locked-out users.

### Move-ADObject

```powershell
Get-ADUser jdoe | Move-ADObject -TargetPath 'OU=Leavers,OU=Northstar Labs,DC=northstar,DC=test'
```

Offboarding: move a disabled account to Leavers.

### New-ADGroup

```powershell
New-ADGroup -Name Finance-Projects -GroupScope Global -GroupCategory Security -Path 'OU=Role Groups,OU=Groups,OU=Northstar Labs,DC=northstar,DC=test'
```

A role group (Global).

### New-ADUser

```powershell
New-ADUser -Name 'Alice Morgan' -GivenName Alice -Surname Morgan -SamAccountName amorgan -UserPrincipalName amorgan@northstar.test -Path 'OU=Finance,OU=Staff,OU=Northstar Labs,DC=northstar,DC=test' -Department Finance -Title 'Accounts Payable Analyst'
```

Creates a disabled account (no password yet).

```powershell
$pw = Read-Host -AsSecureString   # not available here; use: $pw = ConvertTo-SecureString $text -AsPlainText -Force
```

Lab passwords are validated against the domain policy and never stored.

### New-AzNetworkInterface

```powershell
$vnet = Get-AzVirtualNetwork -Name vnet-lab-uks -ResourceGroupName rg-sandbox-uks
New-AzNetworkInterface -Name nic-app-01 -ResourceGroupName rg-sandbox-uks -Location uksouth -SubnetId $vnet.Subnets[0].Id
```

The NIC gets the subnet's next free address (Azure keeps .0 to .3).

### New-AzNetworkSecurityRuleConfig

```powershell
$https = New-AzNetworkSecurityRuleConfig -Name Allow-HTTPS -Priority 100 -Direction Inbound -Access Allow -Protocol Tcp -SourceAddressPrefix Internet -SourcePortRange * -DestinationAddressPrefix * -DestinationPortRange 443
```

A rule to pass to -SecurityRules.

### New-AzResourceGroup

```powershell
New-AzResourceGroup -Name rg-test-uks -Location uksouth -Tag @{ CostCentre = 'IT-LAB' }
```

Policy requires a CostCentre tag on resource groups.

### New-AzResourceGroupDeployment

```powershell
New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\main.bicep -WhatIf
```

Shows what would be created, modified or left unchanged.

```powershell
$d = New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\main.bicep -prefix web
$d.Outputs.vnetId.Value
```

Deploys with a template parameter, then reads an output.

### New-AzRoleAssignment

```powershell
New-AzRoleAssignment -SignInName sys-admin@northstarlabs.onmicrosoft.com -RoleDefinitionName 'Virtual Machine Contributor' -ResourceGroupName rg-careers-uks
```

Least privilege: one role, one resource group.

### New-AzVirtualNetwork

```powershell
$web = New-AzVirtualNetworkSubnetConfig -Name snet-web -AddressPrefix 10.60.1.0/24
New-AzVirtualNetwork -Name vnet-lab-uks -ResourceGroupName rg-sandbox-uks -Location uksouth -AddressPrefix 10.60.0.0/16 -Subnet $web
```

A /16 with one /24 subnet.

### New-AzVirtualNetworkSubnetConfig

```powershell
$web = New-AzVirtualNetworkSubnetConfig -Name snet-web -AddressPrefix 10.60.1.0/24
```

A subnet to pass to New-AzVirtualNetwork -Subnet.

### New-AzVM

```powershell
$cred = New-Object System.Management.Automation.PSCredential ('labadmin', (Read-LabSecret))
New-AzVM -ResourceGroupName rg-sandbox-uks -Name vm-app-01 -Location uksouth -Image Win2022Datacenter -Size Standard_B2s -Credential $cred -VirtualNetworkName vnet-lab-uks -SubnetName snet-web -OpenPorts 3389
```

Read-LabSecret generates a policy-compliant password in memory, so none appears in your script or history.

### New-MgUser

```powershell
New-MgUser -DisplayName 'Sam Lee' -UserPrincipalName sam.lee@northstarlabs.onmicrosoft.com -MailNickname samlee -AccountEnabled -UsageLocation GB -PasswordProfile @{ ForceChangePasswordNextSignIn = $true; Password = $pw }
```

Synced staff are created in Active Directory instead; this is for cloud-only accounts.

### New-NetFirewallRule

```powershell
New-NetFirewallRule -DisplayName 'HR app SQL' -Direction Inbound -Protocol TCP -LocalPort 1433 -RemoteAddress 10.10.10.30 -Action Allow -CimSession NS-SQL01
```

Allows only the application server to reach SQL Server.

### python

```powershell
python .\Get-StaleUsers.py
```

Runs the starter script that pages through /v1.0/users.

```powershell
python .\Get-StaleUsers.py --days 60
```

Arguments arrive in sys.argv.

```powershell
$names = python -c "print('\n'.join(['a', 'b']))"
```

stdout lines become strings in PowerShell.

### Read-LabSecret

```powershell
$cred = New-Object System.Management.Automation.PSCredential ('labadmin', (Read-LabSecret))
```

A credential for New-AzVM.

### Register-ScheduledTask

```powershell
$a = New-ScheduledTaskAction -Execute pwsh.exe -Argument '-File C:\Lab\Export-DeviceHealthReport.ps1'
$t = New-ScheduledTaskTrigger -Daily -At 7am
Register-ScheduledTask -TaskName 'Morning health check' -Action $a -Trigger $t
```

Runs the report every day at 07:00 lab time.

### Remove-ADComputer

```powershell
Remove-ADComputer <identity> -Confirm:$false
```

Deletes without prompting. Use -WhatIf first.

### Remove-ADGroup

```powershell
Remove-ADGroup <identity> -Confirm:$false
```

Deletes without prompting. Use -WhatIf first.

### Remove-ADGroupMember

```powershell
Remove-ADGroupMember -Identity Operations-Staff -Members dokafor -Confirm:$false
```

Removes the previous team's access after a move.

### Remove-ADUser

```powershell
Remove-ADUser <identity> -Confirm:$false
```

Deletes without prompting. Use -WhatIf first.

### Remove-DnsServerResourceRecord

```powershell
Remove-DnsServerResourceRecord -ZoneName northstar.test -Name ns-prt01 -RRType A -RecordData 10.10.20.40 -ComputerName NS-DC01 -Force
```

Removes one stale A record.

### Remove-MgApplicationPassword

```powershell
$app = Get-MgApplication -Filter "displayName eq 'Payroll export'"
$old = $app.PasswordCredentials | Where-Object EndDateTime -lt (Get-Date)
Remove-MgApplicationPassword -ApplicationId $app.Id -KeyId $old.KeyId
```

Removes the expired secret.

### Resolve-DnsName

```powershell
Resolve-DnsName NS-PRT01
```

The address clients are given for the print server.

```powershell
Resolve-DnsName _ldap._tcp.northstar.test -Type SRV
```

Domain controllers registered for LDAP.

### Restart-Service

```powershell
Invoke-Command -ComputerName NS-PRT01 { Restart-Service -Name Spooler }
```

Restarts the Print Spooler on the print server.

```powershell
Get-Service Spooler | Restart-Service -Force
```

Pipes a service from Get-Service.

### Search-ADAccount

```powershell
Search-ADAccount -LockedOut -UsersOnly | Select-Object Name, SamAccountName, LastLogonDate
```

Who is locked out right now.

```powershell
Search-ADAccount -AccountInactive -TimeSpan 90.00:00:00 -UsersOnly
```

Users with no sign-in for 90 days (or never).

### Select-Object

```powershell
Get-ADUser -Filter * -Properties Department | Select-Object Name, Department -First 5
```

Creates new objects with only the named properties.

```powershell
Get-ADGroupMember Finance-Staff | Select-Object -ExpandProperty SamAccountName
```

Returns the values themselves rather than objects.

```powershell
Get-ADUser dokafor | Select-Object Name, @{Name='OU'; Expression={ ($_.DistinguishedName -split ',', 2)[1] }}
```

A calculated property.

### Set-ADAccountPassword

```powershell
$pw = ConvertTo-SecureString $newPassword -AsPlainText -Force; Set-ADAccountPassword dokafor -Reset -NewPassword $pw; Set-ADUser dokafor -ChangePasswordAtLogon $true
```

Reset, then require a change at next sign-in. The lab checks length and complexity, then discards the value.

### Set-ADUser

```powershell
Set-ADUser dokafor -Title 'Senior Accounts Payable Analyst' -Office London
```

Named parameters for common attributes.

```powershell
Set-ADUser dokafor -Replace @{department='Finance'} -Clear description
```

LDAP attribute names with -Replace and -Clear.

### Set-ItemProperty

```powershell
Invoke-Command NS-LT-0042 { Set-ItemProperty HKLM:\SOFTWARE\Northstar\HRClient -Name ServerUrl -Value 'https://hr.northstar.test' }
```

Changes one device (until the profile re-applies).

### Set-MgUserLicense

```powershell
$e3 = Get-MgSubscribedSku | Where-Object SkuPartNumber -eq 'SPE_E3'
Set-MgUserLicense -UserId sam.lee@northstarlabs.onmicrosoft.com -AddLicenses @(@{ SkuId = $e3.SkuId }) -RemoveLicenses @()
```

A direct Microsoft 365 E3 assignment.

### Set-NetFirewallRule

```powershell
Set-NetFirewallRule -DisplayName 'SQL Server (TCP-In)' -RemoteAddress 10.10.10.0/24 -CimSession NS-SQL01
```

Limits the rule to the server subnet.

### Set-Service

```powershell
Invoke-Command -ComputerName NS-PRT01 { Set-Service Spooler -StartupType Automatic -Status Running }
```

Makes the spooler start with Windows and starts it now.

### Sort-Object

```powershell
Get-ADUser -Filter * -Properties LastLogonDate | Sort-Object LastLogonDate -Descending
```

Newest sign-ins first.

### Start-ADSyncSyncCycle

```powershell
Invoke-Command -ComputerName NS-SYNC01 { Start-ADSyncSyncCycle -PolicyType Delta }
```

Push a directory change to Entra ID now instead of waiting up to 30 minutes.

### Start-LabExercise

```powershell
Start-LabExercise -Id ps-unlock-pipeline
```

Guided mode (the default).

```powershell
Start-LabExercise -Id az-storage-harden -Mode Assessment
```

Brief only; hints cost 10 points each.

### Start-Service

```powershell
Invoke-Command -ComputerName NS-PRT01 { Start-Service -Name Spooler }
```

Starts the Print Spooler on the print server.

```powershell
Get-Service Spooler | Start-Service
```

Pipes a service from Get-Service.

### Stop-LabExercise

```powershell
Stop-LabExercise
```

Give up on this one for now.

### Stop-Service

```powershell
Invoke-Command -ComputerName NS-PRT01 { Stop-Service -Name Spooler }
```

Stops the Print Spooler on the print server.

```powershell
Get-Service Spooler | Stop-Service -Force
```

Pipes a service from Get-Service.

### Submit-LabExercise

```powershell
Submit-LabExercise
```

Score, what passed, what didn't and the model answer.

### terraform

```powershell
Set-Location C:\Lab
$env:ARM_SUBSCRIPTION_ID = (Get-AzContext).Subscription.Id
terraform init
terraform plan
```

Plans the starter main.tf.

```powershell
terraform apply -auto-approve
```

Creates or updates the resources and writes terraform.tfstate.

```powershell
terraform import azurerm_resource_group.lab /subscriptions/<id>/resourceGroups/rg-tf-lab
```

Brings an existing resource under Terraform's management.

### Test-AzNetworkWatcherIPFlow

```powershell
$vm = Get-AzVM -Name vm-careers-web-01 -ResourceGroupName rg-careers-uks
Test-AzNetworkWatcherIPFlow -Location uksouth -TargetVirtualMachineId $vm.Id -Direction Inbound -Protocol TCP -LocalPort 443 -RemoteIPAddress 192.0.2.10 -RemotePort 50000
```

Would a candidate's HTTPS connection get in?

### Test-AzResourceGroupDeployment

```powershell
Test-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\main.bicep
```

No output means the deployment is valid.

### Test-Connection

```powershell
Test-Connection NS-PRT01 -Count 2
```

Two pings to the print server.

### Test-LabAzureConnection

```powershell
Test-LabAzureConnection -VMName vm-careers-web-01 -Port 443
```

Can a candidate on the internet reach the careers site?

```powershell
Test-LabAzureConnection -VMName vm-careers-db-01 -Port 1433 -From vm-careers-web-01
```

Web tier to database.

### Test-LabCloudSignIn

```powershell
Test-LabCloudSignIn -UserPrincipalName lfischer@northstar.test -Application teams
```

Can the new starter use Teams?

```powershell
Test-LabCloudSignIn ldavies@northstar.test -Application exchange -Location france | Format-List
```

A travelling user's email access.

### Test-LabDevice

```powershell
Test-LabDevice NS-SQL01
```

Health checks for the database server.

### Test-LabExercise

```powershell
Test-LabExercise
```

Which criteria pass now.

```powershell
Test-LabExercise -Full | Where-Object Status -ne 'Pass'
```

Everything still to do, including slow checks.

### Test-LabHrClient

```powershell
Test-LabHrClient -ComputerName NS-LT-0042
```

Shows which step fails: app installed, server URL configured, the connection.

### Test-LabShareAccess

```powershell
Test-LabShareAccess -Identity dokafor -Path \\NS-FS01\Finance
```

EffectiveAccess and the group path that grants it.

### Test-LabSignIn

```powershell
Test-LabSignIn dokafor
```

Result Success, or Failure with the reason.

### Test-NetConnection

```powershell
Test-NetConnection NS-FS01 -Port 445
```

Can this computer reach SMB on the file server?

```powershell
Invoke-Command -ComputerName NS-APP01 { Test-NetConnection NS-SQL01 -Port 1433 }
```

The same test from another computer's point of view.

### Unlock-ADAccount

```powershell
Search-ADAccount -LockedOut -UsersOnly | Unlock-ADAccount -WhatIf
```

Preview unlocking every locked-out user.

### Update-MgUser

```powershell
Update-MgUser -UserId lfischer@northstar.test -UsageLocation GB
```

Usage location is required before a direct licence assignment.

```powershell
Update-MgUser -UserId sam.lee@northstarlabs.onmicrosoft.com -AccountEnabled:$false
```

Blocks sign-in for a cloud-only account.

### Where-Object

```powershell
Get-ADUser -Filter * | Where-Object { $_.Enabled -eq $false }
```

Script block syntax: $_ is the current object.

```powershell
Get-ADUser -Filter * | Where-Object Enabled -eq $false
```

Simplified syntax for a single comparison.

### Write-Error

```powershell
Write-Error "User $sam not found" -Category ObjectNotFound
```

Reports an error but carries on; use -ErrorAction Stop to make it terminating.

### Write-Host

```powershell
Write-Host "Unlocked $sam" -ForegroundColor Green
```

Prints coloured text. Write-Host output can't be captured in a variable.

### Write-Output

```powershell
Write-Output "Hello, $env:USERNAME"
```

Sends a string down the pipeline; at the end of the pipeline it is displayed.

## Aliases

| Alias | Command |
| --- | --- |
| `?` | `Where-Object` |
| `%` | `ForEach-Object` |
| `ac` | `Add-Content` |
| `cat` | `Get-Content` |
| `cd` | `Set-Location` |
| `chdir` | `Set-Location` |
| `clear` | `Clear-Host` |
| `cls` | `Clear-Host` |
| `compare` | `Compare-Object` |
| `copy` | `Copy-Item` |
| `cp` | `Copy-Item` |
| `del` | `Remove-Item` |
| `diff` | `Compare-Object` |
| `dir` | `Get-ChildItem` |
| `echo` | `Write-Output` |
| `epcsv` | `Export-Csv` |
| `fl` | `Format-List` |
| `foreach` | `ForEach-Object` |
| `ft` | `Format-Table` |
| `gal` | `Get-Alias` |
| `gc` | `Get-Content` |
| `gci` | `Get-ChildItem` |
| `gcm` | `Get-Command` |
| `ghy` | `Get-History` |
| `gi` | `Get-Item` |
| `gl` | `Get-Location` |
| `gm` | `Get-Member` |
| `gmo` | `Get-Module` |
| `group` | `Group-Object` |
| `gv` | `Get-Variable` |
| `h` | `Get-History` |
| `help` | `Get-Help` |
| `history` | `Get-History` |
| `iex` | `Invoke-Expression` |
| `ipcsv` | `Import-Csv` |
| `ipmo` | `Import-Module` |
| `ls` | `Get-ChildItem` |
| `man` | `Get-Help` |
| `measure` | `Measure-Object` |
| `ni` | `New-Item` |
| `pwd` | `Get-Location` |
| `py` | `python` |
| `python3` | `python` |
| `ren` | `Rename-Item` |
| `ri` | `Remove-Item` |
| `rm` | `Remove-Item` |
| `rmo` | `Remove-Module` |
| `rv` | `Remove-Variable` |
| `select` | `Select-Object` |
| `set` | `Set-Variable` |
| `sl` | `Set-Location` |
| `sleep` | `Start-Sleep` |
| `sls` | `Select-String` |
| `sort` | `Sort-Object` |
| `sv` | `Set-Variable` |
| `type` | `Get-Content` |
| `where` | `Where-Object` |
| `write` | `Write-Output` |
