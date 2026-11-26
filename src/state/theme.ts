// Light / dark / system theme: toggles .dark or .light on <html> so both the
// token mirror in index.css and Tailwind's dark: variant follow the choice.

import { useSyncExternalStore } from "react";
import { APP_STORAGE_PREFIX } from "@/lab/storage";

export type ThemeMode = "light" | "dark" | "system";

const KEY = `${APP_STORAGE_PREFIX}:theme`;
const listeners = new Set<() => void>();
const media = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function readMode(): ThemeMode {
  try {
    const value = globalThis.localStorage?.getItem(KEY);
    if (value === "light" || value === "dark" || value === "system") return value;
  } catch {
    // Fall back to the system theme.
  }
  return "system";
}

let mode: ThemeMode = readMode();

function effective(): "light" | "dark" {
  if (mode === "system") return media?.matches ? "dark" : "light";
  return mode;
}

function apply() {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const value = effective();
  root.classList.toggle("dark", value === "dark");
  root.classList.toggle("light", value === "light");
  root.style.colorScheme = value;
  for (const listener of [...listeners]) listener();
}

export function setThemeMode(next: ThemeMode) {
  mode = next;
  try {
    globalThis.localStorage?.setItem(KEY, next);
  } catch {
    // The choice still applies until the page is reloaded.
  }
  apply();
}

media?.addEventListener("change", () => {
  if (mode === "system") apply();
});
apply();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): { mode: ThemeMode; effective: "light" | "dark" } {
  const snapshot = useSyncExternalStore(subscribe, () => `${mode}|${effective()}`);
  const [m, e] = snapshot.split("|");
  return { mode: m as ThemeMode, effective: e as "light" | "dark" };
}
