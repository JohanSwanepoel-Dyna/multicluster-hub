import React, { createContext, useContext } from "react";
import { useHubData } from "./useHubData";

type Hub = ReturnType<typeof useHubData>;
const Ctx = createContext<Hub | null>(null);

/** Runs the queries once for the whole app; every page and the facet sidebar read the same snapshot. */
export const HubDataProvider = ({ children }: { children: React.ReactNode }) => {
  const hub = useHubData();
  return <Ctx.Provider value={hub}>{children}</Ctx.Provider>;
};
/** Home link per environment, so a link that only reaches the environment can say so. */
export const useHomes = (): Record<string, string | null> => {
  const { snapshot } = useHub();
  return Object.fromEntries((snapshot?.clusters ?? []).map((c) => [c.cluster, c.homeLink]));
};
export const useHub = (): Hub => {
  const v = useContext(Ctx);
  if (!v) throw new Error("useHub outside HubDataProvider");
  return v;
};
