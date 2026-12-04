#!/usr/bin/env node
// Generates the README diagrams as plain SVG (docs/diagrams/*.svg). No dependencies and no renderer: SVG shows in every
// Markdown viewer, unlike Mermaid. Edit the layout here and re-run: node scripts/diagrams.mjs
import { writeFileSync, mkdirSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const OUT = `${root}docs/diagrams`;
const FONT = 'font-family="-apple-system, BlinkMacSystemFont, \'Segoe UI\', Helvetica, Arial, sans-serif"';
const P = { // one palette, same meaning as the dashboard: green fine, amber attention, red failing, blue chronic or neutral
  ink: '#1f2937', sub: '#4b5563', line: '#6b7280', white: '#ffffff',
  src: ['#e8f1fb', '#2f6db5'], wf: ['#f4f1ff', '#6d4fc2'], job: ['#ffffff', '#6d4fc2'],
  data: ['#e6f6f0', '#1f8a64'], view: ['#fff7e6', '#c9820a'], dash: ['#ffffff', '#374151'],
  ok: ['#e3f4e6', '#2f6f3e'], warn: ['#fff1d6', '#c9820a'], bad: ['#fde7ea', '#c62239'], info: ['#e8eefb', '#5b6fa6'],
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const text = (x, y, t, { size = 14, bold = false, color = P.ink, anchor = 'start' } = {}) =>
  `<text x="${x}" y="${y}" ${FONT} font-size="${size}" ${bold ? 'font-weight="700"' : ''} fill="${color}" text-anchor="${anchor}">${esc(t)}</text>`;

// Box with centred lines: the first line is the title, the rest are smaller and grey.
function box(x, y, w, h, lines, [fill, stroke], { r = 10, size = 15, dash = false } = {}) {
  const [title, ...rest] = Array.isArray(lines) ? lines : [lines];
  const lh = 17;
  const total = size + rest.length * lh;
  let ty = y + (h - total) / 2 + size - 2;
  const out = [`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1.6"${dash ? ' stroke-dasharray="6 4"' : ''}/>`];
  out.push(text(x + w / 2, ty, title, { size, bold: true, anchor: 'middle' }));
  for (const l of rest) { ty += lh; out.push(text(x + w / 2, ty, l, { size: 12, color: P.sub, anchor: 'middle' })); }
  return out.join('\n');
}

// Arrow along a list of points, with the arrowhead at the end. Optional label placed at (lx, ly).
function arrow(points, { dash = false, label, lx, ly, color = P.line, head = true } = {}) {
  const pts = points.map((p) => p.join(',')).join(' ');
  const out = [`<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.8"${dash ? ' stroke-dasharray="6 4"' : ''}${head ? ' marker-end="url(#head)"' : ''}/>`];
  if (label) out.push(text(lx, ly, label, { size: 12, color: P.sub, anchor: 'middle' }));
  return out.join('\n');
}

function svg(w, h, title, desc, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="t d">
<title id="t">${esc(title)}</title>
<desc id="d">${esc(desc)}</desc>
<defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${P.line}"/></marker></defs>
<rect width="${w}" height="${h}" fill="${P.white}"/>
${body}
</svg>
`;
}

// ------------------------------------------------------------------ 1. architecture
function architecture() {
  const b = [];
  b.push(text(30, 38, 'How the data flows', { size: 22, bold: true }));
  b.push(text(30, 62, 'Everything is collected into the hub tenant. The dashboard only ever reads the hub, never the sources.', { size: 13, color: P.sub }));

  b.push(text(30, 96, 'SOURCE ENVIRONMENTS', { size: 12, bold: true, color: P.sub }));
  b.push(box(30, 110, 210, 80, ['Managed cluster', 'API token, read-only'], P.src));
  b.push(box(30, 215, 210, 80, ['SaaS tenant', 'API token, read-only'], P.src));
  b.push(box(30, 320, 210, 80, ['The hub itself', 'DQL, no token needed'], P.src));
  for (const y of [150, 255, 360]) b.push(arrow([[240, y], [298, y]]));

  b.push(`<rect x="300" y="92" width="570" height="500" rx="16" fill="${P.wf[0]}" stroke="${P.wf[1]}" stroke-width="1.6"/>`);
  b.push(text(320, 120, 'Hub workflow', { size: 16, bold: true }));
  b.push(text(430, 120, 'runs every 15 minutes, inside the hub tenant', { size: 12, color: P.sub }));
  b.push(box(320, 138, 530, 54, ['get_clusters', 'the list of environments and one shared run id'], P.job));
  b.push(text(320, 224, 'Six collectors run in parallel. Each takes ONE data type for ALL environments.', { size: 13, bold: true }));
  const jobs = [
    ['problems', 'hub.problem'], ['synthetic monitors', 'hub.synthetic'], ['hosts', 'hub.host'],
    ['services', 'hub.service'], ['security findings', 'hub.security (+ worst 25)'], ['kubernetes', 'hub.k8s, hub.k8s_node'],
  ];
  jobs.forEach(([t, s], i) => b.push(box(320 + (i % 3) * 182, 238 + Math.floor(i / 3) * 72, 166, 58, [t, s], P.job)));
  b.push(text(320, 394, '20 s timeout and one retry. One environment failing never stops the others.', { size: 12, color: P.sub }));
  b.push(box(320, 412, 530, 96, ['write_status', 'waits for all six, even failed ones', 'one status per environment, counts failure streaks,', 'raises an alert after 3 failed runs in a row'], P.job));
  b.push(text(320, 548, 'A collector that returns nothing counts as a failed job, never as a pass.', { size: 12, color: P.sub }));

  b.push(text(900, 96, 'HUB DATA AND OUTPUTS', { size: 12, bold: true, color: P.sub }));
  b.push(arrow([[870, 296], [880, 296], [880, 150], [898, 150]]));
  b.push(box(900, 110, 350, 80, ['Grail: business events', 'hub.problem, hub.host, hub.service, hub.security,', 'hub.k8s, hub.cluster.status, hub.alert ...'], P.data));
  b.push(arrow([[1075, 190], [1075, 222]]));
  b.push(box(900, 224, 350, 80, ['DQL views', 'latest state per entity', 'joins, freshness and "no data" rules'], P.view));
  b.push(arrow([[1075, 304], [1075, 336]]));
  b.push(box(900, 338, 350, 190, ['Dashboard', ' ', 'Overview: scorecard, honeycombs, security', 'Problem View', 'Service Details', 'Sync Details: can I trust the rest?'], P.dash));
  b.push(arrow([[850, 470], [890, 470], [890, 622], [898, 622]]));
  b.push(box(900, 582, 350, 80, ['Davis problem on the hub', 'raised after 3 failed runs in a row,', 'refreshed while it lasts, closes itself'], P.bad));

  b.push(text(30, 700, 'Rule: a source that fails shows "no data", never a green zero. Every row links back to its source environment.', { size: 13, color: P.sub }));
  return svg(1280, 720, 'How the data flows', 'Source environments feed six parallel collectors in a workflow in the hub. Records go to Grail as business events, DQL views read them, and the dashboard reads the views. write_status raises alerts and a Davis problem.', b.join('\n'));
}

// ------------------------------------------------------------------ 2. one run
function oneRun() {
  const b = [];
  b.push(text(30, 38, 'One run, step by step', { size: 22, bold: true }));
  b.push(text(30, 62, 'The same sequence repeats every 15 minutes.', { size: 13, color: P.sub }));
  const step = (n, x, y) => `<circle cx="${x}" cy="${y}" r="13" fill="${P.wf[1]}" stroke="${P.white}" stroke-width="2"/>` + text(x, y + 5, n, { size: 14, bold: true, color: P.white, anchor: 'middle' }); // x, y = the box's top-left corner

  b.push(box(30, 187, 190, 90, ['Schedule', 'every 15 minutes'], P.wf));
  b.push(step(1, 30, 187));
  b.push(arrow([[220, 232], [268, 232]]));
  b.push(box(270, 187, 200, 90, ['get_clusters', 'environment list', 'run id + timestamp'], P.job));
  b.push(step(2, 270, 187));
  const laneY = [0, 1, 2, 3, 4, 5].map((i) => 108 + i * 42 + 17);
  b.push(arrow([[470, 232], [500, 232]], { head: false }));
  b.push(arrow([[500, laneY[0]], [500, laneY[5]]], { head: false }));
  for (const y of laneY) b.push(arrow([[500, y], [518, y]]));

  b.push(text(520, 86, 'six collectors, all at once', { size: 13, bold: true }));
  ['problems', 'synthetic', 'hosts', 'services', 'security', 'kubernetes'].forEach((t, i) => b.push(box(520, 108 + i * 42, 250, 34, [t], P.job, { size: 14, r: 8 })));
  b.push(step(3, 520, 108));
  for (const y of laneY) b.push(arrow([[770, y], [796, y]], { head: false }));
  b.push(arrow([[796, laneY[0]], [796, laneY[5]]], { head: false }));
  b.push(arrow([[796, 232], [818, 232]]));

  b.push(box(820, 187, 210, 90, ['write_status', 'waits for all six,', 'even failed ones'], P.job));
  b.push(step(4, 820, 187));
  b.push(arrow([[1030, 232], [1078, 232]]));

  b.push(box(1080, 138, 170, 58, ['status per environment'], P.ok, { size: 13 }));
  b.push(box(1080, 206, 170, 58, ['alert event', 'after 3 failed runs'], P.warn, { size: 13 }));
  b.push(box(1080, 274, 170, 58, ['Davis problem', 'while it keeps failing'], P.bad, { size: 13 }));
  b.push(step(5, 1080, 138));

  b.push(text(30, 392, 'Inside each collector, environments run in parallel with a 20 second timeout and one retry, and the collector ingests its own records.', { size: 13, color: P.sub }));
  b.push(text(30, 414, 'write_status reads every collector\'s result per environment. A collector that returned nothing is a FAILED job for every environment, never a pass.', { size: 13, color: P.sub }));
  return svg(1280, 440, 'One run, step by step', 'A schedule triggers get_clusters, then six collectors run in parallel, then write_status combines their results and produces a status per environment, alert events and a Davis problem.', b.join('\n'));
}

// ------------------------------------------------------------------ 3. status and alerts
function statusAndAlerts() {
  const b = [];
  b.push(text(30, 38, 'Status and alerts', { size: 22, bold: true }));

  // left: how an environment's status is decided
  b.push(text(30, 76, 'HOW AN ENVIRONMENT\'S STATUS IS DECIDED', { size: 12, bold: true, color: P.sub }));
  b.push(box(150, 92, 300, 52, ['Jobs that ran for one environment'], P.job, { size: 14 }));
  b.push(arrow([[300, 144], [300, 176]]));
  b.push(box(190, 178, 220, 48, ['Enabled?'], P.job, { size: 15 }));
  b.push(arrow([[410, 202], [478, 202]], { label: 'no', lx: 444, ly: 194 }));
  b.push(box(480, 178, 120, 48, ['disabled'], P.info, { size: 14 }));
  b.push(arrow([[300, 226], [300, 262]], { label: 'yes', lx: 318, ly: 248 }));
  b.push(box(190, 264, 220, 48, ['Did any job fail?'], P.job, { size: 15 }));
  b.push(arrow([[210, 312], [100, 372]], { label: 'none', lx: 128, ly: 336 }));
  b.push(arrow([[300, 312], [300, 372]], { label: 'some', lx: 322, ly: 346 }));
  b.push(arrow([[390, 312], [500, 372]], { label: 'all of them', lx: 480, ly: 336 }));
  b.push(box(30, 374, 140, 56, ['ok'], P.ok, { size: 16 }));
  b.push(box(200, 374, 200, 56, ['partial', 'names the first failed job'], P.warn, { size: 16 }));
  b.push(box(430, 374, 180, 76, ['the failure class', 'unreachable, auth_failed,', 'timeout, config_error'], P.bad, { size: 15 }));
  b.push(text(30, 486, 'The views add two more: "missing" (no record in the latest run) and "stale" (older than 30 minutes).', { size: 12, color: P.sub }));

  // divider
  b.push(`<line x1="650" y1="70" x2="650" y2="500" stroke="#d1d5db" stroke-width="1.5"/>`);

  // right: alert states
  b.push(text(690, 76, 'WHEN AN ALERT FIRES', { size: 12, bold: true, color: P.sub }));
  b.push(box(690, 110, 150, 58, ['Clear'], P.ok, { size: 16 }));
  b.push(box(950, 110, 200, 58, ['Failing', '1 or 2 failed runs in a row'], P.warn, { size: 16 }));
  b.push(box(950, 270, 200, 58, ['Firing', '3rd failed run in a row'], P.bad, { size: 16 }));
  b.push(box(690, 270, 150, 58, ['Resolved'], P.info, { size: 16 }));
  b.push(arrow([[840, 130], [948, 130]], { label: 'a run fails', lx: 894, ly: 122 }));
  b.push(arrow([[948, 152], [842, 152]], { dash: true, label: 'it answers again', lx: 895, ly: 170 }));
  b.push(arrow([[1050, 168], [1050, 268]], { label: '3rd failure in a row', lx: 1125, ly: 222 }));
  b.push(arrow([[948, 300], [842, 300]], { label: 'it answers again', lx: 895, ly: 292 }));
  b.push(arrow([[765, 270], [765, 170]]));
  b.push(text(775, 224, 'then Clear', { size: 12, color: P.sub }));
  b.push(box(950, 352, 300, 78, ['While it keeps failing', 'no new alert: one per outage.', 'The Davis problem is refreshed every run.'], P.bad, { size: 14, dash: true }));
  b.push(arrow([[1050, 328], [1050, 350]], { dash: true }));
  b.push(text(690, 486, '"ok" and "partial" both mean the environment answered, so they end a failure streak.', { size: 12, color: P.sub }));
  b.push(text(690, 506, 'The Davis problem closes by itself about 30 minutes after recovery.', { size: 12, color: P.sub }));
  return svg(1280, 530, 'Status and alerts', 'Left: a decision tree for an environment status: disabled, ok, partial, or the failure class. Right: the alert states clear, failing, firing and resolved, with one alert per outage.', b.join('\n'));
}

mkdirSync(OUT, { recursive: true });
for (const [name, fn] of [['architecture', architecture], ['one-run', oneRun], ['status-and-alerts', statusAndAlerts]]) {
  writeFileSync(`${OUT}/${name}.svg`, fn());
  console.log(`wrote docs/diagrams/${name}.svg`);
}
