# Real execution: design (not built)

Northstar Labs runs entirely in the browser: a PowerShell-subset interpreter, a Python subset and one simulated organisation. Two optional extensions would let some exercises run against real software. Neither is built, because both need a backend process, and an App Builder app is a static web app with no server of its own. This document records the design so it can be built as a separate component later.

## 1. Real PowerShell runner

**Goal.** Run a learner's script in real PowerShell 7 (`pwsh`) while the lab's simulated directory, cloud and devices stay the source of truth, so scripts behave exactly as PowerShell does (formatting, .NET, edge cases) and still change the lab.

**Shape.**

- A small local service, `northstar-runner`, listening on `127.0.0.1` only. The browser app calls it when the user picks "Real PowerShell" as the execution mode in the Terminal.
- Each run starts a fresh container from a read-only image with `pwsh` 7.4 and a `Northstar` module. The container has no network except a socket back to the runner, CPU and memory limits, a 60-second timeout and a disposable working folder seeded with the current `C:\Lab` files.
- The `Northstar` module defines the lab's cmdlets (`Get-ADUser`, `Set-AzStorageAccount`, ...). Each one sends a JSON request (operation, parameters, persona) to the runner, which forwards it to the browser over the open connection. The browser runs the same engine operation the simulated cmdlet uses (rights, audit, `-WhatIf`) and returns the result as JSON, which the module turns into PowerShell objects.
- Output, errors and changed files come back to the console. The audit log records the source as "PowerShell (pwsh)".

**Safety.** No access to the host file system, network or credentials; the image is pinned and signed; runs are serialised per user; anything the container writes outside its folder is discarded. The runner refuses requests from any origin but the app's.

**Install.** Windows 11: Docker Desktop or Podman, then `northstar-runner.exe` as a per-user startup item. Arch Linux: `podman` from the official repositories, then the runner as a systemd user service. The app would show the runner's status in Lab Control and fall back to the browser interpreter when it's absent.

## 2. Real VM or tenant integration

**Goal.** Let selected exercises (for example "recover a stopped service" or "harden a storage account") run against Windows Server and Windows 11 VMs or a test Azure tenant that the learner owns, with the lab's brief, hints and verification around them.

**Shape.**

- A connection profile per target, entered in Lab Control: a Hyper-V or Proxmox lab (WinRM over HTTPS with a dedicated local account), or an Azure test subscription and Entra tenant (a service principal with Reader plus the roles an exercise needs, created by a script the learner runs).
- An exercise marked as "real-capable" has a `realSetup` (PowerShell or Azure CLI to stage the starting state on the target) and `realChecks` (read-only queries that return the same evidence the simulated criteria produce). The learning engine keeps judging on outcomes; only the data source changes.
- The runner from section 1 executes `realSetup` and `realChecks` with the profile's credentials, which never reach the browser.

**Safety.** Real targets must be lab-only: the setup script tags them and the runner refuses any subscription or domain without the tag. Staging changes are limited to the exercise's resource group or OU, and every change is listed for approval before it runs.

## Status in the app

Lab Control and the Learn page don't offer either mode. Every exercise runs in the simulation, which is enough to practise the skills; see SIMULATION_LIMITATIONS.md for what the simulation leaves out.
