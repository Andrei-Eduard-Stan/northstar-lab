import { create } from "zustand";

// UI state shared across routes: the docked console, the directory selection
// (so other pages can open an object in the directory) and app-wide
// screen-reader announcements. Lab data itself lives in the LabEngine.

export interface DirectorySelection {
  containerId: string;
  objectId: string | null;
}

interface UiState {
  consoleOpen: boolean;
  consoleHeight: number;
  consoleFocusSeq: number;
  announcement: string;
  announceSeq: number;
  directory: DirectorySelection;
  /** Computer selected on the Infrastructure page. */
  infraComputerId: string | null;
  setConsoleOpen: (open: boolean) => void;
  setConsoleHeight: (height: number) => void;
  focusConsole: () => void;
  announce: (text: string) => void;
  selectContainer: (containerId: string) => void;
  selectObject: (objectId: string | null) => void;
  showInDirectory: (objectId: string, containerId: string) => void;
  showInInfrastructure: (computerId: string | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  consoleOpen: typeof window === "undefined" ? true : window.innerWidth >= 768,
  consoleHeight: 280,
  consoleFocusSeq: 0,
  announcement: "",
  announceSeq: 0,
  directory: { containerId: "ou-staff", objectId: null },
  setConsoleOpen: (consoleOpen) => set({ consoleOpen }),
  setConsoleHeight: (consoleHeight) => set({ consoleHeight }),
  focusConsole: () => set((s) => ({ consoleOpen: true, consoleFocusSeq: s.consoleFocusSeq + 1 })),
  // Identical consecutive messages must still change the live region's text.
  announce: (text) =>
    set((s) => {
      const seq = s.announceSeq + 1;
      const same = s.announcement.replace(/ \(\d+\)$/, "") === text;
      return { announceSeq: seq, announcement: same ? `${text} (${seq})` : text };
    }),
  selectContainer: (containerId) => set({ directory: { containerId, objectId: null } }),
  selectObject: (objectId) => set((s) => ({ directory: { ...s.directory, objectId } })),
  showInDirectory: (objectId, containerId) => set({ directory: { containerId, objectId } }),
  infraComputerId: null,
  showInInfrastructure: (infraComputerId) => set({ infraComputerId }),
}));
