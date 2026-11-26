// Builds the Phase 3 hybrid layer for a world: the Entra Connect Sync server
// (NS-SYNC01) and its connector account, group-based licensing in Active
// Directory, the Entra ID tenant (an initial sync plus cloud-only admins,
// roles, licences, Conditional Access and apps) and the Azure subscription.
// Deterministic for a given world, whether it's new or an upgraded save.

import { invalidateIndex, userBySam } from "./directory";
import {
  appendSignIn,
  applySyncRun,
  BASELINE_SKUS,
  BASELINE_SYNC_SCOPE,
  cloudAdminUpn,
  cloudGroupByName,
  cloudGroupBySource,
  CONNECTOR_SAM,
  evaluateCloudSignIn,
  INITIAL_DOMAIN,
  LICENCE_GROUP,
  PERSONA_CLOUD_ADMINS,
  signInEntry,
  SYNC_SERVER_NAME,
} from "./entra";
import { resourceIdFor, rgScope, subscriptionScope } from "./azure";
import { appendEvent, computerByName, SERVER_ADDRESSES } from "./infra";
import type {
  AzActivity,
  AzNic,
  AzNsg,
  AzPublicIp,
  AzResource,
  AzStorage,
  AzureState,
  AzVm,
  AzVnet,
  CaPolicy,
  CloudGroup,
  CloudUser,
  ComputerObject,
  EntraTenant,
  GroupObject,
  UserObject,
  World,
} from "./types";
import { createRng, guidFrom, iso, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE, type Rng } from "./util";

function ensureSyncServer(world: World, rng: Rng, nowMs: number): ComputerObject {
  const existing = computerByName(world, SYNC_SERVER_NAME);
  if (existing) {
    if (!existing.ipv4 && !Object.values(world.computers).some((c) => c.ipv4 === SERVER_ADDRESSES[SYNC_SERVER_NAME])) {
      world.computers[existing.id] = { ...existing, ipv4: SERVER_ADDRESSES[SYNC_SERVER_NAME] };
    }
    return world.computers[existing.id];
  }
  const id = guidFrom(rng);
  const rid = world.nextRid;
  world.nextRid += 1;
  const ip = Object.values(world.computers).some((c) => c.ipv4 === SERVER_ADDRESSES[SYNC_SERVER_NAME]) ? "10.10.10.51" : SERVER_ADDRESSES[SYNC_SERVER_NAME];
  const c: ComputerObject = {
    id,
    kind: "computer",
    sid: `${world.domain.sidPrefix}-${rid}`,
    rid,
    sam: `${SYNC_SERVER_NAME}$`,
    cn: SYNC_SERVER_NAME,
    dnsHostName: `${SYNC_SERVER_NAME.toLowerCase()}.${world.domain.dnsRoot}`,
    parentId: "ou-servers",
    enabled: true,
    role: "Server",
    os: "Windows Server 2022 Datacenter",
    osVersion: "10.0 (20348)",
    description: "Microsoft Entra Connect Sync server",
    location: "London",
    ipv4: ip,
    lastLogon: iso(nowMs - 2 * MS_PER_HOUR),
    pwdLastSet: iso(nowMs - 12 * MS_PER_DAY),
    created: iso(nowMs - 420 * MS_PER_DAY),
    modified: iso(nowMs - 9 * MS_PER_DAY),
  };
  world.computers[id] = c;
  if (Array.isArray(world.dnsRecords) && !world.dnsRecords.some((r) => r.name === SYNC_SERVER_NAME.toLowerCase())) {
    world.dnsRecords.push({ id: "rr-sync01", zone: world.domain.dnsRoot, name: SYNC_SERVER_NAME.toLowerCase(), type: "A", data: ip, ttl: 1200, dynamic: true, created: iso(nowMs - 9 * MS_PER_DAY) });
  }
  if (Array.isArray(world.events)) appendEvent(world, id, "sys.boot", [], iso(nowMs - 9 * MS_PER_DAY - 20 * MS_PER_MINUTE));
  return c;
}

