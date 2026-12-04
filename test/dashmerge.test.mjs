import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeDashboard, moveBelow, assertUnchanged } from '../scripts/lib/dashmerge.mjs';

const tile = (title, query, extra = {}) => ({ type: 'data', title, query, visualization: 'table', visualizationSettings: {}, ...extra });
const dash = (tiles, layouts, extra = {}) => ({ id: 'd1', name: 'n', type: 'dashboard', content: { version: 21, variables: [], settings: {}, tiles, layouts, ...extra } });

test('matched tile keeps the tenant layout, look and title; only the query is replaced', () => {
  const gen = dash({ 0: tile('A', 'new q', { visualization: 'table' }) }, { 0: { x: 0, y: 0, w: 24, h: 6 } });
  const ten = dash({ 7: tile('A', 'old q', { visualization: 'honeycomb', visualizationSettings: { coloring: { colorRules: ['x'] } } }) }, { 7: { x: 3, y: 2, w: 8, h: 4 } });
  const { dashboard, report } = mergeDashboard(gen, ten);
  const t = dashboard.content.tiles[7];
  assert.equal(t.query, 'new q');
  assert.equal(t.visualization, 'honeycomb');
  assert.deepEqual(t.visualizationSettings.coloring.colorRules, ['x']);
  assert.deepEqual(dashboard.content.layouts[7], { x: 3, y: 2, w: 8, h: 4 });
  assert.deepEqual(report.queryChanged, ['A']);
  assert.equal(Object.keys(dashboard.content.tiles).length, 1);
});

