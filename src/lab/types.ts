// Enterprise world model for Northstar Labs. Every interface (Directory UI,
// PowerShell console, Service Desk, Lab Control) reads and writes this one
// model through the LabEngine; there are no per-screen datasets.

export type ISODate = string;
export type ObjectKind = "user" | "group" | "computer";
export type GroupScope = "Global" | "DomainLocal" | "Universal";
export type GroupCategory = "Security" | "Distribution";

export interface DomainInfo {
  dnsRoot: string;
  netbios: string;
  dn: string;
  sidPrefix: string;
  domainMode: string;
  forestMode: string;
  pdcEmulator: string;
  upnSuffix: string;
}

export interface PasswordPolicy {
  minLength: number;
  complexity: boolean;
  maxAgeDays: number;
  minAgeDays: number;
  historyCount: number;
  lockoutThreshold: number;
  /** 0 = locked accounts stay locked until an administrator unlocks them. */
  lockoutDurationMinutes: number;
  lockoutObservationMinutes: number;
}

export interface Container {
  id: string;
  guid: string;
  kind: "ou" | "container" | "domain";
  name: string;
  parentId: string | null;
  description?: string;
  protectedFromDeletion: boolean;
  builtin?: boolean;
  created: ISODate;
  modified: ISODate;
}

export type AccountType = "person" | "service" | "admin" | "builtin";

export interface UserObject {
  id: string;
  kind: "user";
  sid: string;
  rid: number;
  sam: string;
  upn: string;
  cn: string;
  givenName?: string;
  surname?: string;
  displayName?: string;
  parentId: string;
  department?: string;
  title?: string;
  office?: string;
  company?: string;
  city?: string;
  managerId?: string;
  employeeId?: string;
  mail?: string;
  description?: string;
  phone?: string;
  enabled: boolean;
  /** null = "User must change password at next logon". */
  pwdLastSet: ISODate | null;
  passwordNeverExpires: boolean;
  cannotChangePassword: boolean;
  accountExpires: ISODate | null;
  lockoutTime: ISODate | null;
  badPwdCount: number;
  lastBadPassword: ISODate | null;
  lastLogon: ISODate | null;
  logonCount: number;
  adminCount: boolean;
  accountType: AccountType;
  /** True when the account was created without a password (it cannot be enabled until one is set). */
  noPassword?: boolean;
  created: ISODate;
  modified: ISODate;
}

export interface GroupObject {
  id: string;
  kind: "group";
  sid: string;
  rid: number;
  sam: string;
  cn: string;
  parentId: string;
  scope: GroupScope;
  category: GroupCategory;
  description?: string;
  mail?: string;
  managedById?: string;
  memberIds: string[];
  adminCount: boolean;
  builtin?: boolean;
  created: ISODate;
  modified: ISODate;
}

export type ComputerRole = "Workstation" | "Laptop" | "Server" | "DomainController";

export interface ComputerObject {
  id: string;
  kind: "computer";
  sid: string;
  rid: number;
  sam: string;
  cn: string;
  dnsHostName: string;
  parentId: string;
  enabled: boolean;
  role: ComputerRole;
  os: string;
  osVersion: string;
  description?: string;
  managedById?: string;
  location?: string;
  /** Static or DHCP-reserved IPv4 address (schema 2+). */
  ipv4?: string;
  lastLogon: ISODate | null;
  pwdLastSet: ISODate | null;
  created: ISODate;
  modified: ISODate;
}

export type DirectoryObject = UserObject | GroupObject | ComputerObject;

export type AccessLevel = "None" | "Read" | "Modify" | "FullControl";
export type ShareRight = "Read" | "Change" | "FullControl";
export type NtfsRight = "Read" | "ReadAndExecute" | "Modify" | "FullControl";

export type PrincipalRef =
  | { kind: "object"; id: string }
  | { kind: "wellknown"; sid: string; name: string };

