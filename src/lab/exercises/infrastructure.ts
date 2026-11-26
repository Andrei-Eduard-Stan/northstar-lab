// Exercises: Windows Server administration, networking fundamentals, endpoint
// management and troubleshooting (service desk scenarios run as assessments).

import { cidrOverlaps, cidrWithin, findResourceGroup, getResource, resourceIdFor } from "../azure";
import { cloudGroupByName } from "../entra";
import { appStatuses, primaryDeviceOf } from "../endpoints";
import { computerByName, endpointOf, findService, firewallAllows, firewallEnabled, resolveName, serviceRunning } from "../infra";
import type { ExerciseDef } from "../learning-types";
import type { AzVnet, ComputerObject, World } from "../types";
import { did, fail, list, outcome, peopleIn } from "./check-kit";

function server(world: World, name: string): ComputerObject {
  const c = computerByName(world, name);
  if (!c) throw new Error(`${name} no longer exists in this lab. Reset the lab (Lab Control) to restore it.`);
  return c;
}

// ------------------------------------------------------------ Windows Server
const serviceRecovery: ExerciseDef = {
  id: "ws-service-recovery",
  track: "windows-server",
  title: "Bring a stopped service back for good",
  level: "Foundation",
  minutes: 15,
  persona: "sysadmin",
  summary: "Start a stopped application service on a server and make sure it survives the next reboot.",
  objectives: ["Inspect services remotely with Get-Service and Get-CimInstance", "Start a service and set its start type", "Fix the cause, not just the symptom"],
  prerequisites: ["The Infrastructure page, or Invoke-Command basics"],
  brief:
    "After last night's patching the HR system (hr.northstar.test on NS-APP01) shows \"Service Unavailable\". The application team say their NorthstarHR service didn't come back after the reboot. Get it running, and make sure it starts by itself after the next patch night.",
  initialState: ["The NorthstarHR service on NS-APP01 is stopped.", "Someone set its start type to Manual during troubleshooting last month."],
  requiredOutcome: ["NorthstarHR is running on NS-APP01.", "Its start type is Automatic."],
  concepts: [
    { title: "Status vs start type", body: "Status is now (Running, Stopped); the start type is what happens at boot (Automatic, Manual, Disabled). Starting a Manual service fixes today only." },
    { title: "Remote administration", body: "Get-Service -ComputerName and Invoke-Command { } -ComputerName run against the server over WinRM, so you don't need an interactive logon." },
    { title: "Least disruption", body: "Restarting the whole server would also start it, but takes every other service down and still leaves the start type wrong." },
  ],
  steps: [
    { title: "Look at the service", body: "Check status and start type.", commands: ["Invoke-Command -ComputerName NS-APP01 { Get-Service -Name NorthstarHR | Select-Object Name, Status, StartType }"] },
    { title: "Fix the start type", body: "Make it start at boot.", commands: ["Invoke-Command -ComputerName NS-APP01 { Set-Service -Name NorthstarHR -StartupType Automatic }"], gui: "Infrastructure > NS-APP01 > Services", completes: ["automatic"] },
    { title: "Start it", body: "Start the service and confirm.", commands: ["Invoke-Command -ComputerName NS-APP01 { Start-Service -Name NorthstarHR; Get-Service NorthstarHR }"], completes: ["running"] },
  ],
  hints: ["Get-Service shows Status and StartType: both matter here.", "Set-Service -StartupType Automatic changes what happens at boot; Start-Service starts it now.", "Run them on the server with Invoke-Command -ComputerName NS-APP01, or use the Infrastructure page."],
  solution: ["Invoke-Command -ComputerName NS-APP01 { Set-Service NorthstarHR -StartupType Automatic; Start-Service NorthstarHR; Get-Service NorthstarHR }"],
  setup(draft, _nowMs, ctx) {
    const app = server(draft, "NS-APP01");
    const host = draft.hosts[app.id] ?? {};
    draft.hosts = { ...draft.hosts, [app.id]: { ...host, online: true, services: { ...(host.services ?? {}), northstarhr: { status: "Stopped", startType: "Manual" } } } };
    ctx.server = app.id;
  },
  criteria: [
    {
      id: "running",
      label: "NorthstarHR is running on NS-APP01",
      check: ({ world, context }) => outcome(serviceRunning(world, context.server, "NorthstarHR"), "Status: Running.", `Status: ${findService(world, context.server, "NorthstarHR")?.status ?? "missing"}.`),
    },
    {
      id: "automatic",
      label: "Its start type is Automatic",
      check({ world, context }) {
        const s = findService(world, context.server, "NorthstarHR");
        return outcome(s?.startType === "Automatic", "StartType: Automatic.", `StartType: ${s?.startType ?? "missing"}: it won't start after the next reboot.`);
      },
    },
    {
      id: "no-reboot",
      label: "Fixed without restarting the server",
      optional: true,
      check({ actions, context }) {
        const reboots = did(actions, "Restart-Computer", { targetId: context.server });
        return outcome(!reboots.length, "No restart of NS-APP01.", "NS-APP01 was restarted: every service on it went down to fix one.");
      },
    },
  ],
};

