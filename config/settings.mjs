// Hub-wide settings. Generic: nothing here identifies an environment, so this file is safe to publish.
export const settings = {
  schedule_interval_min: 15,
  schedule_active: true, // read by scripts/workflow.mjs; a push keeps the schedule in this state
  stale_multiplier: 2, // a record older than this many intervals reads as stale (no data)
  consecutive_failure_alert: 3, // failed runs in a row before an alert fires
};