test('a renamed tile is still matched by its query, so it is not duplicated', () => {
  const gen = dash({ 0: tile('Original', 'q1') }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const ten = dash({ 3: tile('My name', 'q1') }, { 3: { x: 5, y: 5, w: 6, h: 3 } });
  const { dashboard, report } = mergeDashboard(gen, ten);
  assert.equal(dashboard.content.tiles[3].title, 'My name');
  assert.equal(Object.keys(dashboard.content.tiles).length, 1);
  assert.equal(report.added.length, 0);
});

test('new generated tiles are added below everything, in generated order; user tiles are kept', () => {
  const gen = dash({ 0: tile('A', 'qa'), 1: tile('New1', 'q1'), 2: tile('New2', 'q2') },
    { 0: { x: 0, y: 0, w: 24, h: 4 }, 1: { x: 0, y: 10, w: 12, h: 5 }, 2: { x: 12, y: 10, w: 12, h: 5 } });
  const ten = dash({ 0: tile('A', 'qa'), 1: tile('Mine', 'qm') }, { 0: { x: 0, y: 0, w: 24, h: 4 }, 1: { x: 0, y: 4, w: 24, h: 8 } });
  const { dashboard, report } = mergeDashboard(gen, ten);
  assert.deepEqual(report.kept, ['Mine']);
  assert.deepEqual(report.added, ['New1', 'New2']);
  const byTitle = Object.fromEntries(Object.entries(dashboard.content.tiles).map(([id, t]) => [t.title, id]));
  const L = dashboard.content.layouts;
  assert.equal(L[byTitle.New1].y, 12);                 // below the tenant's lowest tile (4 + 8)
  assert.equal(L[byTitle.New2].y, 12);                 // relative arrangement kept
  assert.equal(L[byTitle.New2].x, 12);
  assert.deepEqual(new Set(Object.keys(dashboard.content.tiles)).size, 4);
});

test('a tile the user deleted comes back as an addition (nothing silently lost, nothing hidden)', () => {
  const gen = dash({ 0: tile('A', 'qa'), 1: tile('Deleted by user', 'qd') }, { 0: { x: 0, y: 0, w: 4, h: 4 }, 1: { x: 0, y: 4, w: 4, h: 4 } });
  const ten = dash({ 0: tile('A', 'qa') }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  assert.deepEqual(mergeDashboard(gen, ten).report.added, ['Deleted by user']);
});

test('link-column overrides for new columns are added without disturbing the user settings', () => {
  const gen = dash({ 0: tile('T', 'q', { visualizationSettings: { table: { columnTypeOverrides: [{ fields: ['cluster'], value: 'markdown', id: 1 }, { fields: ['host'], value: 'markdown', id: 2 }] } } }) }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const ten = dash({ 0: tile('T', 'q', { visualizationSettings: { table: { columnTypeOverrides: [{ fields: ['cluster'], value: 'markdown' }], hiddenColumns: [['x']] } } }) }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const t = mergeDashboard(gen, ten).dashboard.content.tiles[0];
  assert.deepEqual(t.visualizationSettings.table.columnTypeOverrides.map((o) => o.fields[0]), ['cluster', 'host']);
  assert.deepEqual(t.visualizationSettings.table.hiddenColumns, [['x']]);
});

test('markdown tile text and dashboard variables come from the tenant', () => {
  const gen = dash({ 0: { type: 'markdown', content: 'generated text' } }, { 0: { x: 0, y: 0, w: 24, h: 3 } });
  const ten = dash({ 2: { type: 'markdown', content: 'my own words' } }, { 2: { x: 0, y: 0, w: 24, h: 2 } }, { variables: [{ key: 'v' }] });
  const { dashboard } = mergeDashboard(gen, ten);
  assert.equal(dashboard.content.tiles[2].content, 'my own words');
  assert.deepEqual(dashboard.content.variables, [{ key: 'v' }]);
});

test('input objects are not mutated', () => {
  const gen = dash({ 0: tile('A', 'q') }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const ten = dash({ 0: tile('A', 'old') }, { 0: { x: 1, y: 1, w: 4, h: 4 } });
  const snap = JSON.stringify([gen, ten]);
  mergeDashboard(gen, ten);
  assert.equal(JSON.stringify([gen, ten]), snap);
});

test('a tile I renamed matches the old tenant title through an alias: no duplicate, and the new title wins', () => {
  const gen = dash({ 0: tile('New name', 'new q') }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const ten = dash({ 5: tile('Old name', 'old q') }, { 5: { x: 2, y: 9, w: 6, h: 3 } });
  const { dashboard, report } = mergeDashboard(gen, ten, { aliases: { 'New name': ['Old name'] } });
  assert.equal(Object.keys(dashboard.content.tiles).length, 1);
  assert.equal(dashboard.content.tiles[5].title, 'New name');
  assert.equal(dashboard.content.tiles[5].query, 'new q');
  assert.deepEqual(dashboard.content.layouts[5], { x: 2, y: 9, w: 6, h: 3 });
  assert.deepEqual(report.added, []);
  // without the alias it would have been added and the old one kept as the user's own
  assert.equal(Object.keys(mergeDashboard(gen, ten).dashboard.content.tiles).length, 2);
});

// ---- moveBelow
const grid = () => dash(
  { 0: tile('Top', 'q'), 1: tile('Strip', 'q'), 2: tile('Synth', 'q'), 3: tile('Problems', 'q'), 4: tile('SecA', 'q'), 5: tile('SecB', 'q'), 6: tile('SecWide', 'q'), 7: tile('Last', 'q') },
  { 0: { x: 0, y: 0, w: 24, h: 3 }, 1: { x: 0, y: 3, w: 24, h: 4 }, 2: { x: 0, y: 7, w: 24, h: 4 }, 3: { x: 0, y: 11, w: 24, h: 6 },
    4: { x: 0, y: 17, w: 12, h: 6 }, 5: { x: 12, y: 17, w: 12, h: 6 }, 6: { x: 0, y: 23, w: 24, h: 7 }, 7: { x: 0, y: 30, w: 24, h: 5 } });
const ys = (d) => Object.fromEntries(Object.entries(d.content.tiles).map(([id, t]) => [t.title, d.content.layouts[id].y]));

test('moveBelow: the block lands under the anchor row, keeps its own arrangement, the rest shifts, nothing overlaps', () => {
  const out = moveBelow(grid(), 'Strip', ['SecA', 'SecB', 'SecWide']);
  const y = ys(out);
  assert.equal(y.SecA, 7);
  assert.equal(y.SecB, 7);                 // still side by side
  assert.equal(y.SecWide, 13);             // 7 + (23 - 17)
  assert.equal(y.Synth, 20);               // pushed down by the block height (13)
  assert.equal(y.Problems, 24);
  assert.equal(y.Last, 30);                // the gap the block left below was closed again
  assert.equal(y.Top, 0);
  assert.equal(y.Strip, 3);
  // no two tiles overlap
  const L = Object.values(out.content.layouts);
  for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
    const a = L[i], b = L[j];
    const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    assert.equal(overlap, false, `tiles ${i} and ${j} overlap`);
  }
});

test('moveBelow: two moves stack in the order given (alerts first, then security below the same anchor)', () => {
  const once = moveBelow(grid(), 'Strip', ['SecA', 'SecB', 'SecWide']);
  const twice = moveBelow(once, 'Strip', ['Problems']);
  const y = ys(twice);
  assert.equal(y.Problems, 7);
  assert.ok(y.SecA > y.Problems);
});

test('moveBelow: unknown titles are an error, and the input is not mutated', () => {
  const g = grid();
  const snap = JSON.stringify(g);
  assert.throws(() => moveBelow(g, 'Nope', ['SecA']), /no tile titled "Nope"/);
  assert.throws(() => moveBelow(g, 'Strip', ['Missing']), /no tile titled "Missing"/);
  moveBelow(g, 'Strip', ['SecA']);
  assert.equal(JSON.stringify(g), snap);
});

// ---------------------------------------------------------------- retired tiles and user deletions
test('a retired tile is dropped, and the tile beside it in the same row grows into the space', () => {
  const gen = dash({ 0: tile('Scorecard', 'q2') }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const ten = dash({ 1: tile('Scorecard', 'q1'), 2: tile('Old alerts', 'qa'), 3: tile('Below', 'qb') },
    { 1: { x: 7, y: 3, w: 13, h: 4 }, 2: { x: 20, y: 3, w: 4, h: 4 }, 3: { x: 0, y: 7, w: 24, h: 4 } });
  const { dashboard, report } = mergeDashboard(gen, ten, { retired: ['Old alerts'] });
  assert.deepEqual(report.retired, ['Old alerts']);
  assert.deepEqual(dashboard.content.layouts[1], { x: 7, y: 3, w: 17, h: 4 });       // took over the 4 columns
  assert.ok(!Object.values(dashboard.content.tiles).some((t) => t.title === 'Old alerts'));
  assert.equal(Object.keys(dashboard.content.tiles).length, 2);                      // the scorecard, plus 'Below' which is yours
});

test('a retired tile on the left hands its space to the tile on its right', () => {
  const gen = dash({ 0: tile('Keep', 'q') }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const ten = dash({ 1: tile('Old', 'qo'), 2: tile('Keep', 'q') }, { 1: { x: 0, y: 0, w: 10, h: 5 }, 2: { x: 10, y: 0, w: 14, h: 5 } });
  const { dashboard } = mergeDashboard(gen, ten, { retired: ['Old'] });
  assert.deepEqual(dashboard.content.layouts[2], { x: 0, y: 0, w: 24, h: 5 });
});

test('a retired tile with no neighbour just disappears, and a retired tile that is not there is harmless', () => {
  const gen = dash({ 0: tile('Keep', 'q') }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const ten = dash({ 1: tile('Old', 'qo'), 2: tile('Keep', 'q') }, { 1: { x: 0, y: 0, w: 24, h: 4 }, 2: { x: 0, y: 4, w: 24, h: 4 } });
  assert.equal(Object.keys(mergeDashboard(gen, ten, { retired: ['Old'] }).dashboard.content.tiles).length, 1);
  assert.deepEqual(mergeDashboard(gen, ten, { retired: ['Nothing here'] }).report.retired, []);
});

test('a tile you deleted stays deleted when I have pushed it before, but a brand new tile is still added', () => {
  const gen = dash({ 0: tile('A', 'qa'), 1: tile('History', 'qh'), 2: tile('Brand new', 'qn') },
    { 0: { x: 0, y: 0, w: 4, h: 4 }, 1: { x: 0, y: 4, w: 4, h: 4 }, 2: { x: 0, y: 8, w: 4, h: 4 } });
  const ten = dash({ 0: tile('A', 'qa') }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const { dashboard, report } = mergeDashboard(gen, ten, { known: new Set(['A', 'History']) });
  assert.deepEqual(report.respectedRemovals, ['History']);
  assert.deepEqual(report.added, ['Brand new']);
  assert.ok(!Object.values(dashboard.content.tiles).some((t) => t.title === 'History'));
});

test('the real case: retiring the alerts table keeps the user layout and does not re-add a deleted history tile', () => {
  const gen = dash({ 0: tile('Cluster health scorecard', 'new q'), 1: tile('Alert history', 'qh') }, { 0: { x: 0, y: 0, w: 4, h: 4 }, 1: { x: 0, y: 4, w: 4, h: 4 } });
  const ten = dash({ 3: tile('Cluster health scorecard', 'old q'), 4: tile('Cluster alerts: firing or clear', 'qa'), 5: tile('Cluster status strip', 'qs') },
    { 3: { x: 7, y: 3, w: 13, h: 4 }, 4: { x: 20, y: 3, w: 4, h: 4 }, 5: { x: 3, y: 3, w: 4, h: 4 } });
  const { dashboard, report } = mergeDashboard(gen, ten, { retired: ['Cluster alerts: firing or clear'], known: new Set(['Alert history']) });
  assert.deepEqual(dashboard.content.layouts[3], { x: 7, y: 3, w: 17, h: 4 });
  assert.deepEqual(dashboard.content.layouts[5], { x: 3, y: 3, w: 4, h: 4 });          // untouched
  assert.equal(dashboard.content.tiles[3].query, 'new q');
  assert.deepEqual(report.added, []);
  assert.deepEqual(report.respectedRemovals, ['Alert history']);
  assert.deepEqual(report.kept, ['Cluster status strip']);                             // not generated here, so it counts as the user's
});

test('colour rules: the tenant keeps its own, a rule the generator newly needs is added, nothing is duplicated', () => {
  const rule = (value, color) => ({ colorMode: 'custom-color', customColor: color, field: 'state', value, comparator: '=' });
  const gen = dash({ 0: tile('Honey', 'q', { visualizationSettings: { coloring: { colorRules: [rule('healthy', '#111'), rule('chronic', '#222')] } } }) }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const ten = dash({ 0: tile('Honey', 'q', { visualizationSettings: { coloring: { colorRules: [rule('healthy', '#00ff00')] }, honeycomb: { displayedFields: ['name'] } } }) }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const t = mergeDashboard(gen, ten).dashboard.content.tiles[0];
  const rules = t.visualizationSettings.coloring.colorRules;
  assert.deepEqual(rules.map((r) => [r.value, r.customColor]), [['healthy', '#00ff00'], ['chronic', '#222']]); // user's green kept
  assert.deepEqual(t.visualizationSettings.honeycomb.displayedFields, ['name']);
  assert.equal(mergeDashboard(gen, dash({ 0: t }, { 0: { x: 0, y: 0, w: 4, h: 4 } })).dashboard.content.tiles[0].visualizationSettings.coloring.colorRules.length, 2); // idempotent
});

// ---------------------------------------------------------------- dashboards with rows (groups)
import { containers, NEW_ROW_TITLE } from '../scripts/lib/dashmerge.mjs';

// Shaped like the real one: ungrouped overview tiles above, then rows whose layouts are relative to the row.
const withRows = () => ({
  id: 'd1', name: 'n', type: 'dashboard',
  content: {
    version: 21, variables: [], settings: {}, baseQueries: [], annotations: [],
    tiles: { 0: tile('Header', 'q0'), 1: tile('Scorecard', 'q1'), 2: tile('Problems A', 'q2'), 3: tile('Problems B', 'q3'), 4: tile('Hosts', 'q4'), 5: tile('Last run', 'q5') },
    layouts: { 0: { x: 0, y: 0, w: 24, h: 2 }, 1: { x: 0, y: 2, w: 24, h: 4 } },
    rows: [
      { id: 'r-prob', title: 'Problem View', color: 'amber', description: '', layouts: { 2: { x: 0, y: 0, w: 12, h: 5 }, 3: { x: 12, y: 0, w: 12, h: 5 } } },
      { id: 'r-svc', title: 'Service Details', color: 'green', description: 'd', layouts: { 4: { x: 0, y: 0, w: 24, h: 8 } } },
      { id: 'r-sync', title: 'Sync Details', color: 'blue', layouts: { 5: { x: 0, y: 0, w: 24, h: 5 } } },
    ],
  },
});
const genFlat = (...tiles) => dash(Object.fromEntries(tiles.map((t, i) => [i, t])), Object.fromEntries(tiles.map((t, i) => [i, { x: 0, y: i * 4, w: 12, h: 4 }])));
const everyTileOnce = (content) => {
  const where = {};
  for (const c of containers(content)) for (const id of Object.keys(c.layouts)) where[id] = (where[id] ?? 0) + 1;
  for (const id of Object.keys(content.tiles)) assert.equal(where[id], 1, `tile ${id} (${content.tiles[id].title}) must be in exactly one group`);
  assert.deepEqual(Object.keys(where).filter((id) => !(id in content.tiles)), [], 'no layout without a tile');
};
const noOverlap = (layouts) => {
  const L = Object.values(layouts);
  for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
    const a = L[i], b = L[j];
    assert.equal(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, false, 'tiles overlap');
  }
};

test('rows: a matched tile stays in its row with its layout; only the query changes; the rows are untouched', () => {
  const ten = withRows();
  const gen = genFlat(tile('Header', 'q0'), tile('Scorecard', 'q1 NEW'), tile('Problems A', 'qa NEW'), tile('Problems B', 'q3'), tile('Hosts', 'q4'), tile('Last run', 'q5'));
  const { dashboard, report } = mergeDashboard(gen, ten);
  const c = dashboard.content;
  assert.equal(c.tiles[2].query, 'qa NEW');
  assert.equal(c.tiles[1].query, 'q1 NEW');
  assert.deepEqual(c.rows.map((r) => [r.id, r.title, r.color]), ten.content.rows.map((r) => [r.id, r.title, r.color]));
  assert.deepEqual(c.rows[0].layouts, ten.content.rows[0].layouts);
  assert.deepEqual(c.layouts, ten.content.layouts);
  assert.deepEqual(report.queryChanged.sort(), ['Problems A', 'Scorecard']);
  assert.equal(report.added.length, 0);
  everyTileOnce(c);
});

test('rows: a new tile goes into a "New tiles" row at the end, never below the last row or above the first; a second push reuses it', () => {
  const gen = genFlat(tile('Header', 'q0'), tile('Brand new A', 'qa'), tile('Brand new B', 'qb'));
  const first = mergeDashboard(gen, withRows());
  const c = first.dashboard.content;
  const last = c.rows[c.rows.length - 1];
  assert.equal(last.title, NEW_ROW_TITLE);
  assert.equal(first.report.addedTo, NEW_ROW_TITLE);
  assert.deepEqual(Object.values(c.tiles).filter((t) => /Brand new/.test(t.title)).length, 2);
  for (const id of Object.keys(last.layouts)) assert.ok(/Brand new/.test(c.tiles[id].title));
  assert.equal(Object.keys(c.layouts).length, 2, 'the ungrouped area is untouched');
  noOverlap(last.layouts);
  everyTileOnce(c);
  // pushing again with yet another new tile reuses the same row (no second "New tiles" row)
  const again = mergeDashboard(genFlat(tile('Header', 'q0'), tile('Brand new C', 'qc')), first.dashboard);
  assert.equal(again.dashboard.content.rows.filter((r) => r.title === NEW_ROW_TITLE).length, 1);
  noOverlap(again.dashboard.content.rows.find((r) => r.title === NEW_ROW_TITLE).layouts);
  everyTileOnce(again.dashboard.content);
});

test('rows: a retired tile inside a row hands its space to its neighbour in that row, nothing else moves', () => {
  const ten = withRows();
  const gen = genFlat(tile('Problems A', 'q2'));
  const { dashboard, report } = mergeDashboard(gen, ten, { retired: ['Problems B'] });
  const c = dashboard.content;
  assert.deepEqual(report.retired, ['Problems B']);
  assert.deepEqual(c.rows[0].layouts, { 2: { x: 0, y: 0, w: 24, h: 5 } });
  assert.deepEqual(c.rows[1].layouts, ten.content.rows[1].layouts);
  assert.ok(!('3' in c.tiles));
  everyTileOnce(c);
});

test('rows: a tile that exists only on the tenant, in a row, is kept in that row', () => {
  const ten = withRows();
  ten.content.tiles[9] = tile('Mine', 'qm');
  ten.content.rows[1].layouts[9] = { x: 0, y: 8, w: 24, h: 3 };
  const { dashboard, report } = mergeDashboard(genFlat(tile('Hosts', 'q4')), ten);
  assert.ok(report.kept.includes('Mine'));
  assert.deepEqual(dashboard.content.rows[1].layouts[9], { x: 0, y: 8, w: 24, h: 3 });
  everyTileOnce(dashboard.content);
});

test('rows: the input dashboard is not mutated, and a flat dashboard still works as before', () => {
  const ten = withRows();
  const snap = JSON.stringify(ten);
  mergeDashboard(genFlat(tile('Brand new', 'qn')), ten);
  assert.equal(JSON.stringify(ten), snap);
  const flat = dash({ 0: tile('A', 'qa') }, { 0: { x: 0, y: 0, w: 24, h: 4 } });
  const { dashboard, report } = mergeDashboard(genFlat(tile('A', 'qa'), tile('New', 'qn')), flat);
  assert.equal(report.addedTo, null);
  assert.equal(Object.keys(dashboard.content.layouts).length, 2);
  assert.equal(dashboard.content.rows.length, 0);
});

test('rows: moveBelow works inside one group and refuses to cross groups', () => {
  const d = withRows();
  d.content.tiles[6] = tile('Hosts 2', 'q6'); d.content.tiles[7] = tile('Hosts 3', 'q7');
  d.content.rows[1].layouts[6] = { x: 0, y: 8, w: 24, h: 4 };
  d.content.rows[1].layouts[7] = { x: 0, y: 12, w: 24, h: 4 };
  const out = moveBelow(d, 'Hosts', ['Hosts 3']);
  assert.equal(out.content.rows[1].layouts[7].y, 8);
  assert.equal(out.content.rows[1].layouts[6].y, 12);
  noOverlap(out.content.rows[1].layouts);
  assert.throws(() => moveBelow(d, 'Scorecard', ['Problems A']), /different groups/);
  assert.throws(() => moveBelow(d, 'Hosts', ['Problems A']), /different groups/);
});

test('table colour rules: added to a tile that has none, the colour target is set, and a target the user chose is kept', () => {
  const rule = (field, value, c) => ({ field, comparator: '=', value, colorMode: 'custom-color', customColor: { Default: c } });
  const gen = dash({ 0: tile('Scorecard', 'q', { visualizationSettings: { table: { colorThresholdTarget: 'background' }, coloring: { colorRules: [rule('status', 'ok', '#0a0'), rule('status', 'partial', '#fa0')] } } }) }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const plain = dash({ 0: tile('Scorecard', 'q', { visualizationSettings: { table: { columnTypeOverrides: [{ fields: ['cluster'], value: 'markdown' }] } } }) }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const t = mergeDashboard(gen, plain).dashboard.content.tiles[0].visualizationSettings;
  assert.equal(t.table.colorThresholdTarget, 'background');
  assert.deepEqual(t.table.columnTypeOverrides, [{ fields: ['cluster'], value: 'markdown' }]);
  assert.equal(t.coloring.colorRules.length, 2);
  // the user switched it to text colouring and changed one colour: both survive, only the missing rule is added
  const mine = dash({ 0: tile('Scorecard', 'q', { visualizationSettings: { table: { colorThresholdTarget: 'value' }, coloring: { colorRules: [rule('status', 'ok', '#00ff00')] } } }) }, { 0: { x: 0, y: 0, w: 4, h: 4 } });
  const u = mergeDashboard(gen, mine).dashboard.content.tiles[0].visualizationSettings;
  assert.equal(u.table.colorThresholdTarget, 'value');
  assert.deepEqual(u.coloring.colorRules.map((r) => [r.value, r.customColor.Default]), [['ok', '#00ff00'], ['partial', '#fa0']]);
});

test('assertUnchanged: passes when the version is the same, refuses when someone saved in between', () => {
  assert.doesNotThrow(() => assertUnchanged(104, 104));
  assert.throws(() => assertUnchanged(104, 105), /changed on the tenant while merging \(version 104 -> 105\); nothing was applied/);
});
