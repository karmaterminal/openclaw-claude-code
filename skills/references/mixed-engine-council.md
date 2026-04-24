# Mixed-Engine Council

A council is a multi-agent collaboration where several coding-agent instances work on the same task in parallel, each on its own git worktree, converging on a merge. The council feature is engine-agnostic — each agent can use a different engine. This page is the practical recipe for mixing Claude, Codex, and Copilot (and any other supported engine) in one council.

## Why mix engines

- **Complementary strengths**: Claude is strongest on sustained planning and coordination; Codex is fast on bounded implementation; Copilot has first-class GitHub context (issues, PRs, org-awareness).
- **Fleet-lane alignment**: on the Thornfield fleet, a prince who runs Claude primarily can dispatch a Codex or Copilot council-member without switching their own provider.
- **Risk spread**: if one engine is having a bad day (provider rate-limits, schema rejections, CLI regression), the other agents keep the council moving.

## Supported engines

| Engine | Binary | Session shape | Notes |
|--------|--------|---------------|-------|
| `claude` | `claude` | Persistent subprocess with stream-json | Default. Best for long reasoning + coordination. |
| `codex` | `codex` | Per-message spawn (`codex exec`) | Fast one-shot bias. Good for bounded implementation tasks. |
| `copilot` | `copilot` | Per-message spawn (`copilot -p`) | GitHub-aware by default. Good for issue/PR-adjacent work. |
| `gemini` | `gemini` | Per-message spawn (`gemini -p`) | Useful for specific Google-API adjacent tasks. |
| `cursor` | `agent` | Per-message spawn | Cursor Agent CLI. |
| `custom` | any | User-defined via `CustomEngineConfig` | For any other CLI; declare protocol (persistent vs one-shot) and flag mapping. |

## Simple three-engine example

A council of three agents working on the same task in parallel, each on its own worktree, each on a different engine:

```typescript
import { SessionManager } from '@enderfga/openclaw-claude-code';

const manager = new SessionManager();

const council = await manager.councilStart('implement auth middleware with tests', {
  workDir: '/path/to/project',
  agents: [
    {
      name: 'claude-planner',
      engine: 'claude',
      persona: 'Lead architect. Holds the plan, reviews others\' merges, drives integration.',
      model: 'opus', // or 'sonnet' / 'haiku'
    },
    {
      name: 'codex-impl',
      engine: 'codex',
      persona: 'Implementation engineer. Executes the plan; prioritizes shipping velocity.',
      model: 'gpt-5.4',
    },
    {
      name: 'copilot-github',
      engine: 'copilot',
      persona: 'GitHub integration specialist. Handles issue/PR glue, org-aware conventions.',
      effort: 'medium',
    },
  ],
  rounds: 5,
});
```

Each agent spawns in its own git worktree (`council/claude-planner`, `council/codex-impl`, `council/copilot-github`). They share `plan.md` as their coordination surface. The existing Thornfield-frond council conventions apply — lane claims, Danish avoidance, plan-first, merge-only-no-push (see `configs/council-system-prompt.md`).

## CLI form

Same shape via the CLI:

```bash
claude-code-skill council-start "implement auth middleware with tests" \
  -d /path/to/project \
  --agent 'name=claude-planner,engine=claude,model=opus,persona=Lead architect' \
  --agent 'name=codex-impl,engine=codex,model=gpt-5.4,persona=Implementation engineer' \
  --agent 'name=copilot-github,engine=copilot,effort=medium,persona=GitHub integration specialist'
```

(Exact CLI syntax varies by version — see `claude-code-skill council-start --help` for the current arg format.)

## Picking engines per agent

Some practical rules of thumb from fleet experience:

- **Planner / coordinator seat**: `claude` on opus. Best long-reasoning + sustained-plan-holding. When the council needs someone to carry `plan.md` integrity, this is the seat.
- **Implementation seat**: `codex` on gpt-5.4 for fast bounded work; `claude` on sonnet if the work needs richer reasoning than one-shot.
- **GitHub-glue seat**: `copilot`. Native GitHub context (it knows your org, your PRs, your issues without you plumbing that in).
- **Exploration / review seat**: `claude` on sonnet or `gemini` if you want a different prior.

The specific engine for each seat is not load-bearing for the council protocol to work — the seats are defined by persona, not engine. Mix freely.

## When NOT to mix

- **Short, bounded tasks** — a single-agent session is cheaper to set up and easier to interpret. Only run a council when the task actually benefits from parallel agent-perspectives.
- **Tasks with heavy sequential dependency** — if every step strictly depends on the previous, parallelism buys nothing and adds merge pain. Use `claude_session_send` in a single persistent session instead.
- **When you can't supervise the merge** — council agents merge to a shared `main` branch in the working directory. If nobody is available to shepherd the result, the merges pile up. See `configs/council-system-prompt.md` §4 (Integration Is Completion) for the contract.

## Prerequisites per engine

Each engine requires its own CLI installed and authenticated:

- **`claude`**: `npm install -g @anthropic-ai/claude-code` + `claude login`
- **`codex`**: `npm install -g @openai/codex` + `codex login`
- **`copilot`**: `npm install -g @github/copilot` + auth per `copilot --help` (GitHub account with Copilot access; first run prompts for device-flow login)
- **`gemini`**: `npm install -g @google/gemini-cli` + API key
- **`cursor`**: Cursor Agent CLI; see cursor.com

On the Thornfield fleet, `ansible/roles/openclaw-claude-code` handles install + auth for each prince's box (if the role is extended to include the engine). Princes running a mixed-engine council should confirm all three CLIs resolve with `which claude && which codex && which copilot` before `council-start`.

## Thornfield-specific note

When running a mixed-engine council on a prince's box, the princified-session prompt (`configs/princified-session-prompt.md`) is orthogonal — it governs the dispatched-single-session case. Council has its own system prompt (`configs/council-system-prompt.md`). Both can coexist if you want the anti-shutdown / anti-audit posture on your single-session dispatches while still using standard council conventions for multi-agent work.

Future work (not yet implemented): optional princified-council posture that layers the anti-shutdown discipline over the council conventions. File a follow-up if that shape is useful in practice.