const firewallPort: ExerciseDef = {
  id: "ws-firewall-port",
  track: "windows-server",
  title: "Open a firewall port for one subnet only",
  level: "Intermediate",
  minutes: 20,
  persona: "sysadmin",
  summary: "Create an inbound Windows Firewall rule scoped to a port, a protocol and a source subnet.",
  objectives: ["Read the effective inbound rules on a server", "Create a scoped rule with New-NetFirewallRule", "Prove the rule lets the right clients in and keeps others out"],
  prerequisites: ["Bring a stopped service back for good"],
  brief:
    "The HR team's new self-service API listens on TCP 8443 on NS-APP01. It must be reachable from London client PCs (10.20.0.0/22) and from nowhere else. Open it.",
  initialState: ["Windows Defender Firewall is on for every profile on NS-APP01.", "No rule allows TCP 8443."],
  requiredOutcome: ["London clients (10.20.0.0/22) can reach TCP 8443 on NS-APP01.", "Manchester and Edinburgh clients can't.", "The firewall stays on."],
  concepts: [
    { title: "Inbound evaluation", body: "With the firewall on, inbound traffic is blocked unless an enabled Allow rule matches protocol, port and remote address. An enabled Block rule wins over any Allow." },
    { title: "Scope with -RemoteAddress", body: "A rule with RemoteAddress Any opens the port to every network that can route to the server. Scoping it to the client subnet is the difference between 'open' and 'open to who needs it'." },
    { title: "Don't switch it off", body: "Turning the firewall off makes the app work and removes every other protection the server has." },
  ],
  steps: [
    { title: "Check the current rules", body: "Confirm nothing allows 8443 yet.", commands: ["Invoke-Command -ComputerName NS-APP01 { Get-NetFirewallRule -Direction Inbound -Enabled True | Get-NetFirewallPortFilter | Where-Object LocalPort -eq 8443 }"] },
    { title: "Create the rule", body: "Allow TCP 8443 from the London client subnet only.", commands: ["Invoke-Command -ComputerName NS-APP01 { New-NetFirewallRule -DisplayName 'HR API (TCP 8443) from London clients' -Direction Inbound -Protocol TCP -LocalPort 8443 -RemoteAddress 10.20.0.0/22 -Action Allow }"], gui: "Infrastructure > NS-APP01 > Firewall", completes: ["london", "others"] },
    { title: "Test from both sides", body: "Test-NetConnection from a London client and a Manchester client.", commands: ["Test-NetConnection NS-APP01 -Port 8443"] },
  ],
  hints: ["New-NetFirewallRule needs -Direction Inbound -Protocol TCP -LocalPort 8443 -Action Allow.", "-RemoteAddress 10.20.0.0/22 limits it to London clients.", "Run it on the server: Invoke-Command -ComputerName NS-APP01 { ... }"],
  solution: ["Invoke-Command -ComputerName NS-APP01 { New-NetFirewallRule -DisplayName 'HR API (TCP 8443) from London clients' -Direction Inbound -Protocol TCP -LocalPort 8443 -RemoteAddress 10.20.0.0/22 -Action Allow }"],
  setup(draft, _nowMs, ctx) {
    const app = server(draft, "NS-APP01");
    const host = draft.hosts[app.id] ?? {};
    draft.hosts = { ...draft.hosts, [app.id]: { ...host, online: true, firewallEnabled: true, customRules: (host.customRules ?? []).filter((r) => !/(^|,)\s*8443\s*(,|$)/.test(r.localPorts) && r.localPorts !== "Any") } };
    ctx.server = app.id;
  },
  criteria: [
    {
      id: "london",
      label: "London clients (10.20.0.0/22) can reach TCP 8443 on NS-APP01",
      check({ world, context }) {
        const target = world.computers[context.server];
        const d = firewallAllows(world, target, "TCP", 8443, "10.20.1.57");
        return outcome(d.allowed, `Allowed by ${d.rule?.displayName ?? "a rule"}.`, `From 10.20.1.57: ${d.reason}`);
      },
    },
    {
      id: "others",
      label: "Manchester and Edinburgh clients can't",
      check({ world, context }) {
        const target = world.computers[context.server];
        const open = ["10.30.0.42", "10.40.0.42", "203.0.113.200"].filter((ip) => firewallAllows(world, target, "TCP", 8443, ip).allowed);
        return outcome(!open.length, "Blocked from other subnets.", `Also reachable from ${list(open)}: scope the rule's RemoteAddress.`);
      },
    },
    {
      id: "firewall-on",
      label: "The firewall is still on",
      check: ({ world, context }) => outcome(firewallEnabled(world, context.server), "Firewall on.", "The firewall was switched off."),
    },
  ],
};

