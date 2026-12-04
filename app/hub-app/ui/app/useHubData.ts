import { useMemo } from "react";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { activeClusters, type Snapshot } from "./logic/model";
import * as Q from "./logic/queries";
import * as M from "./logic/mapRows";

/** Runs every query once and assembles a Snapshot. Environments appear and disappear with the data. */
export function useHubData() {
  const clusters = useDql({ query: Q.Q_CLUSTERS });
  const problems = useDql({ query: Q.Q_PROBLEMS });
  const security = useDql({ query: Q.Q_SECURITY });
  const vulns = useDql({ query: Q.Q_VULNS, maxResultRecords: 5000 });
  const hostsS = useDql({ query: Q.Q_HOSTS_SUMMARY });
  const hostsB = useDql({ query: Q.Q_HOSTS_LIST });
  const svcS = useDql({ query: Q.Q_SERVICES_SUMMARY });
  const svcB = useDql({ query: Q.Q_SERVICES_LIST });
  const synS = useDql({ query: Q.Q_SYNTHETIC_SUMMARY });
  const synB = useDql({ query: Q.Q_SYNTHETIC_LIST });
  const k8s = useDql({ query: Q.Q_K8S_SUMMARY });
  const homes = useDql({ query: Q.Q_HOMES });

  const all = { clusters, problems, security, vulns, hostsS, hostsB, svcS, svcB, synS, synB, k8s, homes };
  const list = Object.entries(all);
  const isLoading = list.some(([, q]) => q.isLoading);
  const failed = list.filter(([, q]) => q.error).map(([name, q]) => ({ name, message: q.error?.message ?? "unknown error" }));
  const ready = list.every(([, q]) => !!q.data);

  const snapshot: Snapshot | null = useMemo(() => {
    if (!ready) return null;
    return {
      now: Date.now(),
      clusters: activeClusters(M.toClusters(clusters.data?.records, homes.data?.records)),
      problems: M.toProblems(problems.data?.records),
      security: M.toSecurity(security.data?.records),
      vulns: M.toVulns(vulns.data?.records),
      hosts: { summary: M.toSummary(hostsS.data?.records), rows: M.toHosts(hostsB.data?.records) },
      services: { summary: M.toSummary(svcS.data?.records), rows: M.toServices(svcB.data?.records) },
      synthetic: { summary: M.toSummary(synS.data?.records), rows: M.toSynthetic(synB.data?.records) },
      k8s: { summary: M.toSummary(k8s.data?.records) },
    };
  }, [ready, clusters.data, problems.data, security.data, vulns.data, hostsS.data, hostsB.data, svcS.data, svcB.data, synS.data, synB.data, k8s.data, homes.data]);

  const refetch = () => list.forEach(([, q]) => void q.refetch());
  return { snapshot, isLoading, failed, refetch };
}
