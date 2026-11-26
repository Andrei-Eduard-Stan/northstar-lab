// Simulated cmdlets for a Windows 11 device: the registry (*-ItemProperty),
// BitLocker, Microsoft Defender, printers, CIM inventory, disk and Delivery
// Optimization, restarts, dsregcmd, and lab checks for the HR Client and
// printing. Each acts on the computer the command runs on: NS-ADM01, the
// target of Invoke-Command, or the device an Intune script runs on as SYSTEM.

import { HR_URL } from "../../lab/endpoint-baseline";
import {
  cacheGbOf,
  deviceFacts,
  deviceRecord,
  deviceState,
  enrolledAtOf,
  installedApps,
  primaryUser,
  printersOf,
  readValue,
  signatureVersion,
  type HealthCheck,
} from "../../lab/endpoints";
import { cloudUserBySource, stableGuid } from "../../lab/entra";
import { findService } from "../../lab/infra";
import type { ComputerObject, RegType, World } from "../../lab/types";
import { isRegistryPath, findKey, hereComputer, matchKeys, propertyObject, registryKeyOf, valuesOf } from "../registry";
import type { CmdContext, CommandDef } from "../runtime";
import { isNull, PSObject, toNumber, toStr } from "../values";
import { cloudCall, PS } from "./cloud-common";
import { asArray, command, p } from "./helpers";
import { targetHost } from "./infra";

const REG = "Microsoft.PowerShell.Management";
const BDE = "BitLocker";
const DEF = "Defender";
const PRN = "PrintManagement";
const CIM = "CimCmdlets";
const STO = "Storage";
const DO = "DeliveryOptimization";
const LAB = "Northstar.Lab";
const GB = 1073741824;

function world(ctx: CmdContext): World {
  return ctx.rt.engine.world;
}

function now(ctx: CmdContext): number {
  return ctx.rt.engine.now();
}

function registryOnly(ctx: CmdContext, path: string): void {
  if (!isRegistryPath(path)) ctx.terminate(ctx.error(`${ctx.name} works with registry paths (HKLM:\\...) in the lab; files in C:\\Lab have no item properties.`, { category: "NotImplemented", errorId: `NotSupported,${ctx.name}`, target: path }));
}

function regType(value: unknown, fallback: RegType): RegType {
  const t = toStr(value ?? fallback).toLowerCase();
  const map: Record<string, RegType> = { string: "String", dword: "DWord", expandstring: "ExpandString", multistring: "MultiString", qword: "QWord", binary: "Binary" };
  return map[t] ?? fallback;
}

function regValue(type: RegType, value: unknown): string | number {
  if (type === "DWord" || type === "QWord") return Math.trunc(toNumber(value, true));
  return toStr(value);
}

