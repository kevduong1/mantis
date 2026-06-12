import { describe, expect, it } from 'vitest';
import { formatComparison, parseResults, percentile, summarize, type RunRecord } from '../bench/lib.js';

function record(overrides: Partial<RunRecord>): RunRecord {
  return {
    task: 't',
    model: 'm',
    label: 'l',
    run: 1,
    pass: true,
    stopReason: 'stop',
    steps: 5,
    toolCalls: 4,
    toolErrors: 0,
    pathErrors: 0,
    repairs: 0,
    loopNudges: 0,
    loopStops: 0,
    compactions: 0,
    stepP50Ms: 500,
    stepP95Ms: 900,
    inputTokens: 1000,
    outputTokens: 200,
    durationMs: 3000,
    ...overrides,
  };
}

describe('parseResults', () => {
  it('parses run records and skips junk lines', () => {
    const jsonl = [
      JSON.stringify(record({ task: 'a' })),
      'not json at all',
      '{"type":"tool-end","callId":"x"}', // event dump line, not a run record
      '42',
      '',
      JSON.stringify(record({ task: 'b', pass: false })),
    ].join('\n');
    const records = parseResults(jsonl);
    expect(records.map((r) => r.task)).toEqual(['a', 'b']);
  });
});

describe('summarize', () => {
  it('groups by task and averages counters', () => {
    const records = [
      record({ task: 'a', pass: true, steps: 4, inputTokens: 1000 }),
      record({ task: 'a', pass: false, steps: 8, inputTokens: 3000 }),
      record({ task: 'b', pass: true, steps: 2 }),
    ];
    const summaries = summarize(records);
    expect(summaries.map((s) => s.task)).toEqual(['a', 'b']);
    const a = summaries[0]!;
    expect(a.runs).toBe(2);
    expect(a.passes).toBe(1);
    expect(a.meanSteps).toBe(6);
    expect(a.meanInputTokens).toBe(2000);
    expect(summaries[1]!.passes).toBe(1);
  });

  it('tolerates records missing newer counters', () => {
    const legacy = record({ task: 'a' }) as unknown as Record<string, unknown>;
    delete legacy.pathErrors;
    delete legacy.repairs;
    delete legacy.loopNudges;
    delete legacy.loopStops;
    delete legacy.compactions;
    delete legacy.stepP50Ms;
    delete legacy.stepP95Ms;
    const summaries = summarize([legacy as unknown as RunRecord]);
    expect(summaries[0]!.meanPathErrors).toBe(0);
    expect(summaries[0]!.meanRepairs).toBe(0);
    expect(summaries[0]!.meanLoopNudges).toBe(0);
    expect(summaries[0]!.meanLoopStops).toBe(0);
    expect(summaries[0]!.meanCompactions).toBe(0);
    expect(summaries[0]!.meanStepP95Ms).toBe(0);
  });

  it('averages loop and latency counters', () => {
    const summaries = summarize([
      record({ task: 'a', loopNudges: 2, loopStops: 1, compactions: 3, stepP95Ms: 1000 }),
      record({ task: 'a', loopNudges: 0, loopStops: 0, compactions: 1, stepP95Ms: 2000 }),
    ]);
    expect(summaries[0]!.meanLoopNudges).toBe(1);
    expect(summaries[0]!.meanLoopStops).toBe(0.5);
    expect(summaries[0]!.meanCompactions).toBe(2);
    expect(summaries[0]!.meanStepP95Ms).toBe(1500);
  });
});

describe('percentile', () => {
  it('returns 0 for empty input', () => {
    expect(percentile([], 50)).toBe(0);
  });
  it('returns the only value for single input', () => {
    expect(percentile([7], 50)).toBe(7);
    expect(percentile([7], 95)).toBe(7);
  });
  it('computes nearest-rank percentiles without mutating input', () => {
    const values = [50, 10, 40, 20, 30];
    expect(percentile(values, 50)).toBe(30);
    expect(percentile(values, 95)).toBe(50);
    expect(percentile(values, 100)).toBe(50);
    expect(values).toEqual([50, 10, 40, 20, 30]);
  });
});

describe('formatComparison', () => {
  it('shows per-task deltas and a TOTAL row', () => {
    const a = summarize([record({ task: 'a', pass: false, steps: 10 }), record({ task: 'a', pass: true, steps: 10 })]);
    const b = summarize([record({ task: 'a', pass: true, steps: 6 }), record({ task: 'a', pass: true, steps: 6 })]);
    const out = formatComparison(a, b, 'base', 'cand');
    expect(out).toContain('A = base');
    expect(out).toContain('B = cand');
    expect(out).toContain('1/2 → 2/2');
    expect(out).toContain('10 → 6 (-4)');
    expect(out).toContain('TOTAL');
  });

  it('handles tasks present on only one side', () => {
    const a = summarize([record({ task: 'only-a' })]);
    const b = summarize([record({ task: 'only-b' })]);
    const out = formatComparison(a, b, 'x', 'y');
    expect(out).toContain('only-a');
    expect(out).toContain('only-b');
    expect(out).toContain('only one side');
  });
});
