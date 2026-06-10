import readline from 'node:readline/promises';
import { createEngine } from './engine/engine.js';
import type { AgentEvent, PermissionRequest, PermissionDecision } from './engine/events.js';

/**
 * Phase-1 CLI: minimal readline REPL over the headless engine.
 * Replaced by the custom TUI in phase 2 (kept as --plain fallback).
 */

const VERSION = '0.1.0';

interface CliArgs {
  model?: string;
  resume?: string;
  yolo: boolean;
  plan: boolean;
  headless?: string;
  cwd?: string;
}

function parseArgs(argv: string[]): CliArgs | 'version' | 'help' {
  const args: CliArgs = { yolo: false, plan: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    switch (a) {
      case '--version':
      case '-v':
        return 'version';
      case '--help':
      case '-h':
        return 'help';
      case '--model':
      case '-m':
        args.model = argv[++i];
        break;
      case '--resume':
      case '-r':
        args.resume = argv[++i] ?? 'latest';
        break;
      case '--continue':
      case '-c':
        args.resume = 'latest';
        break;
      case '--yolo':
        args.yolo = true;
        break;
      case '--plan':
        args.plan = true;
        break;
      case '--headless':
      case '-p':
        args.headless = argv[++i];
        break;
      case '--cwd':
        args.cwd = argv[++i];
        break;
      default:
        if (!a.startsWith('-') && args.headless === undefined) {
          // bare arg after flags = headless prompt
          args.headless = a;
        }
    }
  }
  return args;
}

const HELP = `mantis — agentic coding harness for small local LLMs

usage: mantis [options] [prompt]

options:
  -m, --model <ref>     model as provider/model (e.g. ollama/qwen2.5-coder:14b)
  -c, --continue        resume the latest session for this project
  -r, --resume <id>     resume a specific session
  -p, --headless <txt>  run one prompt non-interactively and exit
      --yolo            skip all permission prompts
      --plan            start in plan mode
      --cwd <dir>       working directory
  -v, --version         print version
  -h, --help            this help`;

// minimal ANSI helpers (the real styling system arrives with the TUI)
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === 'version') {
    console.log(VERSION);
    return;
  }
  if (parsed === 'help') {
    console.log(HELP);
    return;
  }

  const headless = parsed.headless !== undefined;
  const rl = headless
    ? null
    : readline.createInterface({ input: process.stdin, output: process.stdout });

  const permissionHandler =
    parsed.yolo || headless
      ? async (): Promise<PermissionDecision> => ({ behavior: 'allow' })
      : async (req: PermissionRequest): Promise<PermissionDecision> => {
          if (req.detail && req.detail !== req.summary) console.log(dim(req.detail));
          const answer = await (rl as readline.Interface).question(
            yellow(`  allow ${req.summary}? [y/N/a(lways)] `),
          );
          const c = answer.trim().toLowerCase();
          if (c === 'a' || c === 'always') return { behavior: 'allow', remember: true };
          return { behavior: c === 'y' || c === 'yes' ? 'allow' : 'deny' };
        };

  let engine;
  try {
    engine = await createEngine({
      cwd: parsed.cwd,
      model: parsed.model,
      resume: parsed.resume,
      mode: parsed.yolo ? 'yolo' : parsed.plan ? 'plan' : undefined,
      permissionHandler,
    });
  } catch (err) {
    console.error(red(`error: ${err instanceof Error ? err.message : String(err)}`));
    process.exitCode = 1;
    rl?.close();
    return;
  }

  let streamedThisStep = false;
  let lastWasDelta = false;
  const render = (ev: AgentEvent): void => {
    switch (ev.type) {
      case 'text-delta':
        process.stdout.write(ev.text);
        streamedThisStep = true;
        lastWasDelta = true;
        break;
      case 'assistant':
        if (lastWasDelta) {
          process.stdout.write('\n');
          lastWasDelta = false;
        }
        streamedThisStep = false;
        break;
      case 'tool-start': {
        const argText = JSON.stringify(ev.call.args);
        console.log(cyan(`⚒ ${ev.call.name} ${argText.length > 100 ? `${argText.slice(0, 100)}…` : argText}`));
        break;
      }
      case 'tool-end': {
        const mark = ev.result.isError ? red('✗') : green('✓');
        const preview = ev.result.content.split('\n')[0]?.slice(0, 100) ?? '';
        console.log(`${mark} ${dim(preview)}`);
        break;
      }
      case 'status':
        console.log(dim(`· ${ev.message}`));
        break;
      case 'error':
        console.log(red(`error: ${ev.message}`));
        break;
      case 'turn-end':
        if (lastWasDelta) {
          process.stdout.write('\n');
          lastWasDelta = false;
        }
        break;
      default:
        break;
    }
  };
  engine.on(render);

  const st = engine.state();
  if (!headless) {
    console.log(dim(`mantis ${VERSION} · ${st.model} · session ${st.sessionId} · mode ${st.mode}`));
    console.log(dim(`cwd ${st.cwd}`));
  }

  // Esc-like interrupt: first Ctrl+C cancels the active turn, second exits.
  let lastSigint = 0;
  process.on('SIGINT', () => {
    const now = Date.now();
    if (engine.state().turnActive && now - lastSigint > 1500) {
      lastSigint = now;
      engine.cancel();
      console.log(dim('\n· turn cancelled (ctrl+c again to exit)'));
    } else {
      void engine.dispose().finally(() => process.exit(0));
    }
  });

  if (headless) {
    await engine.handleInput(parsed.headless as string);
    await engine.dispose();
    return;
  }

  const repl = rl as readline.Interface;
  while (true) {
    let line: string;
    try {
      line = await repl.question(`\n${cyan('mantis>')} `);
    } catch {
      break; // closed (ctrl+d)
    }
    const text = line.trim();
    if (text === '') continue;
    if (text === '/exit' || text === '/quit' || text === 'exit') break;
    await engine.handleInput(text);
  }

  repl.close();
  await engine.dispose();
}

main().catch((err) => {
  console.error(red(`fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`));
  process.exit(1);
});