export interface AceEntry {
  principal: PrincipalRef;
  type: "Allow" | "Deny";
  rights: ShareRight | NtfsRight;
  inherited?: boolean;
}

export interface FileShare {
  id: string;
  name: string;
  serverId: string;
  localPath: string;
  description: string;
  shareAcl: AceEntry[];
  ntfsAcl: AceEntry[];
  owner: string;
}

export type TicketStatus = "New" | "In Progress" | "Resolved";
export type TicketPriority = "P1" | "P2" | "P3" | "P4";

export interface TicketNote {
  at: ISODate;
  author: string;
  text: string;
  kind: "customer" | "work" | "system";
}

export interface CheckResult {
  id: string;
  label: string;
  passed: boolean;
  evidence: string;
}

export interface ReviewItem {
  tone: "good" | "attention" | "info";
  title: string;
  detail: string;
}

export interface TicketResolution {
  summary: string;
  at: ISODate;
  by: string;
  checks: CheckResult[];
  review: ReviewItem[];
}

export interface TicketLink {
  label: string;
  route: string;
  /** What to select on arrival: a cloud user id (identity) or an Azure resource id. */
  select?: string;
}

export interface Ticket {
  id: string;
  links?: TicketLink[];
  scenarioId?: string;
  title: string;
  description: string;
  reporterId: string;
  affectedIds: string[];
  priority: TicketPriority;
  impact: string;
  urgency: string;
  category: string;
  channel: string;
  status: TicketStatus;
  assigneeId?: string;
  created: ISODate;
  updated: ISODate;
  notes: TicketNote[];
  hintsRevealed: number;
  /** Audit sequence number when work started; history checks look after it. */
  startedSeq?: number;
  lastVerification?: { at: ISODate; checks: CheckResult[] };
  resolution?: TicketResolution;
}

// ------------------------------------------------------------ infrastructure
// Hosts store only deviations from their role's defaults (services, firewall
// rules, power state), so 246 computers stay small in browser storage.

export type ServiceStatus = "Running" | "Stopped";
export type StartType = "Automatic" | "Manual" | "Disabled";

export interface ServiceOverride {
  status?: ServiceStatus;
  startType?: StartType;
}

export type FirewallProtocol = "TCP" | "UDP" | "ICMPv4" | "Any";

export interface FirewallRule {
  /** Rule Name (the stable key), e.g. FPS-SMB-In-TCP. */
  id: string;
  displayName: string;
  group: string;
  direction: "Inbound" | "Outbound";
  protocol: FirewallProtocol;
  /** "Any" or a comma-separated list of ports and ranges. */
  localPorts: string;
  /** "Any", "LocalSubnet" or a comma-separated list of addresses and CIDR ranges. */
  remoteAddress: string;
  action: "Allow" | "Block";
  enabled: boolean;
  /** Created by an administrator rather than shipped with the role. */
  custom?: boolean;
}

export interface FirewallRuleOverride {
  enabled?: boolean;
  action?: "Allow" | "Block";
  remoteAddress?: string;
  removed?: boolean;
}

export interface HostState {
  services?: Record<string, ServiceOverride>;
  rules?: Record<string, FirewallRuleOverride>;
  customRules?: FirewallRule[];
  firewallEnabled?: boolean;
  online?: boolean;
}

export interface Subnet {
  id: string;
  name: string;
  cidr: string;
  gateway: string;
  site: string;
}

export type DnsRecordType = "A" | "CNAME" | "SRV" | "NS";

export interface DnsRecord {
  id: string;
  zone: string;
  /** Relative name ("ns-fs01", "_ldap._tcp", "@" for the zone apex), lower case. */
  name: string;
  type: DnsRecordType;
  /** IPv4 address, target FQDN, or "priority weight port target" for SRV. */
  data: string;
  ttl: number;
  /** Registered by the computer itself (dynamic) rather than created by an administrator. */
  dynamic: boolean;
  created: ISODate;
}

