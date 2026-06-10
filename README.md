# mantis

An agentic coding harness tuned for **small local LLMs** (8k–128k context windows), with a fast custom terminal UI.

mantis is built around one idea: small models need a harness that spends tokens like they're scarce — terse tool schemas, token-aware truncation with explicit continuation hints, tiered context compaction, and forgiving parsers that absorb model sloppiness instead of failing on it.

## Quick start

```sh
npm install
npm run build

# point it at any OpenAI-compatible server
node dist/cli.js --model ollama/qwen2.5-coder:14b
node dist/cli.js --model lmstudio/devstral-small
node dist/cli.js --model anthropic/claude-haiku-4-5   # needs ANTHROPIC_API_KEY

# non-interactive
node dist/cli.js -p "explain the build setup" --yolo
```

During development: `npm run dev` (tsx). Tests: `npm test`.

## Providers

One OpenAI-compatible adapter covers Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, and OpenAI; a native Anthropic adapter is included for baselining your harness changes against Claude. Providers and per-model profiles (context window, tool tier, sampling) live in `~/.mantis/config.json`:

```jsonc
{
  "defaultModel": "ollama/qwen2.5-coder:14b",
  "models": {
    "ollama/qwen2.5-coder:14b": { "contextWindow": 32768, "toolProfile": "core" }
  }
}
```

## What it does for small models

- **Token-budgeted everything** — system prompt < 600 tokens; tool results are clamped to a budget derived from the model's context window; every truncation says exactly how to continue (`call read with offset=81`).
- **Three-tier compaction** — free pruning of stale tool results → LLM summarization with a structured template (`/compact [focus]` manually) → circuit breaker if the model can't summarize. Sessions survive compaction across restarts.
- **Forgiving parsing** — a JSON repair ladder absorbs trailing commas, fences, prose-wrapped args; edit matching recovers from wrong indentation and stripped line numbers; every repair is reported so you learn your model's failure modes.
- **Loop detection** — identical repeated steps get a nudge, then the turn ends; repeated failing calls get targeted hints.
- **Tool tiers** — `minimal` (read/write/edit/bash) for <16k contexts, `core` (+grep/glob/todos) for <48k, `full` (+subagents) above, or pick per model.

## Features

- **Sessions** — append-only JSONL under `~/.mantis/projects/<project>/sessions/`; `/resume` picker, `--continue`, auto-titles.
- **Plan mode** — `/plan` restricts to read-only investigation; the model submits a plan you approve, reject, or approve-with-auto-edits.
- **Subagents** — `task` tool delegates to fresh-context workers (`general`, read-only `explorer`, or your own in `~/.mantis/agents/*.md`); `/agents max N` tunes concurrency live.
- **Permissions** — `ask` / `auto` / `plan` / `yolo` modes, a table-driven bash safety classifier, and rules like `bash(npm test*)` or `write(src/**)` in config; "always allow" remembers per session.
- **Task list** — `todo_write` tool with a live checklist panel.
- **Custom commands** — drop markdown prompt templates in `~/.mantis/commands/*.md` (`$ARGUMENTS`, `$1`…); `/init` generates a project doc.
- **Custom TUI** — zero-dependency differential renderer in the normal screen buffer (native scrollback preserved), streaming markdown with syntax highlighting, slash + `@file` autocomplete, Esc cancels, Ctrl+C twice quits. `--plain` falls back to a readline REPL.
- **Headless** — `createEngine()` is a library (`mantis-code` exports it); `bench/run.ts` runs scripted evals with auto-allowed permissions.

## Architecture (src/)

```
engine/        turn loop, events, agent state, loop detection
providers/     openai-compat + anthropic adapters, SSE, retry, JSON repair, model profiles
tools/         read/write/edit/bash/grep/glob/todo/task + discovery seam (fff-ready)
compaction/    token ledger, prune, summarize, policy
permissions/   broker, modes, rules, bash classifier
session/       JSONL store, resume, listing, artifacts
commands/      slash command registry + builtins + custom .md
orchestration/ subagent runner, agent defs
prompts/       system prompt assembly
tui/           zero-dep terminal library (renderer, keys, editor, markdown)
app/           controller wiring engine events → TUI views
```

The engine is fully headless — the TUI is one consumer, the bench harness is another. Every loop behavior is tested against a scripted provider (no model needed): `npm test` runs ~280 tests in under a second.

## Development

```sh
npm run dev          # run from source
npm test             # vitest
npm run typecheck
npm run gallery      # TUI demo against a scripted engine (no model needed)
npm run keyprobe     # debug key decoding in your terminal
MANTIS_HOME=/tmp/m   # sandbox all state for experiments
```

## License

MIT