// ------------------------------------------------------------- registry values
const getItemProperty = command({
  name: "Get-ItemProperty",
  module: REG,
  kind: "Simulated",
  synopsis: "Gets the values of a registry key (HKLM:) on the computer the command runs on.",
  examples: [
    { code: "Get-ItemProperty -Path HKLM:\\SOFTWARE\\Northstar\\HRClient", remarks: "The HR Client's settings on NS-ADM01." },
    { code: "Invoke-Command NS-LT-0042 { Get-ItemProperty HKLM:\\SOFTWARE\\Northstar\\HRClient -Name ServerUrl }", remarks: "One value on another device." },
  ],
  params: [p.strs("Path", { position: 0, mandatory: true, pipelineByName: true, aliases: ["PSPath"] }), p.strs("Name", { position: 1 })],
  process(ctx, params) {
    const w = world(ctx);
    const c = hereComputer(ctx);
    for (const path of params.Path as string[]) {
      registryOnly(ctx, path);
      const keys = matchKeys(w, c, path);
      if (!keys.length) {
        ctx.writeError(ctx.error(`Cannot find path '${path}' because it does not exist.`, { category: "ObjectNotFound", errorId: "PathNotFound,Microsoft.PowerShell.Commands.GetItemPropertyCommand", target: path }));
        continue;
      }
      for (const key of keys) {
        let values = valuesOf(w, c, key);
        const names = params.Name as string[] | undefined;
        if (names) {
          const missing = names.filter((n) => !values.some((v) => v.name.toLowerCase() === n.toLowerCase()) && !/[*?]/.test(n));
          for (const n of missing) ctx.writeError(ctx.error(`Property ${n} does not exist at path HKEY_LOCAL_MACHINE${key.slice(4)}.`, { category: "InvalidArgument", errorId: "System.Management.Automation.PSArgumentException,Microsoft.PowerShell.Commands.GetItemPropertyCommand", target: n }));
          values = values.filter((v) => names.some((n) => (/[*?]/.test(n) ? new RegExp(`^${n.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i").test(v.name) : v.name.toLowerCase() === n.toLowerCase())));
          if (!values.length) continue;
        }
        ctx.emit(propertyObject(c, key, values));
      }
    }
  },
});

const getItemPropertyValue = command({
  name: "Get-ItemPropertyValue",
  module: REG,
  kind: "Simulated",
  synopsis: "Gets one registry value's data.",
  examples: [{ code: "Get-ItemPropertyValue HKLM:\\SOFTWARE\\Northstar\\HRClient -Name ServerUrl", remarks: "Just the URL." }],
  params: [p.strs("Path", { position: 0, mandatory: true }), p.strs("Name", { position: 1, mandatory: true })],
  process(ctx, params) {
    const w = world(ctx);
    const c = hereComputer(ctx);
    for (const path of params.Path as string[]) {
      registryOnly(ctx, path);
      const key = findKey(w, c, registryKeyOf(path));
      if (!key) {
        ctx.writeError(ctx.error(`Cannot find path '${path}' because it does not exist.`, { category: "ObjectNotFound", errorId: "PathNotFound,Microsoft.PowerShell.Commands.GetItemPropertyValueCommand", target: path }));
        continue;
      }
      for (const name of params.Name as string[]) {
        const v = readValue(w, c, key, name);
        if (!v) ctx.writeError(ctx.error(`Property ${name} does not exist at path HKEY_LOCAL_MACHINE${key.slice(4)}.`, { category: "InvalidArgument", errorId: "System.Management.Automation.PSArgumentException,Microsoft.PowerShell.Commands.GetItemPropertyValueCommand", target: name }));
        else ctx.emit(v.value);
      }
    }
  },
});

function writeValue(ctx: CmdContext, path: string, name: string, value: unknown, type: RegType | undefined, mode: "set" | "new", force: boolean, passThru: boolean): void {
  registryOnly(ctx, path);
  const w = world(ctx);
  const c = hereComputer(ctx);
  const key = findKey(w, c, registryKeyOf(path)) ?? registryKeyOf(path);
  const existing = readValue(w, c, key, name);
  if (mode === "new" && existing && !force) {
    ctx.writeError(ctx.error("The property already exists.", { category: "ResourceExists", errorId: "System.IO.IOException,Microsoft.PowerShell.Commands.NewItemPropertyCommand", target: name }));
    return;
  }
  const t = type ?? existing?.type ?? (typeof value === "number" || typeof value === "boolean" ? "DWord" : "String");
  if (!ctx.shouldProcess(`Item: HKEY_LOCAL_MACHINE${key.slice(4)} Property: ${name}`, mode === "new" ? "New Property" : "Set Property")) return;
  const result = cloudCall(ctx, "plain", () => ctx.rt.engine.setRegistryValue(c.id, { key, name, type: t, value: regValue(t, value), operation: mode === "new" ? "New-ItemProperty" : "Set-ItemProperty" }, PS), { soft: true });
  if (result && passThru && !("whatIf" in result)) ctx.emit(propertyObject(c, key, [result]));
}

const setItemProperty = command({
  name: "Set-ItemProperty",
  module: REG,
  kind: "Simulated",
  synopsis: "Sets a registry value (HKLM:) on the computer the command runs on.",
  notes: "Needs local administrator rights on the device ('Connect remotely' on its OU in the lab), or runs as SYSTEM in an Intune script. Values a configuration profile manages are written back at the device's next check-in.",
  examples: [{ code: "Invoke-Command NS-LT-0042 { Set-ItemProperty HKLM:\\SOFTWARE\\Northstar\\HRClient -Name ServerUrl -Value 'https://hr.northstar.test' }", remarks: "Changes one device (until the profile re-applies)." }],
  params: [p.strs("Path", { position: 0, mandatory: true }), p.str("Name", { position: 1, mandatory: true }), p.obj("Value", { position: 2 }), p.str("Type", { aliases: ["PropertyType"] }), p.sw("PassThru"), p.sw("Force")],
  supportsShouldProcess: true,
  process(ctx, params) {
    for (const path of params.Path as string[]) writeValue(ctx, path, toStr(params.Name), params.Value ?? "", params.Type ? regType(params.Type, "String") : undefined, "set", true, Boolean(params.PassThru));
  },
});

const newItemProperty = command({
  name: "New-ItemProperty",
  module: REG,
  kind: "Simulated",
  synopsis: "Creates a registry value (HKLM:) on the computer the command runs on.",
  params: [p.strs("Path", { position: 0, mandatory: true }), p.str("Name", { position: 1, mandatory: true }), p.obj("Value", { position: 2 }), p.str("PropertyType", { aliases: ["Type"] }), p.sw("Force")],
  supportsShouldProcess: true,
  process(ctx, params) {
    for (const path of params.Path as string[]) writeValue(ctx, path, toStr(params.Name), params.Value ?? "", regType(params.PropertyType, "String"), "new", Boolean(params.Force), true);
  },
});

const removeItemProperty = command({
  name: "Remove-ItemProperty",
  module: REG,
  kind: "Simulated",
  synopsis: "Deletes a registry value (HKLM:) on the computer the command runs on.",
  params: [p.strs("Path", { position: 0, mandatory: true }), p.strs("Name", { position: 1, mandatory: true }), p.sw("Force")],
  supportsShouldProcess: true,
  process(ctx, params) {
    const c = hereComputer(ctx);
    for (const path of params.Path as string[]) {
      registryOnly(ctx, path);
      for (const name of params.Name as string[]) {
        if (!ctx.shouldProcess(`Item: HKEY_LOCAL_MACHINE${registryKeyOf(path).slice(4)} Property: ${name}`, "Remove Property")) continue;
        cloudCall(ctx, "plain", () => ctx.rt.engine.removeRegistryValue(c.id, registryKeyOf(path), name, PS), { soft: true });
      }
    }
  },
});

// ------------------------------------------------------------------ BitLocker
function bitlockerObject(w: World, c: ComputerObject, at: number): PSObject {
  const managed = Boolean(deviceRecord(w, c.id));
  const st = managed ? deviceState(w, c.id, at) : null;
  const facts = deviceFacts(c);
  const on = st?.bitlocker === "On";
  return PSObject.from(
    {
      ComputerName: c.cn,
      MountPoint: "C:",
      EncryptionMethod: st ? "XtsAes128" : "None",
      AutoUnlockEnabled: null,
      AutoUnlockKeyStored: false,
      MetadataVersion: 2,
      VolumeStatus: st ? "FullyEncrypted" : "FullyDecrypted",
      ProtectionStatus: on ? "On" : "Off",
      LockStatus: "Unlocked",
      EncryptionPercentage: st ? 100 : 0,
      WipePercentage: 0,
      VolumeType: "OperatingSystem",
      CapacityGB: c.role === "Workstation" || c.role === "Laptop" ? facts.diskGb - 1.4 : 126.4,
      KeyProtector: st ? ["Tpm", "RecoveryPassword"] : [],
    },
    ["Microsoft.BitLocker.Structures.BitLockerVolume"],
    { display: ["ComputerName", "MountPoint", "VolumeType", "VolumeStatus", "EncryptionPercentage", "KeyProtector", "ProtectionStatus"], view: "table" },
  );
}

function mountPoint(ctx: CmdContext, value: unknown): void {
  const mp = value === undefined ? "C:" : toStr(asArray(value)[0]).toUpperCase().replace(/\\$/, "");
  if (mp !== "C:") ctx.terminate(ctx.error(`The lab models the operating system volume only (C:), not '${mp}'.`, { category: "ObjectNotFound", errorId: "VolumeNotFound", target: mp }));
}

const getBitLockerVolume = command({
  name: "Get-BitLockerVolume",
  module: BDE,
  kind: "Simulated",
  synopsis: "Shows BitLocker encryption and protection status of C:.",
  examples: [{ code: "Invoke-Command NS-LT-0042 { Get-BitLockerVolume -MountPoint C: }", remarks: "ProtectionStatus Off on an encrypted drive means protection is suspended." }],
  params: [p.objs("MountPoint", { position: 0 })],
  end(ctx, params) {
    mountPoint(ctx, params.MountPoint);
    ctx.emit(bitlockerObject(world(ctx), hereComputer(ctx), now(ctx)));
  },
});

const resumeBitLocker = command({
  name: "Resume-BitLocker",
  module: BDE,
  kind: "Simulated",
  synopsis: "Resumes suspended BitLocker protection on C:.",
  params: [p.objs("MountPoint", { position: 0, mandatory: true })],
  supportsShouldProcess: true,
  end(ctx, params) {
    mountPoint(ctx, params.MountPoint);
    const c = hereComputer(ctx);
    if (!ctx.shouldProcess("C:", "Resume-BitLocker")) return;
    cloudCall(ctx, "plain", () => ctx.rt.engine.bitLocker(c.id, "resume", 0, PS));
    ctx.emit(bitlockerObject(world(ctx), c, now(ctx)));
  },
});

const suspendBitLocker = command({
  name: "Suspend-BitLocker",
  module: BDE,
  kind: "Simulated",
  synopsis: "Suspends BitLocker protection on C: for a number of restarts (0 = until resumed).",
  notes: "Firmware and BIOS updates suspend BitLocker so the TPM doesn't ask for the recovery key after the update. -RebootCount 0 leaves protection off until Resume-BitLocker.",
  params: [p.objs("MountPoint", { position: 0, mandatory: true }), p.int("RebootCount")],
  supportsShouldProcess: true,
  end(ctx, params) {
    mountPoint(ctx, params.MountPoint);
    const c = hereComputer(ctx);
    if (!ctx.shouldProcess("C:", "Suspend-BitLocker")) return;
    cloudCall(ctx, "plain", () => ctx.rt.engine.bitLocker(c.id, "suspend", params.RebootCount === undefined ? 1 : toNumber(params.RebootCount, true), PS));
    ctx.emit(bitlockerObject(world(ctx), c, now(ctx)));
  },
});

// ------------------------------------------------------------------ Defender
const getMpComputerStatus = command({
  name: "Get-MpComputerStatus",
  module: DEF,
  kind: "Simulated",
  synopsis: "Shows Microsoft Defender Antivirus status: real-time protection and security intelligence age.",
  params: [],
  end(ctx) {
    const w = world(ctx);
    const c = hereComputer(ctx);
    const at = now(ctx);
    const rec = deviceRecord(w, c.id);
    const st = rec ? deviceState(w, c.id, at) : null;
    const realtime = st ? st.realtime : true;
    const age = st ? st.signaturesAgeDays : 0;
    const updated = at - age * 86_400_000 - 3 * 3_600_000;
    ctx.emit(
      PSObject.from(
        {
          AMRunningMode: "Normal",
          AMServiceEnabled: findService(w, c.id, "WinDefend")?.status === "Running",
          AntispywareEnabled: true,
          AntivirusEnabled: true,
          AntivirusSignatureAge: age,
          AntivirusSignatureLastUpdated: new Date(updated),
          AntivirusSignatureVersion: signatureVersion(updated),
          BehaviorMonitorEnabled: realtime,
          ComputerState: 0,
          IoavProtectionEnabled: realtime,
          IsTamperProtected: true,
          OnAccessProtectionEnabled: realtime,
          QuickScanEndTime: rec?.lastScanAt ? new Date(rec.lastScanAt) : null,
          RealTimeProtectionEnabled: realtime,
          PSComputerName: c.cn,
        },
        ["Microsoft.Management.Infrastructure.CimInstance#ROOT/Microsoft/Windows/Defender/MSFT_MpComputerStatus"],
        { view: "list" },
      ),
    );
  },
});

const updateMpSignature = command({
  name: "Update-MpSignature",
  module: DEF,
  kind: "Simulated",
  synopsis: "Updates Microsoft Defender security intelligence.",
  params: [p.str("UpdateSource")],
  end(ctx) {
    const c = hereComputer(ctx);
    cloudCall(ctx, "plain", () => ctx.rt.engine.defenderLocal(c.id, "signatures", PS));
  },
});

const startMpScan = command({
  name: "Start-MpScan",
  module: DEF,
  kind: "Simulated",
  synopsis: "Runs a Microsoft Defender scan (QuickScan or FullScan).",
  params: [p.str("ScanType")],
  end(ctx, params) {
    const c = hereComputer(ctx);
    const full = /^full/i.test(toStr(params.ScanType ?? "QuickScan"));
    cloudCall(ctx, "plain", () => ctx.rt.engine.defenderLocal(c.id, full ? "fullScan" : "quickScan", PS));
  },
});

const setMpPreference = command({
  name: "Set-MpPreference",
  module: DEF,
  kind: "Simulated",
  synopsis: "Changes Microsoft Defender settings (the lab models -DisableRealtimeMonitoring).",
  params: [p.obj("DisableRealtimeMonitoring")],
  supportsShouldProcess: true,
  end(ctx, params) {
    const c = hereComputer(ctx);
    if (params.DisableRealtimeMonitoring === undefined) {
      ctx.writeWarning("The lab models -DisableRealtimeMonitoring only; nothing changed.");
      return;
    }
    const disable = params.DisableRealtimeMonitoring === true || /^(true|1|\$true)$/i.test(toStr(params.DisableRealtimeMonitoring));
    if (!ctx.shouldProcess("Microsoft Defender Antivirus", `Set DisableRealtimeMonitoring to ${disable}`)) return;
    cloudCall(ctx, "plain", () => ctx.rt.engine.defenderLocal(c.id, disable ? "realtimeOff" : "realtimeOn", PS));
  },
});

// ------------------------------------------------------------------ printers
function requireSpooler(ctx: CmdContext, c: ComputerObject): void {
  if (findService(world(ctx), c.id, "Spooler")?.status !== "Running") {
    ctx.terminate(ctx.error("The spooler service is not reachable. Ensure the spooler service is running.", { category: "NotSpecified", errorId: `HRESULT 0x800706ba,${ctx.name}`, target: c.cn }));
  }
}

const getPrinter = command({
  name: "Get-Printer",
  module: PRN,
  kind: "Simulated",
  synopsis: "Lists printers on the computer: connections deployed by Intune or added locally.",
  params: [p.strs("Name", { position: 0 })],
  end(ctx, params) {
    const w = world(ctx);
    const c = hereComputer(ctx);
    requireSpooler(ctx, c);
    const names = params.Name as string[] | undefined;
    const list = [...printersOf(w, c).map((x) => ({ name: x.name, type: "Connection", driver: "HP Universal Printing PCL 6", port: "" })), { name: "Microsoft Print to PDF", type: "Local", driver: "Microsoft Print To PDF", port: "PORTPROMPT:" }];
    for (const x of list) {
      if (names && !names.some((n) => n.toLowerCase() === x.name.toLowerCase())) continue;
      ctx.emit(PSObject.from({ Name: x.name, ComputerName: x.type === "Connection" ? x.name.split("\\")[2] : c.cn, Type: x.type, DriverName: x.driver, PortName: x.port, Shared: false, Published: false }, ["Microsoft.Management.Infrastructure.CimInstance#ROOT/StandardCimv2/MSFT_Printer"], { display: ["Name", "ComputerName", "Type", "DriverName", "PortName", "Shared", "Published"], view: "table" }));
    }
  },
});

const addPrinter = command({
  name: "Add-Printer",
  module: PRN,
  kind: "Simulated",
  synopsis: "Adds a printer connection (\\\\server\\queue).",
  params: [p.str("ConnectionName", { mandatory: true, position: 0 })],
  end(ctx, params) {
    const c = hereComputer(ctx);
    requireSpooler(ctx, c);
    cloudCall(ctx, "plain", () => ctx.rt.engine.printer(c.id, "add", toStr(params.ConnectionName), PS));
  },
});

const removePrinter = command({
  name: "Remove-Printer",
  module: PRN,
  kind: "Simulated",
  synopsis: "Removes a printer connection.",
  params: [p.str("Name", { mandatory: true, position: 0 })],
  supportsShouldProcess: true,
  end(ctx, params) {
    const c = hereComputer(ctx);
    requireSpooler(ctx, c);
    if (!ctx.shouldProcess(toStr(params.Name), "Remove-Printer")) return;
    cloudCall(ctx, "plain", () => ctx.rt.engine.printer(c.id, "remove", toStr(params.Name), PS));
  },
});

// -------------------------------------------------------------- CIM inventory
const HOTFIX: Record<string, string> = { "26100.7171": "KB5068861", "26100.7462": "KB5072033", "22631.6199": "KB5068865" };

function osBuildOf(w: World, c: ComputerObject, at: number): string {
  if (deviceRecord(w, c.id)) return deviceState(w, c.id, at).osBuild;
  return /\((\d+)\)/.exec(c.osVersion)?.[1] ? `${/\((\d+)\)/.exec(c.osVersion)?.[1]}.2894` : "20348.2894";
}

function cimObject(className: string, record: Record<string, unknown>, display: string[]): PSObject {
  return PSObject.from(record, [`Microsoft.Management.Infrastructure.CimInstance#root/cimv2/${className}`], { display, view: display.length > 5 ? "list" : "table" });
}

function cimInstances(ctx: CmdContext, c: ComputerObject, className: string, filter: string): PSObject[] {
  const w = world(ctx);
  const at = now(ctx);
  const managed = Boolean(deviceRecord(w, c.id));
  const facts = deviceFacts(c);
  const st = managed ? deviceState(w, c.id, at) : null;
  const server = !(c.role === "Workstation" || c.role === "Laptop");
  const build = osBuildOf(w, c, at);
  const rec = deviceRecord(w, c.id);
  const boot = rec?.lastRestart ? Date.parse(rec.lastRestart) : at - (3 + (facts.ramGb % 5)) * 86_400_000;
  switch (className.toLowerCase()) {
    case "win32_operatingsystem":
      return [
        cimObject(
          "Win32_OperatingSystem",
          {
            Caption: server ? "Microsoft Windows Server 2022 Datacenter" : "Microsoft Windows 11 Enterprise",
            Version: `10.0.${build.split(".")[0]}`,
            BuildNumber: build.split(".")[0],
            OSArchitecture: "64-bit",
            CSName: c.cn,
            LastBootUpTime: new Date(boot),
            InstallDate: new Date(managed ? enrolledAtOf(w, c) : Date.parse(c.created)),
            TotalVisibleMemorySize: facts.ramGb * 1048576,
            FreePhysicalMemory: Math.round(facts.ramGb * 1048576 * 0.41),
            RegisteredUser: "Northstar Labs",
            SystemDirectory: "C:\\WINDOWS\\system32",
          },
          ["SystemDirectory", "BuildNumber", "RegisteredUser", "Version"],
        ),
      ];
    case "win32_computersystem": {
      const user = primaryUser(w, c);
      return [
        cimObject(
          "Win32_ComputerSystem",
          { Name: c.cn, Domain: w.domain.dnsRoot, PartOfDomain: true, Manufacturer: server ? "Microsoft Corporation" : facts.manufacturer, Model: server ? "Virtual Machine" : facts.model, TotalPhysicalMemory: facts.ramGb * GB, NumberOfLogicalProcessors: server ? 4 : 12, UserName: user && !server ? `${w.domain.netbios}\\${user.sam}` : null },
          ["Name", "Domain", "TotalPhysicalMemory", "Model", "Manufacturer"],
        ),
      ];
    }
    case "win32_logicaldisk": {
      if (filter && !/c:/i.test(filter)) return [];
      const free = st ? st.freeGb : 61.2;
      const size = server ? 127 : facts.diskGb - 1.4;
      return [cimObject("Win32_LogicalDisk", { DeviceID: "C:", DriveType: 3, ProviderName: null, VolumeName: "Windows", FreeSpace: Math.round(free * GB), Size: Math.round(size * GB) }, ["DeviceID", "DriveType", "ProviderName", "VolumeName", "Size", "FreeSpace"])];
    }
    case "win32_bios":
      return [cimObject("Win32_BIOS", { SMBIOSBIOSVersion: facts.manufacturer.startsWith("Dell") ? "1.21.0" : "1.18.2", Manufacturer: server ? "Microsoft Corporation" : facts.manufacturer, Name: "BIOS", SerialNumber: facts.serial, Version: "NSLAB - 1" }, ["SMBIOSBIOSVersion", "Manufacturer", "Name", "SerialNumber", "Version"])];
    case "win32_product":
      return installedApps(w, c).map((a) => cimObject("Win32_Product", { Name: a.name, Vendor: a.publisher, Version: a.version, Caption: a.name, IdentifyingNumber: a.detectionKey.startsWith("{") ? a.detectionKey : `{${a.id.toUpperCase()}}` }, ["Name", "Caption", "Vendor", "Version", "IdentifyingNumber"]));
    case "win32_quickfixengineering":
      return hotfixes(w, c, at);
    case "win32_service":
      return [];
    default:
      return ctx.terminate(ctx.error(`The lab models these classes: Win32_OperatingSystem, Win32_ComputerSystem, Win32_LogicalDisk, Win32_BIOS, Win32_Product, Win32_QuickFixEngineering (not '${className}').`, { category: "NotImplemented", errorId: "HRESULT 0x80041010,Microsoft.Management.Infrastructure.CimCmdlets.GetCimInstanceCommand", target: className }));
  }
}

function hotfixes(w: World, c: ComputerObject, at: number): PSObject[] {
  const build = osBuildOf(w, c, at);
  const rec = deviceRecord(w, c.id);
  const installed = rec?.osBuild ? Date.parse(rec.osBuild.at) : at - 9 * 86_400_000;
  const list = [
    { id: HOTFIX[build] ?? "KB5068861", desc: "Security Update", on: installed },
    { id: "KB5066128", desc: "Update", on: at - 40 * 86_400_000 },
  ];
  return list.map((h) => PSObject.from({ Source: c.cn, Description: h.desc, HotFixID: h.id, InstalledBy: "NT AUTHORITY\\SYSTEM", InstalledOn: new Date(h.on), CSName: c.cn }, ["System.Management.ManagementObject#root\\cimv2\\Win32_QuickFixEngineering"], { display: ["Source", "Description", "HotFixID", "InstalledBy", "InstalledOn"], view: "table" }));
}

const getCimInstance = command({
  name: "Get-CimInstance",
  module: CIM,
  kind: "Simulated",
  synopsis: "Reads hardware and software inventory (Win32_OperatingSystem, Win32_ComputerSystem, Win32_LogicalDisk, Win32_BIOS, Win32_Product, Win32_QuickFixEngineering).",
  examples: [
    { code: "Get-CimInstance Win32_OperatingSystem -ComputerName NS-LT-0042 | Select-Object Caption, BuildNumber, LastBootUpTime", remarks: "OS build and last restart of a device." },
    { code: "Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\" | Select-Object @{n='FreeGB';e={[math]::Round($_.FreeSpace/1GB,1)}}", remarks: "Free space on C:." },
  ],
  params: [p.str("ClassName", { position: 0, mandatory: true, aliases: ["Class"] }), p.str("Filter"), p.objs("ComputerName", { aliases: ["CimSession", "Cn"] }), p.str("Namespace")],
  end(ctx, params) {
    const targets = params.ComputerName === undefined ? [undefined] : asArray(params.ComputerName);
    for (const t of targets) {
      const c = t === undefined ? hereComputer(ctx) : targetHost(ctx, t);
      for (const o of cimInstances(ctx, c, toStr(params.ClassName), toStr(params.Filter ?? ""))) ctx.emit(o);
    }
  },
});

const getHotFix = command({
  name: "Get-HotFix",
  module: REG,
  kind: "Simulated",
  synopsis: "Lists installed Windows updates (hotfixes).",
  params: [p.strs("Id", { position: 0 }), p.objs("ComputerName")],
  end(ctx, params) {
    const targets = params.ComputerName === undefined ? [undefined] : asArray(params.ComputerName);
    for (const t of targets) {
      const c = t === undefined ? hereComputer(ctx) : targetHost(ctx, t);
      for (const h of hotfixes(world(ctx), c, now(ctx))) {
        const ids = params.Id as string[] | undefined;
        if (!ids || ids.some((i) => i.toLowerCase() === toStr(h.get("HotFixID")).toLowerCase())) ctx.emit(h);
      }
    }
  },
});

// ------------------------------------------------------------- storage and DO
const getVolume = command({
  name: "Get-Volume",
  module: STO,
  kind: "Simulated",
  synopsis: "Shows the C: volume: size and free space.",
  params: [p.strs("DriveLetter", { position: 0 })],
  end(ctx, params) {
    const letters = (params.DriveLetter as string[] | undefined)?.map((l) => l.replace(/:$/, "").toUpperCase());
    if (letters && !letters.includes("C")) {
      ctx.writeError(ctx.error(`No MSFT_Volume objects found with property 'DriveLetter' equal to '${letters.join(", ")}'. The lab models C: only.`, { category: "ObjectNotFound", errorId: "CmdletizationQuery_NotFound_DriveLetter,Get-Volume" }));
      return;
    }
    const w = world(ctx);
    const c = hereComputer(ctx);
    const facts = deviceFacts(c);
    const managed = Boolean(deviceRecord(w, c.id));
    const free = managed ? deviceState(w, c.id, now(ctx)).freeGb : 61.2;
    const size = managed ? facts.diskGb - 1.4 : 127;
    ctx.emit(PSObject.from({ DriveLetter: "C", FriendlyName: "Windows", FileSystemType: "NTFS", DriveType: "Fixed", HealthStatus: "Healthy", OperationalStatus: "OK", SizeRemaining: Math.round(free * GB), Size: Math.round(size * GB) }, ["Microsoft.Management.Infrastructure.CimInstance#ROOT/Microsoft/Windows/Storage/MSFT_Volume"], { display: ["DriveLetter", "FriendlyName", "FileSystemType", "DriveType", "HealthStatus", "OperationalStatus", "SizeRemaining", "Size"], view: "table" }));
  },
});

const getDoPerfSnap = command({
  name: "Get-DeliveryOptimizationPerfSnap",
  module: DO,
  kind: "Simulated",
  synopsis: "Shows Delivery Optimization's cache size and download mode.",
  params: [],
  end(ctx) {
    const w = world(ctx);
    const c = hereComputer(ctx);
    const cache = deviceRecord(w, c.id) ? cacheGbOf(w, c) : 0.4;
    ctx.emit(PSObject.from({ FilesDownloaded: Math.round(cache * 37), FilesUploaded: 0, Files: Math.round(cache * 37), CacheSizeBytes: Math.round(cache * GB), DownloadMode: "LAN (1)", DownloadModeSrc: "Default", MaxCacheSizePercentage: 20 }, ["Microsoft.Management.Infrastructure.CimInstance#DeliveryOptimizationPerfSnap"], { view: "list" }));
  },
});

const deleteDoCache = command({
  name: "Delete-DeliveryOptimizationCache",
  module: DO,
  kind: "Simulated",
  synopsis: "Deletes the Delivery Optimization cache (downloaded update and app content) to free disk space.",
  params: [p.sw("Force"), p.sw("SkipFilesInUse"), p.sw("IncludePinnedFiles")],
  supportsShouldProcess: true,
  end(ctx) {
    const c = hereComputer(ctx);
    if (!ctx.shouldProcess("Delivery Optimization cache", "Delete")) return;
    cloudCall(ctx, "plain", () => ctx.rt.engine.clearDeliveryOptimizationCache(c.id, PS));
  },
});

// -------------------------------------------------------------------- restart
const restartComputer = command({
  name: "Restart-Computer",
  module: REG,
  kind: "Simulated",
  synopsis: "Restarts a computer: staged updates finish, BitLocker's reboot count runs down, automatic services start.",
  notes: "The lab won't restart NS-ADM01 (the console runs there). Use -ComputerName, or Restart-Computer inside Invoke-Command.",
  params: [p.objs("ComputerName", { position: 0, aliases: ["Cn"] }), p.sw("Force"), p.sw("Wait")],
  supportsShouldProcess: true,
  end(ctx, params) {
    const targets = params.ComputerName === undefined ? [undefined] : asArray(params.ComputerName);
    for (const t of targets) {
      const c = t === undefined || isNull(t) ? hereComputer(ctx) : targetHost(ctx, t);
      if (c.cn.toLowerCase() === "ns-adm01" && !ctx.rt.engine.systemContext()) {
        ctx.writeError(ctx.error("The lab doesn't restart NS-ADM01: the console runs there. Restart other computers with -ComputerName.", { category: "InvalidOperation", errorId: "RestartLocalRefused" }));
        continue;
      }
      if (!ctx.shouldProcess(c.cn, "Restart the computer")) continue;
      const notes = cloudCall(ctx, "plain", () => ctx.rt.engine.restartComputer(c.id, PS), { soft: true });
      if (Array.isArray(notes) && notes.length) ctx.writeVerbose(notes.join(" "));
    }
  },
});

// ------------------------------------------------------------------ dsregcmd
const dsregcmd = command({
  name: "dsregcmd",
  module: LAB,
  kind: "Simulated",
  synopsis: "Shows the device's join state (dsregcmd /status): domain joined, Microsoft Entra hybrid joined, Intune enrolled.",
  params: [p.str("Option", { position: 0 })],
  end(ctx, params) {
    const opt = toStr(params.Option ?? "").toLowerCase();
    if (opt !== "/status") {
      ctx.writeHost("Usage: dsregcmd /status");
      return;
    }
    const w = world(ctx);
    const c = hereComputer(ctx);
    const managed = Boolean(deviceRecord(w, c.id));
    const client = c.role === "Workstation" || c.role === "Laptop";
    const user = primaryUser(w, c);
    const cloud = user ? cloudUserBySource(w.entra, user.id) : undefined;
    const yes = (b: boolean) => (b ? "YES" : "NO");
    const lines = [
      "+----------------------------------------------------------------------+",
      "| Device State                                                         |",
      "+----------------------------------------------------------------------+",
      "",
      `             AzureAdJoined : ${yes(client)}`,
      "          EnterpriseJoined : NO",
      "              DomainJoined : YES",
      `                DomainName : ${w.domain.netbios}`,
      `               Device Name : ${c.dnsHostName}`,
      "",
      "+----------------------------------------------------------------------+",
      "| Device Details                                                       |",
      "+----------------------------------------------------------------------+",
      "",
      `                  DeviceId : ${client ? stableGuid(`entra-device:${c.id}`) : "(none)"}`,
      "            TpmProtected : YES",
      `          DeviceAuthStatus : ${client ? "SUCCESS" : "FAILED. Device is not joined to Microsoft Entra ID."}`,
      "",
      "+----------------------------------------------------------------------+",
      "| Tenant Details                                                       |",
      "+----------------------------------------------------------------------+",
      "",
      `                TenantName : ${w.entra.name}`,
      `                  TenantId : ${w.entra.tenantId}`,
      `                    MdmUrl : ${managed ? "https://enrollment.manage.microsoft.com/enrollmentserver/discovery.svc" : ""}`,
      "",
      "+----------------------------------------------------------------------+",
      "| User State                                                           |",
      "+----------------------------------------------------------------------+",
      "",
      `                    NgcSet : ${yes(Boolean(cloud))}`,
      `           WorkplaceJoined : NO`,
      `             AzureAdPrt : ${yes(Boolean(cloud?.accountEnabled) && client)}`,
      "",
      `Lab note: ${managed ? `${c.cn} is enrolled in Intune (last check-in ${new Date(Date.parse(deviceRecord(w, c.id)?.lastCheckIn ?? "")).toLocaleString("en-GB")}).` : `${c.cn} isn't enrolled in Intune.`}`,
    ];
    for (const l of lines) ctx.writeHost(l);
  },
});

// ----------------------------------------------------------------- lab checks
function checkObject(c: ComputerObject, r: HealthCheck, extra: Record<string, unknown>): PSObject {
  return PSObject.from({ ComputerName: c.cn, Succeeded: r.ok, ...extra, Summary: r.summary, Steps: r.steps.map((s) => `${s.ok ? "[ok]  " : "[FAIL]"} ${s.label}: ${s.detail}`) }, ["NorthstarLab.Lab.HealthCheck"], { view: "list" });
}

function deviceTarget(ctx: CmdContext, value: unknown): ComputerObject {
  if (value === undefined || isNull(value)) return hereComputer(ctx);
  const w = world(ctx);
  const name = toStr(value).trim().toLowerCase();
  const c = Object.values(w.computers).find((x) => x.cn.toLowerCase() === name || x.dnsHostName.toLowerCase() === name);
  if (!c) return ctx.terminate(ctx.error(`Cannot find a computer named '${toStr(value)}'.`, { category: "ObjectNotFound", errorId: "ComputerNotFound", target: value }));
  return c;
}

const testLabHrClient = command({
  name: "Test-LabHrClient",
  module: LAB,
  kind: "Simulated",
  synopsis: "Runs the Northstar HR Client's connection check on a managed device, as if the user opened it. Recorded in the audit log.",
  examples: [{ code: "Test-LabHrClient -ComputerName NS-LT-0042", remarks: "Shows which step fails: app installed, server URL configured, the connection." }],
  params: [p.str("ComputerName", { position: 0 })],
  end(ctx, params) {
    const c = deviceTarget(ctx, params.ComputerName);
    const r = cloudCall(ctx, "plain", () => ctx.rt.engine.testHrClient(c.id, PS));
    if (r) ctx.emit(checkObject(c, r, { ServerUrl: r.url ?? "", ExpectedUrl: HR_URL }));
  },
});

const testLabPrint = command({
  name: "Test-LabPrint",
  module: LAB,
  kind: "Simulated",
  synopsis: "Sends a test page from a device: printer mapped, local Print Spooler, connection to the print server, queue. Recorded in the audit log.",
  params: [p.str("ComputerName", { position: 0 }), p.str("Printer")],
  end(ctx, params) {
    const c = deviceTarget(ctx, params.ComputerName);
    const r = cloudCall(ctx, "plain", () => ctx.rt.engine.testPrint(c.id, params.Printer === undefined ? undefined : toStr(params.Printer), PS));
    if (r) ctx.emit(checkObject(c, r, { DeviceReady: r.deviceReady }));
  },
});

export const ENDPOINT_COMMANDS: CommandDef[] = [
  getItemProperty,
  getItemPropertyValue,
  setItemProperty,
  newItemProperty,
  removeItemProperty,
  getBitLockerVolume,
  resumeBitLocker,
  suspendBitLocker,
  getMpComputerStatus,
  updateMpSignature,
  startMpScan,
  setMpPreference,
  getPrinter,
  addPrinter,
  removePrinter,
  getCimInstance,
  getHotFix,
  getVolume,
  getDoPerfSnap,
  deleteDoCache,
  restartComputer,
  dsregcmd,
  testLabHrClient,
  testLabPrint,
];