export interface DnsZone {
  name: string;
  adIntegrated: boolean;
  dynamicUpdate: "Secure" | "None";
}

/** A Windows event, stored as a template key plus parameters to keep the lab small. */
export interface WinEventRecord {
  seq: number;
  at: ISODate;
  computerId: string;
  key: string;
  params: string[];
}

/** A client device event, compactly: [seq, epoch seconds, template key, ...params]. */
export type DeviceEvent = [number, number, string, ...string[]];

export type AuditSource =
  | "Directory UI"
  | "PowerShell"
  | "Service Desk"
  | "Lab Control"
  | "Infrastructure"
  | "Entra admin center"
  | "Azure portal"
  | "Entra Connect"
  | "Intune admin center"
  | "Intune management extension"
  | "JML automation"
  | "JML assistant"
  | "Scheduled task"
  | "Python"
  | "Infrastructure as code"
  | "Baseline";

export type AuditOutcome = "Success" | "Denied" | "Failed";

export interface AttributeChange {
  attribute: string;
  before: string;
  after: string;
}

export interface AuditEntry {
  seq: number;
  at: ISODate;
  actor: string;
  persona?: string;
  source: AuditSource;
  operation: string;
  target: string;
  targetId?: string;
  outcome: AuditOutcome;
  message: string;
  changes?: AttributeChange[];
  data?: Record<string, string | number | boolean | null>;
}

// ------------------------------------------------------------------ learning
export interface LearningActive {
  exerciseId: string;
  mode: "guided" | "assessment";
  startedAt: ISODate;
  /** Audit sequence when the exercise started: later entries are the learner's actions. */
  startSeq: number;
  hintsUsed: number;
  /** Values the exercise setup recorded (accounts it locked, the device it broke). */
  context: Record<string, string>;
  /** C:\Lab file timestamps when the exercise started (lower-case name -> modified), to tell new work from old. */
  files?: Record<string, string>;
}

export interface LearningAttempt {
  id: string;
  exerciseId: string;
  mode: "guided" | "assessment";
  startedAt: ISODate;
  finishedAt: ISODate;
  outcome: "passed" | "failed" | "abandoned";
  score: number;
  hintsUsed: number;
  results: { id: string; label: string; optional: boolean; passed: boolean; evidence: string }[];
  actions: { at: ISODate; source: AuditSource; operation: string; target: string; outcome: AuditOutcome; message: string }[];
  /** What the setup chose (the analyst, the device), so the review can name them. */
  context?: Record<string, string>;
}

export interface LearningState {
  active: LearningActive | null;
  /** Newest first, capped. */
  attempts: LearningAttempt[];
}

export interface World {
  schema: number;
  seed: number;
  epoch: ISODate;
  domain: DomainInfo;
  policy: PasswordPolicy;
  containers: Record<string, Container>;
  users: Record<string, UserObject>;
  groups: Record<string, GroupObject>;
  computers: Record<string, ComputerObject>;
  shares: Record<string, FileShare>;
  tickets: Record<string, Ticket>;
  audit: AuditEntry[];
  auditSeq: number;
  auditTrimmed: number;
  nextRid: number;
  clockOffsetMs: number;
  // schema 2: infrastructure
  subnets: Subnet[];
  hosts: Record<string, HostState>;
  dnsZones: DnsZone[];
  dnsRecords: DnsRecord[];
  events: WinEventRecord[];
  eventSeq: number;
  // schema 3: hybrid identity and Azure
  entra: EntraTenant;
  azure: AzureState;
  // schema 4: endpoint management
  endpoints: EndpointState;
  // schema 5: automation
  automation: AutomationState;
  /** Learning and assessment (schema 6). */
  learning?: LearningState;
}

// ---------------------------------------------------------------- Entra ID
export type CloudSource = "synced" | "cloud";
export type AuthMethodType = "microsoftAuthenticator" | "phone" | "fido2";

