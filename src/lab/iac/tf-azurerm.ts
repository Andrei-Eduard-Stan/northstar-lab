// The lab's Terraform providers: hashicorp/azurerm (the resource types the
// simulated subscription models) and hashicorp/random. Each type declares its
// schema (arguments, nested blocks, computed attributes), the checks the real
// provider makes at plan time, how a configuration maps onto the shared IaC
// model, and how state attributes are read back from the subscription.

import { findResourceGroup, getResource, nextPublicIp, rgScope, vmImage } from "../azure";
import type { AzNic, AzNsg, AzPublicIp, AzStorage, AzVm, AzVnet, AzureState, NsgRule } from "../types";
import { generateTemporaryPassword } from "../entra-ops";
import { armId, ASSOC_NIC_NSG, ASSOC_SUBNET_NSG, NSG_RULE_TYPE, subnetOf, type IacSpec } from "./model";

export type Attrs = Record<string, unknown>;
export type ArgType = "string" | "number" | "bool" | "list" | "set" | "map";

export interface ArgDef {
  type: ArgType;
  required?: boolean;
  default?: unknown;
  sensitive?: boolean;
  forceNew?: boolean;
  oneOf?: string[];
}

export interface BlockDef {
  min?: number;
  max?: number;
  args: Record<string, ArgDef>;
  blocks?: Record<string, BlockDef>;
}

export interface TfCtx {
  readonly az: AzureState;
  readonly tenantId: string;
  readonly subscriptionId: string;
  readonly actor: { id: string; upn: string } | null;
}

export interface ResourceType {
  provider: "azurerm" | "random";
  /** The name azurerm uses in its error messages ("Network Interface"). */
  label: string;
  /** The lab object type, used when Terraform destroys the object. */
  armType: string;
  args: Record<string, ArgDef>;
  blocks?: Record<string, BlockDef>;
  /** Attributes only the provider sets (unknown until apply for a new object). */
  computed: string[];
  /** Optional arguments the provider fills in when they aren't configured. */
  optionalComputed?: string[];
  sensitiveAttrs?: string[];
  /** Plan-time provider validation: the error message, or null. */
  check?(cfg: Attrs): string | null;
  /** The id of the object this configuration manages. */
  id(cfg: Attrs, ctx: TfCtx): string;
  spec?(cfg: Attrs, ctx: TfCtx, address: string, deps: string[]): IacSpec;
  /** Azure-side validation that will make the apply fail (shown only when applying). */
  applyProblem?(cfg: Attrs): string | null;
  /** State attributes read from the subscription; null when the object no longer exists. */
  read?(ctx: TfCtx, id: string, cfg: Attrs | null, prior: Attrs | null): Attrs | null;
  /** Values for computed attributes of a new object (ids, random results). */
  predict(cfg: Attrs, ctx: TfCtx, id: string, rnd: () => number): Attrs;
  /** An example import id, shown when terraform import gets the wrong shape. */
  importExample?: string;
  importPattern?: RegExp;
}

export interface DataType {
  args: Record<string, ArgDef>;
  computed: string[];
  sensitiveAttrs?: string[];
  read(cfg: Attrs, ctx: TfCtx): Attrs;
}

// ------------------------------------------------------------------- helpers
const S = (o: Partial<ArgDef> = {}): ArgDef => ({ type: "string", ...o });
const req = (o: Partial<ArgDef> = {}): ArgDef => ({ type: "string", required: true, ...o });
const B = (def: boolean, o: Partial<ArgDef> = {}): ArgDef => ({ type: "bool", default: def, ...o });
const N = (o: Partial<ArgDef> = {}): ArgDef => ({ type: "number", ...o });
const L = (o: Partial<ArgDef> = {}): ArgDef => ({ type: "list", ...o });
const SET = (o: Partial<ArgDef> = {}): ArgDef => ({ type: "set", ...o });
const NAME = req({ forceNew: true });
const RG = req({ forceNew: true });
const LOC = req({ forceNew: true });
const TAGS: ArgDef = { type: "map" };

const s = (v: unknown, d = ""): string => (v === null || v === undefined ? d : String(v));
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Attrs => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Attrs) : {});
const first = (v: unknown): Attrs | null => (arr(v).length ? obj(arr(v)[0]) : null);
const norm = (v: unknown) => s(v).toLowerCase().replace(/\s+/g, "");
const tagsOf = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(obj(v)).map(([k, x]) => [k, s(x)]));
const eqi = (a: unknown, b: unknown) => s(a).toLowerCase() === s(b).toLowerCase();

