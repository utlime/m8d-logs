// UI glue: file loading, log list, summary, panel toggles, compare mode, export.
import { parseM8dLog, formatHms } from './parser.mjs';
import {
  renderSingle,
  renderCompare,
  exportPng,
  resize,
  PANELS,
  DEFAULT_PANELS,
  COMPARE_METRICS,
  MAX_SERIES,
} from './chart.mjs';

const $ = (sel) => document.querySelector(sel);

const state = {
  logs: [],
  selected: null, // index into logs, or 'compare'
  panels: new Set(DEFAULT_PANELS),
  compare: { metric: 'vout', phase: 'discharge', xMode: 'time' },
};

const els = {
  drop: $('#drop'),
  input: $('#file-input'),
  errors: $('#errors'),
  tabs: $('#tabs'),
  workspace: $('#workspace'),
  summary: $('#summary'),
  panelControls: $('#panel-controls'),
  compareControls: $('#compare-controls'),
  chart: $('#chart'),
  exportBtn: $('#export'),
};

// ---------- file loading ----------

async function addFiles(files) {
  const problems = [];
  for (const file of files) {
    try {
      const log = parseM8dLog(await file.text(), file.name);
      if (!log.rows.length) throw new Error(`${file.name}: no data rows`);
      const existing = state.logs.findIndex((l) => l.name === log.name);
      if (existing >= 0) state.logs[existing] = log;
      else state.logs.push(log);
    } catch (err) {
      problems.push(err.message);
    }
  }
  els.errors.textContent = problems.join('\n');
  els.errors.hidden = !problems.length;
  if (state.logs.length && (state.selected === null || state.selected >= state.logs.length)) {
    state.selected = state.logs.length > 1 ? 'compare' : 0;
  } else if (state.logs.length > 1 && files.length > 1) {
    state.selected = 'compare';
  }
  render();
}

els.input.addEventListener('change', () => {
  addFiles([...els.input.files]);
  els.input.value = '';
});

for (const ev of ['dragenter', 'dragover']) {
  document.addEventListener(ev, (e) => {
    e.preventDefault();
    els.drop.classList.add('dragging');
  });
}
for (const ev of ['dragleave', 'drop']) {
  document.addEventListener(ev, (e) => {
    e.preventDefault();
    if (ev === 'drop' || e.relatedTarget === null) els.drop.classList.remove('dragging');
  });
}
document.addEventListener('drop', (e) => addFiles([...e.dataTransfer.files]));

// ---------- rendering ----------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat(Infinity).filter((c) => c != null));
  return node;
}

function setChildren(node, ...children) {
  node.replaceChildren(...children.flat(Infinity).filter((c) => c != null));
}

function renderTabs() {
  setChildren(els.tabs, 
    ...state.logs.map((log, i) =>
      el(
        'div',
        { class: `tab${state.selected === i ? ' active' : ''}` },
        el('button', { class: 'tab-name', title: log.name, onclick: () => select(i) }, log.name),
        el('button', { class: 'tab-close', 'aria-label': `Remove ${log.name}`, onclick: () => remove(i) }, '×'),
      ),
    ),
    state.logs.length > 1
      ? el(
          'div',
          { class: `tab compare${state.selected === 'compare' ? ' active' : ''}` },
          el('button', { class: 'tab-name', onclick: () => select('compare') }, `Compare (${state.logs.length})`),
        )
      : null,
  );
}

function select(i) {
  state.selected = i;
  render();
}

function remove(i) {
  state.logs.splice(i, 1);
  if (!state.logs.length) state.selected = null;
  else if (state.selected === 'compare' && state.logs.length < 2) state.selected = 0;
  else if (typeof state.selected === 'number' && state.selected >= i) state.selected = Math.max(0, state.selected - 1);
  render();
}

function settingsTable(log) {
  return el(
    'dl',
    { class: 'settings' },
    Object.entries(log.settings).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]),
  );
}

function irTable(log) {
  const cells = log.activeCells.filter((c) => c <= 8);
  if (!cells.length) return null;
  return el(
    'table',
    { class: 'ir' },
    el('thead', {}, el('tr', {}, el('th', {}, 'IR (mΩ)'), cells.map((c) => el('th', {}, `Cell ${c}`)), el('th', {}, 'Pack'))),
    el(
      'tbody',
      {},
      el('tr', {}, el('td', {}, ''), cells.map((c) => el('td', {}, String(log.end.ir[c - 1] ?? '–'))), el('td', {}, String(log.end.irTotal ?? '–'))),
    ),
  );
}

function stat(label, value) {
  return el('div', { class: 'stat' }, el('div', { class: 'stat-label' }, label), el('div', { class: 'stat-value' }, value));
}