// -------------------------------------------------------------- Networking
const dnsPublish: ExerciseDef = {
  id: "net-dns-publish",
  track: "networking",
  title: "Publish a service name in DNS",
  level: "Foundation",
  minutes: 15,
  persona: "infra",
  summary: "Add an A record and a CNAME in the internal zone and check that clients resolve them.",
  objectives: ["Create A and CNAME records with Add-DnsServerResourceRecord", "Understand how a CNAME chain resolves", "Verify from a client with Resolve-DnsName"],
  prerequisites: ["Networking basics: IP addresses and names"],
  brief:
    "Comms are launching the intranet on NS-APP01 (10.10.10.30) as intranet.northstar.test, and the HR API should be reachable as hr-api.northstar.test pointing at the same place, so it can move later without changing clients. Publish both names.",
  initialState: ["northstar.test is an AD-integrated zone on NS-DC01 and NS-DC02.", "Neither intranet nor hr-api exists."],
  requiredOutcome: ["intranet.northstar.test is an A record for 10.10.10.30.", "hr-api.northstar.test is a CNAME for intranet.northstar.test.", "A client resolves hr-api.northstar.test to 10.10.10.30."],
  concepts: [
    { title: "A and CNAME", body: "An A record maps a name to an IPv4 address. A CNAME maps a name to another name; the resolver follows it to the final A record." },
    { title: "Why the alias", body: "If the HR API moves, you change one CNAME and every client follows. Pointing many names at an IP means changing each one." },
    { title: "AD-integrated zones", body: "The zone is stored in Active Directory and replicates to both DCs, so either can answer." },
  ],
  steps: [
    { title: "Add the A record", body: "Create intranet → 10.10.10.30.", commands: ["Add-DnsServerResourceRecordA -ComputerName NS-DC01 -ZoneName northstar.test -Name intranet -IPv4Address 10.10.10.30"], gui: "Infrastructure > DNS", completes: ["a-record"] },
    { title: "Add the alias", body: "Create hr-api as a CNAME for intranet.", commands: ["Add-DnsServerResourceRecordCName -ComputerName NS-DC01 -ZoneName northstar.test -Name hr-api -HostNameAlias intranet.northstar.test"], completes: ["cname"] },
    { title: "Resolve from a client", body: "Check the chain resolves.", commands: ["Resolve-DnsName hr-api.northstar.test"], completes: ["resolves"] },
  ],
  hints: ["Add-DnsServerResourceRecordA and Add-DnsServerResourceRecordCName, against NS-DC01, zone northstar.test.", "The CNAME's target is the full name intranet.northstar.test.", "Resolve-DnsName shows the CNAME and then the A record."],
  solution: ["Add-DnsServerResourceRecordA -ComputerName NS-DC01 -ZoneName northstar.test -Name intranet -IPv4Address 10.10.10.30", "Add-DnsServerResourceRecordCName -ComputerName NS-DC01 -ZoneName northstar.test -Name hr-api -HostNameAlias intranet.northstar.test", "Resolve-DnsName hr-api.northstar.test"],
  setup(draft, _nowMs, ctx) {
    draft.dnsRecords = draft.dnsRecords.filter((r) => !(r.zone.toLowerCase() === "northstar.test" && ["intranet", "hr-api"].includes(r.name.toLowerCase())));
    ctx.client = server(draft, "NS-ADM01").id;
  },
  criteria: [
    {
      id: "a-record",
      label: "intranet.northstar.test is an A record for 10.10.10.30",
      check({ world }) {
        const r = world.dnsRecords.filter((x) => x.zone.toLowerCase() === "northstar.test" && x.name.toLowerCase() === "intranet");
        const a = r.find((x) => x.type === "A" && x.data === "10.10.10.30");
        return outcome(Boolean(a), "A 10.10.10.30.", r.length ? `intranet has ${r.map((x) => `${x.type} ${x.data}`).join(", ")}.` : "No record named intranet.");
      },
    },
    {
      id: "cname",
      label: "hr-api.northstar.test is a CNAME for intranet.northstar.test",
      check({ world }) {
        const r = world.dnsRecords.filter((x) => x.zone.toLowerCase() === "northstar.test" && x.name.toLowerCase() === "hr-api");
        const c = r.find((x) => x.type === "CNAME" && x.data.replace(/\.$/, "").toLowerCase() === "intranet.northstar.test");
        return outcome(Boolean(c), "CNAME intranet.northstar.test.", r.length ? `hr-api has ${r.map((x) => `${x.type} ${x.data}`).join(", ")}: it should be an alias.` : "No record named hr-api.");
      },
    },
    {
      id: "resolves",
      label: "A client resolves hr-api.northstar.test to 10.10.10.30",
      check({ world, context }) {
        const ep = endpointOf(world, context.client);
        if (!ep) return fail("The test client has no address.");
        const r = resolveName(world, "hr-api.northstar.test", ep);
        return outcome(r.ok && r.addresses.includes("10.10.10.30"), `Resolves via ${r.answers.map((a) => a.type).join(" → ")} to ${r.addresses.join(", ")}.`, r.ok ? `Resolves to ${r.addresses.join(", ") || "nothing"}.` : `Resolution failed (${r.error ?? "no answer"}).`);
      },
    },
  ],
};

