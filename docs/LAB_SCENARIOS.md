# Lab scenarios

A scenario plants a root cause in the shared lab world, raises a ticket that describes only the symptoms, and judges the outcome from the resulting state and the audit trail. Nothing is marked complete by pressing a button: **Verify and resolve** runs the scenario's checks against the live lab, and the ticket closes only if they all pass.

## INC-001: Access denied on the Finance shared drive after a team move

| | |
| --- | --- |
| Ticket | INC-001, P3, single user, logged via the self-service portal |
| Reporter | Daniel Okafor (`dokafor`), now an Accounts Payable Analyst in Finance |
| Symptom | "Access is denied" on `\\NS-FS01\Finance`; his colleague Priya Shah (`pshah`) can open it |
| Skills | Group membership, nested groups (AGDLP), NTFS permissions, verification |

**Root cause (planted at setup).** Daniel moved from Operations to Finance. The simulated joiner-mover-leaver job (`svc-jml`) updated his department, title, manager and OU three days earlier, which shows in the audit log, but not his groups: he is still in `Operations-Staff` and not in `Finance-Staff`. `Finance-Staff` is nested in the domain local group `Finance-Share-RW`, which the Finance folder's NTFS ACL grants Modify.

**Evidence available to the analyst.** Daniel's access map and *Groups* tab in the directory; `Get-ADPrincipalGroupMembership dokafor`; `Get-Acl \\NS-FS01\Finance`; `Get-ADGroupMember Finance-Share-RW -Recursive`; comparing with `pshah`; the audit log's `Set-ADUser`/`Move-ADObject` entries from `svc-jml`.

**Hints** (each one used is recorded):

1. Compare Daniel with a colleague who can open the share. Which groups give access to `\\NS-FS01\Finance`?
2. Read the share's NTFS permissions (`Get-Acl`, or the Finance node in the access map), then follow each granted group back to its members.
3. Check Daniel's own group memberships (`Get-ADPrincipalGroupMembership`). Did they change when he moved team?

**Completion checks** (all must pass to resolve):

1. Daniel can open and save files on `\\NS-FS01\Finance`: effective access is Modify or higher.
2. Access was verified after work started: a `Test-LabShareAccess` (console) or *Test* (directory access table) for Daniel on the Finance share, recorded after the ticket was started, returned Modify or higher.

**Review after resolving** (feedback, not pass/fail):

- Good: access granted through the role group (`Finance-Staff`).
- Look again: Daniel added directly to the resource group `Finance-Share-RW` (works, but bypasses role-based access).
- Look again: still in `Operations-Staff`, so he keeps the previous team's access.
- Look again: the fix also opened `\\NS-FS01\Payroll` (over-granting).
- Good or look again: whether a work note was recorded; how many hints were used.

**One clean solution.**

```powershell
Get-ADPrincipalGroupMembership dokafor | Select-Object Name
Add-ADGroupMember -Identity Finance-Staff -Members dokafor
Remove-ADGroupMember -Identity Operations-Staff -Members dokafor -Confirm:$false
Test-LabShareAccess -Identity dokafor -Path \\NS-FS01\Finance
```

**Permissions.** The IT Support Analyst persona can change membership of role and resource groups, so it can work this ticket. The standard employee persona can't work tickets or change groups.

**Restart.** *Restart scenario* on the ticket (or Lab Control → Reset lab) re-plants the root cause in the current lab and reopens the ticket; other changes are kept.

## INC-002: HR system can't reach its database

| | |
| --- | --- |
| Ticket | INC-002, P2, department impact, logged by phone |
| Reporter | An HR team member |
| Symptom | https://hr.northstar.test loads, but opening an employee record says "Cannot connect to the database" |
| Skills | Connectivity testing, source perspective, host firewall rules, escalation |

**Root cause.** Change CHG-4471 applied a server hardening baseline overnight and disabled the custom rule 'SQL Server (TCP-In)' on NS-SQL01 (TCP 1433, remote address 10.10.10.0/24). The HR application on NS-APP01 can't open its database connection. The audit log shows the change by `sec-admin`; NS-SQL01's firewall log has event 2005; NS-APP01's Application log has repeated event 1001 errors.

**The trap.** A test from the admin workstation (`Test-NetConnection NS-SQL01 -Port 1433` on NS-ADM01) fails before and after the fix, because the rule only ever allowed the server subnet. The fix must be checked from the application server's point of view.

