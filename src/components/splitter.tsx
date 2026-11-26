import { useRef } from "react";
import { useAppShortcut, useShortcutScope } from "@/components/shortcut-provider";
import { cn } from "@/lib/utils";

interface SplitterProps {
  /** horizontal: a bar above a panel, resizing its height. vertical: a bar left of a panel, resizing its width. */
  orientation: "horizontal" | "vertical";
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  label: string;
  controls: string;
  className?: string;
}

const STEP = 32;

/** Pointer-draggable, keyboard-operable (arrows, Home, End) panel divider. */
export function Splitter({ orientation, value, min, max, onChange, label, controls, className }: SplitterProps) {
  const scope = useShortcutScope(`splitter-${controls}`);
  const drag = useRef<{ start: number; startValue: number } | null>(null);
  const clamp = (next: number) => Math.round(Math.min(max, Math.max(min, next)));
  const grow = orientation === "horizontal" ? "up" : "left";
  const shrink = orientation === "horizontal" ? "down" : "right";
  useAppShortcut(grow, () => onChange(clamp(value + STEP)), { scope, allowRepeat: true });
  useAppShortcut(shrink, () => onChange(clamp(value - STEP)), { scope, allowRepeat: true });
  useAppShortcut("home", () => onChange(min), { scope });
  useAppShortcut("end", () => onChange(max), { scope });

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-controls={controls}
      aria-orientation={orientation}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      {...scope.bindings}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { start: orientation === "horizontal" ? event.clientY : event.clientX, startValue: value };
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const position = orientation === "horizontal" ? event.clientY : event.clientX;
        onChange(clamp(drag.current.startValue + (drag.current.start - position)));
      }}
      onPointerUp={(event) => {
        drag.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      className={cn(
        "relative z-10 shrink-0 touch-none bg-border outline-none transition-colors hover:bg-primary/60 focus-visible:bg-primary",
        "before:absolute before:content-['']",
        orientation === "horizontal"
          ? "h-1 w-full cursor-row-resize before:inset-x-0 before:-inset-y-1.5"
          : "h-full w-1 cursor-col-resize before:inset-y-0 before:-inset-x-1.5",
        className,
      )}
    />
  );
}