const subnetPlan: ExerciseDef = {
  id: "net-subnet-plan",
  track: "networking",
  title: "Plan subnets that fit, with nothing wasted",
  level: "Intermediate",
  minutes: 25,
  persona: "azure",
  summary: "Size three subnets from host counts, allowing for Azure's reserved addresses, and build them in a /22.",
  objectives: ["Work out the smallest prefix for a number of hosts", "Account for the five addresses Azure reserves in every subnet", "Lay out non-overlapping subnets inside an address space"],
  prerequisites: ["Binary and CIDR notation", "Create a virtual network (Azure > Network, or New-AzVirtualNetwork)"],
  brief:
    "Build vnet-net-lab in rg-sandbox-uks (UK South) with the address space 10.70.0.0/22 and three subnets: snet-web for up to 100 hosts, snet-app for up to 50 and snet-mgmt for up to 20. Use the smallest subnet that fits each, so the rest of the /22 stays free for later.",
  initialState: ["vnet-net-lab doesn't exist.", "Azure reserves five addresses in every subnet (network, gateway, two DNS, broadcast)."],
  requiredOutcome: ["vnet-net-lab has exactly 10.70.0.0/22.", "snet-web is a /25, snet-app a /26 and snet-mgmt a /27.", "No subnets overlap and all sit inside the address space."],
  concepts: [
    { title: "Hosts per prefix", body: "A /n IPv4 subnet has 2^(32-n) addresses. Azure keeps 5, so usable = 2^(32-n) - 5: /25 → 123, /26 → 59, /27 → 27, /28 → 11." },
    { title: "Alignment", body: "A subnet starts on a multiple of its size: a /25 at .0 or .128, a /26 at .0, .64, .128 or .192. Place the biggest first to avoid gaps." },
    { title: "Plan for growth", body: "A /22 holds 1,024 addresses. Using only what's needed leaves room for new subnets without re-addressing." },
  ],
  steps: [
    { title: "Work out the sizes", body: "100 hosts need 105 addresses → /25 (128). 50 → 55 → /26 (64). 20 → 25 → /27 (32)." },
    { title: "Lay them out", body: "10.70.0.0/25, 10.70.0.128/26, 10.70.0.192/27 fit back to back." },
    {
      title: "Build it",
      body: "Create the VNet and subnets.",
      commands: ["Connect-AzAccount", "$web = New-AzVirtualNetworkSubnetConfig -Name snet-web -AddressPrefix 10.70.0.0/25", "$app = New-AzVirtualNetworkSubnetConfig -Name snet-app -AddressPrefix 10.70.0.128/26", "$mgmt = New-AzVirtualNetworkSubnetConfig -Name snet-mgmt -AddressPrefix 10.70.0.192/27", "New-AzVirtualNetwork -Name vnet-net-lab -ResourceGroupName rg-sandbox-uks -Location uksouth -AddressPrefix 10.70.0.0/22 -Subnet $web, $app, $mgmt"],
      gui: "Azure > Resources > Create virtual network",
      completes: ["space", "web", "app", "mgmt", "layout"],
    },
  ],
  hints: ["Add 5 to each host count before choosing the prefix: Azure reserves 5 addresses per subnet.", "100+5 = 105 needs 128 addresses (/25); 55 needs 64 (/26); 25 needs 32 (/27).", "Start each subnet on a multiple of its size: 10.70.0.0/25, 10.70.0.128/26, 10.70.0.192/27."],
  solution: ["snet-web 10.70.0.0/25 (123 usable), snet-app 10.70.0.128/26 (59 usable), snet-mgmt 10.70.0.192/27 (27 usable), in vnet-net-lab 10.70.0.0/22."],
  setup(draft, _nowMs, ctx) {
    const az = draft.azure;
    if (!findResourceGroup(az, "rg-sandbox-uks")) throw new Error("rg-sandbox-uks no longer exists. Reset the lab.");
    const id = resourceIdFor(az, "rg-sandbox-uks", "Microsoft.Network/virtualNetworks", "vnet-net-lab");
    const resources = { ...az.resources };
    delete resources[id.toLowerCase()];
    draft.azure = { ...az, resources };
    ctx.vnet = id;
  },
  criteria: (() => {
    const vnet = (world: World, id: string) => getResource(world.azure, id) as AzVnet | undefined;
    const sized = (name: string, hosts: number, prefix: number) => ({
      id: name.replace("snet-", ""),
      label: `${name} fits ${hosts} hosts with the smallest prefix (/${prefix})`,
      check({ world, context }: { world: World; context: Record<string, string> }) {
        const v = vnet(world, context.vnet);
        const s = v?.subnets.find((x) => x.name.toLowerCase() === name);
        if (!s) return fail(`${v ? "vnet-net-lab has no" : "There's no vnet-net-lab, so no"} ${name}.`);
        const bits = Number(s.prefix.split("/")[1]);
        const usable = 2 ** (32 - bits) - 5;
        return outcome(bits === prefix, `${s.prefix}: ${usable} usable addresses.`, usable < hosts ? `${s.prefix} has only ${usable} usable addresses (Azure reserves 5): too small for ${hosts}.` : `${s.prefix} has ${usable} usable addresses: /${prefix} is the smallest that fits ${hosts}.`);
      },
    });
    return [
      {
        id: "space",
        label: "vnet-net-lab exists in rg-sandbox-uks with the address space 10.70.0.0/22",
        check({ world, context }) {
          const v = vnet(world, context.vnet);
          return outcome(Boolean(v && v.addressSpace.length === 1 && v.addressSpace[0] === "10.70.0.0/22"), "Address space 10.70.0.0/22.", v ? `Address space: ${v.addressSpace.join(", ")}.` : "vnet-net-lab doesn't exist in rg-sandbox-uks.");
        },
      },
      sized("snet-web", 100, 25),
      sized("snet-app", 50, 26),
      sized("snet-mgmt", 20, 27),
      {
        id: "layout",
        label: "No subnets overlap, and all are inside the address space",
        check({ world, context }) {
          const v = vnet(world, context.vnet);
          if (!v?.subnets.length) return fail("No subnets yet.");
          const outside = v.subnets.filter((s) => !v.addressSpace.some((a) => cidrWithin(s.prefix, a)));
          const overlaps = v.subnets.flatMap((s, i) => v.subnets.slice(i + 1).filter((t) => cidrOverlaps(s.prefix, t.prefix)).map((t) => `${s.name}/${t.name}`));
          return outcome(!outside.length && !overlaps.length, `${v.subnets.map((s) => `${s.name} ${s.prefix}`).join(", ")}.`, [outside.length ? `outside the space: ${list(outside.map((s) => s.name))}` : "", overlaps.length ? `overlapping: ${list(overlaps)}` : ""].filter(Boolean).join("; ") + ".");
        },
      },
    ];
  })(),
};

