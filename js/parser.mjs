// Parser for ToolkitRC M8D charger logs.
// The files have an .xls extension but are tab-separated text with sections:
// ==Items== (settings), ==Data== (samples), ==End== (summary), ==Error==.
// Pure module (no DOM) so it runs in both the browser and Node.

/** Canonical column keys, in file order. */
export const COLUMNS = [
  { key: 'time', label: 'Time', unit: 'h:m:s' },
  { key: 'vin', label: 'Vin', unit: 'mV' },
  { key: 'iin', label: 'Iin', unit: 'mA' },
  { key: 'pin', label: 'Power in', unit: 'W' },
  { key: 'vout', label: 'Vout', unit: 'mV' },
  { key: 'iout', label: 'Iout', unit: 'mA' },
  { key: 'pch', label: 'Power ch', unit: 'W' },
  { key: 'capa', label: 'Capacity', unit: 'mAh' },
  { key: 'inTmp', label: 'Internal temp', unit: '°C' },
  { key: 'extTmp', label: 'External temp', unit: '°C' },
  ...Array.from({ length: 8 }, (_, i) => ({ key: `b${i + 1}`, label: `Cell ${i + 1}`, unit: 'mV' })),
];

const NO_SENSOR = -99;
const SAMPLE_INTERVAL = 2; // seconds between M8D samples
const CURRENT_THRESHOLD = 200; // mA; below this the pack is considered idle
const FLIP_CONFIRM = 5; // consecutive samples of opposite current needed to start a new phase

const direction = (iout) => (iout > CURRENT_THRESHOLD ? 1 : iout < -CURRENT_THRESHOLD ? -1 : 0);

/**
 * The charger does not always restart its clock when switching between charge and discharge,
 * so additionally split phases where the current direction flips and stays flipped.
 * Rewrites `row.phase` into consecutive indices.
 */
function splitOnCurrentFlip(rows) {
  let phase = 0;
  let clockPhase = rows[0]?.phase;
  let dir = 0; // established direction of the current phase
  let pendingDir = 0;
  let pendingStart = -1;
  let pendingCount = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.phase !== clockPhase) {
      clockPhase = r.phase;
      phase++;
      dir = 0;
      pendingCount = 0;
    }
    const d = direction(r.iout ?? 0);
    if (d !== 0 && dir === 0) dir = d;
    if (d !== 0 && d !== dir) {
      if (d !== pendingDir) {
        pendingDir = d;
        pendingStart = i;
        pendingCount = 0;
      }
      if (++pendingCount >= FLIP_CONFIRM) {
        phase++;
        dir = d;
        for (let k = pendingStart; k < i; k++) rows[k].phase = phase;
        pendingCount = 0;
        pendingDir = 0;
      }
    } else if (d === dir) {
      pendingCount = 0;
      pendingDir = 0;
    }
    r.phase = phase;
  }
}

