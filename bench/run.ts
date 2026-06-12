/**
 * Headless eval-harness skeleton: run one prompt against a model with
 * auto-allowed permissions, emitting events as JSONL on stdout. The seam for
 * benchmarking harness changes against real local models.
 *
 *   npx tsx bench/run.ts --model ollama/qwen2.5-coder:14b --cwd /tmp/fixture "fix the failing test"
 */
import { createEngine } from '../src/engine/engine.js';
import { bootstrapNetwork } from '../src/util/net-bootstrap.js';
import { percentile } from './lib.js';

interface BenchArgs {
  model?: string;
  cwd?: string;
  prompt: string;
  quiet: boolean;
  overrides?: Record<string, unknown>;
}

function parseArgs(argv: string[]): BenchArgs {
  const args: BenchArgs = { prompt: '', quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--model' || a === '-m') args.model = argv[++i];
    else if (a === '--cwd') args.cwd = argv[++i];
    else if (a === '--quiet' || a === '-q') args.quiet = true;
    else if (a === '--overrides') {
      try {
        args.overrides = JSON.parse(argv[++i] ?? '{}') as Record<string, unknown>;
      } catch (err) {
        console.error(`--overrides is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(2);
      }
    } else if (!a.startsWith('-')) args.prompt = args.prompt === '' ? a : `${args.prompt} ${a}`;
  }
  return args;
}

async function main(): Promise<void> {
  bootstrapNetwork();
  const args = parseArgs(process.argv.slice(2));
  if (args.prompt === '') {
    console.error('usage: tsx bench/run.ts [--model ref] [--cwd dir] [--quiet] [--overrides json] "<prompt>"');
    process.exit(2);
  }

  const started = Date.now();
  const engine = await createEngine({
    cwd: args.cwd,
    model: args.model,
    permissionHandler: async () => ({ behavior: 'allow' }),
    configOverrides: { sessionTitles: false, ...(args.overrides ?? {}) },
  });

  const counters = {
    steps: 0,
    toolCalls: 0,
    toolErrors: 0,
    repairs: 0,
    loopNudges: 0,
    loopStops: 0,
    compactions: 0,
    inputTokens: 0,
    outputTokens: 0,
  };
  const stepDurations: number[] = [];
  let stepStartedAt = 0;
  let finalText = '';
  let stopReason = 'unknown';

  engine.on((ev) => {
    if (!args.quiet && ev.type !== 'text-delta' && ev.type !== 'thinking-delta') {
      console.log(JSON.stringify({ t: Date.now() - started, ...ev }));
    }
    switch (ev.type) {
      case 'step-start':
        counters.steps++;
        stepStartedAt = Date.now();
        break;
      case 'tool-end':
        counters.toolCalls++;
        if (ev.result.isError) counters.toolErrors++;
        break;
      case 'harness':
        if (ev.kind === 'repair') counters.repairs++;
        else if (ev.kind === 'loop-nudge' || ev.kind === 'failed-call-nudge') counters.loopNudges++;
        else if (ev.kind === 'loop-stop') counters.loopStops++;
        break;
      case 'compaction':
        if (ev.phase === 'end') counters.compactions++;
        break;
      case 'assistant':
        if (stepStartedAt > 0) {
          stepDurations.push(Date.now() - stepStartedAt);
          stepStartedAt = 0;
        }
        if (ev.message.content.trim() !== '') finalText = ev.message.content;
        if (ev.message.usage?.promptTokens) counters.inputTokens = ev.message.usage.promptTokens;
        if (ev.message.usage?.completionTokens) counters.outputTokens += ev.message.usage.completionTokens;
        break;
      case 'turn-end':
        stopReason = ev.stopReason;
        break;
      default:
        break;
    }
  });

  await engine.handleInput(args.prompt);
  await engine.dispose();

  console.log(
    JSON.stringify({
      result: {
        stopReason,
        durationMs: Date.now() - started,
        stepP50Ms: Math.round(percentile(stepDurations, 50)),
        stepP95Ms: Math.round(percentile(stepDurations, 95)),
        ...counters,
        finalText,
      },
    }),
  );
  process.exit(stopReason === 'stop' ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