// ---------------------------------------------------------------- Endpoint
const appPilot: ExerciseDef = {
  id: "ep-app-pilot",
  track: "endpoint",
  title: "Pilot a required app deployment",
  level: "Intermediate",
  minutes: 20,
  persona: "infra",
  summary: "Make an app Required for a pilot group while it stays Available to everyone else, then confirm a pilot device installs it.",
  objectives: ["Read an Intune app's assignments and intents", "Add a Required assignment for a pilot group without changing the broad Available one", "Check installation status after a device sync"],
  prerequisites: ["The Endpoints page's Apps tab"],
  brief:
    "Security want 7-Zip installed everywhere eventually, starting with a pilot: make it Required for the IT team's devices this week, but leave it Available in Company Portal for everyone else. Show it installed on at least one IT device.",
  initialState: ["7-Zip is assigned Available to All users.", "No group has it as Required."],
  requiredOutcome: ["7-Zip is Required for the IT-Staff group.", "It's still Available to All users, and not Required for everyone.", "An IT team member's device has it installed."],
  concepts: [
    { title: "Required vs Available", body: "Required installs the app automatically at the next check-in. Available lists it in Company Portal for users to install themselves." },
    { title: "Pilots", body: "Rolling out to a small, technical group first catches packaging and detection problems before they hit everyone." },
    { title: "Check-ins", body: "Devices apply new assignments when they check in (about every 8 hours, or on a Sync from the device or the portal)." },
  ],
  steps: [
    { title: "See the current assignment", body: "Open 7-Zip's assignments.", gui: "Endpoints > Apps > 7-Zip" },
    { title: "Add the pilot assignment", body: "Assign 7-Zip as Required to IT-Staff; leave All users as Available.", gui: "Endpoints > Apps > 7-Zip > Assignments", completes: ["required-it", "broad"] },
    {
      title: "Sync a pilot device",
      body: "Sync an IT team member's device (the card names one) and check the install status.",
      gui: "Endpoints > Devices > (an IT laptop) > Sync",
      commands: [
        "Connect-MgGraph -Scopes DeviceManagementManagedDevices.ReadWrite.All, DeviceManagementManagedDevices.PrivilegedOperations.All -NoWelcome",
        "$d = Get-MgDeviceManagementManagedDevice -Filter \"deviceName eq '{{device}}'\"",
        "Sync-MgDeviceManagementManagedDevice -ManagedDeviceId $d.Id",
      ],
      completes: ["installed"],
    },
  ],
  hints: ["Assignments are per group with an intent: Required, Available or Exclude.", "Add IT-Staff as Required; don't change All users.", "A device picks up the change when it syncs: use Sync on an IT member's device."],
  solution: ["Endpoints > Apps > 7-Zip > Assignments: add IT-Staff → Required (All users stays Available).", "Endpoints > Devices > an IT laptop > Sync; the app shows Installed."],
  setup(draft, _nowMs, ctx) {
    const app = draft.endpoints.apps.find((a) => a.name === "7-Zip");
    const it = cloudGroupByName(draft.entra, "IT-Staff");
    if (!app || !it) throw new Error("7-Zip or the IT-Staff group is missing. Reset the lab.");
    const at = app.assignments.find((a) => a.groupId === "all-users")?.assignedAt ?? app.modified;
    draft.endpoints = { ...draft.endpoints, apps: draft.endpoints.apps.map((a) => (a.id === app.id ? { ...a, assignments: [{ groupId: "all-users", intent: "available", assignedAt: at }] } : a)) };
    ctx.app = app.id;
    ctx.group = it.id;
    const pilot = peopleIn(draft, "IT", (u) => u.enabled)
      .map((u) => ({ u, d: primaryDeviceOf(draft, u.id) }))
      .find((x) => x.d && x.d.enabled);
    if (pilot?.d) {
      ctx.device = pilot.d.cn;
      ctx.deviceUser = `${pilot.u.cn} (${pilot.u.sam})`;
    }
  },
  details: (_world, ctx) => (ctx.device ? [{ label: "Pilot device", value: `${ctx.device}, used by ${ctx.deviceUser}` }] : []),
  criteria: [
    {
      id: "required-it",
      label: "7-Zip is Required for IT-Staff",
      check({ world, context }) {
        const app = world.endpoints.apps.find((a) => a.id === context.app);
        return outcome(Boolean(app?.assignments.some((x) => x.groupId === context.group && x.intent === "required")), "IT-Staff: Required.", "IT-Staff has no Required assignment.");
      },
    },
    {
      id: "broad",
      label: "Still Available to All users, and not Required for everyone",
      check({ world, context }) {
        const app = world.endpoints.apps.find((a) => a.id === context.app);
        const all = app?.assignments.filter((x) => x.groupId === "all-users" || x.groupId === "all-devices") ?? [];
        const available = all.some((x) => x.groupId === "all-users" && x.intent === "available");
        const forced = all.some((x) => x.intent === "required");
        return outcome(available && !forced, "All users: Available.", forced ? "It's Required for everyone: that's the full rollout, not a pilot." : "The All users Available assignment was removed.");
      },
    },
    {
      id: "installed",
      label: "An IT team member's device has it installed",
      check({ world, context }) {
        const devices = peopleIn(world, "IT")
          .map((u) => primaryDeviceOf(world, u.id))
          .filter((c): c is ComputerObject => Boolean(c));
        const done = devices.filter((c) => appStatuses(world, c).some((s) => s.app.id === context.app && s.state === "Installed"));
        return outcome(done.length > 0, `Installed on ${list(done.map((c) => c.cn))}.`, "Not installed on any IT device yet: sync one.");
      },
    },
  ],
};

