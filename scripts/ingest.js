// Runs inside the tenant via: dtctl exec function -f scripts/ingest.js --payload @file
// Posts records as bizevents. Platform auth is injected by the runtime; no token is handled here.
export default async function (payload) {
  const records = payload.records;
  const res = await fetch('/platform/classic/environment-api/v2/bizevents/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(records),
  });
  return { status: res.status, body: (await res.text()).slice(0, 500), sent: records.length };
}