export interface CloudUser {
  id: string;
  userPrincipalName: string;
  displayName: string;
  givenName?: string;
  surname?: string;
  mail?: string | null;
  department?: string;
  jobTitle?: string;
  officeLocation?: string;
  city?: string;
  companyName?: string;
  employeeId?: string;
  usageLocation?: string | null;
  accountEnabled: boolean;
  userType: "Member" | "Guest";
  source: CloudSource;
  /** objectGUID of the Active Directory account this user is synced from. */
  onPremisesObjectId?: string;
  onPremisesImmutableId?: string;
  onPremisesSamAccountName?: string;
  onPremisesDistinguishedName?: string;
  onPremisesUserPrincipalName?: string;
  onPremisesLastSyncDateTime?: ISODate;
  /** Direct licence assignments (SKU part numbers); group-based ones come from groups. */
  licences: string[];
  authMethods: AuthMethodType[];
  sessionsRevokedAt?: ISODate | null;
  passwordChangedAt?: ISODate | null;
  created: ISODate;
  deletedAt?: ISODate | null;
}

export interface CloudGroup {
  id: string;
  displayName: string;
  description?: string;
  mail?: string | null;
  securityEnabled: boolean;
  mailEnabled: boolean;
  source: CloudSource;
  onPremisesObjectId?: string;
  onPremisesSamAccountName?: string;
  onPremisesLastSyncDateTime?: ISODate;
  /** Cloud object ids of direct members (users or groups). */
  memberIds: string[];
  /** Group-based licensing: SKU part numbers assigned to the group's direct user members. */
  licences: string[];
  created: ISODate;
}

export interface DirectoryRoleAssignment {
  id: string;
  role: string;
  principalId: string;
  created: ISODate;
}

export interface LicenceSku {
  skuId: string;
  skuPartNumber: string;
  name: string;
  seats: number;
  servicePlans: string[];
}

export type CaState = "enabled" | "disabled" | "enabledForReportingButNotEnforced";
export type ClientAppType = "browser" | "modern" | "eas" | "legacy";

export interface CaPolicy {
  id: string;
  name: string;
  state: CaState;
  /** "all" users, or "admins": users holding any directory role. */
  includeUsers: "all" | "admins";
  /** When set, only members of these cloud groups are in scope. */
  includeGroupIds?: string[];
  excludeGroupIds: string[];
  /** "all" cloud apps or specific app keys. */
  includeApps: "all" | string[];
  clientApps: "any" | ClientAppType[];
  /** Named location ids; null = any location. */
  locations: { include: "any" | string[]; exclude: string[] } | null;
  /** device = compliant or hybrid joined; compliant = marked compliant by Intune. */
  grant: "block" | "mfa" | "device" | "compliant";
  modified: ISODate;
}

export interface NamedLocation {
  id: string;
  name: string;
  kind: "ip" | "country";
  ranges?: string[];
  countries?: string[];
  trusted: boolean;
}

export interface EnterpriseApp {
  id: string;
  key: string;
  appId: string;
  name: string;
  publisher: string;
  assignmentRequired: boolean;
  assignedPrincipalIds: string[];
  /** Service plan a user needs to use the service after signing in. */
  servicePlan?: string;
}

export interface AppRegistration {
  id: string;
  appId: string;
  name: string;
  created: ISODate;
  secrets: { id: string; displayName: string; expires: ISODate }[];
}

export interface CloudSignInEntry {
  seq: number;
  at: ISODate;
  userPrincipalName: string;
  userId?: string;
  app: string;
  ip: string;
  location: string;
  country: string;
  clientApp: ClientAppType;
  status: "Success" | "Failure" | "Interrupted";
  errorCode: number | null;
  failureReason: string;
  caStatus: "success" | "failure" | "notApplied";
  policies: { name: string; result: string }[];
}

export interface SyncError {
  adObjectId: string;
  cloudObjectId?: string;
  objectName: string;
  type: string;
  attribute: string;
  value: string;
  conflictingObjectId?: string;
  message: string;
  firstSeen: ISODate;
}

