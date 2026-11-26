import { useEffect, useState, type CSSProperties } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { motion } from "motion/react";
import { HardDriveIcon, MonitorIcon, MoonIcon, SunIcon, TerminalSquareIcon, TriangleAlertIcon } from "lucide-react";
import { ConsolePanel } from "@/components/console-panel";
import { LiveStatus } from "@/components/live-status";
import { ActiveExerciseBanner } from "@/components/learn/active-banner";
import { NorthstarMark } from "@/components/northstar-mark";
import { useAppShortcut } from "@/components/shortcut-provider";
import { SimulatorInfo } from "@/components/simulator-info";
import { Splitter } from "@/components/splitter";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Toaster } from "@/components/ui/sonner";
import { PERSONAS, type PersonaId } from "@/lab/permissions";
import { APP_STORAGE_PREFIX } from "@/lab/storage";
import { formatDateTime } from "@/lib/lab-format";
import { useUiStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { routes } from "@/routes";
import { engine, setPersona, useWorkspaceVersion, useWorld, workspace } from "@/state/lab";
import { setThemeMode, useTheme, type ThemeMode } from "@/state/theme";

const IS_MAC = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
const CONSOLE_KEY = IS_MAC ? "⌘`" : "Ctrl+`";

function PersonaSelect() {
  useWorld();
  const announce = useUiStore((s) => s.announce);
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor="persona-select" className="sr-only text-xs font-normal whitespace-nowrap text-muted-foreground 2xl:not-sr-only">
        Acting as
      </Label>
      <Select
        value={engine.personaId}
        onValueChange={(value) => {
          setPersona(value as PersonaId);
          const persona = PERSONAS.find((p) => p.id === value);
          if (persona) announce(`Now acting as ${persona.label} (${persona.sam}).`);
        }}
      >
        <SelectTrigger id="persona-select" size="sm" className="h-8">
          <SelectValue>{PERSONAS.find((p) => p.id === engine.personaId)?.label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {PERSONAS.map((persona) => (
            <SelectItem key={persona.id} value={persona.id}>
              {persona.label} · <span className="ns-mono text-xs">{persona.sam}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const THEME_ICON = { light: SunIcon, dark: MoonIcon, system: MonitorIcon } as const;

function ThemeMenu() {
  const { mode } = useTheme();
  const Icon = THEME_ICON[mode];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8" aria-label={`Theme: ${mode}`}>
          <Icon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={mode} onValueChange={(value) => setThemeMode(value as ThemeMode)}>
          <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function storageUsageKb(): number | null {
  try {
    const ls = globalThis.localStorage;
    let chars = 0;
    for (let i = 0; i < ls.length; i += 1) {
      const key = ls.key(i);
      if (key?.startsWith(APP_STORAGE_PREFIX)) chars += key.length + (ls.getItem(key)?.length ?? 0);
    }
    return Math.round(chars / 1024);
  } catch {
    return null;
  }
}

function StorageNote() {
  const [usage, setUsage] = useState<number | null>(null);
  return (
    <Popover onOpenChange={(open) => open && setUsage(storageUsageKb())}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-6 gap-1.5 px-1.5 text-xs font-normal">
          <HardDriveIcon aria-hidden="true" className="size-3.5" />
          Stored in this browser
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 text-sm">
        <p className="font-medium">Stored in this browser</p>
        <ul className="mt-2 list-disc space-y-1 pl-4 text-muted-foreground">
          <li>The lab (directory, tickets, audit log), snapshots, C:\Lab scripts and console history are saved in this browser's local storage.</li>
          <li>Not shared with other people and not synced to other browsers or devices.</li>
          <li>Visible to anyone using this browser profile.</li>
          <li>Removed if this browser's site data is cleared.</li>
        </ul>
        {usage !== null && <p className="mt-2 text-muted-foreground">Currently using about {usage.toLocaleString("en-GB")} KB.</p>}
      </PopoverContent>
    </Popover>
  );
}

function SaveWarnings() {
  const world = useWorld();
  useWorkspaceVersion();
  const save = engine.saveState;
  const files = workspace.status;
  const warnings: string[] = [];
  if (save.status === "error") warnings.push(`Your latest lab changes couldn't be saved in this browser (${save.message}). Keep this page open to avoid losing them; deleting snapshots frees space.`);
  if (save.status === "blocked") warnings.push("Saved lab data couldn't be loaded, so changes stay in this tab only. Reset the lab in Lab Control to start saving again.");
  if (save.status === "unavailable") warnings.push("Browser storage isn't available, so lab changes stay in this tab only.");
  if (files.status === "error") warnings.push(`C:\\Lab scripts: ${files.message}`);
  const offset = world.clockOffsetMs;
  return (
    <>
      {offset > 0 && (
        <span className="text-xs">
          Lab clock {formatDateTime(engine.now())} (advanced {Math.round(offset / 3_600_000).toLocaleString("en-GB")} h)
        </span>
      )}
      {warnings.length > 0 && (
        <div role="alert" className="flex min-w-0 flex-1 flex-col gap-0.5">
          {warnings.map((text) => (
            <p key={text} className="flex items-start gap-1.5 text-xs font-medium text-red-800 dark:text-red-300">
              <TriangleAlertIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
              {text}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

export function AppShell() {
  const { pathname } = useLocation();
  const consoleOpen = useUiStore((s) => s.consoleOpen);
  const consoleHeight = useUiStore((s) => s.consoleHeight);
  const setConsoleHeight = useUiStore((s) => s.setConsoleHeight);
  const setConsoleOpen = useUiStore((s) => s.setConsoleOpen);
  const focusConsole = useUiStore((s) => s.focusConsole);
  const announcement = useUiStore((s) => s.announcement);
  const { effective } = useTheme();
  const onTerminalPage = pathname.startsWith("/terminal");
  const [maxDock, setMaxDock] = useState(() => (typeof window === "undefined" ? 600 : Math.max(220, window.innerHeight - 240)));

  // Background jobs on lab time (the Entra Connect scheduler) run while the app is open.
  useEffect(() => {
    const timer = window.setInterval(() => {
      try {
        engine.runDueJobs();
      } catch {
        // A failed background cycle is recorded in the lab itself; never interrupt the UI.
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onResize = () => setMaxDock(Math.max(220, window.innerHeight - 240));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const toggleConsole = () => {
    if (consoleOpen) setConsoleOpen(false);
    else focusConsole();
  };
  useAppShortcut("mod+`", toggleConsole, { description: "Show or hide the PowerShell console", enabled: !onTerminalPage, enableOnFormTags: true });

  const navRoutes = routes.filter((r) => r.label);
  const dockHeight = Math.min(consoleHeight, maxDock);

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground md:h-dvh md:min-h-0 md:overflow-hidden">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:ring-2 focus:ring-ring"
      >
        Skip to main content
      </a>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-card px-3 py-2 md:px-4">
        <Link to="/" className="flex items-center gap-2 rounded-md font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <NorthstarMark className="size-6" />
          Northstar Labs
        </Link>
        <nav aria-label="Primary" className="order-3 w-full md:order-none md:w-auto">
          <ul className="flex flex-wrap items-center gap-1">
            {navRoutes.map((route) => {
              const Icon = route.icon;
              return (
                <li key={route.path}>
                  <NavLink
                    to={route.path}
                    end={route.path === "/"}
                    className={({ isActive }) =>
                      cn(
                        "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isActive ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                      )
                    }
                  >
                    {Icon && <Icon aria-hidden="true" className="size-4" />}
                    {route.label}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <PersonaSelect />
          {!onTerminalPage && (
            <Button variant="outline" size="sm" className="h-8" aria-pressed={consoleOpen} onClick={toggleConsole}>
              <TerminalSquareIcon aria-hidden="true" />
              Console
              <Kbd className="hidden sm:inline-flex">{CONSOLE_KEY}</Kbd>
            </Button>
          )}
          <SimulatorInfo />
          <ThemeMenu />
        </div>
      </header>
      <ActiveExerciseBanner />
      <main id="main-content" tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none md:overflow-y-auto">
        {/* Entrance-only animation keyed on the route. */}
        <motion.div
          key={pathname}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.15, ease: "easeOut" }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <Outlet />
        </motion.div>
      </main>
      {!onTerminalPage && consoleOpen && (
        <>
          <Splitter
            orientation="horizontal"
            value={dockHeight}
            min={140}
            max={maxDock}
            onChange={setConsoleHeight}
            label="Resize console"
            controls="console-dock"
            className="hidden md:block"
          />
          <section
            id="console-dock"
            aria-labelledby="console-dock-title"
            className="flex h-[60vh] shrink-0 flex-col md:h-[var(--dock-h)]"
            style={{ "--dock-h": `${dockHeight}px` } as CSSProperties}
          >
            <ConsolePanel variant="dock" titleId="console-dock-title" onMinimize={() => setConsoleOpen(false)} />
          </section>
        </>
      )}
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-card px-2 py-1 md:px-3">
        <StorageNote />
        <SaveWarnings />
      </footer>
      <Toaster theme={effective} />
      <LiveStatus>{announcement}</LiveStatus>
    </div>
  );
}

export default AppShell;