/** "1:02:03" -> 3723 seconds. Returns NaN if malformed. */
export function parseHms(s) {
  const parts = s.trim().split(':').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return NaN;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

/** 3723 -> "1:02:03" */
export function formatHms(sec) {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function splitSections(text) {
  const sections = {};
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const m = line.match(/^==\s*(\w+)\s*==$/);
    if (m) {
      current = m[1].toLowerCase();
      sections[current] = [];
    } else if (current && line.trim()) {
      sections[current].push(line);
    }
  }
  return sections;
}

function parseSettings(lines = []) {
  const settings = {};
  for (const line of lines) {
    for (const cell of line.split('\t')) {
      const idx = cell.indexOf(':');
      if (idx < 0) continue;
      const k = cell.slice(0, idx).trim();
      const v = cell.slice(idx + 1).trim();
      if (k) settings[k] = v;
    }
  }
  return settings;
}

function parseEnd(lines = []) {
  const end = { capacity: null, ir: [], irTotal: null };
  for (const line of lines) {
    const cap = line.match(/^Capacity\s*:\s*(-?\d+)/i);
    if (cap) {
      end.capacity = Number(cap[1]);
      continue;
    }
    if (/^IntRes/i.test(line)) {
      const nums = line
        .slice(line.indexOf(':') + 1)
        .split('\t')
        .map((c) => c.trim())
        .filter(Boolean)
        .map(Number);
      end.ir = nums.slice(0, 8);
      end.irTotal = nums.length > 8 ? nums[8] : null;
    }
  }
  return end;
}

function median(values) {
  if (!values.length) return 0;
  const a = [...values].sort((x, y) => x - y);
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

/**
 * Group rows into phases. A clock restart alone does not always mean a new phase: the
 * capacity counter is what resets between phases, so adjacent same-type segments whose
 * capacity keeps counting are merged. Renumbers `row.phase` to match the result.
 */
function buildPhases(rows) {
  const segments = [];
  for (let i = 0; i < rows.length; ) {
    let j = i;
    while (j < rows.length && rows[j].phase === rows[i].phase) j++;
    const med = median(rows.slice(i, j).map((r) => r.iout ?? 0));
    segments.push({ type: med > 50 ? 'charge' : med < -50 ? 'discharge' : 'rest', rowStart: i, rowEnd: j - 1 });
    i = j;
  }

  // The capacity counter can reset a sample or two before the current flips. Rows after
  // that reset belong to the next phase.
  for (let s = 0; s < segments.length - 1; s++) {
    const seg = segments[s];
    for (let k = seg.rowEnd; k > seg.rowStart; k--) {
      if ((rows[k].capa ?? 0) + 5 < (rows[k - 1].capa ?? 0)) {
        segments[s + 1].rowStart = k;
        seg.rowEnd = k - 1;
        break;
      }
    }
  }

  const merged = [];
  for (const seg of segments) {
    const prev = merged.at(-1);
    const capaContinues = prev && (rows[seg.rowStart].capa ?? 0) >= (rows[prev.rowEnd].capa ?? 0) - 5;
    if (prev && prev.type === seg.type && capaContinues) prev.rowEnd = seg.rowEnd;
    else merged.push({ ...seg });
  }

  return merged.map((seg, index) => {
    const slice = rows.slice(seg.rowStart, seg.rowEnd + 1);
    for (const r of slice) r.phase = index;
    return {
      index,
      type: seg.type,
      start: slice[0].elapsed,
      end: slice.at(-1).elapsed,
      capacity: Math.max(...slice.map((r) => Math.abs(r.capa ?? 0))),
      rowStart: seg.rowStart,
      rowEnd: seg.rowEnd,
    };
  });
}

/**
 * Parse an M8D log.
 * @returns {{
 *   name: string, settings: Record<string,string>, cellCount: number,
 *   rows: Array<Record<string, number|null>>,  // includes `t` (raw s), `elapsed` (s), `phase` (index)
 *   phases: Array<{index:number, type:'charge'|'discharge'|'rest', start:number, end:number, capacity:number, rowStart:number, rowEnd:number}>,
 *   end: {capacity:number|null, ir:number[], irTotal:number|null},
 *   error: string, hasError: boolean, errorNote: string,  // errorNote: which sensor rose, for temperature errors
 *   hasExtTemp: boolean, extTmpDropouts: number,  // dropouts: 0 °C glitch samples replaced with null
 *   activeCells: number[]
 * }}
 */
export function parseM8dLog(text, name = 'log') {
  const sections = splitSections(text);
  if (!sections.data) throw new Error(`${name}: no ==Data== section, is this an M8D log?`);

  const settings = parseSettings(sections.items);
  const cellCount = parseInt(settings.Cells, 10) || 0;

  // First data line is the header row. Rows have a fixed column order, so we map by position.
  const dataLines = sections.data.filter((l) => !/^Time/i.test(l.trim()));
  const rows = [];
  let offset = 0;
  let prevT = -Infinity;
  let prevElapsed = 0;
  let phase = 0;
  for (const line of dataLines) {
    const cells = line.split('\t').map((c) => c.trim());
    const t = parseHms(cells[0]);
    if (Number.isNaN(t)) continue;
    if (t < prevT) {
      // The clock restarted (often, but not always, at a phase change and not always at 0).
      // Continue the elapsed axis one sample interval after the previous point.
      offset = prevElapsed + SAMPLE_INTERVAL - t;
      phase++;
    }
    prevT = t;
    const row = { t, elapsed: offset + t, phase };
    prevElapsed = row.elapsed;
    for (let i = 1; i < COLUMNS.length; i++) {
      const v = Number(cells[i]);
      row[COLUMNS[i].key] = Number.isFinite(v) ? v : null;
    }
    if (row.extTmp === NO_SENSOR) row.extTmp = null;
    rows.push(row);
  }
  splitOnCurrentFlip(rows);

  const phases = buildPhases(rows);

  const extTmpDropouts = dropTempGlitches(rows, 'extTmp');
  const hasExtTemp = rows.some((r) => r.extTmp !== null);
  const activeCells = [];
  for (let c = 1; c <= 8; c++) {
    if (c <= cellCount || rows.some((r) => r[`b${c}`])) activeCells.push(c);
  }

  const error = (sections.error ?? []).join(' ').replace(/^:\s*/, '').trim();
  const hasError = Boolean(error) && !/no error/i.test(error);
  const errorNote = hasError ? diagnoseTempError(error, rows) : '';

  return {
    name,
    settings,
    cellCount,
    rows,
    phases,
    end: parseEnd(sections.end),
    error,
    hasError,
    errorNote,
    hasExtTemp,
    extTmpDropouts,
    activeCells,
  };
}

const DROPOUT_MAX_RUN = 3; // samples; longer runs of 0 are kept as real readings
const DROPOUT_MIN_NEIGHBOR = 5; // °C; a 0 next to readings at least this far from 0 is a glitch

/**
 * The external probe sometimes reads 0 for a sample or two in the middle of normal readings.
 * Replace short runs of 0 that sit between real readings with null so they plot as a gap.
 * Returns the number of samples removed.
 */
function dropTempGlitches(rows, key) {
  let removed = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i][key] !== 0) continue;
    let j = i;
    while (j < rows.length && rows[j][key] === 0) j++;
    const before = rows[i - 1]?.[key];
    const after = rows[j]?.[key];
    const real = (v) => v != null && Math.abs(v) >= DROPOUT_MIN_NEIGHBOR;
    // Need real readings on both sides, or on one side when the run touches the edge of the log.
    const bounded = (real(before) || i === 0) && (real(after) || j === rows.length) && (i > 0 || j < rows.length);
    if (bounded && j - i <= DROPOUT_MAX_RUN) {
      for (let k = i; k < j; k++) rows[k][key] = null;
      removed += j - i;
    }
    i = j - 1;
  }
  return removed;
}

