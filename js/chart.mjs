// Plotly rendering for parsed M8D logs.
import Plotly from 'plotly';

/**
 * Categorical palette (fixed order, never cycled). The first 8 are the validated set;
 * the last 4 (brown, cyan, magenta, olive) extend compare mode to 12 logs.
 */
const SERIES = {
  light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647',
    '#8c5a2b', '#0f9fc4', '#b03fb8', '#7a8a00'],
  dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263',
    '#b98050', '#2bb8de', '#cf62d6', '#a3b52a'],
};
export const MAX_SERIES = SERIES.light.length;

/** Panels in the single-log view. One y-scale per panel (never dual axis). */
export const PANELS = [
  { id: 'voltage', title: 'Pack voltage (V)' },
  { id: 'current', title: 'Current (A)' },
  { id: 'power', title: 'Charge power (W)' },
  { id: 'capacity', title: 'Capacity (mAh)' },
  { id: 'cells', title: 'Cell voltage (V)' },
  { id: 'temp', title: 'Temperature (°C)' },
  { id: 'input', title: 'Input voltage (V)' },
];
export const DEFAULT_PANELS = ['voltage', 'current', 'capacity', 'cells'];

/** Metrics available in compare mode. */
export const COMPARE_METRICS = {
  vout: { label: 'Pack voltage (V)', get: (r) => r.vout / 1000 },
  cellAvg: { label: 'Average cell voltage (V)', get: (r, log) => (log.cellCount ? r.vout / 1000 / log.cellCount : null) },
  iout: { label: 'Current (A)', get: (r) => r.iout / 1000 },
  pch: { label: 'Charge power (W)', get: (r) => r.pch },
  capa: { label: 'Capacity (mAh)', get: (r) => r.capa },
  inTmp: { label: 'Internal temp (°C)', get: (r) => r.inTmp },
};

const PANEL_HEIGHT = 190;
const PANEL_GAP = 0.035;

function theme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => css.getPropertyValue(name).trim();
  const dark = v('--scheme') === 'dark';
  return {
    dark,
    series: dark ? SERIES.dark : SERIES.light,
    surface: v('--surface-1'),
    text: v('--text-primary'),
    muted: v('--text-secondary'),
    grid: v('--grid'),
    axis: v('--axis'),
    charge: v('--phase-charge'),
    discharge: v('--phase-discharge'),
    critical: v('--critical'),
  };
}

/** Seconds -> Plotly date string, so the axis can format as h:mm. */
const toDate = (sec) => new Date(Math.round(sec) * 1000).toISOString().slice(0, 19).replace('T', ' ');

function baseLayout(t, title, height) {
  return {
    title: { text: title, x: 0, xanchor: 'left', font: { size: 15, color: t.text } },
    height,
    margin: { l: 64, r: 24, t: 72, b: 96 },
    paper_bgcolor: t.surface,
    plot_bgcolor: t.surface,
    font: { family: 'system-ui, -apple-system, "Segoe UI", sans-serif', color: t.muted, size: 12 },
    hovermode: 'x unified',
    hoverlabel: { bgcolor: t.surface, bordercolor: t.axis, font: { color: t.text } },
    legend: { orientation: 'h', x: 0, y: 0, yanchor: 'bottom', yref: 'container', font: { color: t.muted } },
    showlegend: true,
  };
}

function axisStyle(t) {
  return {
    gridcolor: t.grid,
    linecolor: t.axis,
    zerolinecolor: t.axis,
    tickfont: { color: t.muted },
    title: { font: { color: t.muted, size: 12 } },
    showline: true,
    automargin: true,
  };
}

const config = (name) => ({
  responsive: true,
  displaylogo: false,
  toImageButtonOptions: { format: 'png', scale: 2, filename: name },
  modeBarButtonsToRemove: ['lasso2d', 'select2d'],
});

/** Pin the container to the layout height so responsive mode only adapts the width. */
function plot(div, data, layout, cfg) {
  div.style.height = `${layout.height}px`;
  return Plotly.react(div, data, layout, cfg);
}

