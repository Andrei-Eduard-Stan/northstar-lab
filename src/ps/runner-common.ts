// Shared by the device script and scheduled task runners.

/** The message of an error as the console rendered it (the last "| message" line of a positioned error, or "Command: message"). */
export function errorMessage(rendered: string): string {
  const lines = rendered.split("\n").filter((l) => l.trim() !== "");
  const last = lines.at(-1) ?? "";
  if (lines.length > 1 && /^\s*\|\s/.test(last)) return last.replace(/^\s*\|\s?/, "").trim();
  return (lines[0] ?? "").replace(/^[A-Za-z][\w-]*:\s+/, "").trim();
}
