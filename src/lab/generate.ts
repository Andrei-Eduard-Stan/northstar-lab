// Deterministic baseline generator: the same seed and epoch always produce the
// same organisation, including its deliberate misconfigurations.

import { invalidateIndex, RID, WELL_KNOWN_SIDS } from "./directory";
import { DEPARTMENTS, EXECUTIVE_TITLES, FIRST_NAMES, OFFICES, SURNAMES } from "./names";
import { addHybrid, emptyAzure, emptyTenant } from "./cloud-baseline";
import { addAutomation, emptyAutomation } from "./automation-baseline";
import { addEndpoints, emptyEndpoints } from "./endpoint-baseline";
import { addInfrastructure } from "./infra-baseline";
import { ADVANCED_SCENARIOS, CLOUD_SCENARIOS, ENDPOINT_SCENARIOS, INFRA_SCENARIOS, scenarioById } from "./scenarios";
import type {
  AceEntry,
  AuditEntry,
  ComputerObject,
  Container,
  DomainInfo,
  FileShare,
  GroupCategory,
  GroupObject,
  GroupScope,
  PrincipalRef,
  UserObject,
  World,
} from "./types";
import { WORLD_SCHEMA } from "./types";
import { createRng, guidFrom, iso, MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from "./util";

export const DEFAULT_SEED = 20261116;
export const UPN_SUFFIX = "northstar.test";

export function generateWorld(seed = DEFAULT_SEED, epochMs = Date.now()): World {
  const rng = createRng(seed);
  const daysAgo = (days: number) => iso(epochMs - days * MS_PER_DAY);
  const sidPart = () => String(1_000_000_000 + rng.int(0, 899_999_999));
  const domain: DomainInfo = {
    dnsRoot: UPN_SUFFIX,
    netbios: "NORTHSTAR",
    dn: "DC=northstar,DC=test",
    sidPrefix: `S-1-5-21-${sidPart()}-${sidPart()}-${sidPart()}`,
    domainMode: "Windows2016Domain",
    forestMode: "Windows2016Forest",
    pdcEmulator: `NS-DC01.${UPN_SUFFIX}`,
    upnSuffix: UPN_SUFFIX,
  };
  let nextRid = 1103;
  const domainCreated = daysAgo(2190);

  // ---------------------------------------------------------------- containers
  const containers: Record<string, Container> = {};
  const addContainer = (
    id: string,
    kind: Container["kind"],
    name: string,
    parentId: string | null,
    description?: string,
    builtin = false,
  ) => {
    containers[id] = {
      id,
      guid: guidFrom(rng),
      kind,
      name,
      parentId,
      description,
      protectedFromDeletion: kind !== "container",
      builtin,
      created: domainCreated,
      modified: domainCreated,
    };
  };
  addContainer("domain", "domain", "northstar.test", null);
  addContainer("cn-builtin", "container", "Builtin", "domain", "Built-in local groups", true);
  addContainer("cn-users", "container", "Users", "domain", "Default container for upgraded user accounts", true);
  addContainer("cn-computers", "container", "Computers", "domain", "Default container for upgraded computer accounts", true);
  addContainer("ou-dcs", "ou", "Domain Controllers", "domain", "Default container for domain controllers", true);
  addContainer("ou-northstar", "ou", "Northstar Labs", "domain", "Company objects");
  addContainer("ou-staff", "ou", "Staff", "ou-northstar", "Employee accounts by department");
  addContainer("ou-staff-executive", "ou", "Executive", "ou-staff");
  for (const dept of DEPARTMENTS) addContainer(`ou-staff-${dept.key}`, "ou", dept.name, "ou-staff");
  addContainer("ou-leavers", "ou", "Leavers", "ou-northstar", "Disabled accounts awaiting deletion");
  addContainer("ou-groups", "ou", "Groups", "ou-northstar");
  addContainer("ou-groups-role", "ou", "Role Groups", "ou-groups", "Global groups that describe a role or team");
  addContainer("ou-groups-resource", "ou", "Resource Groups", "ou-groups", "Domain local groups used in permissions");
  addContainer("ou-groups-distribution", "ou", "Distribution Lists", "ou-groups");
  addContainer("ou-groups-admin", "ou", "Admin Groups", "ou-groups", "Tiered administration groups");
  addContainer("ou-admins", "ou", "Admin Accounts", "ou-northstar", "Separate administrative accounts");
  addContainer("ou-service", "ou", "Service Accounts", "ou-northstar");
  addContainer("ou-workstations", "ou", "Workstations", "ou-northstar");
  addContainer("ou-laptops", "ou", "Laptops", "ou-northstar");
  addContainer("ou-servers", "ou", "Servers", "ou-northstar");

  // --------------------------------------------------------------------- users
  const users: Record<string, UserObject> = {};
  const usedNames = new Set(["daniel okafor", "priya shah", "rob jones"]);
  const usedSams = new Set<string>();
  const usedMail = new Set<string>();
  let employeeSeq = 10001;

  const uniqueName = (): [string, string] => {
    for (let attempt = 0; attempt < 5000; attempt += 1) {
      const first = rng.pick(FIRST_NAMES);
      const last = rng.pick(SURNAMES);
      const key = `${first} ${last}`.toLowerCase();
      if (!usedNames.has(key)) {
        usedNames.add(key);
        return [first, last];
      }
    }
    throw new Error("Name pool exhausted");
  };
  const uniqueSam = (base: string) => {
    const clean = base.toLowerCase().replace(/[^a-z0-9.-]/g, "");
    let sam = clean;
    for (let n = 2; usedSams.has(sam); n += 1) sam = `${clean}${n}`;
    usedSams.add(sam);
    return sam;
  };
  const uniqueMail = (first: string, last: string) => {
    const base = `${first}.${last}`.toLowerCase().replace(/[^a-z.]/g, "");
    let local = base;
    for (let n = 2; usedMail.has(local); n += 1) local = `${base}${n}`;
    usedMail.add(local);
    return `${local}@${UPN_SUFFIX}`;
  };
  const pickOffice = () => {
    const r = rng.next();
    let acc = 0;
    for (const office of OFFICES) {
      acc += office.weight;
      if (r < acc) return office;
    }
    return OFFICES[0];
  };

  interface PersonInput {
    first: string;
    last: string;
    parentId: string;
    department?: string;
    title?: string;
    managerId?: string;
    office?: (typeof OFFICES)[number];
    sam?: string;
  }
  const createPerson = (input: PersonInput): UserObject => {
    const id = guidFrom(rng);
    const rid = nextRid++;
    const sam = uniqueSam(input.sam ?? `${input.first[0]}${input.last}`);
    const office = input.office ?? pickOffice();
    const user: UserObject = {
      id,
      kind: "user",
      sid: `${domain.sidPrefix}-${rid}`,
      rid,
      sam,
      upn: `${sam}@${UPN_SUFFIX}`,
      cn: `${input.first} ${input.last}`,
      givenName: input.first,
      surname: input.last,
      displayName: `${input.first} ${input.last}`,
      parentId: input.parentId,
      department: input.department,
      title: input.title,
      office: office.name,
      city: office.name,
      company: "Northstar Labs",
      managerId: input.managerId,
      employeeId: `NS${employeeSeq++}`,
      mail: uniqueMail(input.first, input.last),
      phone: `${office.phonePrefix}0${String(rng.int(0, 999)).padStart(3, "0")}`,
      enabled: true,
      pwdLastSet: iso(epochMs - rng.int(1, 80) * MS_PER_DAY - rng.int(0, 23) * MS_PER_HOUR),
      passwordNeverExpires: false,
      cannotChangePassword: false,
      accountExpires: null,
      lockoutTime: null,
      badPwdCount: 0,
      lastBadPassword: null,
      lastLogon: iso(epochMs - rng.int(1, 70) * MS_PER_HOUR - rng.int(0, 59) * MS_PER_MINUTE),
      logonCount: rng.int(40, 2400),
      adminCount: false,
      accountType: "person",
      created: daysAgo(rng.int(90, 3200)),
      modified: daysAgo(rng.int(1, 60)),
    };
    users[id] = user;
    return user;
  };

  const deptMembers = new Map<string, string[]>();
  const addToDept = (key: string, id: string) => deptMembers.set(key, [...(deptMembers.get(key) ?? []), id]);
  const managers: string[] = [];
  const teamMembers = new Map<string, string[]>();

  // Executive team
  const execByTitle = new Map<string, UserObject>();
  let ceo: UserObject | undefined;
  for (const title of EXECUTIVE_TITLES) {
    const [first, last] = uniqueName();
    const person = createPerson({
      first,
      last,
      parentId: "ou-staff-executive",
      department: "Executive",
      title,
      managerId: ceo?.id,
      office: OFFICES[0],
    });
    if (!ceo) ceo = person;
    if (title !== "Executive Assistant") {
      execByTitle.set(title, person);
      managers.push(person.id);
    }
    addToDept("executive", person.id);
  }

  let daniel: UserObject | undefined;
  let priya: UserObject | undefined;
  for (const dept of DEPARTMENTS) {
    const [hf, hl] = uniqueName();
    const head = createPerson({
      first: hf,
      last: hl,
      parentId: `ou-staff-${dept.key}`,
      department: dept.name,
      title: dept.headTitle,
      managerId: execByTitle.get(dept.reportsTo)?.id,
      office: OFFICES[0],
    });
    managers.push(head.id);
    addToDept(dept.key, head.id);
    for (const team of dept.teams) {
      const [lf, ll] = uniqueName();
      const lead = createPerson({
        first: lf,
        last: ll,
        parentId: `ou-staff-${dept.key}`,
        department: dept.name,
        title: team.lead,
        managerId: head.id,
      });
      managers.push(lead.id);
      addToDept(dept.key, lead.id);
      const members = [lead.id];
      for (let i = 0; i < team.size; i += 1) {
        let person: UserObject;
        if (team.name === "Accounts Payable" && i === 0) {
          priya = createPerson({
            first: "Priya",
            last: "Shah",
            parentId: "ou-staff-finance",
            department: "Finance",
            title: "Accounts Payable Analyst",
            managerId: lead.id,
            office: OFFICES[0],
          });
          person = priya;
        } else if (team.name === "Accounts Payable" && i === 1) {
          daniel = createPerson({
            first: "Daniel",
            last: "Okafor",
            parentId: "ou-staff-finance",
            department: "Finance",
            title: "Accounts Payable Analyst",
            managerId: lead.id,
            office: OFFICES[0],
          });
          person = daniel;
        } else {
          const [first, last] = uniqueName();
          person = createPerson({
            first,
            last,
            parentId: `ou-staff-${dept.key}`,
            department: dept.name,
            title: rng.pick(team.titles),
            managerId: lead.id,
          });
        }
        addToDept(dept.key, person.id);
        members.push(person.id);
      }
      teamMembers.set(`${dept.key}:${team.name}`, members);
    }
  }
  if (!daniel || !priya) throw new Error("Scenario people were not generated");

  // Deliberate account problems among ordinary staff (never the scenario people).
  const ordinary = Object.values(users).filter(
    (u) => u.parentId.startsWith("ou-staff-") && !managers.includes(u.id) && u.id !== daniel?.id && u.id !== priya?.id,
  );
  const takeOrdinary = () => {
    const idx = rng.int(0, ordinary.length - 1);
    return ordinary.splice(idx, 1)[0];
  };
  for (let i = 0; i < 3; i += 1) {
    const u = takeOrdinary();
    const lockedAt = iso(epochMs - rng.int(8, 240) * MS_PER_MINUTE);
    users[u.id] = { ...u, lockoutTime: lockedAt, badPwdCount: 5, lastBadPassword: lockedAt };
  }
  for (let i = 0; i < 5; i += 1) {
    const u = takeOrdinary();
    users[u.id] = { ...u, pwdLastSet: daysAgo(rng.int(95, 160)) };
  }
  for (let i = 0; i < 2; i += 1) {
    const u = takeOrdinary();
    users[u.id] = { ...u, pwdLastSet: null, lastLogon: null, logonCount: 0, created: daysAgo(2), modified: daysAgo(2), description: "New starter" };
  }
  {
    const u = takeOrdinary();
    users[u.id] = { ...u, title: `Contractor - ${u.title}`, accountExpires: daysAgo(4), description: "Contract ended; extension requested" };
  }
  {
    const u = takeOrdinary();
    users[u.id] = { ...u, passwordNeverExpires: true, description: "Temporary exception (2024) - review" };
  }
  {
    const u = takeOrdinary();
    users[u.id] = { ...u, lastLogon: daysAgo(131), pwdLastSet: daysAgo(150) };
  }

  // Leavers: disabled, two still in their old role group.
  const leaverIds: string[] = [];
  const leaverDepts: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const dept = rng.pick(DEPARTMENTS);
    const team = rng.pick(dept.teams);
    const [first, last] = uniqueName();
    const leftDays = rng.int(9, 80);
    const person = createPerson({ first, last, parentId: "ou-leavers", department: dept.name, title: rng.pick(team.titles) });
    users[person.id] = {
      ...person,
      enabled: false,
      managerId: undefined,
      description: `Leaver - left ${daysAgo(leftDays).slice(0, 10)}`,
      lastLogon: daysAgo(leftDays + 1),
      modified: daysAgo(leftDays),
    };
    leaverIds.push(person.id);
    leaverDepts.push(dept.key);
  }

  // Administrative and service accounts.
  const makeAccount = (
    sam: string,
    displayName: string,
    parentId: string,
    accountType: UserObject["accountType"],
    extra: Partial<UserObject> = {},
  ): UserObject => {
    const id = guidFrom(rng);
    const rid = extra.rid ?? nextRid++;
    usedSams.add(sam.toLowerCase());
    const [given, ...rest] = displayName.split(" ");
    const user: UserObject = {
      id,
      kind: "user",
      sid: extra.sid ?? `${domain.sidPrefix}-${rid}`,
      rid,
      sam,
      upn: `${sam}@${UPN_SUFFIX}`,
      cn: displayName,
      givenName: given,
      surname: rest.join(" ") || undefined,
      displayName,
      parentId,
      company: "Northstar Labs",
      enabled: true,
      pwdLastSet: daysAgo(rng.int(5, 60)),
      passwordNeverExpires: accountType === "service",
      cannotChangePassword: accountType === "service",
      accountExpires: null,
      lockoutTime: null,
      badPwdCount: 0,
      lastBadPassword: null,
      lastLogon: iso(epochMs - rng.int(1, 30) * MS_PER_HOUR),
      logonCount: rng.int(20, 900),
      adminCount: accountType === "admin" || accountType === "builtin",
      accountType,
      created: daysAgo(rng.int(200, 2000)),
      modified: daysAgo(rng.int(1, 90)),
      ...extra,
    };
    users[id] = user;
    return user;
  };
  const administrator = makeAccount("Administrator", "Administrator", "cn-users", "builtin", {
    rid: RID.administrator,
    sid: `${domain.sidPrefix}-${RID.administrator}`,
    passwordNeverExpires: true,
    description: "Built-in account for administering the domain",
    created: domainCreated,
    lastLogon: daysAgo(62),
  });
  makeAccount("Guest", "Guest", "cn-users", "builtin", {
    rid: RID.guest,
    sid: `${domain.sidPrefix}-${RID.guest}`,
    enabled: false,
    adminCount: false,
    passwordNeverExpires: true,
    description: "Built-in account for guest access to the domain",
    created: domainCreated,
    lastLogon: null,
    logonCount: 0,
  });
  makeAccount("krbtgt", "krbtgt", "cn-users", "builtin", {
    rid: RID.krbtgt,
    sid: `${domain.sidPrefix}-${RID.krbtgt}`,
    enabled: false,
    description: "Key Distribution Center Service Account",
    created: domainCreated,
    lastLogon: null,
    logonCount: 0,
    pwdLastSet: daysAgo(410),
  });
  const personaAccounts: Record<string, UserObject> = {};
  const personaDefs: [string, string, string][] = [
    ["sd-analyst", "Service Desk Analyst", "IT"],
    ["sys-admin", "Systems Administrator", "Infrastructure"],
    ["infra-admin", "Infrastructure Administrator", "Infrastructure"],
    ["az-admin", "Azure Administrator", "Infrastructure"],
    ["sec-admin", "Security Administrator", "Cybersecurity"],
    ["ga-admin", "Global Administrator", "IT"],
  ];
  for (const [sam, name, dept] of personaDefs) {
    personaAccounts[sam] = makeAccount(sam, name, "ou-admins", "admin", {
      department: dept,
      title: name,
      description: "Lab persona account",
    });
  }
  const staleAdmin = makeAccount("adm-rjones", "Rob Jones (Admin)", "ou-admins", "admin", {
    department: "Infrastructure",
    title: "Senior Systems Engineer",
    description: "Admin account",
    lastLogon: daysAgo(214),
    pwdLastSet: daysAgo(640),
    passwordNeverExpires: true,
  });
  const serviceDefs: [string, string, string][] = [
    ["svc-backup", "Backup Service", "Nightly backup of file and SQL servers"],
    ["svc-sql", "SQL Service", "SQL Server engine on NS-SQL01"],
    ["svc-scan", "Scan Service", "Multifunction printers scan-to-folder"],
    ["svc-print", "Print Service", "Print queue management on NS-PRT01"],
    ["svc-hrapp", "HR App Service", "HR system application pool on NS-APP01"],
    ["svc-jml", "JML Automation", "Joiner/mover/leaver provisioning job"],
  ];
  const service: Record<string, UserObject> = {};
  for (const [sam, name, description] of serviceDefs) {
    service[sam] = makeAccount(sam, name, "ou-service", "service", { description, pwdLastSet: daysAgo(rng.int(200, 900)) });
  }
  service["svc-backup"] = { ...service["svc-backup"], adminCount: true };
  users[service["svc-backup"].id] = service["svc-backup"];

  // -------------------------------------------------------------------- groups
  const groups: Record<string, GroupObject> = {};
  const makeGroup = (
    sam: string,
    parentId: string,
    scope: GroupScope,
    category: GroupCategory,
    description: string,
    extra: Partial<GroupObject> = {},
  ): GroupObject => {
    const id = guidFrom(rng);
    const rid = extra.rid ?? nextRid++;
    const group: GroupObject = {
      id,
      kind: "group",
      sid: extra.sid ?? `${domain.sidPrefix}-${rid}`,
      rid,
      sam,
      cn: extra.cn ?? sam,
      parentId,
      scope,
      category,
      description,
      memberIds: [],
      adminCount: false,
      created: daysAgo(rng.int(300, 2000)),
      modified: daysAgo(rng.int(1, 120)),
      ...extra,
    };
    groups[id] = group;
    return group;
  };
  const add = (group: GroupObject, ...ids: string[]) => {
    for (const id of ids) if (!group.memberIds.includes(id)) group.memberIds.push(id);
  };

  const builtinAdmins = makeGroup("Administrators", "cn-builtin", "DomainLocal", "Security", "Administrators have complete and unrestricted access to the computer/domain", {
    rid: 544,
    sid: "S-1-5-32-544",
    builtin: true,
    adminCount: true,
    created: domainCreated,
  });
  const domainAdmins = makeGroup("Domain Admins", "cn-users", "Global", "Security", "Designated administrators of the domain", {
    rid: RID.domainAdmins,
    sid: `${domain.sidPrefix}-${RID.domainAdmins}`,
    builtin: true,
    adminCount: true,
    created: domainCreated,
  });
  makeGroup("Domain Users", "cn-users", "Global", "Security", "All domain users", {
    rid: RID.domainUsers,
    sid: `${domain.sidPrefix}-${RID.domainUsers}`,
    builtin: true,
    created: domainCreated,
  });
  makeGroup("Domain Computers", "cn-users", "Global", "Security", "All workstations and servers joined to the domain", {
    rid: RID.domainComputers,
    sid: `${domain.sidPrefix}-${RID.domainComputers}`,
    builtin: true,
    created: domainCreated,
  });
  makeGroup("Domain Controllers", "cn-users", "Global", "Security", "All domain controllers in the domain", {
    rid: RID.domainControllers,
    sid: `${domain.sidPrefix}-${RID.domainControllers}`,
    builtin: true,
    created: domainCreated,
  });
  const enterpriseAdmins = makeGroup("Enterprise Admins", "cn-users", "Universal", "Security", "Designated administrators of the enterprise", {
    rid: RID.enterpriseAdmins,
    sid: `${domain.sidPrefix}-${RID.enterpriseAdmins}`,
    builtin: true,
    adminCount: true,
    created: domainCreated,
  });
  add(builtinAdmins, domainAdmins.id, enterpriseAdmins.id, administrator.id);
  add(domainAdmins, administrator.id, personaAccounts["ga-admin"].id, staleAdmin.id, service["svc-backup"].id);
  add(enterpriseAdmins, administrator.id);

  const adminGroup = (sam: string, description: string) =>
    makeGroup(sam, "ou-groups-admin", "Global", "Security", description, { adminCount: true });
  add(adminGroup("ServiceDesk-Analysts", "Tier 2: staff account administration and group membership"), personaAccounts["sd-analyst"].id);
  add(adminGroup("Directory-Admins", "Tier 1: full control of OU=Northstar Labs"), personaAccounts["sys-admin"].id);
  add(adminGroup("Infrastructure-Admins", "Tier 1: server and device objects"), personaAccounts["infra-admin"].id, staleAdmin.id);
  add(adminGroup("Azure-Admins", "Azure subscription administration"), personaAccounts["az-admin"].id);
  add(adminGroup("Security-Operations", "Security operations: incident response account actions"), personaAccounts["sec-admin"].id);

  const role = (sam: string, description: string) => makeGroup(sam, "ou-groups-role", "Global", "Security", description);
  const resource = (sam: string, description: string) =>
    makeGroup(sam, "ou-groups-resource", "DomainLocal", "Security", description);
  const roleByDept = new Map<string, GroupObject>();
  roleByDept.set("executive", role("Executive-Staff", "Executive team"));
  for (const dept of DEPARTMENTS) roleByDept.set(dept.key, role(`${dept.name}-Staff`, `All ${dept.name} staff`));
  for (const [key, group] of roleByDept) add(group, ...(deptMembers.get(key) ?? []));
  const payrollTeam = role("Finance-Payroll", "Payroll team");
  add(payrollTeam, ...(teamMembers.get("finance:Payroll") ?? []));
  const allManagers = role("All-Managers", "People managers");
  add(allManagers, ...managers);
  makeGroup("Project-Phoenix", "ou-groups-role", "Global", "Security", "Finance system migration project (2025)", {
    created: daysAgo(40),
    modified: daysAgo(40),
  });

  const rw = (dept: string) => resource(`${dept}-Share-RW`, `Modify on \\\\NS-FS01\\${dept}`);
  const financeRw = rw("Finance");
  const financeRo = resource("Finance-Share-RO", "Read on \\\\NS-FS01\\Finance");
  const payrollRw = rw("Payroll");
  const hrRw = rw("HR");
  const complianceRw = rw("Compliance");
  const operationsRw = rw("Operations");
  const itRw = rw("IT");
  const executiveRw = rw("Executive");
  const roleId = (key: string) => roleByDept.get(key)?.id as string;
  add(financeRw, roleId("finance"));
  add(financeRo, roleId("executive"), roleId("compliance"));
  add(payrollRw, payrollTeam.id);
  add(hrRw, roleId("hr"));
  add(complianceRw, roleId("compliance"));
  add(operationsRw, roleId("operations"));
  add(itRw, roleId("it"), roleId("infrastructure"), roleId("cybersecurity"));
  add(executiveRw, roleId("executive"));
  // Misconfiguration: an executive assistant added straight to a resource group.
  const assistant = Object.values(users).find((u) => u.title === "Executive Assistant");
  if (assistant) add(financeRw, assistant.id);

  // Two leavers kept their old role group membership.
  for (let i = 0; i < 2; i += 1) add(roleByDept.get(leaverDepts[i]) as GroupObject, leaverIds[i]);

  const dist = (sam: string, cn: string, mailLocal: string, description: string) =>
    makeGroup(sam, "ou-groups-distribution", "Universal", "Distribution", description, { cn, mail: `${mailLocal}@${UPN_SUFFIX}` });
  const allStaff = dist("DL-AllStaff", "All Staff", "allstaff", "Company-wide announcements");
  add(allStaff, ...[...roleByDept.values()].map((g) => g.id));
  for (const office of OFFICES) {
    const list = dist(`DL-${office.name}`, `${office.name} Office`, office.name.toLowerCase(), `${office.name} office announcements`);
    add(list, ...Object.values(users).filter((u) => u.accountType === "person" && u.enabled && u.office === office.name).map((u) => u.id));
  }

  // ----------------------------------------------------------------- computers
  const computers: Record<string, ComputerObject> = {};
  const makeComputer = (name: string, parentId: string, role: ComputerObject["role"], extra: Partial<ComputerObject> = {}) => {
    const id = guidFrom(rng);
    const rid = nextRid++;
    const server = role === "Server" || role === "DomainController";
    const computer: ComputerObject = {
      id,
      kind: "computer",
      sid: `${domain.sidPrefix}-${rid}`,
      rid,
      sam: `${name}$`,
      cn: name,
      dnsHostName: `${name}.${UPN_SUFFIX}`.toLowerCase(),
      parentId,
      enabled: true,
      role,
      os: server ? "Windows Server 2022 Datacenter" : "Windows 11 Enterprise",
      osVersion: server ? "10.0 (20348)" : rng.chance(0.7) ? "10.0 (26100)" : "10.0 (22631)",
      lastLogon: iso(epochMs - rng.int(1, 96) * MS_PER_HOUR),
      pwdLastSet: daysAgo(rng.int(1, 29)),
      created: daysAgo(rng.int(100, 1500)),
      modified: daysAgo(rng.int(1, 30)),
      ...extra,
    };
    computers[id] = computer;
    return computer;
  };
  makeComputer("NS-DC01", "ou-dcs", "DomainController", { description: "Domain controller, PDC emulator", location: "London" });
  makeComputer("NS-DC02", "ou-dcs", "DomainController", { description: "Domain controller", location: "Manchester" });
  const fileServer = makeComputer("NS-FS01", "ou-servers", "Server", { description: "File server", location: "London" });
  makeComputer("NS-APP01", "ou-servers", "Server", { description: "HR application server", location: "London" });
  makeComputer("NS-SQL01", "ou-servers", "Server", { description: "SQL Server 2022", location: "London" });
  makeComputer("NS-PRT01", "ou-servers", "Server", { description: "Print server", location: "London" });
  makeComputer("NS-ADM01", "ou-workstations", "Workstation", {
    description: "Privileged access workstation (admin jump host)",
    location: "London",
    managedById: personaAccounts["sd-analyst"].id,
  });
  let ws = 1;
  let lt = 1;
  const deskHeavy = new Set(["finance", "compliance", "operations"]);
  for (const user of Object.values(users)) {
    if (user.accountType !== "person") continue;
    const dept = DEPARTMENTS.find((d) => d.name === user.department);
    const desktop = dept ? deskHeavy.has(dept.key) && rng.chance(0.7) : false;
    const name = desktop ? `NS-WS-${String(ws++).padStart(4, "0")}` : `NS-LT-${String(lt++).padStart(4, "0")}`;
    const leaver = !user.enabled;
    makeComputer(name, desktop ? "ou-workstations" : "ou-laptops", desktop ? "Workstation" : "Laptop", {
      description: `Assigned to ${user.displayName}`,
      managedById: user.id,
      location: user.office,
      lastLogon: leaver ? daysAgo(rng.int(95, 160)) : iso(epochMs - rng.int(1, 60) * MS_PER_HOUR),
      pwdLastSet: leaver ? daysAgo(rng.int(95, 160)) : daysAgo(rng.int(1, 29)),
    });
  }
  makeComputer(`NS-LT-${String(lt++).padStart(4, "0")}`, "cn-computers", "Laptop", {
    description: undefined,
    location: "Manchester",
    created: daysAgo(6),
  });
  const retired = Object.values(computers).find((c) => c.role === "Workstation" && c.cn !== "NS-ADM01");
  if (retired) computers[retired.id] = { ...retired, enabled: false, description: "Retired - awaiting disposal", managedById: undefined };

  // -------------------------------------------------------------------- shares
  const obj = (id: string): PrincipalRef => ({ kind: "object", id });
  const wk = (w: { sid: string; name: string }): PrincipalRef => ({ kind: "wellknown", sid: w.sid, name: w.name });
  const allow = (principal: PrincipalRef, rights: AceEntry["rights"], inherited = false): AceEntry => ({ principal, type: "Allow", rights, inherited });
  const adminAces = [allow(obj(builtinAdmins.id), "FullControl", true), allow(wk(WELL_KNOWN_SIDS.system), "FullControl", true)];
  const standardShareAcl = [allow(wk(WELL_KNOWN_SIDS.authenticatedUsers), "Change"), allow(obj(builtinAdmins.id), "FullControl")];
  const domainUsers = Object.values(groups).find((g) => g.rid === RID.domainUsers) as GroupObject;
  const shares: Record<string, FileShare> = {};
  const share = (name: string, description: string, ntfs: AceEntry[], shareAcl = standardShareAcl) => {
    shares[`share-${name.toLowerCase()}`] = {
      id: `share-${name.toLowerCase()}`,
      name,
      serverId: fileServer.id,
      localPath: `D:\\Shares\\${name}`,
      description,
      shareAcl,
      ntfsAcl: [...adminAces, ...ntfs],
      owner: "BUILTIN\\Administrators",
    };
  };
  share("Finance", "Finance team files (S: drive)", [allow(obj(financeRw.id), "Modify"), allow(obj(financeRo.id), "Read")]);
  share("Payroll", "Payroll - restricted", [allow(obj(payrollRw.id), "Modify")]);
  share("HR", "HR team files", [allow(obj(hrRw.id), "Modify")]);
  share("Compliance", "Compliance team files", [allow(obj(complianceRw.id), "Modify")]);
  share("Operations", "Operations team files", [allow(obj(operationsRw.id), "Modify")]);
  share("IT", "IT, infrastructure and security files", [allow(obj(itRw.id), "Modify")]);
  share("Executive", "Executive team files", [allow(obj(executiveRw.id), "Modify")], [
    allow(obj(executiveRw.id), "Change"),
    allow(obj(builtinAdmins.id), "FullControl"),
  ]);
  share("Public", "Company-wide documents", [allow(obj(domainUsers.id), "Modify")]);

  // --------------------------------------------------------------- audit seed
  const audit: AuditEntry[] = [];
  let seq = 0;
  const log = (entry: Omit<AuditEntry, "seq">) => audit.push({ seq: ++seq, ...entry });
  const priorDept = "Operations";
  const settlementsLead = Object.values(users).find((u) => u.title === "Settlements Manager");
  log({
    at: daysAgo(40),
    actor: "sys-admin",
    persona: "Systems Administrator",
    source: "PowerShell",
    operation: "New-ADGroup",
    target: "Project-Phoenix",
    outcome: "Success",
    message: "Created Global security group Project-Phoenix.",
  });
  const moveAt = epochMs - 3 * MS_PER_DAY - 2 * MS_PER_HOUR;
  log({
    at: iso(moveAt),
    actor: "svc-jml",
    source: "JML automation",
    operation: "Set-ADUser",
    target: "dokafor",
    targetId: daniel.id,
    outcome: "Success",
    message: "Mover: applied HR change MOV-2231.",
    changes: [
      { attribute: "Department", before: priorDept, after: "Finance" },
      { attribute: "Title", before: "Settlements Analyst", after: "Accounts Payable Analyst" },
      { attribute: "Manager", before: settlementsLead?.sam ?? "", after: users[daniel.managerId ?? ""]?.sam ?? "" },
    ],
  });
  log({
    at: iso(moveAt + MS_PER_MINUTE),
    actor: "svc-jml",
    source: "JML automation",
    operation: "Move-ADObject",
    target: "dokafor",
    targetId: daniel.id,
    outcome: "Success",
    message: "Mover: moved to OU=Finance.",
    changes: [{ attribute: "Parent", before: "OU=Operations,OU=Staff", after: "OU=Finance,OU=Staff" }],
  });
  log({
    at: iso(epochMs),
    actor: "lab",
    source: "Baseline",
    operation: "Initialize-Lab",
    target: domain.dnsRoot,
    outcome: "Success",
    message: `Generated baseline from seed ${seed}.`,
  });

  const world: World = {
    schema: WORLD_SCHEMA,
    seed,
    epoch: iso(epochMs),
    domain,
    policy: {
      minLength: 12,
      complexity: true,
      maxAgeDays: 90,
      minAgeDays: 1,
      historyCount: 24,
      lockoutThreshold: 5,
      lockoutDurationMinutes: 0,
      lockoutObservationMinutes: 30,
    },
    containers,
    users,
    groups,
    computers,
    shares,
    tickets: {},
    audit,
    auditSeq: seq,
    auditTrimmed: 0,
    nextRid,
    clockOffsetMs: 0,
    subnets: [],
    hosts: {},
    dnsZones: [],
    dnsRecords: [],
    events: [],
    eventSeq: 0,
    entra: emptyTenant(),
    azure: emptyAzure(),
    endpoints: emptyEndpoints(),
    automation: emptyAutomation(),
  };
  scenarioById("inc-001")?.setup(world, epochMs);
  addInfrastructure(world, epochMs);
  for (const id of INFRA_SCENARIOS) scenarioById(id)?.setup(world, epochMs);
  invalidateIndex(world);
  addHybrid(world, epochMs);
  for (const id of CLOUD_SCENARIOS) scenarioById(id)?.setup(world, epochMs);
  invalidateIndex(world);
  addEndpoints(world, epochMs);
  for (const id of ENDPOINT_SCENARIOS) scenarioById(id)?.setup(world, epochMs);
  invalidateIndex(world);
  addAutomation(world, epochMs);
  for (const id of ADVANCED_SCENARIOS) scenarioById(id)?.setup(world, epochMs);
  invalidateIndex(world);
  world.learning = { active: null, attempts: [] };
  return world;
}
