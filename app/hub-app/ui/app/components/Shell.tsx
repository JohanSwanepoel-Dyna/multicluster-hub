import React from "react";
import { FacetPanel } from "./FacetPanel";

/** Full-width page: facet sidebar on the left and content on the right, each scrolling on its own. */
export const Shell = ({ children }: { children: React.ReactNode }) => (
  <div style={{ padding: "16px 24px", display: "flex", gap: 32, height: "calc(100vh - 64px)", boxSizing: "border-box", overflow: "hidden" }}>
    <aside style={{ flex: "0 0 240px", overflowY: "auto", height: "100%" }}>
      <FacetPanel />
    </aside>
    <main style={{ flex: 1, minWidth: 0, height: "100%", overflowY: "auto" }}>{children}</main>
  </div>
);
