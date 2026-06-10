# mantis

An agentic coding harness tuned for **small local LLMs** (8k–128k context windows), with a fast custom terminal UI.

mantis is built around one idea: small models need a harness that spends tokens like they're scarce — terse tool schemas, token-aware truncation with explicit continuation hints, tiered context compaction, and forgiving parsers that absorb model sloppiness instead of failing.

## Features

- **Works with any OpenAI-compatible server** — Ollama, LM Studio, llama.cpp, vLLM, OpenRouter — plus native Anthropic support for baselining.
- **Sessions** persisted as append-only JSONL under `~/.mantis/projects/<project>/sessions/`, resumable with `/resume` or `--continue`.
- **Smart compaction** — three tiers: free pruning of stale tool results → LLM summarization → manual `/compact [instructions]`.
- **Plan mode** — read-only investigation, then a plan approval gate.
- **Subagents** — delegate exploration to fresh-context workers (`task` tool), tunable concurrency via `/agents`.
- **Task lists** — `todo_write` tool with a live checklist panel.
- **Custom zero-dependency TUI** — differential rendering in the normal screen buffer, native scrollback, streaming markdown.

## Quick start

```sh
npm install
npm run dev            # tsx src/cli.ts
# or
npm run build && node dist/cli.js
```

Point it at a local model:

```sh
mantis --model ollama/qwen2.5-coder:14b
```

## Status

Early development. See `~/.claude/plans/` design doc / source for architecture.