function ensureConnectorAccount(world: World, rng: Rng, nowMs: number): void {
  if (userBySam(world, CONNECTOR_SAM)) return;
  const id = guidFrom(rng);
  const rid = world.nextRid;
  world.nextRid += 1;
  const user: UserObject = {
    id,
    kind: "user",
    sid: `${world.domain.sidPrefix}-${rid}`,
    rid,
    sam: CONNECTOR_SAM,
    upn: "",
    cn: CONNECTOR_SAM,
    parentId: "cn-users",
    description: `Account created by Microsoft Azure Active Directory Connect with installation identifier 7f3c2a1e9b40 running on computer ${SYNC_SERVER_NAME} configured to synchronize to tenant ${INITIAL_DOMAIN}. This account must have directory replication permissions in the local Active Directory.`,
    enabled: true,
    pwdLastSet: iso(nowMs - 420 * MS_PER_DAY),
    passwordNeverExpires: true,
    cannotChangePassword: true,
    accountExpires: null,
    lockoutTime: null,
    badPwdCount: 0,
    lastBadPassword: null,
    lastLogon: iso(nowMs - 25 * MS_PER_MINUTE),
    logonCount: 41872,
    adminCount: false,
    accountType: "service",
    created: iso(nowMs - 420 * MS_PER_DAY),
    modified: iso(nowMs - 420 * MS_PER_DAY),
  };
  world.users[id] = user;
}

function ensureLicensingGroup(world: World, rng: Rng, nowMs: number): void {
  if (!world.containers["ou-groups-licensing"] && world.containers["ou-groups"]) {
    world.containers["ou-groups-licensing"] = {
      id: "ou-groups-licensing",
      guid: guidFrom(rng),
      kind: "ou",
      name: "Licensing",
      parentId: "ou-groups",
      description: "Group-based licensing groups (synced to Entra ID)",
      protectedFromDeletion: true,
      created: iso(nowMs - 400 * MS_PER_DAY),
      modified: iso(nowMs - 400 * MS_PER_DAY),
    };
  }
  if (!world.containers["ou-staff-contractors"] && world.containers["ou-staff"]) {
    world.containers["ou-staff-contractors"] = {
      id: "ou-staff-contractors",
      guid: guidFrom(rng),
      kind: "ou",
      name: "Contractors",
      parentId: "ou-staff",
      description: "Contractor accounts. Not synchronised to Entra ID: contractors use their own organisation's Microsoft 365 as guests.",
      protectedFromDeletion: true,
      created: iso(nowMs - 400 * MS_PER_DAY),
      modified: iso(nowMs - 400 * MS_PER_DAY),
    };
  }
  if (Object.values(world.groups).some((g) => g.sam.toLowerCase() === LICENCE_GROUP.toLowerCase())) return;
  const staff = Object.values(world.users)
    .filter((u) => u.accountType === "person" && u.enabled && (u.parentId === "ou-staff" || u.parentId.startsWith("ou-staff-")))
    .sort((a, b) => a.created.localeCompare(b.created) || a.sam.localeCompare(b.sam))
    .map((u) => u.id);
  const id = guidFrom(rng);
  const rid = world.nextRid;
  world.nextRid += 1;
  const group: GroupObject = {
    id,
    kind: "group",
    sid: `${world.domain.sidPrefix}-${rid}`,
    rid,
    sam: LICENCE_GROUP,
    cn: LICENCE_GROUP,
    parentId: world.containers["ou-groups-licensing"] ? "ou-groups-licensing" : "ou-groups-role",
    scope: "Global",
    category: "Security",
    description: "Microsoft 365 E3 through group-based licensing in Entra ID. Add people directly: nested groups don't pass licences on.",
    memberIds: staff,
    adminCount: false,
    created: iso(nowMs - 400 * MS_PER_DAY),
    modified: iso(nowMs - 2 * MS_PER_DAY),
  };
  world.groups[id] = group;
}

function cloudUser(rng: Rng, nowMs: number, ageDays: number, fields: Partial<CloudUser> & Pick<CloudUser, "userPrincipalName" | "displayName">): CloudUser {
  return {
    id: guidFrom(rng),
    accountEnabled: true,
    userType: "Member",
    source: "cloud",
    usageLocation: "GB",
    licences: [],
    authMethods: ["microsoftAuthenticator"],
    created: iso(nowMs - ageDays * MS_PER_DAY),
    ...fields,
  };
}

function cloudGroup(rng: Rng, nowMs: number, displayName: string, description: string, memberIds: string[]): CloudGroup {
  return { id: guidFrom(rng), displayName, description, securityEnabled: true, mailEnabled: false, source: "cloud", memberIds, licences: [], created: iso(nowMs - 300 * MS_PER_DAY), mail: null };
}