**Hints:** test from NS-APP01 with `Invoke-Command`; if SQL Server is running but the port doesn't answer, read NS-SQL01's inbound rules and firewall log; server firewall changes need the Infrastructure or Security Administrator persona, and the right fix restores the scoped rule.

**Completion checks:** NS-APP01 can reach TCP 1433 on NS-SQL01; and a connection test from NS-APP01 to NS-SQL01:1433 succeeded after work started.

**Review:** good if the original scoped rule is enabled again; look again if the firewall was turned off, the rule's scope was widened to Any, or a new rule opens SQL Server to every network; a reminder to update CHG-4471; work notes and hints.

**One clean solution** (as the Infrastructure Administrator):

```powershell
Invoke-Command -ComputerName NS-APP01 { Test-NetConnection NS-SQL01 -Port 1433 }
Get-NetFirewallRule -CimSession NS-SQL01 -Enabled False
Enable-NetFirewallRule -DisplayName 'SQL Server (TCP-In)' -CimSession NS-SQL01
Invoke-Command -ComputerName NS-APP01 { Test-NetConnection NS-SQL01 -Port 1433 }
```

## INC-003: Printing fails after the print server moved

| | |
| --- | --- |
| Ticket | INC-003, P3, multiple users, self-service portal |
| Reporter | A Finance team member |
| Symptom | "Windows can't connect to the printer" for \\NS-PRT01\FIN-MFP-01 since this morning |
| Skills | Name resolution, DNS records, event logs, escalation |

**Root cause.** Change CHG-4480 moved NS-PRT01 from 10.10.20.40 to 10.10.10.40 overnight. Its name had a static A record created by hand years ago, and a dynamic update can't overwrite a static record, so clients are still sent to the old address. NS-PRT01's System log has DNS client event 8018 ("the DNS server refused the dynamic update request"). Remoting to NS-PRT01 by name fails too; by address it works.

**Completion checks:** clients resolve ns-prt01.northstar.test to 10.10.10.40; and a connection test to NS-PRT01 succeeded after work started.