function line(x, y, name, color, yaxis, extra = {}) {
  return {
    type: 'scattergl',
    mode: 'lines',
    x,
    y,
    name,
    yaxis,
    line: { color, width: 2 },
    hovertemplate: `%{y:.3~f}<extra>${name}</extra>`,
    ...extra,
  };
}

/** Builds the traces for one panel of the single-log view. */
function panelTraces(id, log, x, t, yaxis) {
  const r = log.rows;
  const s = t.series;
  // Units in the hover text, since the unified tooltip mixes panels with different units.
  const series = (key, scale, name, color, unit, fmt = '.3~f') =>
    line(x, r.map((d) => (d[key] == null ? null : d[key] / scale)), name, color, yaxis, {
      hovertemplate: `%{y:${fmt}} ${unit}<extra>${name}</extra>`,
    });
  switch (id) {
    case 'voltage':
      return [series('vout', 1000, 'Vout', s[0], 'V')];
    case 'current':
      return [series('iout', 1000, 'Iout', s[1], 'A')];
    case 'power':
      return [series('pch', 1, 'Power', s[2], 'W', 'd')];
    case 'capacity':
      return [series('capa', 1, 'Capacity', s[6], 'mAh', 'd')];
    case 'cells':
      return log.activeCells.map((c, i) => {
        const tr = series(`b${c}`, 1000, `Cell ${c}`, s[i % s.length], 'V');
        tr.y = tr.y.map((v) => v || null); // unconnected cells read 0
        return tr;
      });
    case 'temp': {
      const traces = [series('inTmp', 1, 'Internal temp', s[7], '°C', 'd')];
      if (log.hasExtTemp) traces.push(series('extTmp', 1, 'External temp', s[4], '°C', 'd'));
      return traces;
    }
    case 'input':
      return [series('vin', 1000, 'Vin', s[5], 'V')];
    default:
      return [];
  }
}

const capitalize = (s) => s[0].toUpperCase() + s.slice(1);

function logTitle(log) {
  const s = log.settings;
  const parts = [s.Type, s.Cells, s.Mode].filter(Boolean).join(' · ');
  return `${log.name}${parts ? ` — ${parts}` : ''}`;
}

/** Stacked panels sharing one time axis, with charge/discharge phases shaded. */
export function renderSingle(div, log, { panels = DEFAULT_PANELS } = {}) {
  const t = theme();
  const visible = PANELS.filter((p) => panels.includes(p.id));
  const n = Math.max(visible.length, 1);
  const x = log.rows.map((r) => toDate(r.elapsed));
  const layout = baseLayout(t, logTitle(log), 170 + n * PANEL_HEIGHT);
  const slot = (1 - PANEL_GAP * (n - 1)) / n;

  // Hovering any panel shows every panel's values (all share the x axis).
  layout.hoversubplots = 'axis';

  const data = [];
  visible.forEach((p, i) => {
    const key = i === 0 ? 'yaxis' : `yaxis${i + 1}`;
    const ref = i === 0 ? 'y' : `y${i + 1}`;
    const top = 1 - i * (slot + PANEL_GAP);
    layout[key] = { ...axisStyle(t), domain: [top - slot, top], title: { ...axisStyle(t).title, text: p.title } };
    const traces = panelTraces(p.id, log, x, t, ref);
    // A single-series panel is named by its axis title; only multi-series panels need a legend.
    if (traces.length === 1) traces[0].showlegend = false;
    data.push(...traces);
  });

  layout.xaxis = {
    ...axisStyle(t),
    type: 'date',
    tickformat: '%H:%M',
    hoverformat: '%H:%M:%S',
    anchor: visible.length > 1 ? `y${visible.length}` : 'y',
    title: { ...axisStyle(t).title, text: 'Elapsed time (h:mm)' },
    showspikes: true,
    spikemode: 'across',
    spikethickness: 1,
    spikecolor: t.muted,
    spikedash: 'solid',
  };

  layout.shapes = [];
  layout.annotations = [];
  for (const ph of log.phases) {
    if (ph.type === 'rest' || ph.end <= ph.start) continue;
    layout.shapes.push({
      type: 'rect',
      xref: 'x',
      yref: 'paper',
      x0: toDate(ph.start),
      x1: toDate(ph.end),
      y0: 0,
      y1: 1,
      fillcolor: ph.type === 'charge' ? t.charge : t.discharge,
      line: { width: 0 },
      layer: 'below',
    });
    layout.annotations.push({
      xref: 'x',
      yref: 'paper',
      x: toDate((ph.start + ph.end) / 2),
      y: 1,
      yanchor: 'bottom',
      showarrow: false,
      text: `${capitalize(ph.type)} · ${ph.capacity} mAh`,
      font: { size: 11, color: t.muted },
    });
  }

  // The charger stops logging when it raises an error, so mark the last sample.
  if (log.hasError) {
    const at = toDate(log.rows.at(-1).elapsed);
    layout.shapes.push({
      type: 'line',
      xref: 'x',
      yref: 'paper',
      x0: at,
      x1: at,
      y0: 0,
      y1: 1,
      line: { color: t.critical, width: 1.5, dash: 'dash' },
    });
    layout.annotations.push({
      xref: 'x',
      yref: 'paper',
      x: at,
      y: 1,
      xanchor: 'right',
      yanchor: 'bottom',
      showarrow: false,
      text: `⚠ ${log.error}`,
      font: { size: 11, color: t.critical },
    });
  }

  return plot(div, data, layout, config(log.name.replace(/\.\w+$/, '')));
}

