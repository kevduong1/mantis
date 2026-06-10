import readline from 'node:readline/promises';
import { filePathProvider } from './app/completers.js';
import { AppController } from './app/controller.js';
import { HistoryStore } from './app/history.js';
import { createEngine, type Engine } from './engine/engine.js';
import type { AgentEvent, PermissionDecision, PermissionRequest } from './engine/events.js';
import { historyPath } from './session/paths.js';
import { log } from './util/log.js';
import { bootstrapNetwork } from './util/net-bootstrap.js';

const VERSION = '0.1.0';

interface CliArgs {
  model?: string;
  resume?: string;
  yolo: boolean;
  plan: boolean;
  plain: boolean;
  headless?: string;
  cwd?: string;
}

function parseArgs(argv: string[]): CliArgs | 'version' | 'help' {
  const args: CliArgs = { yolo: false, plan: false, plain: false };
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
      case '--plain':
        args.plain = true;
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
      --plain           plain readline UI instead of the TUI
      --cwd <dir>       working directory
  -v, --version         print version
  -h, --help            this help`;

/** Actions taken by bootstrapNetwork, logged once the engine's file logger is up. */
let netActions: string[] = [];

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

  // System CAs + proxy env support; may re-exec the process (then never returns).
  netActions = bootstrapNetwork();

  const useTui = parsed.headless === undefined && !parsed.plain && process.stdout.isTTY === true;
  if (useTui) {
    await runTui(parsed);
  } else {
    await runPlain(parsed);
  }
}

// ---- TUI mode -----------------------------------------------------------------

async function runTui(args: CliArgs): Promise<void> {
  let engine: Engine;
  try {
    engine = await createEngine({
      cwd: args.cwd,
      model: args.model,
      resume: args.resume,
      mode: args.yolo ? 'yolo' : args.plan ? 'plan' : undefined,
      // no permissionHandler: asks flow through events → PermissionPrompt
    });
  } catch (err) {
    console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }
  for (const a of netActions) log('info', a);
  const controller = new AppController(engine, {
    history: new HistoryStore(historyPath()),
    extraCompleters: [filePathProvider(engine.cwd)],
  });
  controller.start();
  // the controller owns the process from here (quit() exits)
  await new Promise(() => {});
}

// ---- plain / headless mode -------------------------------------------------------

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;

async function runPlain(args: CliArgs): Promise<void> {
  const headless = args.headless !== undefined;
  const rl = headless ? null : readline.createInterface({ input: process.stdin, output: process.stdout });

  const permissionHandler =
    args.yolo || headless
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

  let engine: Engine;
  try {
    engine = await createEngine({
      cwd: args.cwd,
      model: args.model,
      resume: args.resume,
      mode: args.yolo ? 'yolo' : args.plan ? 'plan' : undefined,
      permissionHandler,
    });
  } catch (err) {
    console.error(red(`error: ${err instanceof Error ? err.message : String(err)}`));
    process.exitCode = 1;
    rl?.close();
    return;
  }
  for (const a of netActions) log('info', a);

  let lastWasDelta = false;
  engine.on((ev: AgentEvent) => {
    switch (ev.type) {
      case 'text-delta':
        process.stdout.write(ev.text);
        lastWasDelta = true;
        break;
      case 'assistant':
      case 'turn-end':
        if (lastWasDelta) {
          process.stdout.write('\n');
          lastWasDelta = false;
        }
        break;
      case 'tool-start': {
        const argText = JSON.stringify(ev.call.args);
        console.log(cyan(`⚒ ${ev.call.name} ${argText.length > 100 ? `${argText.slice(0, 100)}…` : argText}`));
        break;
      }
      case 'tool-end': {
        const mark = ev.result.isError ? red('✗') : green('✓');
        console.log(`${mark} ${dim(ev.result.content.split('\n')[0]?.slice(0, 100) ?? '')}`);
        break;
      }
      case 'status':
        console.log(dim(`· ${ev.message}`));
        break;
      case 'error':
        console.log(red(`error: ${ev.message}`));
        break;
      default:
        break;
    }
  });

  const st = engine.state();
  if (!headless) {
    console.log(dim(`mantis ${VERSION} · ${st.model} · session ${st.sessionId} · mode ${st.mode}`));
  }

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
    await engine.handleInput(args.headless as string);
    await engine.dispose();
    return;
  }

  const repl = rl as readline.Interface;
  while (true) {
    let line: string;
    try {
      line = await repl.question(`\n${cyan('mantis>')} `);
    } catch {
      break;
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
