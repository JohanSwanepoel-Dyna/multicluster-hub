// Merges a freshly generated dashboard with the copy on the tenant, so edits made in the UI survive a push.
//
// A dashboard has ONE flat layout for the tiles above the first row (content.layouts), and each row
// (content.rows[i]) carries its own layout for its tiles, with y relative to the row. Every function here works on
// "containers" (the ungrouped area, then each row) so a tile always stays in the group the user put it in.
//
//   matched tile (same title, an alias, or the same query): keep the TENANT tile, its group, layout, title and settings;
//     replace only the query. Link-column overrides and colour rules for anything new are added.
//   generated tile with no match: added. With rows it goes into a row called "New tiles (move me)" at the end (tiles
//     cannot sit below the last row); on a flat dashboard it goes below everything.
//   tenant tile with no generated counterpart: yours, kept where it is
//   retired tile (one I replaced): dropped, and a neighbour in the same row of the same group takes over its space
//   known tile (one I pushed before) missing on the tenant: you deleted it, so it stays deleted
//   rows, variables and settings come from the tenant
export const NEW_ROW_TITLE = 'New tiles (move me)';

const same = (a, b) => Boolean(a) && Boolean(b) && a === b;
const nextId = (tiles) => String(Math.max(-1, ...Object.keys(tiles).map(Number).filter(Number.isFinite)) + 1);
const bottom = (layouts) => Math.max(0, ...Object.values(layouts).map((l) => l.y + l.h));

// The ungrouped area plus every row, each as { name, layouts } where layouts is the live object.
export function containers(content) {
  return [{ name: 'ungrouped', layouts: content.layouts }, ...(content.rows ?? []).map((r) => ({ name: r.title, layouts: r.layouts }))];
}
export const containerOf = (content, tileId) => containers(content).find((c) => tileId in c.layouts) ?? null;

function addLinkOverrides(tile, generated) {
  const want = generated.visualizationSettings?.table?.columnTypeOverrides ?? [];
  if (!want.length) return tile;
  const have = tile.visualizationSettings?.table?.columnTypeOverrides ?? [];
  const known = new Set(have.flatMap((o) => o.fields ?? []));
  const missing = want.filter((o) => !(o.fields ?? []).every((f) => known.has(f)));
  if (!missing.length) return tile;
  const vs = structuredClone(tile.visualizationSettings ?? {});
  vs.table = { ...(vs.table ?? {}), columnTypeOverrides: [...have, ...missing] };
  return { ...tile, visualizationSettings: vs };
}

// Colour rules: keep the tenant's own, and add any rule the generator now needs (matched by field and value).
function addColorRules(tile, generated) {
  const want = generated.visualizationSettings?.coloring?.colorRules ?? [];
  if (!want.length) return tile;
  const have = tile.visualizationSettings?.coloring?.colorRules ?? [];
  const missing = want.filter((w) => !have.some((h) => h.field === w.field && h.value === w.value));
  if (!missing.length) return tile;
  const vs = structuredClone(tile.visualizationSettings ?? {});
  vs.coloring = { ...(vs.coloring ?? {}), colorRules: [...have, ...missing] };
  // a table also needs to know what to colour (cell background or text); keep the tenant's choice if it has one
  const target = generated.visualizationSettings?.table?.colorThresholdTarget;
  if (target && vs.table?.colorThresholdTarget === undefined) vs.table = { ...(vs.table ?? {}), colorThresholdTarget: target };
  return { ...tile, visualizationSettings: vs };
}

// A removed tile leaves a hole; a tile directly beside it in the same row (same y and height) grows to fill it.
function closeGap(layouts, gone) {
  const beside = Object.entries(layouts).filter(([, l]) => l.y === gone.y && l.h === gone.h);
  const left = beside.find(([, l]) => l.x + l.w === gone.x);
  const right = beside.find(([, l]) => l.x === gone.x + gone.w);
  if (left) layouts[left[0]] = { ...left[1], w: left[1].w + gone.w };
  else if (right) layouts[right[0]] = { ...right[1], x: gone.x, w: right[1].w + gone.w };
}

