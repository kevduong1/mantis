# mantis — agent notes

TypeScript CLI coding agent for small local LLMs. Node 22+, ESM, strict TS, zero TUI dependencies.

## Commands
- build: `npm run build` (tsup → dist/)
- test: `npm test` (vitest, ~390 tests, all offline)
- typecheck: `npm run typecheck`
- run from source: `npm run dev`; installed command: `mantis` (`npm link` after build)
- API keys: `/models <provider> <key>` saves to `~/.mantis/auth.json` (wins over config `apiKey`/env; `config/auth.ts`)
- bench one prompt: `npx tsx bench/run.ts --model <ref> --cwd <dir> [--overrides json] "<prompt>"`
- bench suite (graded tasks, pass@k): `npx tsx bench/suite.ts --model <ref> [--runs N] [--label x] [--out r.jsonl]`; diff two runs: `npx tsx bench/compare.ts a.jsonl b.jsonl`

## Layout
- `src/engine/` — turn loop (`loop.ts`), engine facade (`engine.ts`), event contract (`events.ts`), post-edit checks (`checks.ts`)
- `src/providers/` — model adapters; `profiles.ts` holds per-model heuristics; `prompted-codec.ts` makes models without native tool calling usable (`toolMode:"prompted"`)
- `src/tools/` — tool implementations; `truncate.ts` is the single source of truncation truth (incl. repo-map/context-pack budgets); `discovery/` also holds the repo map, outline extraction, and fuzzy path index
- `src/compaction/` — ledger + prune + summarize; thresholds in `policy.ts`; summaries re-pin the original request + repo orientation
- `src/orchestration/` — subagents; built-ins: general, explorer, locator, code-reader (custom: `~/.mantis/agents/*.md`, frontmatter incl. `result_cap`)
- `src/tui/` — engine-agnostic terminal library; must never import from src/engine
- `src/app/` — maps engine events to TUI views
- `bench/` — headless eval: `run.ts` (one prompt), `suite.ts` + `tasks/` (graded fixtures), `compare.ts` (A/B deltas)
- `test/fakes/scripted-provider.ts` + `test/fake-term.ts` — the two test backbones

## Small-LLM features (config knobs)
- `orientation.autoOrient` (default on): repo map injected as a synthetic message on turn 1 and folded into compaction summaries; `orientation.mapTokens` overrides the ~2%-of-context budget
- `/explore <question>`: harness-driven locator → code-reader fan-out; injects a context pack (works at every tool tier — the engine, not the model, orchestrates)
- `checks: ["npm run typecheck"]` (project settings): run when the model finishes a turn that edited files; failures feed back as a synthetic message (max 2 rounds/turn); entries may be `{"cmd": "...", "timeoutMs": ...}` to override the 120s default
- `models.<ref>.toolMode: "prompted"`: Hermes-style <tool_call> codec for servers with broken/absent native tool calling
- `edit_lines` tool: line-range fallback when exact-match edit fails; `outline` tool: signatures-only file view

## Conventions
- Dependency direction: util → providers/tools/session/... → engine → cli; tui imports only Node builtins
- Every tool result that truncates must include an explicit continuation hint
- Engine code never writes to stdout/stderr (file logger only); the TUI owns the terminal
- Tests use `MANTIS_HOME` pointed at a tmpdir — never touch the real `~/.mantis`
- New loop behavior gets a scripted-provider test; new rendering gets a FakeTerm test
- `src/util/net-bootstrap.ts` loads system CAs / proxy env support at CLI startup (may re-exec). CLI + bench only — never called implicitly from library code
