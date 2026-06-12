/**
 * Bench suite runner: each task under bench/tasks/<name>/ is a fixture dir, a
 * prompt, and a held-out grader script that decides pass/fail.
 *
 *   npx tsx bench/suite.ts --model ollama/qwen2.5-coder:14b [--tasks fix-failing-test,grep-then-fix]
 *     [--runs 3] [--label baseline] [--overrides '{"models":{...}}'] [--out results.jsonl] [--keep]
 *
 * Task layout: task.json { prompt, budget?: { maxSteps? }, timeoutMs?, grade }
 * plus fixture/ (copied to a fresh tmpdir per run; the grader lives OUTSIDE the
 * fixture so the model can't read or edit it).
 *
 * One JSON run record per line on stdout (bench/lib.ts RunRecord); human
 * summary on stderr. Exit 0 iff every run passed.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngine } from '../src/engine/engine.js';
import { bootstrapNetwork } from '../src/util/net-bootstrap.js';
import { percentile, summarize, type RunRecord } from './lib.js';

interface SuiteArgs {
  model?: string;
  tasks?: string[];
  runs: number;
  label: string;
  overrides?: Record<string, unknown>;
  out?: string;
  keep: boolean;
  verbose: boolean;
}

interface TaskSpec {
  name: string;
  dir: string;
  prompt: string;
  grade: string;
  maxSteps?: number;
  timeoutMs: number;
}

const DEFAULT_TASK_TIMEOUT_MS = 600_000;
const GRADE_TIMEOUT_MS = 60_000;

function parseArgs(argv: string[]): SuiteArgs {
  const args: SuiteArgs = { runs: 1, label: 'default', keep: false, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--model' || a === '-m') args.model = argv[++i];
    else if (a === '--tasks') args.tasks = (argv[++i] ?? '').split(',').map((t) => t.trim()).filter(Boolean);
    else if (a === '--runs') args.runs = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--label') args.label = argv[++i] ?? 'default';
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--keep') args.keep = true;
    else if (a === '--verbose') args.verbose = true;
    else if (a === '--overrides') {
      try {
        args.overrides = JSON.parse(argv[++i] ?? '{}') as Record<string, unknown>;
      } catch (err) {
        console.error(`--overrides is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(2);
      }
    }
  }
  return args;
}

async function loadTasks(tasksDir: string, filter?: string[]): Promise<TaskSpec[]> {
  let names: string[];
  try {
    names = (await fs.readdir(tasksDir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    console.error(`no tasks dir at ${tasksDir}`);
    process.exit(2);
  }
  if (filter) names = names.filter((n) => filter.includes(n));
  const specs: TaskSpec[] = [];
  for (const name of names.sort()) {
    const dir = path.join(tasksDir, name);
    let raw: string;
    try {
      raw = await fs.readFile(path.join(dir, 'task.json'), 'utf8');
    } catch {
      continue; // not a task dir
    }
    const json = JSON.parse(raw) as {
      prompt?: string;
      grade?: string;
      budget?: { maxSteps?: number };
      timeoutMs?: number;
    };
    if (typeof json.prompt !== 'string' || typeof json.grade !== 'string') {
      console.error(`skipping ${name}: task.json needs string "prompt" and "grade"`);
      continue;
    }
    specs.push({
      name,
      dir,
      prompt: json.prompt,
      grade: path.resolve(dir, json.grade),
      maxSteps: json.budget?.maxSteps,
      timeoutMs: json.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
    });
  }
  return specs;
}

function runGrader(grade: string, cwd: string): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn('bash', [grade], { cwd, timeout: GRADE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', (err) => resolve({ ok: false, output: String(err) }));
    child.on('close', (code) => resolve({ ok: code === 0, output: output.slice(-2000) }));
  });
}

async function runOnce(task: TaskSpec, run: number, args: SuiteArgs): Promise<RunRecord> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), `mantis-bench-${task.name}-`));
  const fixture = path.join(task.dir, 'fixture');
  try {
    await fs.cp(fixture, tmp, { recursive: true });
  } catch {
    // fixture-less tasks start from an empty dir
  }

  const started = Date.now();
  const counters = {
    steps: 0,
    toolCalls: 0,
    toolErrors: 0,
    pathErrors: 0,
    repairs: 0,
    loopNudges: 0,
    loopStops: 0,
    compactions: 0,
    inputTokens: 0,
    outputTokens: 0,
  };
  const stepDurations: number[] = [];
  let stepStartedAt = 0;
  let stopReason = 'unknown';

  const engine = await createEngine({
    cwd: tmp,
    model: args.model,
    permissionHandler: async () => ({ behavior: 'allow' }),
    configOverrides: {
      sessionTitles: false,
      ...(task.maxSteps ? { maxStepsPerTurn: task.maxSteps } : {}),
      ...(args.overrides ?? {}),
    },
  });
  engine.on((ev) => {
    if (args.verbose && ev.type !== 'text-delta' && ev.type !== 'thinking-delta') {
      console.error(JSON.stringify({ t: Date.now() - started, ...ev }));
    }
    switch (ev.type) {
      case 'step-start':
        counters.steps++;
        stepStartedAt = Date.now();
        break;
      case 'tool-end':
        counters.toolCalls++;
        if (ev.result.isError) {
          counters.toolErrors++;
          if (ev.result.content.startsWith('File not found')) counters.pathErrors++;
        }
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
        if (ev.message.usage?.promptTokens) counters.inputTokens += ev.message.usage.promptTokens;
        if (ev.message.usage?.completionTokens) counters.outputTokens += ev.message.usage.completionTokens;
        break;
      case 'turn-end':
        stopReason = ev.stopReason;
        break;
      default:
        break;
    }
  });

  const watchdog = setTimeout(() => engine.cancel(), task.timeoutMs);
  try {
    await engine.handleInput(task.prompt);
  } catch (err) {
    stopReason = 'error';
    console.error(`[${task.name} run ${run}] engine error: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearTimeout(watchdog);
    await engine.dispose();
  }

  const graded = await runGrader(task.grade, tmp);
  if (!graded.ok && args.verbose) console.error(`[${task.name} run ${run}] grader:\n${graded.output}`);

  if (args.keep) console.error(`[${task.name} run ${run}] workdir kept: ${tmp}`);
  else await fs.rm(tmp, { recursive: true, force: true });

  return {
    task: task.name,
    model: engine.state().model,
    label: args.label,
    run,
    pass: graded.ok,
    stopReason,
    durationMs: Date.now() - started,
    stepP50Ms: Math.round(percentile(stepDurations, 50)),
    stepP95Ms: Math.round(percentile(stepDurations, 95)),
    ...counters,
  };
}

async function main(): Promise<void> {
  bootstrapNetwork();
  const args = parseArgs(process.argv.slice(2));
  // Isolate session/artifact writes from the user's real ~/.mantis.
  if (!process.env.MANTIS_HOME) {
    process.env.MANTIS_HOME = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-bench-home-'));
  }

  const tasksDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tasks');
  const tasks = await loadTasks(tasksDir, args.tasks);
  if (tasks.length === 0) {
    console.error('no tasks matched');
    process.exit(2);
  }

  const records: RunRecord[] = [];
  for (const task of tasks) {
    for (let run = 1; run <= args.runs; run++) {
      console.error(`>> ${task.name} run ${run}/${args.runs}`);
      const record = await runOnce(task, run, args);
      records.push(record);
      const line = JSON.stringify(record);
      console.log(line);
      if (args.out) await fs.appendFile(args.out, `${line}\n`);
    }
  }

  console.error('');
  for (const s of summarize(records)) {
    console.error(
      `${s.task.padEnd(24)} pass ${s.passes}/${s.runs}  steps ${s.meanSteps.toFixed(1)}  ` +
        `toolErr ${s.meanToolErrors.toFixed(1)}  in ${Math.round(s.meanInputTokens)}  out ${Math.round(s.meanOutputTokens)}`,
    );
  }
  process.exit(records.every((r) => r.pass) ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