const RECENT_SAMPLES = 10; // samples before the end of the log to inspect for a temperature error
const TEMP_RISE = 10; // °C

/**
 * The M8D's temperature error text is short and can name the wrong sensor. When the error is
 * about temperature, say which reading actually rose before the log ended.
 */
function diagnoseTempError(error, rows) {
  if (!/temp/i.test(error) || !rows.length) return '';
  const stats = (key) => {
    const all = rows.map((r) => r[key]).filter((v) => v != null);
    if (!all.length) return null;
    const recent = rows.slice(-RECENT_SAMPLES).map((r) => r[key]).filter((v) => v != null);
    return { min: Math.min(...all), peak: Math.max(...(recent.length ? recent : all)) };
  };
  const int = stats('inTmp');
  const ext = stats('extTmp');
  const intRose = int && int.peak - int.min >= TEMP_RISE;
  const extRose = ext && ext.peak - ext.min >= TEMP_RISE;
  if (extRose && !intRose) {
    const intText = int ? `, while the internal sensor stayed at ${int.peak} °C` : '';
    return `The external sensor rose to ${ext.peak} °C just before the log ended${intText}. The error is most likely from the external probe.`;
  }
  if (intRose && !extRose) {
    return `The internal sensor rose to ${int.peak} °C just before the log ended.`;
  }
  return '';
}
