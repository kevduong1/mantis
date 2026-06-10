# mantis — agent notes

TypeScript CLI coding agent for small local LLMs. Node 22+, ESM, strict TS, zero TUI dependencies.

## Commands
- build: `npm run build` (tsup → dist/)
- test: `npm test` (vitest, ~280 tests, all offline)
- typecheck: `npm run typecheck`
- run from source: `npm run dev`

## Layout
- `src/engine/` — turn loop (`loop.ts`), engine facade (`engine.ts`), event contract (`events.ts`)
- `src/providers/` — model adapters; `profiles.ts` holds per-model heuristics
- `src/tools/` — tool implementations; `truncate.ts` is the single source of truncation truth
- `src/compaction/` — ledger + prune + summarize; thresholds in `policy.ts`
- `src/tui/` — engine-agnostic terminal library; must never import from src/engine
- `src/app/` — maps engine events to TUI views
- `test/fakes/scripted-provider.ts` + `test/fake-term.ts` — the two test backbones

## Conventions
- Dependency direction: util → providers/tools/session/... → engine → cli; tui imports only Node builtins
- Every tool result that truncates must include an explicit continuation hint
- Engine code never writes to stdout/stderr (file logger only); the TUI owns the terminal
- Tests use `MANTIS_HOME` pointed at a tmpdir — never touch the real `~/.mantis`
- New loop behavior gets a scripted-provider test; new rendering gets a FakeTerm test
