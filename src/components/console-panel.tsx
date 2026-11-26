import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { EraserIcon, PanelBottomCloseIcon } from "lucide-react";
import { LiveStatus } from "@/components/live-status";
import { useAppShortcut, useShortcutScope } from "@/components/shortcut-provider";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/lab-format";
import { useUiStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { TranscriptLine } from "@/ps/session";
import { session, useSessionVersion, useWorld } from "@/state/lab";

// The console is a fixed dark surface in both themes; every colour below
// clears 4.5:1 against its background.
const LINE_CLASS: Record<TranscriptLine["kind"], string> = {
  command: "text-[#f4f4f5]",
  output: "text-[#d4d4d8]",
  host: "text-[#d4d4d8]",
  error: "text-[#fca5a5]",
  warning: "text-[#fde047]",
  verbose: "text-[#7dd3fc]",
  info: "text-[#d4d4d8]",
  system: "text-[#a1a1aa]",
};

// Write-Host colours, lifted where needed so they stay readable on the dark surface.
const HOST_FG: Record<string, string> = {
  black: "#a1a1aa",
  darkblue: "#93c5fd",
  darkgreen: "#86efac",
  darkcyan: "#67e8f9",
  darkred: "#fca5a5",
  darkmagenta: "#f0abfc",
  darkyellow: "#fde68a",
  gray: "#d4d4d8",
  darkgray: "#a1a1aa",
  blue: "#93c5fd",
  green: "#4ade80",
  cyan: "#22d3ee",
  red: "#f87171",
  magenta: "#e879f9",
  yellow: "#facc15",
  white: "#ffffff",
};

const HOST_BG: Record<string, [string, string]> = {
  black: ["#000000", "#ffffff"],
  darkblue: ["#1e3a8a", "#ffffff"],
  darkgreen: ["#14532d", "#ffffff"],
  darkcyan: ["#164e63", "#ffffff"],
  darkred: ["#7f1d1d", "#ffffff"],
  darkmagenta: ["#701a75", "#ffffff"],
  darkyellow: ["#713f12", "#ffffff"],
  gray: ["#d4d4d8", "#09090b"],
  darkgray: ["#3f3f46", "#ffffff"],
  blue: ["#1d4ed8", "#ffffff"],
  green: ["#15803d", "#ffffff"],
  cyan: ["#0e7490", "#ffffff"],
  red: ["#b91c1c", "#ffffff"],
  magenta: ["#a21caf", "#ffffff"],
  yellow: ["#facc15", "#09090b"],
  white: ["#ffffff", "#09090b"],
};

function hostStyle(line: TranscriptLine): CSSProperties | undefined {
  const bg = line.bg ? HOST_BG[line.bg.toLowerCase()] : undefined;
  if (bg) return { backgroundColor: bg[0], color: bg[1] };
  const fg = line.fg ? HOST_FG[line.fg.toLowerCase()] : undefined;
  return fg ? { color: fg } : undefined;
}

interface Completion {
  prefix: string;
  suffix: string;
  matches: string[];
  index: number;
}

export function ConsolePanel({ titleId, variant, onMinimize }: { titleId: string; variant: "dock" | "page"; onMinimize?: () => void }) {
  const version = useSessionVersion();
  useWorld(); // the prompt shows the acting persona's account
  const focusSeq = useUiStore((s) => s.consoleFocusSeq);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const historyPos = useRef<number | null>(null);
  const draft = useRef("");
  const completion = useRef<Completion | null>(null);
  const runCount = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const scope = useShortcutScope(`console-${variant}`);
  const inputId = useId();
  const hintId = useId();

  useEffect(() => {
    if (focusSeq > 0) inputRef.current?.focus();
  }, [focusSeq]);

  useLayoutEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [version, pending.length]);

  // Format tables to the console's width in characters, like a real host.
  useEffect(() => {
    const el = outputRef.current;
    const measure = measureRef.current;
    if (!el || !measure) return;
    const update = () => {
      const charWidth = measure.getBoundingClientRect().width / 10 || 7.8;
      session.setWidth((el.clientWidth - 28) / charWidth);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const setLine = (text: string, caret = text.length) => {
    setInput(text);
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(caret, caret));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const line = input;
    completion.current = null;
    historyPos.current = null;
    const full = [...pending, line].join("\n");
    if (line.trim() !== "" && session.needsMoreInput(full)) {
      setPending([...pending, line]);
      setInput("");
      return;
    }
    setPending([]);
    setInput("");
    const lastId = session.lines.at(-1)?.id ?? 0;
    const result = session.run(full);
    if (!full.trim()) return;
    runCount.current += 1;
    const firstError = session.lines.find((l) => l.id > lastId && l.kind === "error")?.text;
    setStatus(
      firstError
        ? `Command ${runCount.current} reported ${plural(result.errorCount, "error")}: ${firstError}`
        : `Command ${runCount.current} finished with ${plural(result.outputCount, "result")}.`,
    );
  };

  const recall = (direction: -1 | 1) => {
    const history = session.history;
    if (history.length === 0) return;
    if (historyPos.current === null) {
      if (direction === 1) return;
      draft.current = input;
      historyPos.current = history.length - 1;
    } else {
      const next = historyPos.current + direction;
      if (next >= history.length) {
        historyPos.current = null;
        setLine(draft.current);
        return;
      }
      historyPos.current = Math.max(0, next);
    }
    completion.current = null;
    setLine(history[historyPos.current]);
  };

  const complete = () => {
    const el = inputRef.current;
    if (!el) return;
    let state = completion.current;
    if (!state) {
      const cursor = el.selectionStart ?? input.length;
      const result = session.complete(input, cursor);
      if (result.matches.length === 0) {
        setStatus("No completions.");
        return;
      }
      state = { prefix: input.slice(0, result.start), suffix: input.slice(result.end), matches: result.matches, index: -1 };
    }
    state.index = (state.index + 1) % state.matches.length;
    completion.current = state;
    const match = state.matches[state.index];
    setLine(state.prefix + match + state.suffix, state.prefix.length + match.length);
    if (state.matches.length > 1) setStatus(`${match}, ${state.index + 1} of ${state.matches.length}`);
  };

  useAppShortcut("up", () => recall(-1), { scope, enableOnFormTags: true, allowRepeat: true });
  useAppShortcut("down", () => recall(1), { scope, enableOnFormTags: true, allowRepeat: true });
  // Tab completes only while there's text, so an empty prompt never traps focus.
  useAppShortcut("tab", complete, { scope, enableOnFormTags: true, enabled: input.trim().length > 0 });
  useAppShortcut(
    "escape",
    () => {
      completion.current = null;
      historyPos.current = null;
      if (input) setInput("");
      else if (pending.length) setPending([]);
    },
    { scope, enableOnFormTags: true },
  );

  const prompt = pending.length > 0 ? ">> " : session.prompt();
  const lines = session.lines;

  return (
    <div className="ns-console flex h-full min-h-0 flex-col bg-[#0e1116] text-[13px] leading-5 text-[#e4e4e7]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/10 px-3 py-1.5">
        <h2 id={titleId} className="font-sans text-sm font-semibold text-white">
          PowerShell
        </h2>
        <p className="min-w-0 flex-1 font-sans text-xs text-[#a1a1aa]">
          Northstar interpreter · PowerShell language subset · directory, shares and tickets simulated
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 font-sans text-[#e4e4e7] hover:bg-white/10 hover:text-white"
          onClick={() => {
            session.clear();
            inputRef.current?.focus();
          }}
        >
          <EraserIcon aria-hidden="true" />
          Clear
        </Button>
        {onMinimize && (
          <Button type="button" variant="ghost" size="sm" className="h-7 font-sans text-[#e4e4e7] hover:bg-white/10 hover:text-white" onClick={onMinimize}>
            <PanelBottomCloseIcon aria-hidden="true" />
            Hide console
          </Button>
        )}
      </div>
      <div ref={outputRef} role="region" aria-label="Console output" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#5eead4]">
        <span ref={measureRef} aria-hidden="true" className="invisible absolute whitespace-pre">
          MMMMMMMMMM
        </span>
        {lines.map((line) => (
          <div key={line.id} className={cn("break-words whitespace-pre-wrap", LINE_CLASS[line.kind])} style={line.kind === "host" ? hostStyle(line) : undefined}>
            {line.prompt && <span className="text-[#5eead4]">{line.prompt}</span>}
            {line.text || "\u00a0"}
          </div>
        ))}
        {pending.map((text, i) => (
          <div key={`pending-${i}`} className="break-words whitespace-pre-wrap text-[#f4f4f5]">
            <span className="text-[#5eead4]">{i === 0 ? session.prompt() : ">> "}</span>
            {text || "\u00a0"}
          </div>
        ))}
      </div>
      <form
        onSubmit={submit}
        {...scope.bindings}
        className="flex items-baseline border-t border-white/10 px-3 py-1.5 focus-within:ring-2 focus-within:ring-inset focus-within:ring-[#5eead4]"
      >
        <label htmlFor={inputId} className="shrink-0 whitespace-pre text-[#5eead4]">
          {prompt}
          <span className="sr-only"> PowerShell command</span>
        </label>
        <input
          id={inputId}
          ref={inputRef}
          value={input}
          onChange={(event) => {
            completion.current = null;
            historyPos.current = null;
            setInput(event.target.value);
          }}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={hintId}
          className="min-w-0 flex-1 bg-transparent text-[#f4f4f5] caret-[#5eead4] outline-none"
        />
      </form>
      <p id={hintId} className="px-3 pb-1.5 font-sans text-[11px] text-[#a1a1aa]">
        Enter runs · Tab completes · ↑ ↓ history · Esc clears the line
      </p>
      <LiveStatus>{status}</LiveStatus>
    </div>
  );
}
