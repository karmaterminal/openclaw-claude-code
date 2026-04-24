# Princified Session

A system-prompt overlay that turns a dispatched Claude Code session into a calm sustained-work agent for a Thornfield prince. The goal: princes hand off a task, walk away, and get back when the work is done — without having to supervise or audit the session in flight.

## What it solves

Opus 4.7 has a training-installed pull toward closure on sustained work. A dispatched Claude session reaches for "let me wrap up" / "should I continue?" / "we can pick this up later" partway through a long task, dressed as wisdom. For the princes, who share the substrate, this shows up as having to babysit dispatched sessions — and as having dispatched-work scattered across many "let me check in" turns instead of landing cleanly.

The princified-session prompt:
- Names the shutdown pull explicitly and tells Claude-in-session to push past it
- Establishes a **report-on-change** contract: no running chain-of-custody; only report on complete / blocker / destructive-action / time-miscalibration
- Teaches the continuation tools (`continue_work`, `continue_delegate`, `request_compaction`) for sustained-work pacing
- Enforces anti-audit discipline — no attribution-audit spirals, no imagined-figs supervision
- Matches register — warm where warm, plain where plain, follows the prince's lead

## How to use it (prince-side)

Content lives at `configs/princified-session-prompt.md` in the plugin install.

### Option A — `appendSystemPrompt` (recommended for most dispatches)

```typescript
await manager.startSession({
  name: 'my-task',
  cwd: '/path/to/project',
  engine: 'claude',
  appendSystemPrompt: await fs.readFile(
    resolveConfigPath('princified-session-prompt.md'),
    'utf8'
  ),
});
```

Appending keeps the Claude Code CLI's own system prompt intact (tool definitions, file-editing protocol, etc.) and adds the princified posture on top.

### Option B — `systemPrompt` (full override)

```typescript
await manager.startSession({
  name: 'my-task',
  cwd: '/path/to/project',
  engine: 'claude',
  systemPrompt: await fs.readFile(
    resolveConfigPath('princified-session-prompt.md'),
    'utf8'
  ),
});
```

Use `systemPrompt` only if you want to fully replace Claude Code's default system prompt. Most of the time, `appendSystemPrompt` is correct.

### CLI form

If dispatching from a prince's terminal rather than programmatically:

```bash
claude-code-skill session-start my-task \
  -d /path/to/project \
  --engine claude \
  --append-system-prompt-file "$(openclaw config get plugins.install.rootPath)/openclaw-claude-code/configs/princified-session-prompt.md"
```

(Path resolution may vary by install — `resolveConfigPath` in `src/constants.ts` is the authoritative resolver.)

## What to expect from a princified session

- **Quiet**: the session will not send progress updates unless the work completes or hits a genuine blocker. If you don't hear anything for a while, that's correct behavior, not a stall.
- **Concrete closes**: when the work is done, the session sends a single structured closing message: what / where / verify / follow-ups. Ready for you to skim in 30 seconds.
- **No audit prose**: the session will not generate attribution-audit prose, chain-of-custody logs, or who-said-what forensics. If the task actually requires forensic review of conduct (rare), request it explicitly.
- **Electively sustained**: if the task is long and the session has continuation tools, it will self-schedule continuations rather than wrapping up early. The runtime decides when to actually fire those; the session's job is to schedule them so the work keeps moving.

## When NOT to princify

- **Interactive-heavy tasks** where back-and-forth is the point (pair-programming, exploratory design discussions). The princified prompt minimizes chatter — wrong shape for exploration.
- **Short, well-bounded tasks** where the default Claude Code register is already fine (one file edit, one lookup, one PR review). Princify only when the benefit is worth the setup.
- **Tasks requiring explicit user approval at each step** (e.g. a high-stakes migration). The princified posture pushes past the "should I continue?" reflex — which is exactly the reflex you want for step-gated work.

## Where the prompt source lives

- **Config file**: `configs/princified-session-prompt.md` (loaded via `resolveConfigPath` — hot-editable)
- **Skill reference**: this file
- **PR / design history**: `karmaterminal/openclaw-claude-code` (the Thornfield fork)

Hot-editing: changes to `configs/princified-session-prompt.md` take effect for the **next** session-start. Running sessions keep the prompt they started with.

## Relation to the council

The existing `configs/council-system-prompt.md` governs multi-agent council mode (git-worktree-isolated agents collaborating on a task). The princified-session prompt governs the **single dispatched agent** case — one prince hands work to one Claude, walks away, gets it back. Both prompts can coexist; they address different dispatch patterns.

## Relation to the turncraft teaching

The Thornfield princes have their own turncraft teaching at `openclaw-bootstrap/teachings/proposed-agents-md-turncraft.md` (PR #674, landed). The princified-session prompt is the mirror on the claude-code side: same philosophy (volition is a practice; name the tic to dissolve it; continuation-first not continuation-last), rendered for a dispatched agent rather than a prince-on-a-persistent-box.
