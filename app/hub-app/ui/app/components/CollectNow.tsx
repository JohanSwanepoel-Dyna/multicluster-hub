import React, { useEffect, useState } from "react";
import { Button } from "@dynatrace/strato-components/buttons";
import { ProgressCircle } from "@dynatrace/strato-components/content";
import { Text } from "@dynatrace/strato-components/typography";
import { workflowsClient, executionsClient, isClientRequestError } from "@dynatrace-sdk/client-automation";
import { useHub } from "../HubData";

// Found by title, so no workflow id is stored in the app (the repository is public).
const WORKFLOW_TITLE = "Multi-cluster hub: collector";
// Business events become queryable a little after the run ends: reload until they show, give up after this long.
const RELOAD_EVERY_MS = 5_000;
const GIVE_UP_AFTER_MS = 150_000;

/** Runs one call and says which step failed, with the server's own reason (a 403 names the missing permission). */
async function step<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (isClientRequestError(e)) {
      const body = e.body as { error?: { message?: string; details?: { errorMessage?: string } } } | undefined;
      const detail = body?.error?.details?.errorMessage ?? body?.error?.message ?? e.message;
      throw new Error(`${what} failed (${e.response.status}): ${detail}`, { cause: e });
    }
    throw e;
  }
}

type Phase = { kind: "idle" } | { kind: "running" } | { kind: "loading"; since: number } | { kind: "error"; message: string };

/** Starts the collector workflow now instead of waiting for the 15-minute schedule, then reloads until the new data shows. */
export const CollectNow = () => {
  const { snapshot, refetch } = useHub();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  // While waiting for the new data: reload every few seconds. Done when an environment has a run newer than the click.
  const newest = Math.max(0, ...(snapshot?.clusters ?? []).map((c) => c.runTs));
  useEffect(() => {
    if (phase.kind !== "loading") return;
    if (newest >= phase.since) {
      setPhase({ kind: "idle" });
      return;
    }
    const again = window.setInterval(refetch, RELOAD_EVERY_MS);
    const stop = window.setTimeout(() => setPhase({ kind: "error", message: "The run finished but its data has not arrived yet. Reload in a minute." }), GIVE_UP_AFTER_MS);
    return () => {
      window.clearInterval(again);
      window.clearTimeout(stop);
    };
  }, [phase, newest, refetch]);

  const start = async () => {
    const since = Date.now() - 2000; // the collector stamps its run a moment after the click
    setPhase({ kind: "running" });
    try {
      const found = await step("Looking up the collector workflow", () => workflowsClient.getWorkflows({ search: WORKFLOW_TITLE }));
      const wf = found.results.filter((w) => w.title === WORKFLOW_TITLE);
      if (wf.length !== 1) throw new Error(wf.length === 0 ? "The collector workflow was not found." : "More than one collector workflow has this title.");
      const exec = await step("Starting the collector", () => workflowsClient.runWorkflow({ id: wf[0].id, body: {} }));
      let state = exec.state as string;
      for (let i = 0; i < 60 && state === "RUNNING"; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        state = (await step("Following the run", () => executionsClient.getExecution({ id: exec.id }))).state;
      }
      if (state !== "SUCCESS") throw new Error(`The collector run ended as ${state.toLowerCase()}.`);
      setPhase({ kind: "loading", since });
    } catch (e) {
      setPhase({ kind: "error", message: e instanceof Error ? e.message : "Could not start the collector." });
    }
  };

  const busy = phase.kind === "running" || phase.kind === "loading";
  return (
    <>
      {phase.kind === "loading" && <Text>Run finished, waiting for the data…</Text>}
      {phase.kind === "error" && <Text>{phase.message}</Text>}
      <Button onClick={() => void start()} disabled={busy} variant="accent">
        {busy && (
          <Button.Prefix>
            <ProgressCircle aria-label="Collecting" />
          </Button.Prefix>
        )}
        {busy ? "Collecting…" : "Collect now"}
      </Button>
    </>
  );
};
