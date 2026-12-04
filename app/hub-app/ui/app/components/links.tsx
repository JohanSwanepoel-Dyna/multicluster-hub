import React from "react";
import { Link as RouterLink } from "react-router-dom";
import { ExternalLink, Link, Text } from "@dynatrace/strato-components/typography";
import { useHomes } from "../HubData";

/** Short on purpose: the row already names the environment. "Environment" marks a link that only reaches the environment, not the entity. */
export const SourceLink = ({ url, cluster, what }: { url: string | null; cluster: string; what: string }) => {
  const homes = useHomes();
  if (!url) return <Text>No link available</Text>;
  const environmentOnly = url === homes[cluster];
  return (
    <ExternalLink href={url} aria-label={environmentOnly ? `Open environment ${cluster}` : `Open ${what} in ${cluster}`}>
      {environmentOnly ? "Environment" : "Open"}
    </ExternalLink>
  );
};

/** An in-app link in Strato's theme-aware link style (the router's own anchor falls back to the browser's blue, unreadable in dark mode). */
export const AppLink = ({ to, children }: { to: string; children: React.ReactNode }) => (
  <Link as={RouterLink} to={to}>{children}</Link>
);