/**
 * Overlay one metric from several logs.
 * phase: 'all' | 'charge' | 'discharge'. When filtered, the longest matching phase of each
 * log is used and re-aligned to start at 0.
 * xMode: 'time' | 'capacity'.
 */
export function renderCompare(div, logs, { metric = 'vout', phase = 'discharge', xMode = 'time' } = {}) {
  const t = theme();
  const m = COMPARE_METRICS[metric];
  const data = [];

  logs.slice(0, MAX_SERIES).forEach((log, i) => {
    let rows = log.rows;
    let t0 = rows[0]?.elapsed ?? 0;
    if (phase !== 'all') {
      const candidates = log.phases.filter((p) => p.type === phase);
      if (!candidates.length) return;
      const best = candidates.reduce((a, b) => (b.rowEnd - b.rowStart > a.rowEnd - a.rowStart ? b : a));
      rows = rows.slice(best.rowStart, best.rowEnd + 1);
      t0 = best.start;
    }
    const x = xMode === 'capacity' ? rows.map((r) => r.capa) : rows.map((r) => toDate(r.elapsed - t0));
    const y = rows.map((r) => m.get(r, log));
    const xHover = xMode === 'capacity' ? '%{x} mAh' : '%{x|%H:%M:%S}';
    data.push(
      line(x, y, log.name, t.series[i], 'y', {
        hovertemplate: `%{y:.3~f} @ ${xHover}<extra>${log.name}</extra>`,
      }),
    );
  });

  const phaseLabel = phase === 'all' ? 'full log' : `${phase} phase`;
  const layout = baseLayout(t, `${m.label} — ${phaseLabel}`, 600);
  layout.hovermode = xMode === 'capacity' ? 'closest' : 'x unified';
  layout.yaxis = { ...axisStyle(t), title: { ...axisStyle(t).title, text: m.label } };
  layout.xaxis =
    xMode === 'capacity'
      ? { ...axisStyle(t), title: { ...axisStyle(t).title, text: 'Capacity (mAh)' } }
      : {
          ...axisStyle(t),
          type: 'date',
          tickformat: '%H:%M',
          hoverformat: '%H:%M:%S',
          title: { ...axisStyle(t).title, text: 'Time since phase start (h:mm)' },
        };

  return plot(div, data, layout, config(`m8d-compare-${metric}-${phase}`));
}

export function exportPng(div, filename) {
  return Plotly.downloadImage(div, { format: 'png', scale: 2, filename, width: div.clientWidth });
}

export function resize(div) {
  if (div.data) Plotly.Plots.resize(div);
}