function renderSummary(log) {
  const last = log.rows.at(-1);
  const isError = log.hasError;
  const notes = [];
  if (log.errorNote) notes.push(log.errorNote);
  if (log.extTmpDropouts) {
    const n = log.extTmpDropouts;
    notes.push(`The external sensor read 0 °C for ${n} sample${n > 1 ? 's' : ''} between normal readings. ${n > 1 ? 'They are' : 'It is'} shown as a gap.`);
  }
  setChildren(els.summary,
    el(
      'div',
      { class: 'stats' },
      stat('Final capacity', `${log.end.capacity ?? '–'} mAh`),
      stat('Duration', formatHms(last.elapsed - log.rows[0].elapsed)),
      stat('Samples', String(log.rows.length)),
      stat('Status', isError ? `⚠ ${log.error}` : `✓ ${log.error || 'OK'}`),
    ),
    notes.length ? el('div', { class: `summary-notes${isError ? ' error' : ''}` }, notes.map((n) => el('p', {}, n))) : null,
    el(
      'table',
      { class: 'phases' },
      el('thead', {}, el('tr', {}, ['Phase', 'Start', 'End', 'Duration', 'Capacity'].map((h) => el('th', {}, h)))),
      el(
        'tbody',
        {},
        log.phases.map((p) =>
          el(
            'tr',
            {},
            el('td', {}, el('span', { class: `swatch ${p.type}` }), p.type),
            el('td', {}, formatHms(p.start)),
            el('td', {}, formatHms(p.end)),
            el('td', {}, formatHms(p.end - p.start)),
            el('td', {}, `${p.capacity} mAh`),
          ),
        ),
      ),
    ),
    irTable(log),
    el('details', {}, el('summary', {}, 'Charger settings'), settingsTable(log)),
  );
}

function renderPanelControls() {
  setChildren(els.panelControls, 
    el('span', { class: 'label' }, 'Panels'),
    PANELS.map((p) =>
      el(
        'label',
        { class: 'check' },
        el('input', {
          type: 'checkbox',
          checked: state.panels.has(p.id),
          onchange: (e) => {
            if (e.target.checked) state.panels.add(p.id);
            else state.panels.delete(p.id);
            drawChart();
          },
        }),
        p.title.replace(/ \(.*\)$/, ''),
      ),
    ),
  );
}

function selectControl(label, value, options, onchange) {
  return el(
    'label',
    { class: 'select' },
    el('span', { class: 'label' }, label),
    el(
      'select',
      { onchange: (e) => onchange(e.target.value) },
      Object.entries(options).map(([v, text]) => el('option', { value: v, selected: v === value }, text)),
    ),
  );
}

function renderCompareControls() {
  const c = state.compare;
  const update = (key) => (v) => {
    c[key] = v;
    drawChart();
  };
  setChildren(els.compareControls, 
    selectControl('Metric', c.metric, Object.fromEntries(Object.entries(COMPARE_METRICS).map(([k, m]) => [k, m.label])), update('metric')),
    selectControl('Phase', c.phase, { discharge: 'Discharge', charge: 'Charge', all: 'Full log' }, update('phase')),
    selectControl('X axis', c.xMode, { time: 'Time', capacity: 'Capacity (mAh)' }, update('xMode')),
    state.logs.length > MAX_SERIES
      ? el('span', { class: 'note' }, `Showing the first ${MAX_SERIES} logs.`)
      : null,
  );
}

function renderCompareSummary() {
  setChildren(els.summary, 
    el(
      'table',
      { class: 'phases' },
      el('thead', {}, el('tr', {}, ['Log', 'Type', 'Cells', 'Charge mAh', 'Discharge mAh', 'Pack IR (mΩ)'].map((h) => el('th', {}, h)))),
      el(
        'tbody',
        {},
        state.logs.map((log) => {
          const maxOf = (type) => {
            const caps = log.phases.filter((p) => p.type === type).map((p) => p.capacity);
            return caps.length ? Math.max(...caps) : '–';
          };
          return el(
            'tr',
            {},
            el('td', {}, log.name),
            el('td', {}, log.settings.Type ?? '–'),
            el('td', {}, log.settings.Cells ?? '–'),
            el('td', {}, String(maxOf('charge'))),
            el('td', {}, String(maxOf('discharge'))),
            el('td', {}, String(log.end.irTotal ?? '–')),
          );
        }),
      ),
    ),
  );
}

function drawChart() {
  if (state.selected === 'compare') renderCompare(els.chart, state.logs, state.compare);
  else if (state.selected !== null) renderSingle(els.chart, state.logs[state.selected], { panels: [...state.panels] });
}

function render() {
  const hasLogs = state.logs.length > 0;
  els.workspace.hidden = !hasLogs;
  els.drop.classList.toggle('compact', hasLogs);
  renderTabs();
  if (!hasLogs) return;
  const compare = state.selected === 'compare';
  els.panelControls.hidden = compare;
  els.compareControls.hidden = !compare;
  if (compare) {
    renderCompareControls();
    renderCompareSummary();
  } else {
    renderPanelControls();
    renderSummary(state.logs[state.selected]);
  }
  drawChart();
}

els.exportBtn.addEventListener('click', () => {
  const name = state.selected === 'compare' ? `m8d-compare-${state.compare.metric}` : state.logs[state.selected].name.replace(/\.\w+$/, '');
  exportPng(els.chart, name);
});

// Re-render on theme change so chart colors follow the page.
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', drawChart);
addEventListener('resize', () => resize(els.chart));

render();