/** A stable GUID-shaped value derived from a string (vnet guid, VM id). */
export function guidFrom(seed: string): string {
  let hex = "";
  let h = 0x811c9dc5;
  for (let round = 0; hex.length < 32; round++) {
    for (const ch of `${round}:${seed}`) {
      h ^= ch.charCodeAt(0);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    hex += h.toString(16).padStart(8, "0");
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function fakeKey(seed: string): string {
  const g = guidFrom(`key:${seed}`).replace(/-/g, "") + guidFrom(`key2:${seed}`).replace(/-/g, "");
  return btoa(g.slice(0, 48)).slice(0, 86) + "==";
}

// --------------------------------------------------------------- NSG rules
const RULE_ARGS: Record<string, ArgDef> = {
  priority: N({ required: true }),
  direction: req({ oneOf: ["Inbound", "Outbound"] }),
  access: req({ oneOf: ["Allow", "Deny"] }),
  protocol: req({ oneOf: ["Tcp", "Udp", "Icmp", "Esp", "Ah", "*"] }),
  source_port_range: S(),
  source_port_ranges: SET(),
  destination_port_range: S(),
  destination_port_ranges: SET(),
  source_address_prefix: S(),
  source_address_prefixes: SET(),
  destination_address_prefix: S(),
  destination_address_prefixes: SET(),
  source_application_security_group_ids: SET(),
  destination_application_security_group_ids: SET(),
  description: S(),
};

function ruleFrom(r: Attrs): NsgRule {
  const joined = (single: unknown, plural: unknown) => (s(single) !== "" ? s(single) : arr(plural).map((x) => s(x)).join(",") || "*");
  return {
    name: s(r.name),
    priority: Number(r.priority),
    direction: s(r.direction) as NsgRule["direction"],
    access: s(r.access) as NsgRule["access"],
    protocol: s(r.protocol) as NsgRule["protocol"],
    sourceAddressPrefix: joined(r.source_address_prefix, r.source_address_prefixes),
    sourcePortRange: joined(r.source_port_range, r.source_port_ranges),
    destinationAddressPrefix: joined(r.destination_address_prefix, r.destination_address_prefixes),
    destinationPortRange: joined(r.destination_port_range, r.destination_port_ranges),
    description: s(r.description) || undefined,
  };
}

function ruleAttrs(r: NsgRule): Attrs {
  const split = (v: string) => (v.includes(",") ? { one: "", many: v.split(",") } : { one: v, many: [] as string[] });
  const sp = split(r.sourcePortRange);
  const dp = split(r.destinationPortRange);
  const sa = split(r.sourceAddressPrefix);
  const da = split(r.destinationAddressPrefix);
  return {
    name: r.name,
    priority: r.priority,
    direction: r.direction,
    access: r.access,
    protocol: r.protocol,
    source_port_range: sp.one,
    source_port_ranges: sp.many,
    destination_port_range: dp.one,
    destination_port_ranges: dp.many,
    source_address_prefix: sa.one,
    source_address_prefixes: sa.many,
    destination_address_prefix: da.one,
    destination_address_prefixes: da.many,
    source_application_security_group_ids: [],
    destination_application_security_group_ids: [],
    description: r.description ?? "",
  };
}

function ruleProblem(r: Attrs, path: string): string | null {
  const pr = Number(r.priority);
  if (!Number.isInteger(pr) || pr < 100 || pr > 4096) return `expected ${path}priority to be in the range (100 - 4096), got ${s(r.priority)}`;
  if (s(r.protocol) === "Esp" || s(r.protocol) === "Ah") return `${path}protocol: the lab models Tcp, Udp, Icmp and * rules only`;
  for (const [one, many] of [
    ["source_port_range", "source_port_ranges"],
    ["destination_port_range", "destination_port_ranges"],
    ["source_address_prefix", "source_address_prefixes"],
    ["destination_address_prefix", "destination_address_prefixes"],
  ]) {
    if (s(r[one]) !== "" && arr(r[many]).length) return `"${path}${one}": conflicts with ${path}${many}`;
    if (s(r[one]) === "" && !arr(r[many]).length) return `one of \`${path}${one},${path}${many}\` must be specified`;
  }
  return null;
}

// ------------------------------------------------------------------- types
const vnetType = "Microsoft.Network/virtualNetworks";
const subnetType = "Microsoft.Network/virtualNetworks/subnets";
const nsgType = "Microsoft.Network/networkSecurityGroups";
const pipType = "Microsoft.Network/publicIPAddresses";
const nicType = "Microsoft.Network/networkInterfaces";
const vmTypeName = "Microsoft.Compute/virtualMachines";
const stType = "Microsoft.Storage/storageAccounts";
const idOf = (ctx: TfCtx, c: Attrs, type: string) => armId(ctx.az, s(c.resource_group_name), type, s(c.name));
const rgOf = (ctx: TfCtx, c: Attrs) => findResourceGroup(ctx.az, s(c.resource_group_name))?.name ?? s(c.resource_group_name);
// The storage model has no data plane, so connection strings carry this note instead of a key.
const NO_CONNECTION_STRING = "(Northstar Labs doesn't produce storage connection strings: there's no data plane to connect to.)";

function vmResource(os: "Linux" | "Windows"): ResourceType {
  const linux = os === "Linux";
  return {
    provider: "azurerm",
    label: `${os} Virtual Machine`,
    armType: vmTypeName,
    args: {
      name: NAME,
      resource_group_name: RG,
      location: LOC,
      size: req(),
      admin_username: req({ forceNew: true }),
      admin_password: linux ? S({ sensitive: true, forceNew: true }) : req({ sensitive: true, forceNew: true }),
      network_interface_ids: L({ required: true }),
      computer_name: S({ forceNew: true }),
      custom_data: S({ sensitive: true, forceNew: true }),
      user_data: S(),
      ...(linux ? { disable_password_authentication: B(true, { forceNew: true }) } : { timezone: S({ forceNew: true }), automatic_updates_enabled: B(true), hotpatching_enabled: B(false), license_type: S() }),
      zone: S({ forceNew: true }),
      priority: S({ default: "Regular", oneOf: ["Regular", "Spot"], forceNew: true }),
      eviction_policy: S({ forceNew: true }),
      max_bid_price: N({ default: -1 }),
      provision_vm_agent: B(true, { forceNew: true }),
      allow_extension_operations: B(true),
      patch_mode: S(),
      patch_assessment_mode: S({ default: "ImageDefault" }),
      secure_boot_enabled: { type: "bool", forceNew: true },
      vtpm_enabled: { type: "bool", forceNew: true },
      encryption_at_host_enabled: { type: "bool" },
      availability_set_id: S({ forceNew: true }),
      source_image_id: S({ forceNew: true }),
      tags: TAGS,
    },
    blocks: {
      os_disk: {
        min: 1,
        max: 1,
        args: {
          caching: req({ oneOf: ["None", "ReadOnly", "ReadWrite"] }),
          storage_account_type: req({ oneOf: ["Standard_LRS", "StandardSSD_LRS", "Premium_LRS", "StandardSSD_ZRS", "Premium_ZRS"], forceNew: true }),
          name: S({ forceNew: true }),
          disk_size_gb: N(),
          write_accelerator_enabled: B(false),
          disk_encryption_set_id: S(),
        },
      },
      source_image_reference: { max: 1, args: { publisher: req({ forceNew: true }), offer: req({ forceNew: true }), sku: req({ forceNew: true }), version: req({ forceNew: true }) } },
      ...(linux ? { admin_ssh_key: { args: { username: req(), public_key: req() } } } : {}),
      boot_diagnostics: { max: 1, args: { storage_account_uri: S() } },
      identity: { max: 1, args: { type: req({ oneOf: ["SystemAssigned", "UserAssigned", "SystemAssigned, UserAssigned"] }), identity_ids: SET() } },
      additional_capabilities: { max: 1, args: { ultra_ssd_enabled: B(false), hibernation_enabled: B(false) } },
    },
    computed: ["id", "private_ip_address", "private_ip_addresses", "public_ip_address", "public_ip_addresses", "virtual_machine_id"],
    sensitiveAttrs: ["admin_password", "custom_data"],
    check(c) {
      if (!first(c.source_image_reference) && !s(c.source_image_id)) return 'one of either "source_image_id" or "source_image_reference" must be specified';
      if (s(c.source_image_id)) return "custom images (source_image_id) aren't simulated in the lab: use a source_image_reference block";
      if (linux) {
        const noPasswords = c.disable_password_authentication !== false;
        if (noPasswords && !arr(c.admin_ssh_key).length) return 'at least one "admin_ssh_key" must be specified when "disable_password_authentication" is set to "true"';
        if (!noPasswords && !s(c.admin_password)) return 'an "admin_password" must be specified if "disable_password_authentication" is set to "false"';
      } else {
        if (!s(c.computer_name) && s(c.name).length > 15) return `unable to assume default computer name "computer_name" can be at most 15 characters, got ${s(c.name).length}. Please adjust the "name", or specify an explicit "computer_name"`;
        if (s(c.computer_name).length > 15) return `"computer_name" can be at most 15 characters, got ${s(c.computer_name).length}`;
      }
      if (arr(c.network_interface_ids).length > 1) return "the lab models one network interface per virtual machine: set network_interface_ids to a single id";
      return null;
    },
    applyProblem(c) {
      const img = first(c.source_image_reference) ?? {};
      const urn = [s(img.publisher), s(img.offer), s(img.sku), s(img.version)].join(":");
      const image = vmImage(urn);
      if (!image) return `performing CreateOrUpdate: unexpected status 404 (404 Not Found) with error: PlatformImageNotFound: The platform image '${urn}' is not available in the lab. Use one of: ${["Canonical/0001-com-ubuntu-server-jammy/22_04-lts-gen2/latest", "Debian/debian-12/12-gen2/latest", "MicrosoftWindowsServer/WindowsServer/2022-datacenter-azure-edition/latest", "MicrosoftWindowsServer/WindowsServer/2019-Datacenter/latest"].join(", ")}.`;
      if (image.osType !== os) return `performing CreateOrUpdate: unexpected status 400 (400 Bad Request) with error: InvalidParameter: The image ${urn} is a ${image.osType} image; use azurerm_${image.osType.toLowerCase()}_virtual_machine for it.`;
      return null;
    },
    id: (c, ctx) => idOf(ctx, c, vmTypeName),
    spec(c, ctx, address, deps) {
      const img = first(c.source_image_reference) ?? {};
      const urn = [s(img.publisher), s(img.offer), s(img.sku), s(img.version)].join(":");
      // An SSH-key-only Linux VM still needs a value for the model's create call: a throwaway that's never shown.
      const password = s(c.admin_password) || (linux && arr(c.admin_ssh_key).length ? generateTemporaryPassword() : "");
      return { kind: "vm", address, dependsOn: deps, name: s(c.name), rg: rgOf(ctx, c), location: norm(c.location), size: s(c.size), image: vmImage(urn)?.urn ?? urn, adminUsername: s(c.admin_username), adminPassword: password || null, nicId: s(arr(c.network_interface_ids)[0]), tags: tagsOf(c.tags) };
    },
    read(ctx, id, cfg, prior) {
      const vm = getResource(ctx.az, id) as AzVm | undefined;
      if (!vm || vm.type !== vmTypeName) return null;
      const nic = getResource(ctx.az, vm.nicId) as AzNic | undefined;
      const pip = nic?.publicIpId ? (getResource(ctx.az, nic.publicIpId) as AzPublicIp | undefined) : undefined;
      const [publisher, offer, sku, version] = vm.image.split(":");
      const disk = first(cfg?.os_disk) ?? first(prior?.os_disk) ?? {};
      return {
        id: vm.id,
        name: vm.name,
        resource_group_name: vm.resourceGroup,
        location: vm.location,
        size: vm.size,
        admin_username: vm.adminUsername,
        admin_password: cfg?.admin_password ?? prior?.admin_password ?? null,
        computer_name: s(cfg?.computer_name) || s(prior?.computer_name) || vm.name,
        ...(linux ? { disable_password_authentication: cfg?.disable_password_authentication ?? prior?.disable_password_authentication ?? true } : {}),
        network_interface_ids: [vm.nicId],
        os_disk: [{ name: vm.osDiskId ? (vm.osDiskId.split("/").pop() ?? "") : `${vm.name}_OsDisk_1`, caching: s(disk.caching, "ReadWrite"), storage_account_type: s(disk.storage_account_type, "Standard_LRS"), disk_size_gb: vmImage(vm.image)?.diskGb ?? 30, write_accelerator_enabled: false }],
        source_image_reference: [{ publisher, offer, sku, version }],
        private_ip_address: nic?.privateIp ?? "",
        private_ip_addresses: nic ? [nic.privateIp] : [],
        public_ip_address: pip?.ip ?? "",
        public_ip_addresses: pip ? [pip.ip] : [],
        virtual_machine_id: guidFrom(vm.id.toLowerCase()),
        priority: "Regular",
        provision_vm_agent: true,
        allow_extension_operations: true,
        tags: { ...vm.tags },
      };
    },
    predict: (_c, _ctx, id) => ({ id, private_ip_address: null, private_ip_addresses: [], public_ip_address: null, public_ip_addresses: [], virtual_machine_id: guidFrom(id.toLowerCase()) }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Compute/virtualMachines/<name>",
    importPattern: /\/providers\/Microsoft\.Compute\/virtualMachines\/[^/]+$/i,
  };
}

// ------------------------------------------------------------- random words
const PETS = ["badger", "beagle", "bison", "condor", "dolphin", "falcon", "ferret", "gecko", "heron", "ibex", "jackal", "koala", "lemur", "lynx", "marten", "narwhal", "ocelot", "osprey", "otter", "panda", "puffin", "quail", "raven", "salmon", "stoat", "tapir", "toucan", "walrus", "wombat", "yak"];
const ADJECTIVES = ["able", "brave", "calm", "clever", "eager", "fair", "fine", "gentle", "happy", "keen", "kind", "lively", "lucky", "merry", "noble", "proud", "quick", "quiet", "rapid", "sharp", "smart", "steady", "swift", "tidy", "vivid", "warm", "wise", "witty"];
const ADVERBS = ["boldly", "briefly", "calmly", "deeply", "gladly", "hugely", "neatly", "openly", "quickly", "rarely", "simply", "slowly", "truly", "wildly"];

function randomString(c: Attrs, rnd: () => number): string {
  const length = Number(c.length);
  const sets: { on: boolean; chars: string; min: number }[] = [
    { on: c.lower !== false, chars: "abcdefghijklmnopqrstuvwxyz", min: Number(c.min_lower ?? 0) },
    { on: c.upper !== false, chars: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", min: Number(c.min_upper ?? 0) },
    { on: c.numeric !== false && c.number !== false, chars: "0123456789", min: Number(c.min_numeric ?? 0) },
    { on: c.special !== false, chars: s(c.override_special) || "!@#$%&*()-_=+[]{}<>:?", min: Number(c.min_special ?? 0) },
  ];
  const pick = (chars: string) => chars[Math.floor(rnd() * chars.length)];
  const out: string[] = [];
  for (const set of sets) if (set.on) for (let i = 0; i < set.min; i++) out.push(pick(set.chars));
  const pool = sets.filter((x) => x.on).map((x) => x.chars).join("");
  while (out.length < length) out.push(pick(pool || "abcdefghijklmnopqrstuvwxyz"));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.slice(0, Math.max(length, out.length)).join("");
}

const RANDOM_STRING_ARGS: Record<string, ArgDef> = {
  length: N({ required: true, forceNew: true }),
  special: B(true, { forceNew: true }),
  upper: B(true, { forceNew: true }),
  lower: B(true, { forceNew: true }),
  numeric: B(true, { forceNew: true }),
  min_lower: N({ default: 0, forceNew: true }),
  min_upper: N({ default: 0, forceNew: true }),
  min_numeric: N({ default: 0, forceNew: true }),
  min_special: N({ default: 0, forceNew: true }),
  override_special: S({ forceNew: true }),
  keepers: { type: "map", forceNew: true },
};

const lengthCheck = (c: Attrs) => {
  const n = Number(c.length);
  if (!Number.isInteger(n) || n < 1) return `expected length to be at least (1), got ${s(c.length)}`;
  const mins = ["min_lower", "min_upper", "min_numeric", "min_special"].reduce((a, k) => a + Number(c[k] ?? 0), 0);
  if (mins > n) return `the minimum number of characters (${mins}) is greater than the length (${n})`;
  return null;
};

// ---------------------------------------------------------- resource types
export const RESOURCE_TYPES: Record<string, ResourceType> = {
  azurerm_resource_group: {
    provider: "azurerm",
    label: "Resource Group",
    armType: "Microsoft.Resources/resourceGroups",
    args: { name: NAME, location: LOC, managed_by: S(), tags: TAGS },
    computed: ["id"],
    id: (c, ctx) => `/subscriptions/${ctx.subscriptionId}/resourceGroups/${findResourceGroup(ctx.az, s(c.name))?.name ?? s(c.name)}`,
    spec: (c, _ctx, address, deps) => ({ kind: "rg", address, dependsOn: deps, name: s(c.name), location: norm(c.location), tags: tagsOf(c.tags) }),
    read(ctx, id) {
      const rg = findResourceGroup(ctx.az, id.split("/").pop() ?? "");
      return rg ? { id: rgScope(ctx.az, rg.name), name: rg.name, location: rg.location, managed_by: "", tags: { ...rg.tags } } : null;
    },
    predict: (_c, _ctx, id) => ({ id }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<name>",
    importPattern: /^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+$/i,
  },
  azurerm_virtual_network: {
    provider: "azurerm",
    label: "Virtual Network",
    armType: vnetType,
    args: {
      name: NAME,
      resource_group_name: RG,
      location: LOC,
      address_space: L({ required: true }),
      dns_servers: L(),
      bgp_community: S(),
      edge_zone: S({ forceNew: true }),
      flow_timeout_in_minutes: N(),
      private_endpoint_vnet_policies: S({ default: "Disabled" }),
      tags: TAGS,
    },
    blocks: {
      subnet: {
        args: {
          name: req(),
          address_prefixes: L({ required: true }),
          security_group: S(),
          default_outbound_access_enabled: B(true),
          private_endpoint_network_policies: S({ default: "Disabled" }),
          private_link_service_network_policies_enabled: B(true),
          service_endpoints: SET(),
          service_endpoint_policy_ids: SET(),
        },
      },
      ddos_protection_plan: { max: 1, args: { id: req(), enable: { type: "bool", required: true } } },
      encryption: { max: 1, args: { enforcement: req({ oneOf: ["DropUnencrypted", "AllowUnencrypted"] }) } },
    },
    computed: ["id", "guid"],
    optionalComputed: ["subnet"],
    check(c) {
      const names = new Set<string>();
      for (const [i, sn] of arr(c.subnet).entries()) {
        const o = obj(sn);
        if (arr(o.address_prefixes).length !== 1) return `subnet.${i}.address_prefixes: the lab models one address prefix per subnet`;
        if (names.has(s(o.name).toLowerCase())) return `subnet "${s(o.name)}" is defined more than once`;
        names.add(s(o.name).toLowerCase());
      }
      if (!arr(c.address_space).length) return "address_space must contain at least one address range";
      return null;
    },
    id: (c, ctx) => idOf(ctx, c, vnetType),
    spec(c, ctx, address, deps) {
      const subnets = arr(c.subnet).length ? arr(c.subnet).map((x) => ({ name: s(obj(x).name), prefix: s(arr(obj(x).address_prefixes)[0]), nsgId: s(obj(x).security_group) || null })) : null;
      return { kind: "vnet", address, dependsOn: deps, name: s(c.name), rg: rgOf(ctx, c), location: norm(c.location), addressSpace: arr(c.address_space).map((x) => s(x)), subnets, tags: tagsOf(c.tags) };
    },
    read(ctx, id) {
      const v = getResource(ctx.az, id) as AzVnet | undefined;
      if (!v || v.type !== vnetType) return null;
      return {
        id: v.id,
        name: v.name,
        resource_group_name: v.resourceGroup,
        location: v.location,
        address_space: [...v.addressSpace],
        dns_servers: [],
        guid: guidFrom(v.id.toLowerCase()),
        subnet: v.subnets.map((sn) => ({ id: `${v.id}/subnets/${sn.name}`, name: sn.name, address_prefixes: [sn.prefix], security_group: sn.nsgId ?? "", default_outbound_access_enabled: true, private_endpoint_network_policies: "Disabled", private_link_service_network_policies_enabled: true, service_endpoints: [], service_endpoint_policy_ids: [] })),
        private_endpoint_vnet_policies: "Disabled",
        tags: { ...v.tags },
      };
    },
    predict: (_c, _ctx, id) => ({ id, guid: guidFrom(id.toLowerCase()), subnet: [] }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Network/virtualNetworks/<name>",
    importPattern: /\/providers\/Microsoft\.Network\/virtualNetworks\/[^/]+$/i,
  },
  azurerm_subnet: {
    provider: "azurerm",
    label: "Subnet",
    armType: subnetType,
    args: {
      name: NAME,
      resource_group_name: RG,
      virtual_network_name: req({ forceNew: true }),
      address_prefixes: L({ required: true }),
      service_endpoints: SET(),
      service_endpoint_policy_ids: SET(),
      private_endpoint_network_policies: S({ default: "Disabled" }),
      private_link_service_network_policies_enabled: B(true),
      default_outbound_access_enabled: B(true),
    },
    blocks: { delegation: { args: { name: req() }, blocks: { service_delegation: { min: 1, max: 1, args: { name: req(), actions: SET() } } } } },
    computed: ["id"],
    check: (c) => (arr(c.address_prefixes).length !== 1 ? "address_prefixes: the lab models one address prefix per subnet; set a single CIDR range" : null),
    id: (c, ctx) => armId(ctx.az, s(c.resource_group_name), subnetType, s(c.virtual_network_name), s(c.name)),
    spec: (c, ctx, address, deps) => ({ kind: "subnet", address, dependsOn: deps, name: s(c.name), rg: rgOf(ctx, c), vnet: s(c.virtual_network_name), prefix: s(arr(c.address_prefixes)[0]) }),
    read(ctx, id) {
      const f = subnetOf(ctx.az, id);
      if (!f) return null;
      return {
        id: `${f.vnet.id}/subnets/${f.subnet.name}`,
        name: f.subnet.name,
        resource_group_name: f.vnet.resourceGroup,
        virtual_network_name: f.vnet.name,
        address_prefixes: [f.subnet.prefix],
        service_endpoints: [],
        service_endpoint_policy_ids: [],
        private_endpoint_network_policies: "Disabled",
        private_link_service_network_policies_enabled: true,
        default_outbound_access_enabled: true,
        delegation: [],
      };
    },
    predict: (_c, _ctx, id) => ({ id }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Network/virtualNetworks/<vnet>/subnets/<name>",
    importPattern: /\/virtualNetworks\/[^/]+\/subnets\/[^/]+$/i,
  },
  azurerm_network_security_group: {
    provider: "azurerm",
    label: "Network Security Group",
    armType: nsgType,
    args: { name: NAME, resource_group_name: RG, location: LOC, tags: TAGS },
    blocks: { security_rule: { args: { name: req(), ...RULE_ARGS } } },
    computed: ["id"],
    optionalComputed: ["security_rule"],
    check(c) {
      for (const [i, r] of arr(c.security_rule).entries()) {
        const p = ruleProblem(obj(r), `security_rule.${i}.`);
        if (p) return p;
      }
      return null;
    },
    id: (c, ctx) => idOf(ctx, c, nsgType),
    spec(c, ctx, address, deps) {
      const existing = getResource(ctx.az, idOf(ctx, c, nsgType)) as AzNsg | undefined;
      const rules = arr(c.security_rule).length ? arr(c.security_rule).map((r) => ruleFrom(obj(r))) : (existing?.rules ?? []);
      return { kind: "nsg", address, dependsOn: deps, name: s(c.name), rg: rgOf(ctx, c), location: norm(c.location), rules, tags: tagsOf(c.tags) };
    },
    read(ctx, id) {
      const n = getResource(ctx.az, id) as AzNsg | undefined;
      if (!n || n.type !== nsgType) return null;
      return { id: n.id, name: n.name, resource_group_name: n.resourceGroup, location: n.location, security_rule: n.rules.map(ruleAttrs), tags: { ...n.tags } };
    },
    predict: (_c, _ctx, id) => ({ id, security_rule: [] }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Network/networkSecurityGroups/<name>",
    importPattern: /\/providers\/Microsoft\.Network\/networkSecurityGroups\/[^/]+$/i,
  },
  azurerm_network_security_rule: {
    provider: "azurerm",
    label: "Security Rule",
    armType: NSG_RULE_TYPE,
    args: { name: NAME, resource_group_name: RG, network_security_group_name: req({ forceNew: true }), ...RULE_ARGS },
    computed: ["id"],
    check: (c) => ruleProblem(c, ""),
    id: (c, ctx) => armId(ctx.az, s(c.resource_group_name), NSG_RULE_TYPE, s(c.network_security_group_name), s(c.name)),
    spec: (c, ctx, address, deps) => ({ kind: "nsgRule", address, dependsOn: deps, rg: rgOf(ctx, c), nsg: s(c.network_security_group_name), rule: ruleFrom(c) }),
    read(ctx, id) {
      const nsgId = id.replace(/\/securityRules\/[^/]+$/i, "");
      const n = getResource(ctx.az, nsgId) as AzNsg | undefined;
      const rule = n?.rules.find((r) => eqi(r.name, id.split("/").pop()));
      if (!n || !rule) return null;
      return { id: `${n.id}/securityRules/${rule.name}`, resource_group_name: n.resourceGroup, network_security_group_name: n.name, ...ruleAttrs(rule) };
    },
    predict: (_c, _ctx, id) => ({ id }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Network/networkSecurityGroups/<nsg>/securityRules/<name>",
    importPattern: /\/networkSecurityGroups\/[^/]+\/securityRules\/[^/]+$/i,
  },
  azurerm_subnet_network_security_group_association: {
    provider: "azurerm",
    label: "Subnet Network Security Group Association",
    armType: ASSOC_SUBNET_NSG,
    args: { subnet_id: req({ forceNew: true }), network_security_group_id: req({ forceNew: true }) },
    computed: ["id"],
    id: (c) => s(c.subnet_id),
    spec: (c, _ctx, address, deps) => ({ kind: "subnetNsg", address, dependsOn: deps, subnetId: s(c.subnet_id), nsgId: s(c.network_security_group_id) }),
    read(ctx, id) {
      const f = subnetOf(ctx.az, id);
      if (!f?.subnet.nsgId) return null;
      const subnetId = `${f.vnet.id}/subnets/${f.subnet.name}`;
      return { id: subnetId, subnet_id: subnetId, network_security_group_id: f.subnet.nsgId };
    },
    predict: (_c, _ctx, id) => ({ id }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Network/virtualNetworks/<vnet>/subnets/<subnet>",
    importPattern: /\/virtualNetworks\/[^/]+\/subnets\/[^/]+$/i,
  },
  azurerm_network_interface_security_group_association: {
    provider: "azurerm",
    label: "Network Interface Security Group Association",
    armType: ASSOC_NIC_NSG,
    args: { network_interface_id: req({ forceNew: true }), network_security_group_id: req({ forceNew: true }) },
    computed: ["id"],
    id: (c) => `${s(c.network_interface_id)}|${s(c.network_security_group_id)}`,
    spec: (c, _ctx, address, deps) => ({ kind: "nicNsg", address, dependsOn: deps, nicId: s(c.network_interface_id), nsgId: s(c.network_security_group_id) }),
    read(ctx, id) {
      const [nicId, nsgId] = id.split("|");
      const nic = getResource(ctx.az, nicId) as AzNic | undefined;
      if (!nic?.nsgId || (nsgId && !eqi(nic.nsgId, nsgId))) return null;
      return { id: `${nic.id}|${nic.nsgId}`, network_interface_id: nic.id, network_security_group_id: nic.nsgId };
    },
    predict: (_c, _ctx, id) => ({ id }),
    importExample: "<network interface id>|<network security group id>",
    importPattern: /\/networkInterfaces\/[^/|]+\|\/subscriptions\/.+\/networkSecurityGroups\/[^/]+$/i,
  },
  azurerm_public_ip: {
    provider: "azurerm",
    label: "Public I P Address",
    armType: pipType,
    args: {
      name: NAME,
      resource_group_name: RG,
      location: LOC,
      allocation_method: req({ oneOf: ["Static", "Dynamic"] }),
      sku: S({ default: "Standard", oneOf: ["Basic", "Standard"], forceNew: true }),
      sku_tier: S({ default: "Regional", oneOf: ["Global", "Regional"], forceNew: true }),
      zones: SET({ forceNew: true }),
      domain_name_label: S(),
      idle_timeout_in_minutes: N({ default: 4 }),
      ip_version: S({ default: "IPv4", oneOf: ["IPv4", "IPv6"], forceNew: true }),
      ddos_protection_mode: S({ default: "VirtualNetworkInherited" }),
      reverse_fqdn: S(),
      tags: TAGS,
    },
    computed: ["id", "ip_address", "fqdn"],
    applyProblem: (c) => (s(c.sku, "Standard") === "Standard" && s(c.allocation_method) === "Dynamic" ? "performing CreateOrUpdate: unexpected status 400 (400 Bad Request) with error: StandardSkuPublicIPAddressesCannotBeDynamic: Standard sku publicIp must have AllocationMethod set to Static." : null),
    id: (c, ctx) => idOf(ctx, c, pipType),
    spec: (c, ctx, address, deps) => ({ kind: "pip", address, dependsOn: deps, name: s(c.name), rg: rgOf(ctx, c), location: norm(c.location), sku: s(c.sku, "Standard"), allocation: s(c.allocation_method), tags: tagsOf(c.tags) }),
    read(ctx, id) {
      const ip = getResource(ctx.az, id) as AzPublicIp | undefined;
      if (!ip || ip.type !== pipType) return null;
      return { id: ip.id, name: ip.name, resource_group_name: ip.resourceGroup, location: ip.location, allocation_method: "Static", sku: ip.sku, sku_tier: "Regional", ip_address: ip.ip, fqdn: "", domain_name_label: "", idle_timeout_in_minutes: 4, ip_version: "IPv4", zones: [], ddos_protection_mode: "VirtualNetworkInherited", tags: { ...ip.tags } };
    },
    predict: (_c, ctx, id) => ({ id, ip_address: nextPublicIp(ctx.az), fqdn: "" }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Network/publicIPAddresses/<name>",
    importPattern: /\/providers\/Microsoft\.Network\/publicIPAddresses\/[^/]+$/i,
  },
  azurerm_network_interface: {
    provider: "azurerm",
    label: "Network Interface",
    armType: nicType,
    args: {
      name: NAME,
      resource_group_name: RG,
      location: LOC,
      dns_servers: L(),
      accelerated_networking_enabled: B(false),
      ip_forwarding_enabled: B(false),
      internal_dns_name_label: S(),
      edge_zone: S({ forceNew: true }),
      tags: TAGS,
    },
    blocks: {
      ip_configuration: {
        min: 1,
        args: {
          name: req(),
          subnet_id: S(),
          private_ip_address_allocation: req({ oneOf: ["Dynamic", "Static"] }),
          private_ip_address: S(),
          private_ip_address_version: S({ default: "IPv4", oneOf: ["IPv4", "IPv6"] }),
          public_ip_address_id: S(),
          primary: { type: "bool" },
          gateway_load_balancer_frontend_ip_configuration_id: S(),
        },
      },
    },
    computed: ["id", "private_ip_address", "private_ip_addresses", "mac_address", "virtual_machine_id", "applied_dns_servers", "internal_domain_name_suffix"],
    check(c) {
      const cfgs = arr(c.ip_configuration).map(obj);
      if (cfgs.length > 1) return "the lab models one ip_configuration per network interface";
      const ip = cfgs[0];
      if (ip && !s(ip.subnet_id)) return '"ip_configuration.0.subnet_id" is required for an IPv4 ip_configuration';
      if (ip && s(ip.private_ip_address_allocation) === "Static" && !s(ip.private_ip_address)) return '"ip_configuration.0.private_ip_address" must be set when "private_ip_address_allocation" is "Static"';
      return null;
    },
    id: (c, ctx) => idOf(ctx, c, nicType),
    spec(c, ctx, address, deps) {
      const ip = first(c.ip_configuration) ?? {};
      const existing = getResource(ctx.az, idOf(ctx, c, nicType)) as AzNic | undefined;
      return {
        kind: "nic",
        address,
        dependsOn: deps,
        name: s(c.name),
        rg: rgOf(ctx, c),
        location: norm(c.location),
        subnetId: s(ip.subnet_id),
        publicIpId: s(ip.public_ip_address_id) || null,
        // NSGs reach a NIC through azurerm_network_interface_security_group_association.
        nsgId: existing?.nsgId ?? null,
        privateIp: s(ip.private_ip_address_allocation) === "Static" ? s(ip.private_ip_address) : null,
        tags: tagsOf(c.tags),
      };
    },
    read(ctx, id, cfg, prior) {
      const nic = getResource(ctx.az, id) as AzNic | undefined;
      if (!nic || nic.type !== nicType) return null;
      const ip = first(cfg?.ip_configuration) ?? first(prior?.ip_configuration) ?? {};
      return {
        id: nic.id,
        name: nic.name,
        resource_group_name: nic.resourceGroup,
        location: nic.location,
        ip_configuration: [{ name: s(ip.name, "internal"), subnet_id: nic.subnetId, private_ip_address_allocation: s(ip.private_ip_address_allocation, "Dynamic"), private_ip_address: nic.privateIp, private_ip_address_version: "IPv4", public_ip_address_id: nic.publicIpId ?? "", primary: true }],
        private_ip_address: nic.privateIp,
        private_ip_addresses: [nic.privateIp],
        mac_address: guidFrom(nic.id.toLowerCase()).replace(/-/g, "").slice(0, 12).toUpperCase().replace(/(..)(?!$)/g, "$1-"),
        virtual_machine_id: nic.vmId ? guidFrom(nic.vmId.toLowerCase()) : "",
        applied_dns_servers: [],
        dns_servers: [],
        accelerated_networking_enabled: false,
        ip_forwarding_enabled: false,
        internal_domain_name_suffix: `${guidFrom(nic.resourceGroup).slice(0, 8)}.zx.internal.cloudapp.net`,
        tags: { ...nic.tags },
      };
    },
    predict: (_c, _ctx, id) => ({ id, private_ip_address: null, private_ip_addresses: [], mac_address: null, virtual_machine_id: null, applied_dns_servers: [], internal_domain_name_suffix: null }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Network/networkInterfaces/<name>",
    importPattern: /\/providers\/Microsoft\.Network\/networkInterfaces\/[^/]+$/i,
  },
  azurerm_linux_virtual_machine: vmResource("Linux"),
  azurerm_windows_virtual_machine: vmResource("Windows"),
  azurerm_storage_account: {
    provider: "azurerm",
    label: "Storage Account",
    armType: stType,
    args: {
      name: NAME,
      resource_group_name: RG,
      location: LOC,
      account_tier: req({ oneOf: ["Standard", "Premium"], forceNew: true }),
      account_replication_type: req({ oneOf: ["LRS", "GRS", "RAGRS", "ZRS", "GZRS", "RAGZRS"] }),
      account_kind: S({ default: "StorageV2", oneOf: ["BlobStorage", "BlockBlobStorage", "FileStorage", "Storage", "StorageV2"] }),
      access_tier: S({ default: "Hot", oneOf: ["Hot", "Cool", "Cold", "Premium"] }),
      min_tls_version: S({ default: "TLS1_2", oneOf: ["TLS1_0", "TLS1_1", "TLS1_2"] }),
      allow_nested_items_to_be_public: B(true),
      public_network_access_enabled: B(true),
      https_traffic_only_enabled: B(true),
      shared_access_key_enabled: B(true),
      cross_tenant_replication_enabled: B(false),
      default_to_oauth_authentication: B(false),
      infrastructure_encryption_enabled: B(false, { forceNew: true }),
      is_hns_enabled: B(false, { forceNew: true }),
      nfsv3_enabled: B(false, { forceNew: true }),
      sftp_enabled: B(false),
      local_user_enabled: B(true),
      large_file_share_enabled: { type: "bool" },
      edge_zone: S({ forceNew: true }),
      tags: TAGS,
    },
    blocks: {
      network_rules: { max: 1, args: { default_action: req({ oneOf: ["Allow", "Deny"] }), ip_rules: SET(), virtual_network_subnet_ids: SET(), bypass: SET() } },
      blob_properties: {
        max: 1,
        args: { versioning_enabled: B(false), change_feed_enabled: B(false), last_access_time_enabled: B(false), default_service_version: S() },
        blocks: { delete_retention_policy: { max: 1, args: { days: N({ default: 7 }), permanent_delete_enabled: B(false) } }, container_delete_retention_policy: { max: 1, args: { days: N({ default: 7 }) } } },
      },
      identity: { max: 1, args: { type: req({ oneOf: ["SystemAssigned", "UserAssigned", "SystemAssigned, UserAssigned"] }), identity_ids: SET() } },
    },
    computed: ["id", "primary_location", "primary_blob_endpoint", "primary_web_endpoint", "primary_file_endpoint", "primary_access_key", "primary_connection_string", "primary_blob_connection_string"],
    sensitiveAttrs: ["primary_access_key", "secondary_access_key", "primary_connection_string", "secondary_connection_string", "primary_blob_connection_string"],
    check: (c) => (!/^[a-z0-9]{3,24}$/.test(s(c.name)) ? `name ("${s(c.name)}") can only consist of lowercase letters and numbers, and must be between 3 and 24 characters long` : null),
    id: (c, ctx) => idOf(ctx, c, stType),
    spec(c, ctx, address, deps) {
      const nr = first(c.network_rules);
      return {
        kind: "storage",
        address,
        dependsOn: deps,
        name: s(c.name),
        rg: rgOf(ctx, c),
        location: norm(c.location),
        sku: `${s(c.account_tier)}_${s(c.account_replication_type)}`,
        accountKind: s(c.account_kind, "StorageV2"),
        allowBlobPublicAccess: c.allow_nested_items_to_be_public !== false,
        minimumTlsVersion: s(c.min_tls_version, "TLS1_2"),
        defaultAction: nr ? (s(nr.default_action) === "Deny" ? "Deny" : "Allow") : null,
        ipRules: nr ? arr(nr.ip_rules).map((x) => s(x)) : null,
        vnetSubnetIds: nr ? arr(nr.virtual_network_subnet_ids).map((x) => s(x)) : null,
        tags: tagsOf(c.tags),
      };
    },
    read(ctx, id, _cfg, prior) {
      const st = getResource(ctx.az, id) as AzStorage | undefined;
      if (!st || st.type !== stType) return null;
      const [tier, repl] = st.sku.split("_");
      const key = s(prior?.primary_access_key) || fakeKey(st.id.toLowerCase());
      return {
        id: st.id,
        name: st.name,
        resource_group_name: st.resourceGroup,
        location: st.location,
        account_tier: tier,
        account_replication_type: repl,
        account_kind: st.kind,
        access_tier: "Hot",
        min_tls_version: st.minimumTlsVersion,
        allow_nested_items_to_be_public: st.allowBlobPublicAccess,
        public_network_access_enabled: true,
        https_traffic_only_enabled: true,
        shared_access_key_enabled: true,
        primary_location: st.location,
        primary_blob_endpoint: `https://${st.name}.blob.core.windows.net/`,
        primary_web_endpoint: `https://${st.name}.z33.web.core.windows.net/`,
        primary_file_endpoint: `https://${st.name}.file.core.windows.net/`,
        primary_access_key: key,
        primary_connection_string: NO_CONNECTION_STRING,
        primary_blob_connection_string: NO_CONNECTION_STRING,
        network_rules: [{ default_action: st.defaultAction, ip_rules: [...st.ipRules], virtual_network_subnet_ids: [...st.vnetSubnetIds], bypass: ["AzureServices"] }],
        tags: { ...st.tags },
      };
    },
    predict: (c, _ctx, id) => ({
      id,
      primary_location: norm(c.location),
      primary_blob_endpoint: `https://${s(c.name)}.blob.core.windows.net/`,
      primary_web_endpoint: `https://${s(c.name)}.z33.web.core.windows.net/`,
      primary_file_endpoint: `https://${s(c.name)}.file.core.windows.net/`,
      primary_access_key: null,
      primary_connection_string: null,
      primary_blob_connection_string: null,
    }),
    importExample: "/subscriptions/<subscription>/resourceGroups/<group>/providers/Microsoft.Storage/storageAccounts/<name>",
    importPattern: /\/providers\/Microsoft\.Storage\/storageAccounts\/[^/]+$/i,
  },
  random_string: {
    provider: "random",
    label: "random_string",
    armType: "random",
    args: RANDOM_STRING_ARGS,
    computed: ["id", "result"],
    check: lengthCheck,
    id: () => "",
    predict(c, _ctx, _id, rnd) {
      const r = randomString(c, rnd);
      return { id: r, result: r };
    },
  },
  random_password: {
    provider: "random",
    label: "random_password",
    armType: "random",
    args: RANDOM_STRING_ARGS,
    computed: ["id", "result", "bcrypt_hash"],
    sensitiveAttrs: ["result", "bcrypt_hash"],
    check: lengthCheck,
    id: () => "",
    predict(c, _ctx, _id, rnd) {
      const r = randomString(c, rnd);
      return { id: "none", result: r, bcrypt_hash: `$2a$10$${fakeKey(r).slice(0, 53)}` };
    },
  },
  random_integer: {
    provider: "random",
    label: "random_integer",
    armType: "random",
    args: { min: N({ required: true, forceNew: true }), max: N({ required: true, forceNew: true }), seed: S({ forceNew: true }), keepers: { type: "map", forceNew: true } },
    computed: ["id", "result"],
    check: (c) => (Number(c.min) > Number(c.max) ? "Minimum value needs to be smaller than or equal to maximum value" : null),
    id: () => "",
    predict(c, _ctx, _id, rnd) {
      const n = Number(c.min) + Math.floor(rnd() * (Number(c.max) - Number(c.min) + 1));
      return { id: String(n), result: n };
    },
  },
  random_pet: {
    provider: "random",
    label: "random_pet",
    armType: "random",
    args: { length: N({ default: 2, forceNew: true }), prefix: S({ forceNew: true }), separator: S({ default: "-", forceNew: true }), keepers: { type: "map", forceNew: true } },
    computed: ["id"],
    id: () => "",
    predict(c, _ctx, _id, rnd) {
      const n = Number(c.length ?? 2);
      const pick = (list: string[]) => list[Math.floor(rnd() * list.length)];
      const words = [...Array.from({ length: Math.max(0, n - 2) }, () => pick(ADVERBS)), ...(n >= 2 ? [pick(ADJECTIVES)] : []), pick(PETS)];
      const id = [...(s(c.prefix) ? [s(c.prefix)] : []), ...words].join(s(c.separator, "-"));
      return { id };
    },
  },
  random_id: {
    provider: "random",
    label: "random_id",
    armType: "random",
    args: { byte_length: N({ required: true, forceNew: true }), prefix: S({ forceNew: true }), keepers: { type: "map", forceNew: true } },
    computed: ["id", "b64_url", "b64_std", "hex", "dec"],
    check: (c) => (Number(c.byte_length) < 1 ? "byte_length must be at least 1" : null),
    id: () => "",
    predict(c, _ctx, _id, rnd) {
      const bytes = Array.from({ length: Number(c.byte_length) }, () => Math.floor(rnd() * 256));
      const hex = bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
      const std = btoa(String.fromCharCode(...bytes));
      const url = std.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const prefix = s(c.prefix);
      return { id: url, b64_url: prefix + url, b64_std: prefix + std, hex: prefix + hex, dec: prefix + BigInt(`0x${hex || "0"}`).toString() };
    },
  },
};

// ------------------------------------------------------------ data sources
const notFound = (what: string, rg: string, name: string, sub: string) => `${what} (Subscription: "${sub}"\nResource Group Name: "${rg}"\n${what} Name: "${name}") was not found`;

export const DATA_TYPES: Record<string, DataType> = {
  azurerm_client_config: {
    args: {},
    computed: ["id", "client_id", "tenant_id", "subscription_id", "object_id"],
    read: (_c, ctx) => ({
      id: btoa(`clientConfigs/clientId=04b07795-8ddb-461a-bbee-02f9e1bf7b46;objectId=${ctx.actor?.id ?? ""};subscriptionId=${ctx.subscriptionId};tenantId=${ctx.tenantId}`),
      client_id: "04b07795-8ddb-461a-bbee-02f9e1bf7b46",
      tenant_id: ctx.tenantId,
      subscription_id: ctx.subscriptionId,
      object_id: ctx.actor?.id ?? "",
    }),
  },
  azurerm_subscription: {
    args: { subscription_id: S() },
    computed: ["id", "display_name", "tenant_id", "state", "location_placement_id", "quota_id", "spending_limit", "tags"],
    read(c, ctx) {
      const sub = s(c.subscription_id) || ctx.subscriptionId;
      if (sub.toLowerCase() !== ctx.subscriptionId.toLowerCase()) throw new Error(`Subscription "${sub}" was not found (the lab has one subscription: ${ctx.subscriptionId})`);
      return { id: `/subscriptions/${ctx.subscriptionId}`, subscription_id: ctx.subscriptionId, display_name: ctx.az.subscriptionName, tenant_id: ctx.tenantId, state: "Enabled", location_placement_id: "Public_2014-09-01", quota_id: "EnterpriseAgreement_2014-09-01", spending_limit: "Off", tags: {} };
    },
  },
  azurerm_resource_group: {
    args: { name: req() },
    computed: ["id", "location", "managed_by", "tags"],
    read(c, ctx) {
      const rg = findResourceGroup(ctx.az, s(c.name));
      if (!rg) throw new Error(`Resource Group "${s(c.name)}" was not found`);
      return { id: rgScope(ctx.az, rg.name), name: rg.name, location: rg.location, managed_by: "", tags: { ...rg.tags } };
    },
  },
  azurerm_virtual_network: {
    args: { name: req(), resource_group_name: req() },
    computed: ["id", "location", "address_space", "dns_servers", "guid", "subnets", "tags"],
    read(c, ctx) {
      const v = getResource(ctx.az, idOf(ctx, c, vnetType)) as AzVnet | undefined;
      if (!v) throw new Error(notFound("Virtual Network", s(c.resource_group_name), s(c.name), ctx.subscriptionId));
      return { id: v.id, name: v.name, resource_group_name: v.resourceGroup, location: v.location, address_space: [...v.addressSpace], dns_servers: [], guid: guidFrom(v.id.toLowerCase()), subnets: v.subnets.map((x) => x.name), tags: { ...v.tags } };
    },
  },
  azurerm_subnet: {
    args: { name: req(), virtual_network_name: req(), resource_group_name: req() },
    computed: ["id", "address_prefix", "address_prefixes", "network_security_group_id", "route_table_id", "service_endpoints", "default_outbound_access_enabled"],
    read(c, ctx) {
      const f = subnetOf(ctx.az, armId(ctx.az, s(c.resource_group_name), subnetType, s(c.virtual_network_name), s(c.name)));
      if (!f) throw new Error(`Subnet (Subscription: "${ctx.subscriptionId}"\nResource Group Name: "${s(c.resource_group_name)}"\nVirtual Network Name: "${s(c.virtual_network_name)}"\nSubnet Name: "${s(c.name)}") was not found`);
      return { id: `${f.vnet.id}/subnets/${f.subnet.name}`, name: f.subnet.name, virtual_network_name: f.vnet.name, resource_group_name: f.vnet.resourceGroup, address_prefix: f.subnet.prefix, address_prefixes: [f.subnet.prefix], network_security_group_id: f.subnet.nsgId ?? "", route_table_id: "", service_endpoints: [], default_outbound_access_enabled: true };
    },
  },
  azurerm_network_security_group: {
    args: { name: req(), resource_group_name: req() },
    computed: ["id", "location", "security_rule", "tags"],
    read(c, ctx) {
      const n = getResource(ctx.az, idOf(ctx, c, nsgType)) as AzNsg | undefined;
      if (!n) throw new Error(notFound("Network Security Group", s(c.resource_group_name), s(c.name), ctx.subscriptionId));
      return { id: n.id, name: n.name, resource_group_name: n.resourceGroup, location: n.location, security_rule: n.rules.map(ruleAttrs), tags: { ...n.tags } };
    },
  },
  azurerm_public_ip: {
    args: { name: req(), resource_group_name: req() },
    computed: ["id", "location", "ip_address", "sku", "allocation_method", "fqdn", "tags"],
    read(c, ctx) {
      const ip = getResource(ctx.az, idOf(ctx, c, pipType)) as AzPublicIp | undefined;
      if (!ip) throw new Error(notFound("Public I P Address", s(c.resource_group_name), s(c.name), ctx.subscriptionId));
      return { id: ip.id, name: ip.name, resource_group_name: ip.resourceGroup, location: ip.location, ip_address: ip.ip, sku: ip.sku, allocation_method: "Static", fqdn: "", tags: { ...ip.tags } };
    },
  },
  azurerm_storage_account: {
    args: { name: req(), resource_group_name: S() },
    computed: ["id", "location", "account_tier", "account_replication_type", "account_kind", "primary_blob_endpoint", "min_tls_version", "allow_nested_items_to_be_public", "tags"],
    read(c, ctx) {
      const st = Object.values(ctx.az.resources).find((r) => r.type === stType && eqi(r.name, c.name) && (!s(c.resource_group_name) || eqi(r.resourceGroup, c.resource_group_name))) as AzStorage | undefined;
      if (!st) throw new Error(`Storage Account "${s(c.name)}" was not found`);
      const [tier, repl] = st.sku.split("_");
      return { id: st.id, name: st.name, resource_group_name: st.resourceGroup, location: st.location, account_tier: tier, account_replication_type: repl, account_kind: st.kind, primary_blob_endpoint: `https://${st.name}.blob.core.windows.net/`, min_tls_version: st.minimumTlsVersion, allow_nested_items_to_be_public: st.allowBlobPublicAccess, tags: { ...st.tags } };
    },
  },
  azurerm_virtual_machine: {
    args: { name: req(), resource_group_name: req() },
    computed: ["id", "location", "private_ip_address", "private_ip_addresses", "public_ip_address", "public_ip_addresses", "power_state", "identity"],
    read(c, ctx) {
      const vm = getResource(ctx.az, idOf(ctx, c, vmTypeName)) as AzVm | undefined;
      if (!vm) throw new Error(notFound("Virtual Machine", s(c.resource_group_name), s(c.name), ctx.subscriptionId));
      const nic = getResource(ctx.az, vm.nicId) as AzNic | undefined;
      const pip = nic?.publicIpId ? (getResource(ctx.az, nic.publicIpId) as AzPublicIp | undefined) : undefined;
      return { id: vm.id, name: vm.name, resource_group_name: vm.resourceGroup, location: vm.location, private_ip_address: nic?.privateIp ?? "", private_ip_addresses: nic ? [nic.privateIp] : [], public_ip_address: pip?.ip ?? "", public_ip_addresses: pip ? [pip.ip] : [], power_state: vm.power, identity: [] };
    },
  },
};

/** Provider of a resource type name (azurerm_x -> azurerm). */
export const providerOf = (type: string) => type.split("_")[0];