function buildTenant(world: World, rng: Rng, nowMs: number, serverId: string): EntraTenant {
  const syncAt = nowMs - 12 * MS_PER_MINUTE;
  world.entra = {
    tenantId: guidFrom(rng),
    name: "Northstar Labs",
    initialDomain: INITIAL_DOMAIN,
    verifiedDomains: [INITIAL_DOMAIN, world.domain.dnsRoot],
    users: {},
    groups: {},
    roleAssignments: [],
    skus: BASELINE_SKUS.map((s) => ({ ...s, servicePlans: s.servicePlans.slice() })),
    policies: [],
    namedLocations: [],
    apps: [],
    appRegistrations: [],
    signIns: [],
    signInSeq: 0,
    sync: {
      serverId,
      connectorSam: CONNECTOR_SAM,
      schedulerEnabled: true,
      intervalMinutes: 30,
      nextRunAt: iso(syncAt),
      lastRunAt: null,
      lastSuccessAt: null,
      scope: { include: BASELINE_SYNC_SCOPE.include.slice(), exclude: BASELINE_SYNC_SCOPE.exclude.slice() },
      deletionThreshold: 50,
      passwordHashSync: true,
      blockSoftMatch: true,
      runs: [],
      errors: [],
      runSeq: 0,
    },
  };
  applySyncRun(world, syncAt, "Initial", "Baseline");
  const t = world.entra;
  // The tenant has synced for over a year: cloud objects date from when each
  // account first synced, not from this baseline run.
  const tenantBorn = nowMs - 400 * MS_PER_DAY;
  const firstSynced = (adCreated: string | undefined) => iso(Math.max(tenantBorn, adCreated ? Date.parse(adCreated) : tenantBorn));
  for (const u of Object.values(t.users)) {
    if (u.source === "synced" && u.onPremisesObjectId) t.users[u.id] = { ...u, created: firstSynced(world.users[u.onPremisesObjectId]?.created) };
  }
  for (const g of Object.values(t.groups)) {
    if (g.source === "synced" && g.onPremisesObjectId) t.groups[g.id] = { ...g, created: firstSynced(world.groups[g.onPremisesObjectId]?.created) };
  }

  // MFA: most synced staff registered the Authenticator app during onboarding.
  for (const u of Object.values(t.users)) {
    let h = 0;
    for (const ch of u.id) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
    t.users[u.id] = { ...u, authMethods: h % 10 === 0 ? [] : h % 4 === 0 ? ["microsoftAuthenticator", "phone"] : ["microsoftAuthenticator"] };
  }
  const person = (pick: (u: UserObject) => boolean) =>
    Object.values(world.users)
      .filter((u) => u.accountType === "person" && u.enabled && pick(u))
      .sort((a, b) => a.sam.localeCompare(b.sam))[0];
  const cfo = person((u) => u.title === "Chief Financial Officer");
  const hrPerson = person((u) => u.department === "HR");
  const pshah = userBySam(world, "pshah");
  const dokafor = userBySam(world, "dokafor");
  for (const ad of [pshah, cfo, dokafor]) {
    const cu = ad ? Object.values(t.users).find((u) => u.onPremisesObjectId === ad.id) : undefined;
    if (cu) t.users[cu.id] = { ...cu, authMethods: ["microsoftAuthenticator", "phone"] };
  }
  const licenceGroup = Object.values(world.groups).find((g) => g.sam === LICENCE_GROUP);
  const cg = licenceGroup ? cloudGroupBySource(t, licenceGroup.id) : undefined;
  if (cg) t.groups[cg.id] = { ...cg, licences: ["SPE_E3"] };

  // Cloud-only administrator accounts (admin accounts aren't synced: best practice).
  const admins = new Map<string, CloudUser>();
  for (const def of PERSONA_CLOUD_ADMINS) {
    const u = cloudUser(rng, nowMs, 300, {
      userPrincipalName: cloudAdminUpn(def.sam),
      displayName: def.name,
      jobTitle: def.name,
      department: "IT",
      licences: ["AAD_PREMIUM_P2"],
      authMethods: def.persona === "global" ? ["fido2", "microsoftAuthenticator"] : ["microsoftAuthenticator", "phone"],
    });
    t.users[u.id] = u;
    admins.set(def.persona, u);
    for (const role of def.roles) t.roleAssignments.push({ id: guidFrom(rng), role, principalId: u.id, created: iso(nowMs - 300 * MS_PER_DAY) });
  }
  const breakGlass = cloudUser(rng, nowMs, 600, { userPrincipalName: `breakglass01@${INITIAL_DOMAIN}`, displayName: "Emergency access account 01", authMethods: ["fido2"], usageLocation: "GB" });
  t.users[breakGlass.id] = breakGlass;
  t.roleAssignments.push({ id: guidFrom(rng), role: "Global Administrator", principalId: breakGlass.id, created: breakGlass.created });
  const guest = cloudUser(rng, nowMs, 45, {
    userPrincipalName: `morgan.ellis_example.com#EXT#@${INITIAL_DOMAIN}`,
    displayName: "Morgan Ellis (external auditor)",
    mail: "morgan.ellis@example.com",
    userType: "Guest",
    usageLocation: null,
    companyName: "Example Audit LLP",
  });
  t.users[guest.id] = guest;

  const bgGroup = cloudGroup(rng, nowMs, "CA-Exclusion-BreakGlass", "Emergency access accounts excluded from every Conditional Access policy", [breakGlass.id]);
  const travel = cloudGroup(rng, nowMs, "CA-Exclusion-Travel", "Temporary exclusion from 'Block access from outside the UK' for approved business travel. Remove members when they return.", []);
  const platform = cloudGroup(rng, nowMs, "AZ-Platform-Contributors", "Azure: Contributor on the production subscription", [admins.get("azure")?.id ?? ""].filter(Boolean));
  const infraOps = cloudGroup(rng, nowMs, "AZ-Infra-Operators", "Azure: network and virtual machine operators", [admins.get("infra")?.id ?? ""].filter(Boolean));
  for (const g of [bgGroup, travel, platform, infraOps]) t.groups[g.id] = g;

  t.namedLocations = [
    { id: "nl-offices", name: "Northstar offices", kind: "ip", ranges: ["198.51.100.0/28", "198.51.100.16/28", "198.51.100.32/28"], trusted: true },
    { id: "nl-uk", name: "United Kingdom", kind: "country", countries: ["GB"], trusted: false },
  ];
  const hrStaff = cloudGroupByName(t, "HR-Staff");
  const execStaff = cloudGroupByName(t, "Executive-Staff");
  t.apps = [
    { id: guidFrom(rng), key: "exchange", appId: "00000002-0000-0ff1-ce00-000000000000", name: "Office 365 Exchange Online", publisher: "Microsoft", assignmentRequired: false, assignedPrincipalIds: [], servicePlan: "EXCHANGE_S_ENTERPRISE" },
    { id: guidFrom(rng), key: "teams", appId: "1fec8e78-bce4-4aaf-ab1b-5451cc387264", name: "Microsoft Teams", publisher: "Microsoft", assignmentRequired: false, assignedPrincipalIds: [], servicePlan: "TEAMS1" },
    { id: guidFrom(rng), key: "sharepoint", appId: "00000003-0000-0ff1-ce00-000000000000", name: "Office 365 SharePoint Online", publisher: "Microsoft", assignmentRequired: false, assignedPrincipalIds: [], servicePlan: "SHAREPOINTENTERPRISE" },
    { id: guidFrom(rng), key: "hr", appId: guidFrom(rng), name: "Northstar HR", publisher: "Northstar Labs", assignmentRequired: true, assignedPrincipalIds: [hrStaff?.id, execStaff?.id].filter((x): x is string => Boolean(x)) },
    { id: guidFrom(rng), key: "azure", appId: "797f4846-ba00-4fd7-ba43-dac1f8f63013", name: "Microsoft Azure Management", publisher: "Microsoft", assignmentRequired: false, assignedPrincipalIds: [] },
    { id: guidFrom(rng), key: "graph", appId: "14d82eec-204b-4c2f-b7e8-296a70dab67e", name: "Microsoft Graph Command Line Tools", publisher: "Microsoft", assignmentRequired: false, assignedPrincipalIds: [] },
  ];
  t.appRegistrations = [
    { id: guidFrom(rng), appId: guidFrom(rng), name: "Northstar HR Integration", created: iso(nowMs - 700 * MS_PER_DAY), secrets: [{ id: guidFrom(rng), displayName: "HR feed connector", expires: iso(nowMs + 12 * MS_PER_DAY) }] },
    { id: guidFrom(rng), appId: guidFrom(rng), name: "Careers site (Azure)", created: iso(nowMs - 380 * MS_PER_DAY), secrets: [{ id: guidFrom(rng), displayName: "careers-web", expires: iso(nowMs - 3 * MS_PER_DAY) }] },
    { id: guidFrom(rng), appId: guidFrom(rng), name: "Payroll export", created: iso(nowMs - 200 * MS_PER_DAY), secrets: [{ id: guidFrom(rng), displayName: "payroll-sftp", expires: iso(nowMs + 200 * MS_PER_DAY) }] },
  ];
  const policy = (name: string, fields: Partial<CaPolicy>): CaPolicy => ({
    id: guidFrom(rng),
    name,
    state: "enabled",
    includeUsers: "all",
    excludeGroupIds: [bgGroup.id],
    includeApps: "all",
    clientApps: "any",
    locations: null,
    grant: "mfa",
    modified: iso(nowMs - 90 * MS_PER_DAY),
    ...fields,
  });
  t.policies = [
    policy("CA001: Require MFA for administrators", { includeUsers: "admins" }),
    policy("CA002: Block legacy authentication", { clientApps: ["eas", "legacy"], grant: "block" }),
    policy("CA003: Require MFA outside the office", { clientApps: ["browser", "modern"], locations: { include: "any", exclude: ["nl-offices"] } }),
    policy("CA004: Block access from outside the UK", { excludeGroupIds: [bgGroup.id, travel.id], locations: { include: "any", exclude: ["nl-uk"] }, grant: "block" }),
    policy("CA005: Require a managed device for Northstar HR", { includeApps: ["hr"], grant: "device" }),
    policy("CA006: Require MFA for Azure management", { includeApps: ["azure"], state: "enabledForReportingButNotEnforced" }),
  ];

  // A few hours of ordinary sign-ins.
  const seed: [UserObject | undefined, string, string, "browser" | "modern", number][] = [
    [pshah, "exchange", "london", "modern", 300],
    [dokafor, "teams", "london", "modern", 250],
    [cfo, "exchange", "home", "browser", 200],
    [pshah, "teams", "london", "modern", 120],
    [hrPerson, "hr", "london", "browser", 90],
  ];
  for (const [ad, app, location, clientApp, minutesAgo] of seed) {
    const cu = ad ? Object.values(t.users).find((u) => u.onPremisesObjectId === ad.id) : undefined;
    if (!cu) continue;
    const e = evaluateCloudSignIn(world, { upn: cu.userPrincipalName, app, location, clientApp, device: "hybrid" });
    appendSignIn(world, signInEntry(e, iso(nowMs - minutesAgo * MS_PER_MINUTE), 0));
  }
  for (const def of ["support", "infra"] as const) {
    const u = admins.get(def);
    if (!u) continue;
    const e = evaluateCloudSignIn(world, { upn: u.userPrincipalName, app: "azure", location: "london", clientApp: "browser", device: "hybrid" });
    appendSignIn(world, signInEntry(e, iso(nowMs - (def === "support" ? 70 : 40) * MS_PER_MINUTE), 0));
  }
  return world.entra;
}

