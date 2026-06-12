# mantis

An agentic coding harness tuned for **small local LLMs** (8k–128k context windows), with a fast custom terminal UI.

mantis is built around one idea: small models need a harness that spends tokens like they're scarce — terse tool schemas, token-aware truncation with explicit continuation hints, tiered context compaction, and forgiving parsers that absorb model sloppiness instead of failing on it.

## Quick start

```sh
npm install
npm run build
npm link             # installs the `mantis` command globally

# point it at any OpenAI-compatible server
mantis --model ollama/qwen2.5-coder:14b
mantis --model lmstudio/devstral-small
mantis --model anthropic/claude-haiku-4-5   # needs an API key (see below)

# non-interactive
mantis -p "explain the build setup" --yolo
```

During development: `npm run dev` (tsx; `npm link` serves the last `npm run build`). Tests: `npm test`.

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

### API keys

Paste a key in the TUI with `/models <provider> <api-key>` — it's saved to `~/.mantis/auth.json` (mode 600) and takes effect immediately; running it again overwrites the key, `/models <provider> clear` removes it. `/models` alone lists every provider and where its key comes from. Resolution order: saved key (auth.json) → `apiKey` in config → the provider's `apiKeyEnv` env var (e.g. `ANTHROPIC_API_KEY`). Pasted keys are never written to prompt history.

### Corporate networks (TLS interception, proxies)

Node's `fetch` trusts only its bundled CA list — not the OS trust store — and ignores `HTTP(S)_PROXY` env vars, so HTTPS providers that work with curl or other tools can fail under Node with `SELF_SIGNED_CERT_IN_CHAIN` / `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`. mantis fixes this at startup: it merges your **system CA store** (where corporate MITM root certs live) into Node's trust store (`tls.setDefaultCACertificates` on Node ≥ 24.4, re-exec with `--use-system-ca` otherwise) and re-execs with `--use-env-proxy` when proxy env vars are set.

If the proxy root cert isn't in your system store either, point `NODE_EXTRA_CA_CERTS` at the PEM. Opt-outs: `MANTIS_NO_SYSTEM_CA=1`, `MANTIS_NO_ENV_PROXY=1`. Library consumers (`createEngine`) are never affected implicitly — call `bootstrapNetwork()` if you want this behavior.

## What it does for small models

- **Token-budgeted everything** — system prompt < 600 tokens; tool results are clamped to a budget derived from the model's context window; every truncation says exactly how to continue (`call read with offset=81`).
- **Repo orientation** — a compressed file tree + key symbols (~2% of context) is injected on the first turn and refreshed after every compaction, so the model never gropes around blind. Toggle with `orientation.autoOrient`.
- **Harness-driven exploration** — `/explore <question>` fans out a `locator` agent (paths + reasons) into a `code-reader` agent (cited answer) and injects the digest as a context pack. The engine orchestrates, so even an 8k model with no `task` tool gets delegated exploration.
- **Prompted tool calls** — `"toolMode": "prompted"` makes models with broken or missing native function calling usable: terse tool docs in the system prompt (cheaper than wire schemas), Hermes-style `<tool_call>` parsing with the full repair ladder, history re-encoded for servers that reject `role:"tool"`.
- **Three-tier compaction** — free pruning of stale tool results → LLM summarization with a structured template (`/compact [focus]` manually) → circuit breaker if the model can't summarize. Summaries re-pin the original request and repo map. Sessions survive compaction across restarts.
- **Forgiving parsing** — a JSON repair ladder absorbs trailing commas, fences, prose-wrapped args; edit matching recovers from wrong indentation and stripped line numbers; misspelled paths get a fuzzy "did you mean" with the exact path to copy; every repair is reported so you learn your model's failure modes.
- **Resilient editing** — `outline` shows a file's signatures with the exact `read` coordinates for each body; `edit_lines` replaces a line range (with a drift-guarding anchor) when exact-match `edit` can't reproduce the text.
- **Post-edit checks** — declare `"checks": ["npm run typecheck"]` in project settings and the harness runs them whenever the model tries to finish a turn that edited files, feeding failures back so "done" means verified (capped at 2 fix rounds per turn). Slow commands can override the default 120s timeout: `{"cmd": "npm test", "timeoutMs": 300000}`.
- **Loop detection** — identical repeated steps, A-B-A-B cycles, and repeats that only shuffle a number get a nudge, then the turn ends; repeated failing calls get targeted hints; paging through a file (advancing offsets) is recognized as progress; leaked chat-template tokens (`<|im_end|>`) are scrubbed; native-mode sessions that emit `<tool_call>` markup get pointed at prompted mode.
- **Tool tiers** — `minimal` (read/write/edit/bash) for <16k contexts, `core` (+grep/glob/outline/todos) for <48k, `full` (+subagents) above, or pick per model.

## Features

- **Sessions** — append-only JSONL under `~/.mantis/projects/<project>/sessions/`; `/resume` picker, `--continue`, auto-titles.
- **Plan mode** — `/plan` restricts to read-only investigation; the model submits a plan you approve, reject, or approve-with-auto-edits.
- **Subagents** — `task` tool delegates to fresh-context workers (`general`, read-only `explorer`, `locator`, `code-reader`, or your own in `~/.mantis/agents/*.md` with a `result_cap`); `/agents max N` tunes concurrency live.
- **Permissions** — `ask` / `auto` / `plan` / `yolo` modes, a table-driven bash safety classifier, and rules like `bash(npm test*)` or `write(src/**)` in config; "always allow" remembers per session.
- **Task list** — `todo_write` tool with a live checklist panel.
- **Custom commands** — drop markdown prompt templates in `~/.mantis/commands/*.md` (`$ARGUMENTS`, `$1`…); `/init` generates a project doc.
- **Custom TUI** — zero-dependency differential renderer in the normal screen buffer (native scrollback preserved), streaming markdown with syntax highlighting, slash + `@file` autocomplete, Esc cancels, Ctrl+C twice quits. `--plain` falls back to a readline REPL.
- **Headless + benchable** — `createEngine()` is a library (`mantis-code` exports it). `bench/run.ts` runs one prompt; `bench/suite.ts` runs graded fixture tasks (held-out grader scripts, `--runs N` for pass@k, `--overrides` to A/B a config change) and `bench/compare.ts` diffs two result files per task.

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

The engine is fully headless — the TUI is one consumer, the bench harness is another. Every loop behavior is tested against a scripted provider (no model needed): `npm test` runs ~390 tests in about a second.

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