export interface SyncRun {
  id: number;
  kind: "Delta" | "Initial";
  trigger: "Scheduler" | "Manual" | "Baseline";
  start: ISODate;
  status: string;
  adds: number;
  updates: number;
  deletes: number;
  errors: number;
  message: string;
}

export interface SyncConfig {
  serverId: string;
  connectorSam: string;
  schedulerEnabled: boolean;
  intervalMinutes: number;
  nextRunAt: ISODate;
  lastRunAt: ISODate | null;
  lastSuccessAt: ISODate | null;
  /** OU filtering: containers included (with their sub-OUs) and sub-OUs excluded. */
  scope: { include: string[]; exclude: string[] };
  deletionThreshold: number;
  passwordHashSync: boolean;
  blockSoftMatch: boolean;
  runs: SyncRun[];
  errors: SyncError[];
  runSeq: number;
}

export interface EntraTenant {
  tenantId: string;
  name: string;
  initialDomain: string;
  verifiedDomains: string[];
  users: Record<string, CloudUser>;
  groups: Record<string, CloudGroup>;
  roleAssignments: DirectoryRoleAssignment[];
  skus: LicenceSku[];
  policies: CaPolicy[];
  namedLocations: NamedLocation[];
  apps: EnterpriseApp[];
  appRegistrations: AppRegistration[];
  signIns: CloudSignInEntry[];
  signInSeq: number;
  sync: SyncConfig;
}

// ------------------------------------------------------------------- Azure
interface AzBase {
  id: string;
  name: string;
  resourceGroup: string;
  location: string;
  tags: Record<string, string>;
  created: ISODate;
}

export interface AzVm extends AzBase {
  type: "Microsoft.Compute/virtualMachines";
  size: string;
  osType: "Windows" | "Linux";
  image: string;
  power: "running" | "stopped" | "deallocated";
  nicId: string;
  /** Ports the guest OS listens on. */
  ports: number[];
  adminUsername: string;
  /** The managed OS disk (VMs created in the lab; baseline VMs predate disk modelling). */
  osDiskId?: string;
}

export interface AzNic extends AzBase {
  type: "Microsoft.Network/networkInterfaces";
  vmId: string | null;
  subnetId: string;
  privateIp: string;
  publicIpId: string | null;
  nsgId: string | null;
}

export interface AzPublicIp extends AzBase {
  type: "Microsoft.Network/publicIPAddresses";
  ip: string;
  sku: "Standard" | "Basic";
  nicId: string | null;
}

export interface AzSubnet {
  name: string;
  prefix: string;
  nsgId: string | null;
}

export interface AzVnet extends AzBase {
  type: "Microsoft.Network/virtualNetworks";
  addressSpace: string[];
  subnets: AzSubnet[];
}

export interface NsgRule {
  name: string;
  priority: number;
  direction: "Inbound" | "Outbound";
  access: "Allow" | "Deny";
  protocol: "Tcp" | "Udp" | "Icmp" | "*";
  sourceAddressPrefix: string;
  sourcePortRange: string;
  destinationAddressPrefix: string;
  destinationPortRange: string;
  description?: string;
}

export interface AzNsg extends AzBase {
  type: "Microsoft.Network/networkSecurityGroups";
  rules: NsgRule[];
}

export interface AzStorage extends AzBase {
  type: "Microsoft.Storage/storageAccounts";
  sku: string;
  kind: string;
  allowBlobPublicAccess: boolean;
  defaultAction: "Allow" | "Deny";
  ipRules: string[];
  vnetSubnetIds: string[];
  minimumTlsVersion: string;
  containers: { name: string; publicAccess: "None" | "Blob" | "Container" }[];
}

export interface AzGeneric extends AzBase {
  type: "Microsoft.OperationalInsights/workspaces" | "Microsoft.Network/networkWatchers" | "Microsoft.Compute/disks";
  props: Record<string, string>;
}