function buildAzure(world: World, rng: Rng, nowMs: number): AzureState {
  const t = world.entra;
  const az: AzureState = {
    subscriptionId: guidFrom(rng),
    subscriptionName: "Northstar Labs Production",
    resourceGroups: [],
    resources: {},
    roleAssignments: [],
    locks: [],
    policies: [],
    activity: [],
    activitySeq: 0,
  };
  world.azure = az;
  const daysAgo = (d: number) => iso(nowMs - d * MS_PER_DAY);
  const rg = (name: string, tags: Record<string, string>, age: number) => az.resourceGroups.push({ name, location: "uksouth", tags, created: daysAgo(age) });
  rg("rg-network-uks", { CostCentre: "IT-INFRA", Environment: "Production" }, 380);
  rg("rg-careers-uks", { CostCentre: "HR-RECRUIT", Environment: "Production", Owner: "Recruitment" }, 375);
  rg("rg-shared-uks", { CostCentre: "IT-INFRA", Environment: "Production" }, 380);
  rg("rg-sandbox-uks", { CostCentre: "IT-LAB", Environment: "Development" }, 60);
  rg("NetworkWatcherRG", {}, 380);
  const add = (r: AzResource) => {
    az.resources[r.id.toLowerCase()] = r;
    return r;
  };
  const id = (group: string, type: AzResource["type"], name: string) => resourceIdFor(az, group, type, name);

  const nsgWeb: AzNsg = {
    id: id("rg-network-uks", "Microsoft.Network/networkSecurityGroups", "nsg-snet-web"),
    type: "Microsoft.Network/networkSecurityGroups",
    name: "nsg-snet-web",
    resourceGroup: "rg-network-uks",
    location: "uksouth",
    tags: { CostCentre: "IT-INFRA" },
    created: daysAgo(380),
    rules: [
      { name: "Allow-HTTPS-Inbound", priority: 110, direction: "Inbound", access: "Allow", protocol: "Tcp", sourceAddressPrefix: "Internet", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "443", description: "Careers site" },
      { name: "Allow-HTTP-Inbound", priority: 120, direction: "Inbound", access: "Allow", protocol: "Tcp", sourceAddressPrefix: "Internet", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "80", description: "Redirects to HTTPS" },
      { name: "Allow-RDP-Offices", priority: 130, direction: "Inbound", access: "Allow", protocol: "Tcp", sourceAddressPrefix: "198.51.100.0/26", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "3389", description: "Remote Desktop from the office egress addresses only" },
    ],
  };
  const nsgData: AzNsg = {
    id: id("rg-network-uks", "Microsoft.Network/networkSecurityGroups", "nsg-snet-data"),
    type: "Microsoft.Network/networkSecurityGroups",
    name: "nsg-snet-data",
    resourceGroup: "rg-network-uks",
    location: "uksouth",
    tags: { CostCentre: "IT-INFRA" },
    created: daysAgo(380),
    rules: [{ name: "Allow-SQL-From-Web", priority: 100, direction: "Inbound", access: "Allow", protocol: "Tcp", sourceAddressPrefix: "10.50.1.0/24", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "1433", description: "Web tier to database" }],
  };
  add(nsgWeb);
  add(nsgData);
  const vnet: AzVnet = {
    id: id("rg-network-uks", "Microsoft.Network/virtualNetworks", "vnet-careers-uks"),
    type: "Microsoft.Network/virtualNetworks",
    name: "vnet-careers-uks",
    resourceGroup: "rg-network-uks",
    location: "uksouth",
    tags: { CostCentre: "IT-INFRA" },
    created: daysAgo(380),
    addressSpace: ["10.50.0.0/16"],
    subnets: [
      { name: "snet-web", prefix: "10.50.1.0/24", nsgId: nsgWeb.id },
      { name: "snet-data", prefix: "10.50.2.0/24", nsgId: nsgData.id },
    ],
  };
  add(vnet);
  const pip: AzPublicIp = {
    id: id("rg-careers-uks", "Microsoft.Network/publicIPAddresses", "pip-careers-web-01"),
    type: "Microsoft.Network/publicIPAddresses",
    name: "pip-careers-web-01",
    resourceGroup: "rg-careers-uks",
    location: "uksouth",
    tags: { CostCentre: "HR-RECRUIT" },
    created: daysAgo(375),
    ip: "203.0.113.25",
    sku: "Standard",
    nicId: null,
  };
  const vmPair = (name: string, subnet: string, ip: string, size: string, image: string, ports: number[], withPip: boolean) => {
    const nic: AzNic = {
      id: id("rg-careers-uks", "Microsoft.Network/networkInterfaces", `nic-${name}`),
      type: "Microsoft.Network/networkInterfaces",
      name: `nic-${name}`,
      resourceGroup: "rg-careers-uks",
      location: "uksouth",
      tags: { CostCentre: "HR-RECRUIT" },
      created: daysAgo(375),
      vmId: null,
      subnetId: `${vnet.id}/subnets/${subnet}`,
      privateIp: ip,
      publicIpId: withPip ? pip.id : null,
      nsgId: null,
    };
    const vm: AzVm = {
      id: id("rg-careers-uks", "Microsoft.Compute/virtualMachines", `vm-${name}`),
      type: "Microsoft.Compute/virtualMachines",
      name: `vm-${name}`,
      resourceGroup: "rg-careers-uks",
      location: "uksouth",
      tags: { CostCentre: "HR-RECRUIT", Environment: "Production" },
      created: daysAgo(375),
      size,
      osType: "Windows",
      image,
      power: "running",
      nicId: nic.id,
      ports,
      adminUsername: "nsadmin",
    };
    nic.vmId = vm.id;
    if (withPip) pip.nicId = nic.id;
    add(nic);
    add(vm);
    return vm;
  };
  vmPair("careers-web-01", "snet-web", "10.50.1.4", "Standard_B2ms", "MicrosoftWindowsServer:WindowsServer:2022-datacenter-azure-edition", [80, 443, 3389], true);
  vmPair("careers-db-01", "snet-data", "10.50.2.4", "Standard_D2s_v5", "MicrosoftSQLServer:sql2022-ws2022:standard", [1433, 3389], false);
  add(pip);
  const storage = (group: string, name: string, fields: Partial<AzStorage>, age: number): AzStorage => ({
    id: id(group, "Microsoft.Storage/storageAccounts", name),
    type: "Microsoft.Storage/storageAccounts",
    name,
    resourceGroup: group,
    location: "uksouth",
    tags: {},
    created: daysAgo(age),
    sku: "Standard_LRS",
    kind: "StorageV2",
    allowBlobPublicAccess: false,
    defaultAction: "Deny",
    ipRules: [],
    vnetSubnetIds: [],
    minimumTlsVersion: "TLS1_2",
    containers: [],
    ...fields,
  });
  add(storage("rg-careers-uks", "stnorthstarcareers", { tags: { CostCentre: "HR-RECRUIT", DataClass: "Personal" }, sku: "Standard_ZRS", ipRules: ["198.51.100.0/26"], vnetSubnetIds: [`${vnet.id}/subnets/snet-web`], containers: [{ name: "candidate-cvs", publicAccess: "None" }, { name: "job-adverts", publicAccess: "None" }] }, 370));
  add(storage("rg-sandbox-uks", "stnslabsandbox01", { tags: { CostCentre: "IT-LAB" }, defaultAction: "Allow", allowBlobPublicAccess: true, containers: [{ name: "scratch", publicAccess: "Blob" }] }, 20));
  add({ id: id("rg-shared-uks", "Microsoft.OperationalInsights/workspaces", "log-northstar-uks"), type: "Microsoft.OperationalInsights/workspaces", name: "log-northstar-uks", resourceGroup: "rg-shared-uks", location: "uksouth", tags: { CostCentre: "IT-INFRA" }, created: daysAgo(380), props: { Sku: "PerGB2018", RetentionInDays: "30" } });
  add({ id: id("NetworkWatcherRG", "Microsoft.Network/networkWatchers", "NetworkWatcher_uksouth"), type: "Microsoft.Network/networkWatchers", name: "NetworkWatcher_uksouth", resourceGroup: "NetworkWatcherRG", location: "uksouth", tags: {}, created: daysAgo(380), props: {} });

  const sub = subscriptionScope(az);
  const principal = (persona: string) => {
    const def = PERSONA_CLOUD_ADMINS.find((d) => d.persona === persona);
    return def ? Object.values(t.users).find((u) => u.userPrincipalName === cloudAdminUpn(def.sam))?.id : undefined;
  };
  const group = (name: string) => cloudGroupByName(t, name)?.id;
  const assign = (principalId: string | undefined, role: string, scope: string) => {
    if (principalId) az.roleAssignments.push({ id: guidFrom(rng), principalId, role, scope, created: daysAgo(300) });
  };
  assign(principal("global"), "Owner", sub);
  assign(group("AZ-Platform-Contributors"), "Contributor", sub);
  assign(group("AZ-Infra-Operators"), "Reader", sub);
  assign(group("AZ-Infra-Operators"), "Network Contributor", rgScope(az, "rg-network-uks"));
  assign(group("AZ-Infra-Operators"), "Network Contributor", rgScope(az, "NetworkWatcherRG"));
  assign(group("AZ-Infra-Operators"), "Virtual Machine Contributor", rgScope(az, "rg-careers-uks"));
  assign(principal("sysadmin"), "Reader", sub);
  assign(principal("security"), "Reader", sub);
  az.locks.push({ id: `${rgScope(az, "rg-network-uks")}/providers/Microsoft.Authorization/locks/lock-network-nodelete`, name: "lock-network-nodelete", level: "CanNotDelete", scope: rgScope(az, "rg-network-uks"), notes: "Core network: raise a change before deleting anything here.", created: daysAgo(370) });
  const policy = (name: string, displayName: string, definition: AzureState["policies"][number]["definition"], effect: "Deny" | "Audit", params: Record<string, string | string[]> = {}) =>
    az.policies.push({ id: `${sub}/providers/Microsoft.Authorization/policyAssignments/${name}`, name, displayName, definition, effect, scope: sub, params, enforcement: "Default" });
  policy("allowed-locations", "Allowed locations (UK only)", "allowedLocations", "Deny", { listOfAllowedLocations: ["uksouth", "ukwest"] });
  policy("require-costcentre-tag", "Require a CostCentre tag on resource groups", "requireRgTag", "Deny", { tagName: "CostCentre" });
  policy("storage-restrict-network", "Storage accounts should restrict network access", "storageNetworkRestriction", "Audit");
  policy("storage-no-public-blob", "Storage account public access should be disallowed", "storagePublicAccess", "Audit");

  const ga = Object.values(t.users).find((u) => u.userPrincipalName === cloudAdminUpn("ga-admin"))?.userPrincipalName ?? "ga-admin";
  const azAdmin = cloudAdminUpn("az-admin");
  const seedActivity: Omit<AzActivity, "seq">[] = [
    { at: iso(nowMs - 20 * MS_PER_DAY), caller: azAdmin, operation: "Microsoft.Storage/storageAccounts/write", status: "Succeeded", resourceId: `${rgScope(az, "rg-sandbox-uks")}/providers/Microsoft.Storage/storageAccounts/stnslabsandbox01`, resourceGroup: "rg-sandbox-uks" },
    { at: iso(nowMs - 9 * MS_PER_DAY), caller: ga, operation: "Microsoft.Authorization/roleAssignments/write", status: "Succeeded", resourceId: sub, resourceGroup: "" },
    { at: iso(nowMs - 2 * MS_PER_DAY), caller: azAdmin, operation: "Microsoft.Compute/virtualMachines/restart/action", status: "Succeeded", resourceId: id("rg-careers-uks", "Microsoft.Compute/virtualMachines", "vm-careers-web-01"), resourceGroup: "rg-careers-uks" },
  ];
  for (const a of seedActivity) {
    az.activitySeq += 1;
    az.activity.push({ ...a, seq: az.activitySeq });
  }
  return az;
}

