import { useEffect, useState } from "react";

/** Fetch a JSON file from /data. `null` while loading, `false` when the file is missing. */
export function useData<T>(name: string): T | null | false {
  const [d, setD] = useState<T | null | false>(null);
  useEffect(() => {
    let live = true;
    fetch(`/data/${name}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => live && setD(j as T))
      .catch(() => live && setD(false));
    return () => { live = false; };
  }, [name]);
  return d;
}

export const short = (a: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

export function kst(iso: string | null | undefined) {
  if (!iso) return "–";
  const d = new Date(iso);
  return d.toLocaleString("en-US", { timeZone: "UTC", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + " UTC";
}

export function dur(sec: number | null | undefined) {
  if (sec === null || sec === undefined) return "–";
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
  return `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m`;
}
