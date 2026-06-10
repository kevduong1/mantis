/**
 * Pure helpers for the bench suite: run records, per-task aggregation, and
 * A/B comparison formatting. No I/O here so the math is unit-testable.
 */

export interface RunRecord {
  task: string;
  model: string;
  label: string;
  /** 1-based run index within this suite invocation (pass@k). */
  run: number;
  pass: boolean;
  stopReason: string;
  steps: number;
  toolCalls: number;
  toolErrors: number;
  /** read/edit failures on a path that doesn't exist (misspelled paths). */
  pathErrors: number;
  /** tool calls whose JSON args needed the repair ladder. */
  repairs: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
}

export interface TaskSummary {
  task: string;
  runs: number;
  passes: number;
  meanSteps: number;
  meanToolCalls: number;
  meanToolErrors: number;
  meanPathErrors: number;
  meanRepairs: number;
  meanInputTokens: number;
  meanOutputTokens: number;
  meanDurationMs: number;
}

/** Parse suite output, skipping malformed lines and non-run JSON (event dumps etc.). */
export function parseResults(jsonl: string): RunRecord[] {
  const records: RunRecord[] = [];
  for (const line of jsonl.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof value !== 'object' || value === null) continue;
    const rec = value as Record<string, unknown>;
    if (typeof rec.task !== 'string' || typeof rec.pass !== 'boolean' || typeof rec.steps !== 'number') continue;
    records.push(rec as unknown as RunRecord);
  }
  return records;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Group records by task and average the counters. Sorted by task name. */
export function summarize(records: RunRecord[]): TaskSummary[] {
  const byTask = new Map<string, RunRecord[]>();
  for (const rec of records) {
    const list = byTask.get(rec.task) ?? [];
    list.push(rec);
    byTask.set(rec.task, list);
  }
  return [...byTask.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([task, runs]) => ({
      task,
      runs: runs.length,
      passes: runs.filter((r) => r.pass).length,
      meanSteps: mean(runs.map((r) => r.steps)),
      meanToolCalls: mean(runs.map((r) => r.toolCalls)),
      meanToolErrors: mean(runs.map((r) => r.toolErrors)),
      meanPathErrors: mean(runs.map((r) => r.pathErrors ?? 0)),
      meanRepairs: mean(runs.map((r) => r.repairs ?? 0)),
      meanInputTokens: mean(runs.map((r) => r.inputTokens)),
      meanOutputTokens: mean(runs.map((r) => r.outputTokens)),
      meanDurationMs: mean(runs.map((r) => r.durationMs)),
    }));
}

function fmt(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return n >= 100 ? String(Math.round(n)) : n.toFixed(1);
}

function delta(a: number, b: number): string {
  const d = b - a;
  if (Math.abs(d) < 0.05) return '=';
  return `${d > 0 ? '+' : ''}${fmt(d)}`;
}

interface CompareRow {
  task: string;
  cells: string[];
}

const COMPARE_COLUMNS = ['pass', 'steps', 'toolErr', 'pathErr', 'repairs', 'inTok', 'outTok', 'ms'] as const;

function rowFor(task: string, a: TaskSummary | undefined, b: TaskSummary | undefined): CompareRow {
  const pair = (
    get: (s: TaskSummary) => number,
    passStyle = false,
  ): string => {
    const av = a ? get(a) : undefined;
    const bv = b ? get(b) : undefined;
    if (av === undefined || bv === undefined) {
      const present = av ?? bv;
      return present === undefined ? '-' : `${fmt(present)} (only one side)`;
    }
    if (passStyle) {
      const aTxt = `${a?.passes}/${a?.runs}`;
      const bTxt = `${b?.passes}/${b?.runs}`;
      return `${aTxt} → ${bTxt}`;
    }
    return `${fmt(av)} → ${fmt(bv)} (${delta(av, bv)})`;
  };
  return {
    task,
    cells: [
      pair((s) => s.passes / Math.max(1, s.runs), true),
      pair((s) => s.meanSteps),
      pair((s) => s.meanToolErrors),
      pair((s) => s.meanPathErrors),
      pair((s) => s.meanRepairs),
      pair((s) => s.meanInputTokens),
      pair((s) => s.meanOutputTokens),
      pair((s) => s.meanDurationMs),
    ],
  };
}

/** Render an A→B comparison table. `a` is the baseline. */
export function formatComparison(a: TaskSummary[], b: TaskSummary[], labelA: string, labelB: string): string {
  const tasks = [...new Set([...a.map((s) => s.task), ...b.map((s) => s.task)])].sort();
  const aByTask = new Map(a.map((s) => [s.task, s]));
  const bByTask = new Map(b.map((s) => [s.task, s]));
  const rows = tasks.map((t) => rowFor(t, aByTask.get(t), bByTask.get(t)));

  const totalA = totals(a);
  const totalB = totals(b);
  rows.push(rowFor('TOTAL', totalA, totalB));

  const header = ['task', ...COMPARE_COLUMNS];
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (i === 0 ? r.task : (r.cells[i - 1] as string)).length)),
  );
  const line = (cols: string[]): string => cols.map((c, i) => c.padEnd(widths[i] as number)).join('  ');
  const out = [
    `A = ${labelA}   B = ${labelB}   (cells: A → B (Δ))`,
    line(header),
    line(widths.map((w) => '-'.repeat(w))),
    ...rows.map((r) => line([r.task, ...r.cells])),
  ];
  return out.join('\n');
}

function totals(summaries: TaskSummary[]): TaskSummary {
  const runs = summaries.reduce((n, s) => n + s.runs, 0);
  const weighted = (get: (s: TaskSummary) => number): number =>
    runs === 0 ? 0 : summaries.reduce((acc, s) => acc + get(s) * s.runs, 0) / runs;
  return {
    task: 'TOTAL',
    runs,
    passes: summaries.reduce((n, s) => n + s.passes, 0),
    meanSteps: weighted((s) => s.meanSteps),
    meanToolCalls: weighted((s) => s.meanToolCalls),
    meanToolErrors: weighted((s) => s.meanToolErrors),
    meanPathErrors: weighted((s) => s.meanPathErrors),
    meanRepairs: weighted((s) => s.meanRepairs),
    meanInputTokens: weighted((s) => s.meanInputTokens),
    meanOutputTokens: weighted((s) => s.meanOutputTokens),
    meanDurationMs: weighted((s) => s.meanDurationMs),
  };
}