/** Empty layers for a world under construction; addHybrid replaces them. */
export function emptyTenant(): EntraTenant {
  return {
    tenantId: "",
    name: "",
    initialDomain: INITIAL_DOMAIN,
    verifiedDomains: [INITIAL_DOMAIN],
    users: {},
    groups: {},
    roleAssignments: [],
    skus: [],
    policies: [],
    namedLocations: [],
    apps: [],
    appRegistrations: [],
    signIns: [],
    signInSeq: 0,
    sync: {
      serverId: "",
      connectorSam: CONNECTOR_SAM,
      schedulerEnabled: false,
      intervalMinutes: 30,
      nextRunAt: new Date(0).toISOString(),
      lastRunAt: null,
      lastSuccessAt: null,
      scope: { include: [], exclude: [] },
      deletionThreshold: 50,
      passwordHashSync: true,
      blockSoftMatch: true,
      runs: [],
      errors: [],
      runSeq: 0,
    },
  };
}

export function emptyAzure(): AzureState {
  return { subscriptionId: "", subscriptionName: "", resourceGroups: [], resources: {}, roleAssignments: [], locks: [], policies: [], activity: [], activitySeq: 0 };
}

/** Adds (or rebuilds) the hybrid identity and Azure layers. */
export function addHybrid(world: World, nowMs: number): void {
  const rng = createRng((world.seed ^ 0x3c10ad) >>> 0);
  const server = ensureSyncServer(world, rng, nowMs);
  ensureConnectorAccount(world, rng, nowMs);
  ensureLicensingGroup(world, rng, nowMs);
  invalidateIndex(world);
  buildTenant(world, rng, nowMs, server.id);
  buildAzure(world, rng, nowMs);
}