export function mergeDashboard(generated, tenant, { aliases = {}, known = new Set(), retired = [] } = {}) {
  const gen = generated.content;
  const content = structuredClone(tenant.content); // result is built in place: groups and layouts stay as they are
  content.rows ??= [];
  const report = { matched: [], added: [], kept: [], queryChanged: [], retired: [], respectedRemovals: [], addedTo: null };
  const original = new Map(Object.entries(tenant.content.tiles)); // matching looks at the tenant's tiles as pulled
  const used = new Set();

  // retire first, so a retired tile is never matched or kept
  for (const [tid, t] of Object.entries(content.tiles)) {
    if (!retired.includes(t.title)) continue;
    const box = containerOf(content, tid);
    if (box) { const gone = box.layouts[tid]; delete box.layouts[tid]; closeGap(box.layouts, gone); }
    delete content.tiles[tid];
    original.delete(tid);
    report.retired.push(t.title);
  }

  const findMatch = (g) => {
    const entries = [...original.entries()].filter(([id]) => !used.has(id));
    const byTitle = entries.find(([, t]) => g.title && t.title === g.title);
    if (byTitle) return byTitle;
    const old = aliases[g.title] ?? []; // a tile I renamed: the tenant still has the old title
    const byAlias = entries.find(([, t]) => old.includes(t.title));
    if (byAlias) return byAlias;
    const byQuery = entries.find(([, t]) => same(t.query, g.query));
    if (byQuery) return byQuery;
    if (g.type === 'markdown') return entries.find(([, t]) => t.type === 'markdown') ?? null;
    return null;
  };

  const added = [];
  for (const [gid, g] of Object.entries(gen.tiles)) {
    const hit = findMatch(g);
    if (!hit) {
      if (g.title && known.has(g.title)) report.respectedRemovals.push(g.title); // you deleted it earlier
      else added.push([gid, g]);
      continue;
    }
    const [tid, t] = hit;
    used.add(tid);
    let merged = g.type === 'markdown' ? { ...t } : { ...t, query: g.query };
    if (g.title && (aliases[g.title] ?? []).includes(t.title)) merged.title = g.title; // my rename wins over the old title
    if (g.type !== 'markdown') merged = addColorRules(addLinkOverrides(merged, g), g);
    if (g.type !== 'markdown' && t.query !== g.query) report.queryChanged.push(t.title ?? g.title);
    content.tiles[tid] = merged;
    report.matched.push(g.title ?? g.type);
  }
  for (const [tid, t] of original) if (!used.has(tid)) report.kept.push(t.title ?? t.type);

  // new generated tiles keep their relative arrangement
  if (added.length) {
    const minY = Math.min(...added.map(([gid]) => gen.layouts[gid].y));
    let box;
    if (content.rows.length) {
      let row = content.rows.find((r) => r.title === NEW_ROW_TITLE);
      if (!row) { row = { id: `new-tiles-${Date.now()}`, title: NEW_ROW_TITLE, description: '', layouts: {} }; content.rows.push(row); }
      box = row.layouts;
      report.addedTo = NEW_ROW_TITLE;
    } else {
      box = content.layouts; // flat dashboard: below everything
    }
    const baseY = bottom(box);
    for (const [gid, g] of added) {
      const id = nextId(content.tiles);
      content.tiles[id] = g;
      box[id] = { ...gen.layouts[gid], y: baseY + (gen.layouts[gid].y - minY) };
      report.added.push(g.title ?? g.type);
    }
  }
  return { dashboard: { ...generated, content }, report };
}

// Moves tiles (by title) directly below the row of `belowTitle`, inside ONE container (the ungrouped area or one row),
// keeping the block's own arrangement. Tiles between the insertion line and the block's old position move down by the
// block's height; the rest stay. Tiles in different groups cannot be moved this way: do it in the UI.
export function moveBelow(dashboard, belowTitle, titles) {
  const out = structuredClone(dashboard);
  const { tiles } = out.content;
  const idOf = (title) => Object.keys(tiles).find((id) => tiles[id].title === title);
  const anchor = idOf(belowTitle);
  if (!anchor) throw new Error(`no tile titled "${belowTitle}"`);
  const ids = titles.map((t) => {
    const id = idOf(t);
    if (!id) throw new Error(`no tile titled "${t}"`);
    return id;
  });
  const box = containerOf(out.content, anchor);
  if (!box || !ids.every((id) => containerOf(out.content, id)?.layouts === box.layouts)) {
    throw new Error('the tiles are in different groups (rows); move them in the dashboard UI, or between groups there');
  }
  const layouts = box.layouts;
  const insertY = layouts[anchor].y + layouts[anchor].h;
  const minY = Math.min(...ids.map((id) => layouts[id].y));
  const height = Math.max(...ids.map((id) => layouts[id].y + layouts[id].h)) - minY;
  if (minY < insertY) throw new Error('the tiles to move must currently sit below the anchor row');
  const moving = new Set(ids);
  const oldPos = Object.fromEntries(ids.map((id) => [id, layouts[id].y - minY]));
  for (const [id, l] of Object.entries(layouts)) {
    if (moving.has(id)) continue;
    if (l.y >= insertY && l.y < minY) layouts[id] = { ...l, y: l.y + height };
  }
  for (const id of ids) layouts[id] = { ...layouts[id], y: insertY + oldPos[id] };
  return out;
}

// Optimistic concurrency: refuse to apply if the dashboard was saved by someone else after it was read.
export function assertUnchanged(readVersion, nowVersion) {
  if (readVersion !== nowVersion) {
    throw new Error(`the dashboard changed on the tenant while merging (version ${readVersion} -> ${nowVersion}); nothing was applied. Run it again so your latest edits are included`);
  }
}
