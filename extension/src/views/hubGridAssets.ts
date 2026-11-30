// Inlined CSS + client script for the HubGrid webview, kept in its own module so
// hubGridPanel.ts stays the host side. Both are injected under the panel's per-load
// nonce and load nothing remote. Colors bind to --vscode-* theme variables so the grid
// follows the editor theme (light, dark, high contrast) with no hardcoded palette.

export const HUBGRID_STYLE = `
:root { color-scheme: light dark; }
body {
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  color: var(--vscode-foreground);
  background: var(--vscode-editor-background);
  margin: 0; padding: 12px 16px;
}
header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
h1 { font-size: 1.2em; font-weight: 600; margin: 0; }
.spacer { flex: 1; }
.hidden { display: none; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
button {
  font-family: inherit; font-size: 0.9em; cursor: pointer;
  color: var(--vscode-button-foreground); background: var(--vscode-button-background);
  border: none; padding: 4px 10px; border-radius: 4px;
}
button:hover { background: var(--vscode-button-hoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
.filters { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.filters button { color: var(--vscode-foreground); background: var(--vscode-button-secondaryBackground); }
.filters button[aria-pressed="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
.banner {
  display: flex; align-items: center; gap: 8px; margin-bottom: 6px; padding: 6px 10px;
  border: 1px solid var(--vscode-inputValidation-warningBorder);
  background: var(--vscode-inputValidation-warningBackground); border-radius: 4px;
}
.banner span { flex: 1; }
table { width: 100%; border-collapse: collapse; }
tr.row { cursor: pointer; border-bottom: 1px solid var(--vscode-panel-border); }
tr.row:hover { background: var(--vscode-list-hoverBackground); }
tr.row.active { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
/* Keyboard focus sits on the table, not on a row, so both the grid and its active row show it. */
#grid:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
#grid:focus-visible tr.row.active { outline-width: 2px; outline-offset: -2px; background: var(--vscode-list-hoverBackground); }
tr.row.unseen .title { font-weight: 600; }
td { padding: 4px 6px; white-space: nowrap; }
td.title-cell { width: 100%; max-width: 0; }
.title { overflow: hidden; text-overflow: ellipsis; display: block; }
.kind { color: var(--vscode-charts-green); }
.kind.pr { color: var(--vscode-charts-purple); }
.kind.draft { color: var(--vscode-descriptionForeground); }
/* Stroke follows the text color, so the icon takes the kind color above in every theme. */
.kind svg { width: 14px; height: 14px; margin-right: 4px; vertical-align: -2px; fill: none; stroke: currentColor; stroke-width: 1.5; }
.repo, .num, .when { color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; }
.label {
  font-size: 0.8em; padding: 1px 6px; margin-right: 4px; border-radius: 8px;
  color: var(--vscode-badge-foreground); background: var(--vscode-badge-background);
}
.dot { color: var(--vscode-charts-blue); margin-right: 4px; }
.empty { color: var(--vscode-descriptionForeground); padding: 24px 0; text-align: center; }
.empty button { margin-top: 10px; }
`;

// The row status icons, one <template> per kind that the script clones. Written as shell
// markup rather than built in script: HTML parses inline SVG without the namespace URL
// createElementNS needs, and no innerHTML is involved. Decorative (aria-hidden) because
// the kind is also written as text beside the icon.
const icon = (id: string, shapes: string): string =>
  `<template id="icon-${id}"><svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">${shapes}</svg></template>`;
// The two branch ends both pull-request icons share; draft differs by its dashed line.
const PR_NODES =
  '<circle cx="4" cy="3.5" r="1.75"/><circle cx="4" cy="12.5" r="1.75"/><circle cx="12" cy="12.5" r="1.75"/><path d="M4 5.25v5.5"/>';
export const HUBGRID_ICONS = [
  icon("issue", '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="1"/>'),
  icon("pr", `${PR_NODES}<path d="M12 10.75V5.5a2 2 0 0 0-2-2H8"/>`),
  icon("draft", `${PR_NODES}<path d="M12 10.75V2.5" stroke-dasharray="2 2"/>`),
].join("\n");