**Review:** good if the stale static record was deleted (the server then registers its own address dynamically) or corrected (with a note that a static record won't follow a future move); look again if the old address is still in DNS.

**One clean solution** (as the Infrastructure Administrator):

```powershell
Resolve-DnsName NS-PRT01
Get-DnsServerResourceRecord -ZoneName northstar.test -Name ns-prt01 -ComputerName NS-DC01
Remove-DnsServerResourceRecord -ZoneName northstar.test -Name ns-prt01 -RRType A -RecordData 10.10.20.40 -ComputerName NS-DC01 -Force
Test-NetConnection NS-PRT01 -Port 445
```

## INC-004: New starter can't get into Teams or Outlook

**Ticket.** Leon Fischer's manager: he started today as a permanent Compliance Analyst, can log in to his laptop, but Teams and Outlook on the web say his account doesn't exist.

**Planted cause.** The joiner process read "Fixed-term contractor" from the HR record, so it created Leon in OU=Contractors (which Entra Connect deliberately doesn't synchronise) and skipped the Licence-M365-E3 group. His sign-ins fail with AADSTS50034 in the sign-in log.

**Evidence.** Identity › Users has no Leon; Active Directory does. Identity › Entra Connect shows the OU filter excludes Contractors. His AD groups lack Licence-M365-E3, unlike his Compliance colleagues. The JML audit entries say why.

**Fix.** As the service desk: move Leon to OU=Compliance and add him to Licence-M365-E3. Then either wait for the next scheduled sync (Lab Control can move the clock on) or have an Infrastructure Administrator run a delta sync on NS-SYNC01, and test his Teams sign-in.

**Verification.** Leon has an enabled Entra ID account; an active licence includes Microsoft Teams; a simulated Teams sign-in as Leon succeeded after work started.

**Review.** Praises the department OU and group-based licensing; flags a direct licence, a changed sync scope (Contractors no longer excluded) or another OU; notes whether a delta sync was run; reminds you to get HR to fix the worker type.

## INC-005: Careers website timing out for candidates

**Ticket.** Recruitment: the careers site (203.0.113.25) times out for candidates, starting about half an hour ago.

**Planted cause.** To stop a vulnerability scanner (SEC-2207), az-admin added Deny-Internet-Inbound to nsg-snet-web at priority 100, denying every protocol from the Internet service tag. It's evaluated before Allow-HTTPS-Inbound (110), so it blocks everyone. rg-network-uks has a CanNotDelete lock.

**Evidence.** Test-NetConnection from the office, the Azure connectivity test or IP flow verify all fail and name the rule; the activity log shows who added it and when.

**Fix.** As an Infrastructure Administrator (Network Contributor) or Azure Administrator (Contributor): edit the rule so it only denies the scanner (192.0.2.66), or remove it with the PowerShell PUT pattern. Deleting the rule in the portal is blocked by the lock.

**Verification.** TCP 443 from the internet reaches vm-careers-web-01; a connectivity test, IP flow verify or Test-NetConnection to 443 succeeded after work started.

**Review.** Whether the scanner is still blocked, RDP isn't open to the internet, no allow-everything rule was added, the lock is still in place; explains the lock if you hit it; reminds you to update SEC-2207.

## INC-006: CFO can't get email or Teams while abroad

**Ticket.** The executive assistant: the CFO is in Paris for an investor roadshow and gets "You cannot access this right now".

**Planted cause.** CA004 blocks sign-ins from outside the United Kingdom named location; the trip wasn't put through the travel-exception process. Her sign-ins from France fail with AADSTS53003.

**Evidence.** Identity › Sign-in logs (readable by the service desk's Reports Reader role) show the failures and that CA004 failed; What If explains it; CA004's exclusions include CA-Exclusion-Travel.

**Fix.** Add the CFO to CA-Exclusion-Travel. That's a cloud group, so it needs Groups or User Administrator (the Systems Administrator persona), not the service desk.

**Verification.** The CFO can now sign in to Exchange Online from France; another user is still blocked by CA004 from France; a sign-in test or What If for the CFO from France succeeded after work started.

**Review.** Flags switching CA004 off or to report-only, other members in the travel group and changed exclusions; checks your notes record when the exception ends.

## INC-007: HR Client says "Cannot reach server"

**Ticket.** An HR team member (phone, P2): the Northstar HR Client says "Cannot reach server" on their device and two colleagues'; everything else works; payroll approvals are due today.

**Planted cause.** Version 3 of the "Northstar HR Client settings" profile (sys-admin, about 26 hours before the ticket) raised TimeoutSeconds to 60 as HR asked (HR-1182). It was built from an old copy, so it also set ServerUrl back to https://hr-old.northstar.test, a server that was decommissioned and removed from DNS. Every device that checked in since applied it; offline devices still have version 2.

**Evidence.** The HR Client check (Endpoints › device › Test HR Client, or Test-LabHrClient) fails at "the name doesn't resolve"; the device's Registry tab shows ServerUrl and that it comes from the profile; the profile's change history shows what version 3 changed, when and who; the device's Application log has HR Client errors; the audit log has the profile change.

**Fix.** Profiles need Policy and Profile Manager (Systems Administrator) or Intune Administrator (Infrastructure Administrator). Save a new version with ServerUrl https://hr.northstar.test, keeping the 60-second timeout, then sync the device (or wait for its next check-in). A local registry fix or the "Reset HR Client server URL" remediation works only until the next check-in.

**Verification.** The profile's latest version points at https://hr.northstar.test; the reporter's device applied that version at a check-in; an HR Client test on the device succeeded after work started.

**Review.** Whether the timeout change was kept, any local registry fixes (they don't last), how many devices still have the old address, and prevention (edit the live profile; write change notes).

## INC-008: Finance laptop blocked from Outlook and Teams

**Ticket.** A Finance user (phone, P2): Outlook and Teams say "You can't get there from here" since a BIOS update on their laptop.

**Planted cause.** Dell Command | Update suspended BitLocker with a reboot count of 0 (until resumed) before a BIOS update. The compliance policy requires BitLocker, so Intune marked the laptop not compliant, and CA007 (compliant device for Finance) blocks Microsoft 365 with AADSTS53000. A second Dell laptop, offline, has the same problem.

**Evidence.** Identity › Sign-in logs show CA007 failing; the device's Compliance tab shows the failing setting; its System log shows the suspension and the restart; Get-BitLockerVolume shows ProtectionStatus Off on a fully encrypted drive.

**Fix.** Run the "Resume BitLocker protection" remediation on the device (Help Desk Operator can), or Resume-BitLocker inside Invoke-Command. Compliance changes only when the device checks in, so sync it. Queue the remediation for the offline laptop too.

**Verification.** BitLocker is on; Intune reports the laptop compliant; a sign-in to Exchange Online or Teams as the user succeeded after work started.

**Review.** Flags turning CA007 off or to report-only, excluding the user, or weakening the compliance policy; credits the remediation; reports the second laptop and whether its fix is queued; suggests a reboot count of 1 for firmware tools.

## INC-009: Operations can't print: "The local print spooler service is not running"

**Ticket.** Operations (portal, P3): nobody can print since yesterday afternoon; a restart didn't help.

**Planted cause.** Version 2 of "Windows security baseline (workstations)" (sec-admin, SEC-2231, PrintNightmare hardening) set the Print Spooler to Disabled. It was meant for servers but this baseline is assigned to all devices. Every device that checked in stopped printing, and the daily "Restart stopped Print Spooler" remediation failed everywhere because a disabled service can't start.

**Evidence.** The device's Services tab (start type Disabled), its Configuration tab and System log (the profile set it), the profile's change history, the remediation's results across devices, Get-Printer's "spooler service is not reachable".

**Fix.** Endpoint Security Manager (Security Administrator) or Policy and Profile Manager (Systems Administrator): set the Print Spooler to Automatic in the baseline, then sync the device and run a print test. Removing the setting isn't enough: Windows keeps the Disabled start type the profile wrote (tattooing). Starting the service locally only lasts until the next check-in.

**Verification.** The baseline no longer disables the Print Spooler; the reporter's device has it Automatic and running; a print test on the device found it ready to print after work started (printer mapped, spooler running). The test also reports the print server's state, so INC-003 can still be open.

**Review.** Tattooing, how many devices still have it disabled, local fixes, a better remediation (set the start type first), and scoping server hardening to servers.

## INC-010: Northstar Expenses won't install

**Ticket.** A Compliance user (portal, P4): Company Portal shows Northstar Expenses as "Install failed"; colleagues have had it for a week.

**Planted cause.** C: has 0.9 GB free and the install needs 2.2 GB, so it fails with 0x80070070 (disk full). The Delivery Optimization cache holds 7.4 GB. Two other devices fail the same way.

**Evidence.** The device's Apps tab (the error code), Overview (free space and cache size), the System log's "disk at or near capacity", Get-Volume and Get-DeliveryOptimizationPerfSnap.

**Fix.** Run the "Clear Delivery Optimization cache" remediation (Help Desk Operator can) or Delete-DeliveryOptimizationCache inside Invoke-Command, then sync the device: a sync retries failed installs (otherwise Intune retries after 24 hours).

**Verification.** The device has enough free space (or the app is installed) and Northstar Expenses is installed.

**Review.** Flags changing the app's assignment, credits the remediation and the sync, lists the other devices with the same error, and suggests capping the cache size.

## INC-011: Payroll export failing overnight

**Ticket.** Payroll: the overnight export to the payroll bureau has failed two nights running; the job log says the token request was rejected.

**Planted cause.** The Payroll export app registration had one client secret (payroll-sftp), which expired. Nobody tracked the expiry date.

**Evidence.** Identity › App registrations (or `Get-MgApplication | Select-Object DisplayName, @{n='Expires';e={$_.PasswordCredentials.EndDateTime}}`) shows the secret's past expiry date.

**Fix.** As an Application or Global Administrator: add a new client secret (Identity › App registrations › New client secret, or `Add-MgApplicationPassword` with a `PasswordCredential` end date) and pass the value to the payroll job's owner; remove the expired secret once the job runs.

**Verification.** The app has a valid client secret that was added during the ticket and lasts more than 30 days.

**Review.** Flags the expired secret if it's still listed and a lifetime over 12 months; suggests an expiry report and certificates or managed identities.

## INC-012: New starter has no Office apps or Teams

**Ticket.** A Compliance manager: their new starter can sign in, but Outlook and Teams say the account doesn't have a licence. The other two starters this month were fine.

**Planted cause.** Every Microsoft 365 E3 seat is in use. Two leavers (disabled last week and five weeks ago) still hold direct E3 assignments because the leaver workflow failed before its licence step. The starter's group-based licence is in error (CountViolation).

**Evidence.** Identity › Users shows the starter's E3 in error; Identity › Licences shows no seats available; the JML audit entries say the leavers' licence step was skipped. `Get-MgUser -Filter "accountEnabled eq false" -Property AssignedLicenses` finds disabled accounts holding E3.

**Fix.** As the service desk (License Administrator): remove E3 from the disabled leavers. Group-based licensing gives the freed seat to the starter.

**Verification.** The starter has an active E3 licence and no one is left with a licence error.

**Review.** Credits freeing the leaver's seat, flags the second leaver if they still hold one (the next starter, such as INC-004's Leon, would hit the same error), and flags any licence taken from someone still working.

## INC-013: New HR advisor can't sign in to Microsoft 365

**Ticket.** HR: Sofia Marin started yesterday and can sign in to her PC, but Microsoft 365 says her account doesn't exist.

**Planted cause.** A cloud-only test account created last year already uses smarin@northstar.test. Entra Connect can't give two objects the same UPN, so it synchronised Sofia with a temporary `smarin+NNNN@northstarlabs.onmicrosoft.com` UPN and logged AttributeValueMustBeUnique.

**Evidence.** Identity › Entra Connect lists the sync error; Identity › Users shows two Sofia Marin objects, one cloud-only.

**Fix.** Delete the stale cloud-only test account (Global or User Administrator), then let the next delta sync run (or have an Infrastructure Administrator run one on NS-SYNC01). Test her sign-in.

**Verification.** Her Entra ID account has her real UPN, Entra Connect reports no error for her, and a sign-in test succeeded after the fix.

**Review.** Notes that deleted users stay restorable for 30 days and flags changing her on-premises UPN as a workaround.

## Learning exercises (Phase 6)

The Learn page and `Get-LabExercise` list 22 exercises in ten tracks. Each starts from its own state (accounts locked, a service stopped, a policy in report-only, a resource group to import), switches to the persona whose rights the task needs, and is judged on the result in the lab, the audit log and the files in `C:\Lab`.

| Track | Exercises |
| --- | --- |
| PowerShell | Unlock a team's accounts with the pipeline; report disabled accounts to CSV; add an advanced function to the IT toolkit |
| Windows Server | Recover a stopped service and fix its start type; open a firewall port for one subnet only |
| Identity | Create a new starter's account correctly; grant read-only share access the least-privilege way |
| Azure administration (AZ-104-inspired) | Grant Azure access at the right scope; harden a storage account; deploy a VM reachable only from the office |
| Identity and access (SC-300-inspired) | Enforce a report-only Conditional Access policy; rotate an application's client secret |
| Networking | Publish an internal name in DNS; plan subnets for a new VNet |
| Endpoint | Pilot a required app deployment |
| Troubleshooting | INC-001, INC-005 and INC-011 as exercises, plus a work note |
| Python | Export a department from Microsoft Graph with Python |
| Infrastructure as code | Deploy a network with Bicep; change infrastructure through Terraform; bring existing resources under Terraform |

## Automation exercises (Phase 5)

These aren't tickets: they're HR events and tasks waiting in the Automation page, verified by the JML assistant's checks and the task history.

- **JML-5201, joiner (Maya Chen, Compliance Analyst).** Preview with `-WhatIf` (the IT Support Analyst's rights are checked step by step), run it, then confirm the checks: account enabled in OU=Compliance, in Compliance-Staff and the licence group, and a spare laptop assigned and enrolled. The cloud account appears after the next Entra Connect cycle. Same from the console: `Invoke-LabJml -Id JML-5201 -WhatIf`, then without `-WhatIf`, then `Get-LabJmlCheck -Id JML-5201`.
- **JML-5202, mover (Operations to Finance).** The account moves OU, its department, title and manager change, Operations-Staff and the Operations share groups are removed and Finance-Staff added. The check "No access left from the old role" catches anything a manual move would have left behind.
- **JML-5203, leaver (a Compliance analyst with a laptop).** Disable, random password, every group except Domain Users removed, moved to OU=Leavers, Entra sessions revoked, the laptop retired from Intune and its owner cleared. Try it as the Standard employee persona first: every step is refused and nothing changes.
- **Scheduled reporting.** Run "Daily device health report" now and read the CSV it writes; enable "Stale account report"; register `Check-Licences.py --min-free 10` as a daily task and watch it fail with exit code 1 because Entra ID P2 has 4 seats left.
- **Graph paging in Python.** `python .\Get-StaleUsers.py` reads every user (about 240) in three pages by following `@odata.nextLink`; change it to use `$top=999` or `graph.get_all()`, and try an `endswith()` filter without `ConsistencyLevel: eventual` to see the real service's error.

## Planned scenarios

Locked-out account with a stale mapped-drive credential, an expired service account password that stops SQL Server at its next restart, a leaver whose account was never disabled, a mis-nested privileged group and a domain controller with Active Directory Web Services stopped. Each will follow the same pattern: planted cause, symptom-only ticket, evidence in the lab, verification from state and history.
