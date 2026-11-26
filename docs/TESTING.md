# Testing

## Suites

| Suite | File | Runs with | What it covers |
| --- | --- | --- | --- |
| Language | `tests/language.test.ts` | `bun test` | Expressions and operators, variables, arrays and hashtables, pipelines, functions and advanced functions, control flow and errors, the parser (incomplete input, positioned syntax errors, here-strings, argument mode) |
| Integration | `tests/integration.test.ts` | `bun test` | Spec tests 1, 2, 3, 6, 7 and 8 against the engine and interpreter together, AD cmdlet behaviour (identity rules, filters, password policy, nesting rules, `-WhatIf`), determinism of the seeded world |
| Persistence and sandbox | `tests/persistence-sandbox.test.ts` | `bun test` | Reload persistence, deletes staying deleted, unreadable data never overwritten, storage-full errors surfaced, cross-tab sync, empty `C:\Lab` staying empty, secret-free history; spec test 10 (no .NET, file system, network or browser access; runaway loops, recursion and huge ranges stopped; console usable afterwards) |
| Infrastructure | `tests/infrastructure.test.ts` | `bun test` | Baseline addressing and DNS, spec test 4 (firewall rule change seen by `Test-NetConnection` and share access), spec test 5 (stopped service found by diagnostics), service dependencies and logon failures, permissions for services, firewall, DNS and remoting, the domain controller dependency chain (ADWS, KDC, NTDS, DNS), DNS record changes, remote session isolation (`$using:`), security events, INC-002 and INC-003 end to end, lab faults, and upgrading a lab saved before Phase 2 |
| Cloud | `tests/cloud.test.ts` | `bun test` | Hybrid baseline, Entra operations and role checks, sync, Azure RBAC, locks, policy and networking, INC-004 to INC-006, upgrading older saves, and the Graph, ADSync and Az cmdlets |
| Endpoints | `tests/endpoints.test.ts` | `bun test` | Enrolment and determinism, upgrading a Phase 3 save, INC-007 to INC-010 played through (local fixes undone at check-in, tattooing, compliance only after a check-in, queued actions for offline devices), the daily remediation failing under the broken baseline, scripts as SYSTEM confined to their device, the HKLM registry provider and device cmdlets, Intune RBAC refusals and Graph filtering |
| Automation | `tests/automation.test.ts` | `bun test` | Baseline HR events and tasks, the JML assistant's joiner, mover and leaver runs and previews as different personas, end-state checks, scheduled tasks on lab time (logon failure, catch-up once), the toolkit functions and their approved fixes, the one-time `C:\Lab` upgrade |
| Python, Graph and reports | `tests/python.test.ts` | `bun test` | Python semantics matched to CPython (division, float repr, rounding, formatting, closures, unpacking, exceptions and tracebacks), files confined to `C:\Lab`, csv/json/datetime/re/collections, the Graph REST API (paging, `$select` defaults, advanced queries, scopes and roles, error shapes), the northstar module, `python` and `Invoke-MgGraphRequest` in the console, `.py` scheduled tasks, every report and its access rules |
| Infrastructure as code | `tests/iac.test.ts` | `bun test` | Bicep what-if, deploy, outputs and an idempotent re-run; compile errors and missing (or clashing) parameters; a Reader refused and Azure Policy applied to template resources; Terraform's subscription requirement, plan/apply/clean plan, outputs and state, drift from a portal change, `state rm` and import, a policy denial (and PowerShell splitting `-target=a.b`), fmt, validate and destroy |
| Learning | `tests/learning.test.ts` | `bun test` | The catalogue is complete; no exercise passes when it starts; the guided steps of 13 exercises solve them for 100 points; judging is by state (a `-WhatIf` run passes nothing, the same fix from the UI passes) and files must be written during the exercise; scoring, hints, one exercise at a time, persona switch and starter files; the console commands; INC-011 to INC-013 end to end; the troubleshooting wrapper; upgrading a Phase 5 save |
| End to end | `tests/e2e/acceptance.e2e.ts` | Bun + Playwright + Chromium against a running app | The Phase 1 acceptance example through the real UI, persistence across reload, INC-001 from investigation to resolution, a denied operation leaving data unchanged, disabling in the UI then failing sign-in, snapshot save/change/restore, audit filtering, running a starter script from the editor, the Infrastructure page (map, stopping a service and seeing diagnostics fail, toggling a firewall rule and seeing `Test-NetConnection` change, fixing a DNS record), the later phases' incidents (INC-004 now reclaims leavers' licence seats first), the Azure page's Bicep what-if and deploy and the Terraform panel's init, plan and apply, a guided exercise on the Learn page from start to review, mobile layouts, the dark theme, and no uncaught page errors |

Tests generate any password they need at run time; no credential literals are stored in the repository.

## Running

Unit and integration tests need only Bun (no `npm install`; the engine and interpreter have no package dependencies):

```bash
bun test tests/
```

End-to-end, against a running copy of the app (for example the App Builder preview), with a Chromium binary and the `playwright-core` package available:

```bash
NORTHSTAR_URL="http://localhost:5200/<base path>/" \
CHROMIUM_PATH="/path/to/chrome" \
PLAYWRIGHT_CORE="/path/to/node_modules/playwright-core" \
bun tests/e2e/acceptance.e2e.ts
```

Set `E2E_SHOTS=/some/folder` to save screenshots of failures. The script starts from a fresh browser profile, so it begins at the seeded baseline.

## Latest results (21 November 2026, Phase 6)

- `bun test tests/`: **247 pass, 0 fail** (10 files, about 100 s). Phase 6 adds `tests/iac.test.ts` (9 tests: Bicep and Terraform against the Azure model) and `tests/learning.test.ts` (27 tests: the catalogue, no exercise passing at start, 13 exercises solved by their guided steps, state-based judging, scoring, the console commands, INC-011 to INC-013 and upgrading a Phase 5 save). Older tests were updated for the new world: three more tickets, two more users (INC-013), one planted sync error, and INC-004 needing leavers' licence seats back (INC-012).
- `bun tests/e2e/acceptance.e2e.ts` against the dev preview in Chromium 1440×900: **34 passed, 0 failed**. New steps: Bicep what-if and deploy plus Terraform init, plan and apply on the Azure page's Deployments tab; a guided exercise on the Learn page from start to review; the Learn and Deployments pages at 390 pixels wide. INC-004 now reclaims leavers' E3 seats with Graph PowerShell before Leon's licence works. The first run after adding the Learn page lost its opening steps to the dev server reloading the page while it optimised new dependencies; the re-run passed.
- TypeScript (`tsc --noEmit`) and ESLint: no errors (remaining lint warnings are in template files).

## Earlier results (Phase 5)

- `bun test tests/`: 211 pass, 0 fail. `bun tests/e2e/acceptance.e2e.ts`: 32 passed, 0 failed.