// --------------------------------------------------------- Troubleshooting
function workNote(ticketId: string) {
  return {
    id: "work-note",
    label: "A work note on the ticket records the cause and the fix",
    optional: true,
    check({ world, startedAt }: { world: World; startedAt: string }) {
      const t = world.tickets[ticketId];
      const notes = (t?.notes ?? []).filter((n) => n.kind === "work" && n.at >= startedAt);
      return outcome(notes.length > 0, `${notes.length} work note${notes.length === 1 ? "" : "s"}.`, `No work note on ${ticketId} yet.`);
    },
  };
}

const tsShare: ExerciseDef = {
  id: "ts-share-access",
  track: "troubleshooting",
  title: "INC-001: Access denied after a team move",
  level: "Intermediate",
  minutes: 25,
  persona: "support",
  summary: "Work the INC-001 ticket end to end: find why a moved user lost a share, fix it the right way and prove it.",
  objectives: ["Compare a failing user with a working colleague", "Follow share and NTFS permissions back through nested groups", "Fix the cause and verify effective access"],
  prerequisites: ["Grant read-only access the least-privilege way"],
  brief: "Open INC-001 in the Service Desk. Investigate, fix and verify it as you would a real ticket. The checks are the ticket's own verification.",
  initialState: ["INC-001 is open: a user who moved into Finance can't open the Finance share."],
  requiredOutcome: ["The ticket's verification checks pass."],
  concepts: [{ title: "Group-based access", body: "Moving someone between teams means changing role groups. Access problems after a move are usually a missing (or extra) membership, not a broken permission." }],
  steps: [{ title: "Open the ticket", body: "Service Desk > INC-001: read it, then investigate with Get-ADPrincipalGroupMembership, Get-Acl and Test-LabShareAccess." }],
  hints: [],
  solution: ["See the ticket's own review after verification: the fix is restoring the Finance role-group membership the move removed."],
  scenarioId: "inc-001",
  criteria: [workNote("INC-001")],
};

