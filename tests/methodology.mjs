export const adapters = [
  { id: 'ag', cell: '.ag-cell-value[col-id="0"]', scroller: '.ag-body-viewport' },
  { id: 'ht', cell: '.ht_master.handsontable > .wtHolder td[role="gridcell"][aria-colindex="1"]', scroller: '.ht_master.handsontable > .wtHolder' },
  { id: 'rv', cell: '.rgCell[data-rgcol="0"]', scroller: 'revo-grid revogr-viewport-scroll.rgCol .vertical-inner' },
];

export function parseOptions(args) {
  const options = { rows: [1000, 10000], columns: 100, repeats: 3, warmups: 1, durationMs: 2000, distancePx: 2000, timeoutMs: 160000, port: 5174 };
  const fields = { '--columns': 'columns', '--repeats': 'repeats', '--warmups': 'warmups', '--duration-ms': 'durationMs', '--distance-px': 'distancePx', '--timeout-ms': 'timeoutMs', '--port': 'port' };
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = args.slice(i, i + 2);
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}`);
    if (flag === '--rows') options.rows = value.split(',').map(Number);
    else if (flag in fields) options[fields[flag]] = Number(value);
    else if (flag === '--output') options.output = value;
    else if (flag === '--executable-path') options.executablePath = value;
    else throw new Error(`Unknown option ${flag}`);
  }
  for (const [field, values] of Object.entries(options)) {
    if (['output', 'executablePath'].includes(field)) continue;
    for (const value of Array.isArray(values) ? values : [values]) {
      if (!Number.isSafeInteger(value) || value < (field === 'warmups' ? 0 : 1)) {
        throw new Error(`Invalid ${field}: ${value}`);
      }
    }
  }
  if (options.rows.some(rows => rows < 3)) throw new Error('At least three rows are required for visible-cell validation');
  if (new Set(options.rows).size !== options.rows.length) throw new Error('Rows must not repeat');
  if (options.rows.some(rows => rows * options.columns > Number.MAX_SAFE_INTEGER)) throw new Error('Numeric cells exceed safe integer range');
  if (options.port > 65535) throw new Error('Invalid port');
  return options;
}

// Rotate the sequential order to avoid measuring the same adapter first in every repeat.
export function buildPlan(options) {
  return options.rows.flatMap((rows) => Array.from({ length: options.warmups + options.repeats }, (_, round) =>
    adapters.map((_, index) => ({
      ...adapters[(index + round) % adapters.length], rows, round, warmup: round < options.warmups,
    }))).flat());
}

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  return sorted[lo] + (sorted[Math.ceil(index)] - sorted[lo]) * (index - lo);
}

export function summarize(cases, options) {
  return options.rows.flatMap(rows => adapters.map(({ id }) => {
    const matching = cases.filter(item => item.rows === rows && item.id === id && !item.warmup);
    const passed = matching.filter(item => item.status === 'ok');
    // Never hide a failed/missing repeat behind a successful median.
    if (matching.length !== options.repeats || passed.length !== options.repeats) {
      return { rows, id, status: 'incomplete', completed: passed.length, expected: options.repeats };
    }
    const metrics = {};
    for (const name of ['firstVisibleCellMs', 'dataReadyMs', 'scrollRafHz', 'scrollP95FrameMs', 'usedJSHeapBytes']) {
      const values = passed.map(item => item[name]).filter(Number.isFinite);
      metrics[name] = values.length === passed.length ? {
        median: percentile(values, .5), min: Math.min(...values), max: Math.max(...values),
      } : null;
    }
    return { rows, id, status: 'ok', completed: passed.length, metrics };
  }));
}

// Playwright serializes this self-contained function into every isolated context.
export function installVisibilityOracle() {
  globalThis.benchmarkVisibleValues = (selector, viewport) => {
    const bounds = viewport?.getBoundingClientRect() ?? { top: 0, left: 0, bottom: innerHeight, right: innerWidth };
    return [...document.querySelectorAll(selector)].filter(element => {
      const rect = element.getBoundingClientRect();
      return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        rect.width > 0 && rect.height > 0 &&
        rect.bottom > Math.max(0, bounds.top) && rect.top < Math.min(innerHeight, bounds.bottom) &&
        rect.right > Math.max(0, bounds.left) && rect.left < Math.min(innerWidth, bounds.right);
    }).map(element => element.textContent.trim());
  };
}