export type AzResource = AzVm | AzNic | AzPublicIp | AzVnet | AzNsg | AzStorage | AzGeneric;

export interface AzResourceGroup {
  name: string;
  location: string;
  tags: Record<string, string>;
  created: ISODate;
}

export interface AzRoleAssignment {
  id: string;
  principalId: string;
  role: string;
  scope: string;
  created: ISODate;
}

export interface AzLock {
  id: string;
  name: string;
  level: "CanNotDelete" | "ReadOnly";
  scope: string;
  notes: string;
  created: ISODate;
}

export type AzPolicyDefinition = "allowedLocations" | "requireRgTag" | "storageNetworkRestriction" | "storagePublicAccess";

export interface AzPolicyAssignment {
  id: string;
  name: string;
  displayName: string;
  definition: AzPolicyDefinition;
  effect: "Deny" | "Audit";
  scope: string;
  params: Record<string, string | string[]>;
  enforcement: "Default" | "DoNotEnforce";
}

export interface AzActivity {
  seq: number;
  at: ISODate;
  caller: string;
  operation: string;
  status: "Succeeded" | "Failed";
  resourceId: string;
  resourceGroup: string;
  errorCode?: string;
}

/** An ARM deployment (Bicep or ARM template, or a Terraform apply) and what it did. */
export interface AzDeployment {
  id: string;
  name: string;
  resourceGroup: string;
  source: "Bicep" | "ARM template" | "Terraform";
  file: string;
  at: ISODate;
  by: string;
  state: "Succeeded" | "Failed";
  resources: { id: string; action: "Create" | "Modify" | "NoChange"; status: "Succeeded" | "Failed" | "Skipped"; message?: string }[];
  error?: string;
  outputs: Record<string, string>;
}

export interface AzureState {
  subscriptionId: string;
  subscriptionName: string;
  resourceGroups: AzResourceGroup[];
  /** Keyed by lower-case resource id. */
  resources: Record<string, AzResource>;
  roleAssignments: AzRoleAssignment[];
  locks: AzLock[];
  policies: AzPolicyAssignment[];
  activity: AzActivity[];
  activitySeq: number;
  /** Deployments (newest first, capped); absent in labs saved before Phase 6. */
  deployments?: AzDeployment[];
}

// ------------------------------------------------------- endpoint management
export type RegType = "String" | "DWord" | "ExpandString" | "MultiString" | "QWord" | "Binary";

export interface RegEntry {
  type: RegType;
  value: string | number;
  /** Deleted locally (Remove-ItemProperty); a profile writes its value back at the next check-in. */
  deleted?: boolean;
  /** When it was written locally (by a script or an admin), so a later check-in can re-apply profile values. */
  setAt: ISODate;
  by: string;
}

export interface StateChange<T> {
  value: T;
  at: ISODate;
  previous: T;
}

export interface AppInstallRecord {
  state: "Installed" | "Failed" | "Pending" | "Uninstalled";
  at: ISODate;
  error?: string;
  detail?: string;
  /** A failure that repeats at every check-in until an administrator retries the install. */
  sticky?: boolean;
}

export interface ScriptRunRecord {
  at: ISODate;
  version: number;
  /** Platform script: Success/Failed. Remediation: detection and remediation outcome. */
  status: "Success" | "Failed" | "WithoutIssues" | "IssueFixed" | "IssueRemains" | "RemediationFailed" | "Error";
  detectionOutput?: string;
  output: string;
  trigger: "Schedule" | "OnDemand";
}

/** A remote action Intune queues for an offline device; it runs at the device's next check-in. */
export interface PendingDeviceAction {
  action: "sync" | "restart" | "remediation" | "defenderScan" | "signatureUpdate";
  scriptId?: string;
  at: ISODate;
  by: string;
}

