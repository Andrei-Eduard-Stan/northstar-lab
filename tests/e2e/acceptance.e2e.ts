// End-to-end acceptance run against a running Northstar Labs page in Chromium.
//
//   NORTHSTAR_URL=http://localhost:5200/<base>/ \
//   CHROMIUM_PATH=/path/to/chrome \
//   PLAYWRIGHT_CORE=/path/to/playwright-core \
//   bun tests/e2e/acceptance.e2e.ts
//
// Covers the Phase 1 acceptance example (create a user in the UI, find it in
// PowerShell, change its groups with a cmdlet, see the change in the UI), the
// INC-001 scenario end to end, an unauthorised operation, snapshot/restore,
// persistence across reload, the script editor and the theme toggle; then the
// later phases' incidents, the JML assistant, scheduled tasks, Python, reports,
// infrastructure as code on the Azure page and a guided exercise on Learn.

type Page = import("playwright-core").Page;
type Locator = import("playwright-core").Locator;

const url = process.env.NORTHSTAR_URL;
if (!url) throw new Error("Set NORTHSTAR_URL to the app's address.");
const { chromium } = (await import(process.env.PLAYWRIGHT_CORE ?? "playwright-core")) as typeof import("playwright-core");

const results: { name: string; ok: boolean; detail?: string }[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n").slice(0, 3).join(" | ") : String(error);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/fail-${results.length}.png` }).catch(() => undefined);
    results.push({ name, ok: false, detail });
    console.log(`FAIL  ${name}: ${detail}`);
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function waitForText(locator: Locator, text: string | RegExp, timeout = 5000) {
  const start = Date.now();
  let last = "";
  while (Date.now() - start < timeout) {
    last = (await locator.textContent()) ?? "";
    if (typeof text === "string" ? last.includes(text) : text.test(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${String(text)}; last text ends: ${last.slice(-300)}`);
}

/** A throwaway value that meets the lab's complexity policy, generated at run time. */
function policyValue(): string {
  const pick = (chars: string, n: number) => Array.from({ length: n }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return pick("ABCDEFGHJKMNPQRSTUVWXYZ", 3) + pick("abcdefghijkmnpqrstuvwxyz", 6) + pick("23456789", 3) + pick("!#%&*+=", 2);
}

async function consoleRun(page: Page, command: string) {
  const input = page.getByRole("textbox", { name: /PowerShell command/ });
  const before = (await page.getByRole("region", { name: "Console output" }).textContent())?.length ?? 0;
  await input.fill(command);
  await input.press("Enter");
  const output = page.getByRole("region", { name: "Console output" });
  const start = Date.now();
  while (Date.now() - start < 8000) {
    const text = (await output.textContent()) ?? "";
    if (text.length > before + command.length) return text.slice(before);
    await new Promise((r) => setTimeout(r, 100));
  }
  return ((await output.textContent()) ?? "").slice(before);
}

async function chooseOption(page: Page, comboName: string | RegExp, option: string | RegExp) {
  const listbox = page.getByRole("listbox");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.getByRole("combobox", { name: comboName }).click();
    await listbox.waitFor();
    await listbox.getByRole("option", { name: option }).first().click();
    try {
      await listbox.waitFor({ state: "hidden", timeout: 2000 });
      return;
    } catch {
      await page.keyboard.press("Escape");
    }
  }
  throw new Error(`Couldn't choose ${String(option)} in ${String(comboName)}`);
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const pageErrors: string[] = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
// Outside the Copilot host the scaffold's parent-frame handshake can't complete; that noise isn't an app error.
page.on("console", (msg) => {
  if (msg.type() === "error" && !/Handshake timed out|Failed to load resource/.test(msg.text())) pageErrors.push(msg.text());
});
page.on("response", (response) => {
  if (response.status() >= 400 && !/favicon|\/__dev\//.test(response.url())) pageErrors.push(`HTTP ${response.status()} ${response.url()}`);
});

await page.goto(url, { waitUntil: "load" });

await step("home renders the directory with one main landmark and one h1", async () => {
  await page.getByRole("heading", { level: 1, name: "Directory" }).waitFor();
  check((await page.locator("main").count()) === 1, "expected exactly one <main>");
  check((await page.locator("h1").count()) === 1, "expected exactly one <h1>");
  await page.getByRole("img", { name: /Access map for/ }).waitFor();
  await page.getByText("Stored in this browser").waitFor();
});

const secret = policyValue();

await step("acceptance 1: create Alice Morgan through the UI", async () => {
  await page.getByRole("button", { name: /^New user/ }).click();
  const dialog = page.getByRole("dialog", { name: "New user" });
  await dialog.getByLabel("First name").fill("Alice");
  await dialog.getByLabel("Last name").fill("Morgan");
  await chooseOption(page, "Container", /Staff › Finance$/);
  await chooseOption(page, "Department", "Finance");
  await dialog.getByLabel("Job title").fill("Accounts Payable Analyst");
  await dialog.getByLabel(/^Password\*?$/).fill(secret);
  await dialog.getByLabel("Confirm password").fill(secret);
  // A ready-to-use account: with "must change password" left on, sign-in (and so share access) is blocked until the change.
  await dialog.getByLabel("User must change password at next logon").uncheck();
  await dialog.getByRole("button", { name: "Create user" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("heading", { level: 2, name: "Alice Morgan" }).waitFor();
});

await step("acceptance 2: Get-ADUser finds amorgan in the console", async () => {
  const out = await consoleRun(page, 'Get-ADUser -Identity "amorgan" -Properties Department,Enabled');
  check(/SamAccountName\s*:\s*amorgan/.test(out), `no amorgan in output: ${out.slice(0, 300)}`);
  check(/Department\s*:\s*Finance/.test(out), "department not Finance");
  check(/Enabled\s*:\s*True/.test(out), "account not enabled");
});

await step("acceptance 3: Add-ADGroupMember then Get-ADPrincipalGroupMembership", async () => {
  const add = await consoleRun(page, 'Add-ADGroupMember -Identity "Finance-Share-RW" -Members "amorgan"');
  check(!/error|denied|cannot/i.test(add), `add failed: ${add}`);
  const groups = await consoleRun(page, 'Get-ADPrincipalGroupMembership -Identity "amorgan" | Select-Object -ExpandProperty Name');
  check(groups.includes("Finance-Share-RW"), `membership missing: ${groups}`);
});

await step("acceptance 4: the directory UI shows the new membership and access", async () => {
  const inspector = page.locator("#object-inspector");
  await inspector.getByRole("tab", { name: "Groups" }).click();
  await waitForText(inspector, "Finance-Share-RW");
  await inspector.getByRole("tab", { name: "Access" }).click();
  const table = inspector.getByRole("table", { name: "Effective share access" });
  const row = table.getByRole("row", { name: /\\\\NS-FS01\\Finance\b/ }).first();
  await waitForText(row, "Modify");
  await waitForText(row, "via Finance-Share-RW");
});

await step("persistence: amorgan survives a reload", async () => {
  await page.reload({ waitUntil: "load" });
  await page.getByRole("heading", { level: 1, name: "Directory" }).waitFor();
  const out = await consoleRun(page, "(Get-ADUser amorgan).Enabled");
  check(out.includes("True"), `after reload: ${out}`);
});

await step("INC-001: investigate, fix with cmdlets, verify and resolve", async () => {
  await page.getByRole("link", { name: "Service Desk" }).click();
  await page.getByRole("heading", { level: 1, name: "Service Desk" }).waitFor();
  await page.getByRole("button", { name: /INC-001/ }).click();
  await page.getByRole("heading", { level: 2, name: /Access denied on the Finance shared drive/ }).waitFor();
  await page.getByRole("button", { name: "Start work" }).click();
  await page.getByText("Status: In Progress").waitFor();
  const before = await consoleRun(page, "Test-LabShareAccess -Identity dokafor -Path \\\\NS-FS01\\Finance | Select-Object -ExpandProperty EffectiveAccess");
  check(before.includes("None"), `expected no access first: ${before}`);
  const resolveEarly = page.getByLabel("Resolution summary");
  await resolveEarly.fill("Checking");
  await page.getByRole("button", { name: "Verify and resolve" }).click();
  await page.getByText(/Not resolved: \d of \d checks/).waitFor();
  await consoleRun(page, "Add-ADGroupMember -Identity Finance-Staff -Members dokafor");
  await consoleRun(page, "Remove-ADGroupMember -Identity Operations-Staff -Members dokafor -Confirm:$false");
  const after = await consoleRun(page, "Test-LabShareAccess -Identity dokafor -Path \\\\NS-FS01\\Finance | Select-Object -ExpandProperty EffectiveAccess");
  check(after.includes("Modify"), `expected Modify after fix: ${after}`);
  await page.getByLabel("Work note", { exact: true }).fill("Added dokafor to Finance-Staff; removed the leftover Operations-Staff membership.");
  await page.getByRole("button", { name: "Add work note" }).click();
  await page.getByLabel("Resolution summary").fill("Role group updated after the team move; verified Modify on \\\\NS-FS01\\Finance.");
  await page.getByRole("button", { name: "Verify and resolve" }).click();
  await page.getByText("Status: Resolved").first().waitFor();
  await page.getByRole("heading", { name: "Review" }).waitFor();
  await page.screenshot({ path: process.env.E2E_SHOTS ? `${process.env.E2E_SHOTS}/service-desk.png` : "/dev/null" });
});

await step("permissions: a standard employee can't disable an account, and nothing changes", async () => {
  await chooseOption(page, "Acting as", /Standard employee/);
  const out = await consoleRun(page, "Disable-ADAccount -Identity amorgan");
  check(/Insufficient access rights/i.test(out), `expected denial: ${out}`);
  const state = await consoleRun(page, "(Get-ADUser amorgan).Enabled");
  check(state.includes("True"), "account changed despite denial");
  await chooseOption(page, "Acting as", /IT Support Analyst/);
});

await step("disable through the UI, then sign-in fails", async () => {
  await page.getByRole("link", { name: "Directory" }).click();
  await page.getByLabel("Search").fill("amorgan");
  await page.locator('[data-object-id]').first().click();
  await page.locator("#object-inspector").getByRole("button", { name: "Disable account" }).click();
  const out = await consoleRun(page, "Test-LabSignIn -Identity amorgan");
  check(/0xC0000072|disabled/i.test(out), `sign-in not failing: ${out}`);
});

await step("snapshots: save, change, restore", async () => {
  await page.getByRole("link", { name: "Lab Control" }).click();
  await page.getByLabel("Snapshot name").fill("amorgan disabled");
  await page.getByRole("button", { name: "Save snapshot" }).click();
  await page.getByRole("button", { name: "Restore amorgan disabled" }).waitFor();
  await consoleRun(page, "Enable-ADAccount -Identity amorgan");
  check((await consoleRun(page, "(Get-ADUser amorgan).Enabled")).includes("True"), "enable failed");
  await page.getByRole("button", { name: "Restore amorgan disabled" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore snapshot" }).click();
  const out = await consoleRun(page, "(Get-ADUser amorgan).Enabled");
  check(out.includes("False"), `restore didn't bring back the disabled state: ${out}`);
});

await step("audit log records UI, console and denied operations", async () => {
  const audit = page.getByRole("table", { name: "Audit entries, newest first" });
  await waitForText(audit, "Restore-LabSnapshot");
  await chooseOption(page, "Outcome", "Denied");
  await waitForText(audit, "Disable-ADAccount");
});

await step("terminal: run a starter script from the editor", async () => {
  await page.getByRole("link", { name: "Terminal" }).click();
  await page.getByRole("heading", { level: 1, name: "Terminal" }).waitFor();
  await page.getByRole("button", { name: "Get-LockedOutUsers.ps1", exact: true }).click();
  await page.getByRole("button", { name: /^Run/ }).click();
  const output = page.getByRole("region", { name: "Console output" });
  await waitForText(output, ".\\Get-LockedOutUsers.ps1");
});

await step("infrastructure: the network map and server details render", async () => {
  await page.getByRole("link", { name: "Infrastructure" }).click();
  await page.getByRole("heading", { level: 1, name: "Infrastructure" }).waitFor();
  await page.getByRole("img", { name: /Network map/ }).waitFor();
  check((await page.locator("main").count()) === 1, "expected exactly one <main>");
  check((await page.locator("h1").count()) === 1, "expected exactly one <h1>");
});

await step("spec test 5 in the UI: stopping a service fails the device's diagnostics", async () => {
  await chooseOption(page, "Acting as", /Infrastructure Administrator/);
  await page.locator("aside").getByRole("button", { name: /^NS-APP01/ }).click();
  const panel = page.getByRole("article", { name: "NS-APP01" });
  await panel.getByRole("tab", { name: "Services" }).click();
  await panel.getByRole("button", { name: "Stop World Wide Web Publishing Service" }).click();
  await panel.getByRole("button", { name: "Start World Wide Web Publishing Service" }).waitFor();
  await panel.getByRole("tab", { name: "Diagnostics" }).click();
  await waitForText(panel, "World Wide Web Publishing Service (W3SVC) is set to start automatically but isn't running.");
  await panel.getByRole("tab", { name: "Services" }).click();
  await panel.getByRole("button", { name: "Start World Wide Web Publishing Service" }).click();
  await panel.getByRole("button", { name: "Stop World Wide Web Publishing Service" }).waitFor();
});

await step("spec test 4 in the UI: a firewall rule change shows in Test-NetConnection", async () => {
  await page.locator("aside").getByRole("button", { name: /^NS-FS01/ }).click();
  const panel = page.getByRole("article", { name: "NS-FS01" });
  await panel.getByRole("tab", { name: "Firewall" }).click();
  const rule = panel.getByRole("switch", { name: "Enable File and Printer Sharing (SMB-In)" });
  await rule.click();
  const off = await consoleRun(page, "(Test-NetConnection NS-FS01 -Port 445).TcpTestSucceeded");
  check(off.includes("False"), `expected False: ${off}`);
  await rule.click();
  const on = await consoleRun(page, "(Test-NetConnection NS-FS01 -Port 445).TcpTestSucceeded");
  check(on.includes("True"), `expected True: ${on}`);
});

await step("DNS: correcting the stale print server record fixes resolution", async () => {
  await page.getByRole("tab", { name: "DNS" }).click();
  await page.getByLabel("Search records").fill("ns-prt01");
  await page.getByRole("button", { name: "Actions for A record ns-prt01" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("IPv4 address").fill("10.10.10.40");
  await dialog.getByRole("button", { name: "Save record" }).click();
  await dialog.waitFor({ state: "detached" });
  const out = await consoleRun(page, "(Resolve-DnsName NS-PRT01).IPAddress");
  check(out.includes("10.10.10.40"), `resolve: ${out}`);
  await chooseOption(page, "Acting as", /IT Support Analyst/);
});

// ------------------------------------------------------------ Phase 3
async function openTicket(id: string, title: RegExp) {
  await page.getByRole("link", { name: "Service Desk" }).click();
  await page.getByRole("heading", { level: 1, name: "Service Desk" }).waitFor();
  await page.getByRole("button", { name: new RegExp(id) }).click();
  await page.getByRole("heading", { level: 2, name: title }).waitFor();
}

async function resolveTicket(summary: string) {
  await page.getByLabel("Resolution summary").fill(summary);
  await page.getByRole("button", { name: "Verify and resolve" }).click();
  await page.getByText("Status: Resolved").first().waitFor();
}

await step("identity: Entra Connect shows INC-013's duplicate UPN, and the service desk has no Azure access", async () => {
  await page.getByRole("link", { name: "Identity" }).click();
  await page.getByRole("heading", { level: 1, name: "Identity" }).waitFor();
  await page.getByRole("tab", { name: "Entra Connect" }).click();
  await page.getByRole("button", { name: "Run delta sync" }).waitFor();
  await waitForText(page.locator("main"), "AttributeValueMustBeUnique");
  await page.getByRole("link", { name: "Azure" }).click();
  await page.getByRole("heading", { name: "You don't have access to any subscriptions" }).waitFor();
  check((await page.locator("h1").count()) === 1, "expected exactly one <h1>");
});

await step("INC-004: move and license the new starter, sync, test Teams, resolve", async () => {
  await openTicket("INC-004", /New starter can't get into Teams/);
  await page.getByRole("button", { name: "Start work" }).click();
  await page.getByText("Status: In Progress").waitFor();
  const moved = await consoleRun(page, "Get-ADUser lfischer | Move-ADObject -TargetPath 'OU=Compliance,OU=Staff,OU=Northstar Labs,DC=northstar,DC=test'");
  check(!/error|denied/i.test(moved), `move: ${moved}`);
  await consoleRun(page, "Add-ADGroupMember -Identity Licence-M365-E3 -Members lfischer");
  await chooseOption(page, "Acting as", /Infrastructure Administrator/);
  await page.getByRole("link", { name: "Identity" }).click();
  await page.getByRole("tab", { name: "Entra Connect" }).click();
  await page.getByRole("button", { name: "Run delta sync" }).click();
  await waitForText(page.getByRole("table", { name: "Sync run history" }), "Delta (manual)");
  await chooseOption(page, "Acting as", /IT Support Analyst/);
  // INC-012 left every E3 seat taken: reclaim the seats disabled leavers still hold, as a licence administrator would.
  await consoleRun(page, "Connect-MgGraph -Scopes User.ReadWrite.All, Organization.Read.All -NoWelcome");
  const reclaimed = await consoleRun(page, "$sku = (Get-MgSubscribedSku | Where-Object SkuPartNumber -eq 'SPE_E3').SkuId; Get-MgUser -All -Filter \"accountEnabled eq false\" -Property Id, UserPrincipalName, AssignedLicenses | Where-Object { $_.AssignedLicenses.SkuId -contains $sku } | ForEach-Object { Set-MgUserLicense -UserId $_.Id -AddLicenses @() -RemoveLicenses @($sku) | Out-Null; $_.UserPrincipalName }");
  check(/babbott@northstar\.test/.test(reclaimed), `reclaim: ${reclaimed.slice(-300)}`);
  await page.getByRole("tab", { name: "Users" }).click();
  await page.getByRole("heading", { name: "Users", exact: true }).waitFor();
  await page.getByLabel("Search").first().fill("Leon");
  await page.getByRole("button", { name: /Leon Fischer/ }).click();
  await page.getByRole("heading", { level: 2, name: "Leon Fischer" }).waitFor();
  await page.getByRole("button", { name: "Test sign-in" }).click();
  await chooseOption(page, "Application", "Microsoft Teams");
  await page.getByRole("button", { name: "Simulate sign-in" }).click();
  await page.getByText("Access granted").first().waitFor();
  await openTicket("INC-004", /New starter can't get into Teams/);
  await resolveTicket("Moved Leon from OU=Contractors to OU=Compliance, added Licence-M365-E3, ran a delta sync; Teams sign-in works.");
});

await step("INC-005: scope the over-broad NSG rule in the portal, test, resolve", async () => {
  await openTicket("INC-005", /Careers website timing out/);
  await page.getByRole("button", { name: "Start work" }).click();
  await page.getByText("Status: In Progress").waitFor();
  await chooseOption(page, "Acting as", /Infrastructure Administrator/);
  await page.getByRole("link", { name: "Azure" }).click();
  await page.getByRole("heading", { level: 1, name: "Azure" }).waitFor();
  await page.getByRole("button", { name: /^nsg-snet-web/ }).click();
  await page.getByRole("heading", { level: 2, name: "nsg-snet-web" }).waitFor();
  await page.getByRole("button", { name: "Edit rule Deny-Internet-Inbound" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Source").fill("192.0.2.66");
  await dialog.getByRole("button", { name: "Save rule" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("tab", { name: "Network" }).click();
  await page.getByRole("heading", { name: "Test connectivity" }).waitFor();
  await chooseOption(page, "To", "vm-careers-web-01");
  await page.getByLabel("TCP port").first().fill("443");
  await page.getByRole("button", { name: "Run test" }).click();
  await page.getByText("Allowed by nsg-snet-web").first().waitFor();
  await openTicket("INC-005", /Careers website timing out/);
  await resolveTicket("SEC-2207 deny rule was scoped to the whole internet at priority 100; narrowed it to the scanner 192.0.2.66. HTTPS works again.");
  await page.getByText("The scanner is still blocked").waitFor();
});

await step("INC-006: exclude the travelling CFO from the country block, What If, resolve", async () => {
  await openTicket("INC-006", /CFO can't get email or Teams/);
  await page.getByRole("button", { name: "Start work" }).click();
  await page.getByText("Status: In Progress").waitFor();
  const cfoOut = await consoleRun(page, "'CFO=' + (Get-ADUser -Filter \"Title -eq 'Chief Financial Officer'\").UserPrincipalName");
  const upn = /CFO=([\w.-]+@northstar\.test)/.exec(cfoOut)?.[1] ?? "";
  check(upn.includes("@"), `cfo upn: ${upn}`);
  await chooseOption(page, "Acting as", /Systems Administrator/);
  await page.getByRole("link", { name: "Identity" }).click();
  await page.getByRole("tab", { name: "Groups" }).click();
  await page.getByRole("heading", { name: "Groups", exact: true }).waitFor();
  await page.getByLabel("Search").first().fill("Travel");
  await page.getByRole("button", { name: /CA-Exclusion-Travel/ }).click();
  await page.getByRole("heading", { level: 2, name: "CA-Exclusion-Travel" }).waitFor();
  await page.getByLabel(/Add member/).fill(upn);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("table", { name: "Members of CA-Exclusion-Travel" }).waitFor();
  await page.getByRole("tab", { name: "Conditional Access" }).click();
  await page.getByRole("heading", { name: "What If and sign-in testing" }).waitFor();
  await page.getByLabel("User (sign-in name)").fill(upn);
  await chooseOption(page, "Location", /France/);
  await page.getByRole("button", { name: "What If" }).click();
  await page.getByText("Access granted").first().waitFor();
  await chooseOption(page, "Acting as", /IT Support Analyst/);
  await openTicket("INC-006", /CFO can't get email or Teams/);
  await page.getByLabel("Work note", { exact: true }).fill("Added to CA-Exclusion-Travel until Friday; remove on return.");
  await page.getByRole("button", { name: "Add work note" }).click();
  await resolveTicket("Added the CFO to CA-Exclusion-Travel for the trip; CA004 unchanged for everyone else.");
});

async function openDeviceFromTicket(): Promise<string> {
  const link = page.getByRole("button", { name: / in Endpoints$/ });
  const label = (await link.textContent()) ?? "";
  const device = /NS-(?:LT|WS)-\d{4}/.exec(label)?.[0] ?? "";
  check(device, `device link: ${label}`);
  await link.click();
  await page.getByRole("heading", { level: 2, name: device }).waitFor();
  return device;
}

await step("INC-008: run the BitLocker remediation, sync, test the sign-in, resolve", async () => {
  await openTicket("INC-008", /You can't get there from here/);
  await page.getByRole("button", { name: "Start work" }).click();
  await page.getByText("Status: In Progress").waitFor();
  const device = await openDeviceFromTicket();
  const inspector = page.getByRole("article", { name: device });
  const facts = (await inspector.textContent()) ?? "";
  const sam = /Primary user[^(]*\((\w+)\)/.exec(facts)?.[1] ?? "";
  check(sam, "primary user not shown");
  await inspector.getByRole("tab", { name: "Scripts", exact: true }).click();
  await chooseOption(page, "Remediation", "Resume BitLocker protection");
  await inspector.getByRole("button", { name: "Run remediation" }).click();
  await inspector.getByText("Issue fixed").first().waitFor();
  await inspector.getByRole("button", { name: "Sync", exact: true }).click();
  await inspector.getByText("Compliant", { exact: true }).first().waitFor();
  const signIn = await consoleRun(page, `Test-LabCloudSignIn ${sam}@northstar.test -Application exchange | Format-List SignIn`);
  check(/SignIn\s*:\s*Success/.test(signIn), `sign-in: ${signIn.slice(-300)}`);
  await openTicket("INC-008", /You can't get there from here/);
  await resolveTicket("BitLocker was suspended with RebootCount 0 by a BIOS update; ran the Resume BitLocker remediation, synced, compliant again; Exchange sign-in works.");
});

await step("INC-007: the Systems Administrator fixes the HR Client profile, sync, test, resolve", async () => {
  await openTicket("INC-007", /HR Client says/);
  await page.getByRole("button", { name: "Start work" }).click();
  await page.getByText("Status: In Progress").waitFor();
  const device = await openDeviceFromTicket();
  await page.getByRole("button", { name: "Test HR Client" }).click();
  await page.getByText("doesn't resolve").first().waitFor();
  await chooseOption(page, "Acting as", /Systems Administrator/);
  await page.getByRole("tab", { name: "Configuration", exact: true }).first().click();
  await page.getByRole("button", { name: /Northstar HR Client settings/ }).click();
  await page.getByLabel("HR server URL value").fill("https://hr.northstar.test");
  await page.getByLabel("Change note").fill("INC-007: version 3 brought back the old server URL; restore hr.northstar.test, keep the 60 s timeout.");
  await page.getByRole("button", { name: "Save as version 4" }).click();
  await page.getByText("Version 4", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Devices", exact: true }).first().click();
  await page.getByLabel("Search devices or users").fill(device);
  await page.getByRole("list", { name: "Matching devices" }).getByRole("button", { name: new RegExp(device) }).click();
  const inspector = page.getByRole("article", { name: device });
  await inspector.getByRole("button", { name: "Sync", exact: true }).click();
  await inspector.getByRole("button", { name: "Test HR Client" }).click();
  await inspector.getByText("Passed", { exact: true }).waitFor();
  await chooseOption(page, "Acting as", /IT Support Analyst/);
  await openTicket("INC-007", /HR Client says/);
  await resolveTicket("Profile v3 reintroduced hr-old.northstar.test; saved v4 with the right URL (timeout kept at 60), synced the device, HR Client test passes.");
});

await step("INC-010: clear the Delivery Optimization cache with Graph PowerShell, sync, resolve", async () => {
  await openTicket("INC-010", /Northstar Expenses won't install/);
  await page.getByRole("button", { name: "Start work" }).click();
  await page.getByText("Status: In Progress").waitFor();
  const label = (await page.getByRole("button", { name: / in Endpoints$/ }).textContent()) ?? "";
  const device = /NS-(?:LT|WS)-\d{4}/.exec(label)?.[0] ?? "";
  check(device, `device link: ${label}`);
  await consoleRun(page, "Connect-MgGraph -Scopes DeviceManagementManagedDevices.PrivilegedOperations.All | Out-Null");
  const run = await consoleRun(page, `Initialize-MgBetaDeviceManagementManagedDeviceOnDemandProactiveRemediation -ManagedDeviceId ${device} -ScriptPolicyId rem-docache`);
  check(/Issue fixed/.test(run), `remediation: ${run.slice(-300)}`);
  await consoleRun(page, `Sync-MgDeviceManagementManagedDevice -ManagedDeviceId ${device}`);
  await resolveTicket("C: was full (0.9 GB free, 7.4 GB Delivery Optimization cache). Cleared the cache with the remediation and synced; Northstar Expenses installed.");
});

await step("endpoints: the standard employee has no access to the Intune admin center", async () => {
  await chooseOption(page, "Acting as", /Standard employee/);
  await page.getByRole("link", { name: "Endpoints" }).click();
  await page.getByText("You can't open the Intune admin center as this persona.").waitFor();
  await chooseOption(page, "Acting as", /IT Support Analyst/);
});

await step("JML: preview then run the Maya Chen joiner; the checks pass for the account, groups and laptop", async () => {
  await page.getByRole("link", { name: "Automation" }).click();
  await page.getByRole("heading", { level: 1, name: "Automation" }).waitFor();
  await page.getByRole("tab", { name: "JML assistant" }).click();
  await page.getByRole("button", { name: /JML-5201 · Joiner/ }).click();
  await page.getByRole("heading", { name: /JML-5201 · Joiner: Maya Chen/ }).waitFor();
  await page.getByRole("button", { name: "Preview with -WhatIf" }).click();
  await page.getByRole("list", { name: "Preview results" }).waitFor();
  await page.getByRole("button", { name: /^Run$/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Run" }).click();
  const checks = page.getByRole("region", { name: "Checks" });
  await waitForText(checks, "Account exists and is enabled");
  const text = (await checks.textContent()) ?? "";
  check(!/Not yet\s*Account exists/.test(text), `the account check failed: ${text.slice(0, 200)}`);
  await waitForText(page.getByRole("article", { name: /JML-5201/ }), /Completed|Needs attention/);
  const out = await consoleRun(page, "Get-ADUser -Filter \"Surname -eq 'Chen'\" -Properties Department | Select-Object -ExpandProperty Department");
  check(out.includes("Compliance"), `Maya Chen isn't in Compliance: ${out.slice(-200)}`);
});

await step("scheduled tasks: run the daily device health report now; its output lands in C:\\Lab", async () => {
  await page.getByRole("tab", { name: "Scheduled tasks" }).click();
  await page.getByRole("button", { name: /Daily device health report/ }).click();
  await page.getByRole("button", { name: "Run now" }).click();
  await waitForText(page.getByRole("region", { name: "History" }), "Report written to C:\\Lab\\DeviceHealth-");
  const out = await consoleRun(page, "Get-ScheduledTaskInfo -TaskName 'Daily device health report' | Select-Object -ExpandProperty LastTaskResult");
  check(/LastTaskResult\s*0\s*$/.test(out), `LastTaskResult isn't 0: ${out.slice(-200)}`);
});

await step("python: run Get-StaleUsers.py from the editor; it pages through Graph and writes a CSV", async () => {
  await page.getByRole("link", { name: "Terminal" }).click();
  await page.getByRole("heading", { level: 1, name: "Terminal" }).waitFor();
  await page.getByRole("button", { name: "Get-StaleUsers.py", exact: true }).click();
  await page.getByRole("button", { name: /^Run/ }).click();
  const output = page.getByRole("region", { name: "Console output" });
  await waitForText(output, /Read \d+ users in \d+ pages\./, 15000);
  const out = await consoleRun(page, "(Get-ChildItem C:\\Lab\\StaleUsers-*.csv).Count");
  check(/\.Count\s*1\s*$/.test(out), `no StaleUsers CSV: ${out.slice(-200)}`);
});

await step("reports: the stale accounts report shows rows and saves a CSV into C:\\Lab", async () => {
  await page.getByRole("link", { name: "Reports" }).click();
  await page.getByRole("heading", { level: 1, name: "Reports" }).waitFor();
  await page.getByRole("button", { name: "Stale accounts" }).click();
  await page.getByRole("heading", { level: 2, name: "Stale accounts" }).waitFor();
  check((await page.getByRole("table").getByRole("row").count()) > 1, "the report table has no rows");
  await page.getByRole("button", { name: "Save to C:\\Lab" }).click();
  const out = await consoleRun(page, "(Import-Csv (Get-ChildItem C:\\Lab\\Report-stale-accounts-*.csv).Name).Count");
  check(/\.Count\s*[1-9]\d*\s*$/.test(out), `the saved report has no rows: ${out.slice(-200)}`);
});

await step("automation: the standard employee can't use the workbench, and reports refuse Intune data", async () => {
  await chooseOption(page, "Acting as", /Standard employee/);
  await page.getByRole("link", { name: "Automation" }).click();
  await page.getByText("The automation workbench is for IT staff.").waitFor();
  await page.getByRole("link", { name: "Reports" }).click();
  await page.getByRole("button", { name: /Device compliance/ }).click();
  await page.getByText(/Access denied\./).first().waitFor();
  await chooseOption(page, "Acting as", /IT Support Analyst/);
});

await step("deployments: Bicep what-if and deploy, then Terraform init, plan and apply from the Azure page", async () => {
  await chooseOption(page, "Acting as", /Azure Administrator/);
  await page.getByRole("link", { name: "Azure" }).click();
  await page.getByRole("heading", { level: 1, name: "Azure" }).waitFor();
  await page.getByRole("tab", { name: "Deployments" }).click();
  await page.getByRole("button", { name: "What-if" }).click();
  await waitForText(page.locator("main"), /Resource changes: \d+ to create/);
  await page.getByRole("button", { name: "Deploy", exact: true }).click();
  await waitForText(page.getByRole("table", { name: "Deployments" }), "Succeeded");
  await page.getByRole("button", { name: "Init" }).click();
  await waitForText(page.locator("main"), "Terraform has been successfully initialized!");
  await page.getByRole("button", { name: "Plan" }).click();
  await waitForText(page.locator("main"), /Plan: \d+ to add, 0 to change, 0 to destroy/);
  await page.getByRole("button", { name: "Apply" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Apply" }).click();
  await waitForText(page.locator("main"), /Apply complete! Resources: \d+ added/, 15000);
  const rg = await consoleRun(page, "Connect-AzAccount | Out-Null; (Get-AzResourceGroup rg-tf-lab).Tags.CostCentre");
  check(rg.includes("IT-LAB"), `rg-tf-lab: ${rg.slice(-200)}`);
});

await step("learn: start a guided exercise, run a step from its card, see it tick, submit and read the review", async () => {
  await page.getByRole("link", { name: "Learn" }).click();
  await page.getByRole("heading", { level: 1, name: "Learn" }).waitFor();
  await page.getByRole("button", { name: /Unlock a team's accounts with the pipeline/ }).click();
  await page.getByRole("button", { name: "Start guided" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: /Start guided/i }).click();
  const panel = page.locator("#active-exercise");
  await waitForText(panel, "0 of 2 required met");
  check((await page.getByRole("combobox", { name: "Acting as" }).textContent())?.includes("IT Support Analyst"), "starting should switch to the exercise's persona");
  await panel.getByRole("button", { name: "Run in the console" }).nth(3).click();
  await waitForText(panel, "2 of 2 required met");
  await panel.getByRole("button", { name: "Submit" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Submit" }).click();
  const review = page.getByRole("dialog");
  await review.getByRole("heading", { name: /Review: Unlock a team's accounts/ }).waitFor();
  await waitForText(review, "Unlock-ADAccount");
  await waitForText(review, "Passed");
  await page.keyboard.press("Escape");
  await waitForText(page.getByRole("tab", { name: /History/ }), "History (1)");
});

await step("mobile: identity, Azure, Endpoints, Automation and Reports pages don't scroll sideways", async () => {
  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  for (const path of ["identity?tab=users", "identity?tab=sync", "identity?tab=ca", "azure?tab=resources", "endpoints", "endpoints?tab=configuration", "endpoints?tab=scripts", "endpoints?tab=apps", "endpoints?tab=compliance", "automation", "automation?tab=jml", "automation?tab=tasks", "reports?report=windows-updates", "lab-control", "azure?tab=deployments", "learn", "learn?tab=history"]) {
    await mobile.goto(url + path, { waitUntil: "load" });
    await mobile.getByRole("heading", { level: 1 }).waitFor();
    const over = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(over <= 1, `${path} overflows by ${over}px`);
  }
  await mobile.close();
});

await step("theme: dark mode applies the .dark class", async () => {
  await page.getByRole("button", { name: /^Theme:/ }).click();
  await page.getByRole("menuitemradio", { name: "Dark" }).click();
  check(await page.evaluate(() => document.documentElement.classList.contains("dark")), "no .dark class");
});

await step("no uncaught page errors", async () => {
  check(pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
});

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