// The client script. All DOM text goes through textContent / createElement (never
// innerHTML), so an issue title or label from GitHub can never inject markup. Clicks
// post only ids; the host resolves the URL from its own cache.
export const HUBGRID_SCRIPT = `
const vscode = acquireVsCodeApi();
let data = { repos: [], unpolled: [], rows: [], banners: [] };
let filter = null;
let activeIndex = 0;
// The active row's id. A poll can insert newer items above it, so the index alone would
// silently move the selection to a different item on repaint.
let activeId = null;
let dismissed = new Set();

const $ = (id) => document.getElementById(id);
const fmt = (tpl, vars) => tpl.replace(/\\{(\\w+)\\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

function relTime(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 60000) return STRINGS.justNow;
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return fmt(STRINGS.minutesAgo, { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return fmt(STRINGS.hoursAgo, { n: hours });
  return fmt(STRINGS.daysAgo, { n: Math.floor(hours / 24) });
}

const visibleRows = () => data.rows.filter((r) => filter === null || r.repo === filter);
// Both parts are sanitized: an id with whitespace is not a valid aria-activedescendant target.
const rowId = (r) => 'row-' + (r.watchId + '-' + r.itemKey).replace(/[^A-Za-z0-9_-]/g, '_');

function renderBanners() {
  const box = $('banners');
  box.replaceChildren();
  for (const b of data.banners) {
    if (dismissed.has(b.watchId + b.error)) continue;
    const row = el('div', 'banner');
    row.setAttribute('role', 'alert');
    // The reset-time wording is used only when the host sent a time; a rate limit
    // without one keeps the plain wording rather than showing an empty slot.
    const limited = b.resetTime ? STRINGS.rateLimitedUntil : STRINGS.rateLimited;
    row.appendChild(el('span', '', fmt(b.rateLimited ? limited : STRINGS.scanFailed, { repo: b.repo, error: b.error, time: b.resetTime })));
    const close = el('button', '', STRINGS.dismiss);
    close.setAttribute('data-focus-key', 'dismiss:' + b.watchId);
    // The button removes itself, so focus is handed on rather than left on the body.
    close.addEventListener('click', () => { dismissed.add(b.watchId + b.error); renderBanners(); restoreFocus(close); });
    row.appendChild(close);
    box.appendChild(row);
  }
}

function renderFilters() {
  const box = $('filters');
  box.replaceChildren();
  const make = (label, value) => {
    const b = el('button', '', label);
    b.setAttribute('aria-pressed', String(filter === value));
    // Survives the rebuild, so render() can put focus back on the same filter.
    b.setAttribute('data-focus-key', value === null ? 'filter-all' : 'filter:' + value);
    // A new filter starts at its first row, so the remembered row is forgotten too.
    b.addEventListener('click', () => { filter = value; activeIndex = 0; activeId = null; render(); announce(); });
    box.appendChild(b);
  };
  make(STRINGS.all, null);
  for (const repo of data.repos) make(repo, repo);
}

function buildRow(r, index) {
  const tr = el('tr', 'row' + (r.unseen ? ' unseen' : ''));
  tr.id = rowId(r);
  tr.setAttribute('role', 'row');
  // The active class and aria-selected are applied together by setActive().
  const cell = (cls) => { const td = el('td', cls); td.setAttribute('role', 'gridcell'); tr.appendChild(td); return td; };
  const kindCls = r.kind === 'pr' ? (r.draft ? 'kind draft' : 'kind pr') : 'kind';
  const kindText = r.kind === 'pr' ? (r.draft ? STRINGS.draft : STRINGS.pr) : STRINGS.issue;
  // Icon plus visible text: the text is what assistive tech reads, so color and shape
  // are never the only way to tell the kinds apart.
  const kind = el('span', kindCls);
  const iconId = r.kind === 'pr' ? (r.draft ? 'draft' : 'pr') : 'issue';
  kind.appendChild($('icon-' + iconId).content.firstElementChild.cloneNode(true));
  kind.appendChild(document.createTextNode(kindText));
  cell('').appendChild(kind);
  cell('repo').textContent = r.repo;
  cell('num').textContent = '#' + r.number;
  const titleCell = cell('title-cell');
  if (r.unseen) { const d = el('span', 'dot', '\\u25CF'); d.title = STRINGS.newItem; titleCell.appendChild(d); }
  titleCell.appendChild(el('span', 'title', r.title));
  titleCell.title = r.title;
  const labels = cell('');
  for (const l of r.labels) labels.appendChild(el('span', 'label', l));
  const when = cell('when', relTime(r.updatedAt));
  when.title = fmt(STRINGS.updated, { date: new Date(r.updatedAt).toLocaleString() });
  const copy = el('button', '', STRINGS.copy);
  copy.setAttribute('data-focus-key', 'copy:' + rowId(r));
  copy.addEventListener('click', (e) => { e.stopPropagation(); post('copy', r); });
  cell('').appendChild(copy);
  tr.addEventListener('click', () => { setActive(index); post('open', r); });
  return tr;
}

function post(type, r) { vscode.postMessage({ type, watchId: r.watchId, itemKey: r.itemKey }); }

// The one place the selection changes. It restyles the existing rows instead of rebuilding
// them, so a key press does not re-announce the alert banners or drop focus.
function setActive(index) {
  const rows = visibleRows();
  activeIndex = Math.min(Math.max(0, index), Math.max(0, rows.length - 1));
  const active = rows[activeIndex];
  activeId = active ? rowId(active) : null;
  Array.from($('rows').children).forEach((tr, i) => {
    tr.classList.toggle('active', i === activeIndex);
    tr.setAttribute('aria-selected', String(i === activeIndex));
  });
  if (activeId) $('grid').setAttribute('aria-activedescendant', activeId);
  else $('grid').removeAttribute('aria-activedescendant');
}

const focusGrid = () => $('grid').focus({ preventScroll: true });

// A repaint rebuilds the buttons, which would drop a keyboard user's focus to the body.
// Return it to the rebuilt twin; if that is gone, to the grid, or to "All" when the grid is hidden.
function restoreFocus(before) {
  // A background poll must not pull focus into a webview the user is not in.
  if (!document.hasFocus()) return;
  const key = before && before.getAttribute ? before.getAttribute('data-focus-key') : null;
  const hasRows = visibleRows().length > 0;
  if (!key && !(before === $('grid') && !hasRows)) return;
  const byKey = (k) => Array.from(document.querySelectorAll('[data-focus-key]')).find((n) => n.getAttribute('data-focus-key') === k);
  const twin = key ? byKey(key) : null;
  if (twin) twin.focus({ preventScroll: true });
  else if (hasRows) focusGrid();
  else { const all = byKey('filter-all'); if (all) all.focus({ preventScroll: true }); }
}

function render() {
  const focused = document.activeElement;
  renderBanners();
  renderFilters();
  const rows = visibleRows();
  // Follow the selected item to its new position; keep the index if it is gone.
  const kept = rows.findIndex((r) => rowId(r) === activeId);
  if (kept >= 0) activeIndex = kept;
  const grid = $('grid');
  const empty = $('empty');
  const body = $('rows');
  body.replaceChildren();
  rows.forEach((r, i) => body.appendChild(buildRow(r, i)));
  grid.classList.toggle('hidden', rows.length === 0);
  empty.classList.toggle('hidden', rows.length !== 0);
  empty.replaceChildren();
  if (rows.length === 0) {
    // Nothing cached for any repo (no watches, before the first poll, or nothing open
    // anywhere) gets the general message and the add button. Only when other repos do
    // have rows is the emptiness about the filtered repo, and "no open items" is said
    // only if that repo has actually been read.
    const nothingCached = data.rows.length === 0;
    const repoMessage = data.unpolled.includes(filter) ? STRINGS.notPolled : STRINGS.emptyFiltered;
    empty.appendChild(el('div', '', nothingCached ? STRINGS.empty : repoMessage));
    if (nothingCached) {
      const add = el('button', '', STRINGS.addWatch);
      // Keeps keyboard focus on this button when a poll repaints the empty state.
      add.setAttribute('data-focus-key', 'add-watch');
      add.addEventListener('click', () => vscode.postMessage({ type: 'addWatch' }));
      empty.appendChild(add);
    }
  }
  setActive(activeIndex);
  restoreFocus(focused);
}

function announce() { $('live').textContent = fmt(STRINGS.shown, { n: visibleRows().length }); }

function move(delta) {
  const count = visibleRows().length;
  if (count === 0) return;
  // Focus first: a screen reader announces the active row only while the grid has focus.
  focusGrid();
  setActive(activeIndex + delta);
  const active = $('rows').children[activeIndex];
  if (active) active.scrollIntoView({ block: 'nearest' });
}

window.addEventListener('keydown', (e) => {
  // Chords belong to the editor, and keys typed on a control belong to that control.
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && t.closest && t.closest('button, input, select, textarea, a, [contenteditable]')) return;
  if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); move(1); }
  else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
  else if (e.key === 'Enter') {
    const r = visibleRows()[activeIndex];
    if (r) post('open', r);
  }
});

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (msg && msg.type === 'load') {
    data = { repos: msg.repos, unpolled: msg.unpolled, rows: msg.rows, banners: msg.banners };
    if (filter !== null && !data.repos.includes(filter)) filter = null;
    render();
  }
});

$('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
vscode.postMessage({ type: 'ready' });
`;