const tsCareers: ExerciseDef = {
  id: "ts-careers-nsg",
  track: "troubleshooting",
  title: "INC-005: Careers site unreachable",
  level: "Advanced",
  minutes: 30,
  persona: "azure",
  summary: "Find why an Azure VM stopped answering from the internet, using NSG rules, effective security and IP flow verify.",
  objectives: ["Read subnet and NIC NSGs together", "Use IP flow verify to find the rule that drops traffic", "Fix it without opening more than needed"],
  prerequisites: ["Open a firewall port for one subnet only"],
  brief: "Open INC-005 in the Service Desk and resolve it. The checks are the ticket's own verification.",
  initialState: ["INC-005 is open: the careers site times out from the internet."],
  requiredOutcome: ["The ticket's verification checks pass."],
  concepts: [{ title: "NSG priority", body: "NSG rules are processed in priority order, lowest number first; the first match wins. A Deny at 100 beats an Allow at 110." }],
  steps: [{ title: "Open the ticket", body: "Service Desk > INC-005. Azure > Network has the NSGs and IP flow verify." }],
  hints: [],
  solution: ["See the ticket's review after verification."],
  scenarioId: "inc-005",
  criteria: [workNote("INC-005")],
};

const tsSecret: ExerciseDef = {
  id: "ts-expired-secret",
  track: "troubleshooting",
  title: "INC-011: Payroll export failing overnight",
  level: "Advanced",
  minutes: 25,
  persona: "global",
  summary: "Diagnose an application sign-in failure from its error code and restore the integration.",
  objectives: ["Read an AADSTS error and map it to a cause", "Find the app registration and its credentials", "Restore service without an outage window"],
  prerequisites: ["Rotate an application's client secret"],
  brief: "Open INC-011 in the Service Desk and resolve it. The checks are the ticket's own verification.",
  initialState: ["INC-011 is open: the nightly payroll export has failed twice."],
  requiredOutcome: ["The ticket's verification checks pass."],
  concepts: [{ title: "AADSTS7000222", body: "The application presented a client secret that has expired. The fix is a new credential, given to the application." }],
  steps: [{ title: "Open the ticket", body: "Service Desk > INC-011. Identity > App registrations shows credentials and expiry dates." }],
  hints: [],
  solution: ["See the ticket's review after verification."],
  scenarioId: "inc-011",
  criteria: [workNote("INC-011")],
};

export const INFRA_EXERCISES: ExerciseDef[] = [serviceRecovery, firewallPort, dnsPublish, subnetPlan, appPilot, tsShare, tsCareers, tsSecret];