export interface DeviceRecord {
  /** Enrolment time (derived from the computer account when absent). */
  enrolledAt?: ISODate;
  lastCheckIn: ISODate;
  /** Primary user set at enrolment (overrides the AD computer's managedBy). */
  primaryUserId?: string;
  pending?: PendingDeviceAction[];
  /** Scheduled script runs kept compactly: script id -> [version, epoch minutes, status index?, detection output index?, output index?]. */
  ran?: Record<string, number[]>;
  /** Delivery Optimization cache on C: (GB); defaults by device. */
  doCacheGb?: number;
  /** A quality or feature update installed and waiting for a restart (the build it becomes). */
  stagedBuild?: string;
  lastScanAt?: ISODate;
  bitlocker?: StateChange<"On" | "Suspended" | "Off">;
  /** Reboots left before a suspended BitLocker resumes by itself (Suspend-BitLocker -RebootCount). */
  bitlockerRebootCount?: number;
  realtime?: StateChange<boolean>;
  signaturesAt?: ISODate;
  osBuild?: StateChange<string>;
  freeGb?: StateChange<number>;
  pendingRestart?: boolean;
  lastRestart?: ISODate;
  compliance?: { state: "NonCompliant" | "InGracePeriod"; at: ISODate; reasons: string[] };
  apps?: Record<string, AppInstallRecord>;
  registry?: Record<string, Record<string, RegEntry>>;
  printers?: { added: string[]; removed: string[] };
  scripts?: Record<string, ScriptRunRecord>;
}

export type ProfileSetting =
  | { kind: "registry"; id: string; label: string; key: string; name: string; type: RegType; value: string | number }
  | { kind: "service"; id: string; label: string; service: string; startType: StartType }
  | { kind: "printer"; id: string; label: string; printer: string };

export interface ProfileVersion {
  version: number;
  modified: ISODate;
  by: string;
  /** Change note (the reason given when the version was saved). */
  note?: string;
  settings: ProfileSetting[];
}

export interface Assignment {
  groupId: string;
  intent: "include" | "exclude" | "required" | "available";
  assignedAt: ISODate;
  /** Removed assignments are kept so devices that checked in before the removal behave as they did. */
  removedAt?: ISODate;
}

export interface ConfigProfile {
  id: string;
  name: string;
  description: string;
  type: "Settings catalog" | "Custom (OMA-URI)" | "Security baseline" | "Printer";
  created: ISODate;
  assignments: Assignment[];
  /** Newest first. A device applies the newest version modified before its last check-in. */
  history: ProfileVersion[];
}

export interface CompliancePolicy {
  id: string;
  name: string;
  modified: ISODate;
  requireBitLocker: boolean;
  requireRealtime: boolean;
  requireFirewall: boolean;
  maxSignatureAgeDays: number | null;
  minOsBuild: string | null;
  /** Days a failing device stays "in grace period" before it's marked not compliant. */
  graceDays: number;
  assignments: Assignment[];
}

export interface ManagedApp {
  id: string;
  name: string;
  publisher: string;
  version: string;
  type: "Win32" | "Microsoft 365 Apps" | "MSI" | "Microsoft Store";
  sizeGb: number;
  dependsOn?: string;
  /** Intune's "Automatically install" for the dependency: install it even when it isn't assigned. */
  autoInstallDependency?: boolean;
  /** Last change to the app or its assignments (a change makes devices re-evaluate failed installs). */
  modified: ISODate;
  /** Registry value written when installed (detection rule). */
  detectionKey: string;
  assignments: Assignment[];
}

export interface DeviceScript {
  id: string;
  name: string;
  description: string;
  kind: "platform" | "remediation";
  /** Platform script body, or the remediation's remediation script. */
  script: string;
  detection?: string;
  schedule: "once" | "daily" | "hourly";
  version: number;
  created: ISODate;
  modified: ISODate;
  author: string;
  assignments: Assignment[];
}

export interface IntuneRoleAssignment {
  id: string;
  role: string;
  principalId: string;
}

