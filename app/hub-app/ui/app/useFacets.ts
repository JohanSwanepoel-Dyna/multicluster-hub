import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { WINDOWS, type Facets } from "./logic/model";

const list = (v: string | null) => (v ? v.split(",").filter(Boolean) : []);

/** Facets live in the URL (?cluster=a,b&severity=ERROR&category=Kubernetes&window=7d): shareable and kept across navigation. */
export function useFacets() {
  const [params, setParams] = useSearchParams();
  const win = params.get("window") ?? "all";
  const facets: Facets = useMemo(
    () => ({ clusters: list(params.get("cluster")), severities: list(params.get("severity")), categories: list(params.get("category")), apps: list(params.get("app")), window: win in WINDOWS ? win : "all" }),
    [params, win],
  );
  const PARAM = { clusters: "cluster", severities: "severity", categories: "category", apps: "app" } as const;

  const toggle = (dim: keyof typeof PARAM, value: string) => {
    const cur = facets[dim];
    const next = cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value];
    const p = new URLSearchParams(params);
    if (next.length) p.set(PARAM[dim], next.join(","));
    else p.delete(PARAM[dim]);
    setParams(p, { replace: true });
  };
  const setWindow = (k: string) => {
    const p = new URLSearchParams(params);
    if (k === "all") p.delete("window");
    else p.set("window", k);
    setParams(p, { replace: true });
  };
  const clear = () => setParams(new URLSearchParams(), { replace: true });
  const active = facets.clusters.length + facets.severities.length + facets.categories.length + facets.apps.length + (facets.window !== "all" ? 1 : 0);

  /** An in-app link that keeps the current facets; `set` replaces a facet (a click on a tile means "just this one"). */
  const to = (path: string, set: Record<string, string | null> = {}) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(set)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    const s = p.toString();
    return s ? `${path}?${s}` : path;
  };
  return { facets, toggle, setWindow, clear, active, to };
}
