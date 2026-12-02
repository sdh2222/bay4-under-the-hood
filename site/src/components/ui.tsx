import { useState } from "react";
import { SEVERITY_LABEL, type Severity } from "@bay4/lzcheck";

/** Filled accent for high, outlined accent for unchecked/medium, grey for the rest (no red/green). */
export const sevClass = (s: Severity | null) =>
  s === "high" ? "chip on" : s === "unknown" || s === "medium" ? "chip accent" : "chip off";

export function Sev({ s }: { s: Severity | null }) {
  return <span className={sevClass(s)}>{s ? SEVERITY_LABEL[s] : "Pass"}</span>;
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn ghost small"
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}