/** The latest cumulative update for a Windows release, as Windows Update offers it. */
export interface QualityUpdate {
  release: string;
  build: string;
  kb: string;
  releasedAt: ISODate;
}

export interface UpdateRing {
  name: string;
  /** Days a quality update is deferred after release before devices install it. */
  qualityDeferralDays: number;
  modified: ISODate;
  /** Devices restart by themselves this many days after an update is staged (deadline). */
  deadlineDays: number;
}

export interface EndpointState {
  devices: Record<string, DeviceRecord>;
  compliancePolicies: CompliancePolicy[];
  profiles: ConfigProfile[];
  apps: ManagedApp[];
  scripts: DeviceScript[];
  roleAssignments: IntuneRoleAssignment[];
  updates: QualityUpdate[];
  updateRing: UpdateRing;
  /** Windows events on client devices, per device (kept apart so device chatter can't push server events out). */
  events: Record<string, DeviceEvent[]>;
  /** Shared table of script output text ({device} stands for the computer name). */
  outputs: string[];
  /** Next scheduled check-in sweep (every device checks in every 8 hours). */
  nextSweepAt: ISODate;
}

// ---------------------------------------------------- schema 5: automation
export type JmlKind = "joiner" | "mover" | "leaver";

export interface HrJoiner {
  givenName: string;
  surname: string;
  department: string;
  title: string;
  office: string;
  managerId: string | null;
  workerType: "Permanent" | "Fixed-term contractor";
  employeeId: string;
}

export interface JmlStep {
  key: string;
  system: "Active Directory" | "Entra ID" | "Intune";
  action: string;
  detail: string;
  status: "Done" | "Failed" | "Skipped" | "Would run" | "Would fail";
  message?: string;
}

export interface JmlRun {
  at: ISODate;
  by: string;
  persona: string;
  whatIf: boolean;
  steps: JmlStep[];
  outcome: "Completed" | "Needs attention" | "Preview";
}

/** A joiner, mover or leaver event from the HR system, waiting for the JML assistant. */
export interface HrEvent {
  id: string;
  kind: JmlKind;
  received: ISODate;
  effective: ISODate;
  joiner?: HrJoiner;
  /** Mover or leaver: the account it's about. */
  userId?: string;
  /** Mover: the new role. */
  move?: { department: string; title: string; managerId: string | null };
  note?: string;
  status: "Pending" | "Completed" | "Needs attention";
  /** The account a joiner run created. */
  resultUserId?: string;
  runs: JmlRun[];
}

export interface TaskTrigger {
  kind: "daily" | "hourly" | "once";
  /** HH:mm, lab time (minutes past the hour for hourly). */
  at: string;
  /** For "once": the day it runs. */
  date?: ISODate;
}

export interface TaskRun {
  at: ISODate;
  trigger: "Schedule" | "Manual";
  exitCode: number;
  durationMs: number;
  output: string;
  errors: string[];
}

/** A Task Scheduler task that runs a C:\Lab script as a persona on lab time. */
export interface ScheduledTask {
  id: string;
  name: string;
  description: string;
  /** Script file in C:\Lab. */
  script: string;
  arguments?: string;
  trigger: TaskTrigger;
  /** Persona id whose account the task runs as. */
  runAs: string;
  enabled: boolean;
  created: ISODate;
  author: string;
  nextRunAt: ISODate | null;
  history: TaskRun[];
}

export interface AutomationState {
  hrEvents: HrEvent[];
  tasks: ScheduledTask[];
  nextHrSeq: number;
}

export const WORLD_SCHEMA = 6;
export const EVENT_CAP = 400;
export const TASK_HISTORY_CAP = 10;
/** Events kept per client device. */
export const DEVICE_EVENT_CAP = 14;
export const SIGNIN_CAP = 300;
export const ACTIVITY_CAP = 300;
export const AUDIT_CAP = 1500;
