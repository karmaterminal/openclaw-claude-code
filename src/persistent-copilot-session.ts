/**
 * Persistent Copilot Session — wraps GitHub `copilot` CLI (@github/copilot)
 *
 * Like Codex and Gemini, the `copilot` CLI does not maintain a persistent
 * subprocess for our purposes. Each send() spawns a new `copilot` process
 * in non-interactive mode (`-p <prompt> --allow-all-tools`). The "session"
 * is persistent in the sense that:
 *   - Working directory (cwd) carries accumulated code changes across sends
 *   - Stats, history, and cost are tracked continuously
 *   - The session has consistent lifecycle semantics (start/stop/pause/resume)
 *
 * Future: copilot CLI supports `--resume <sessionId>` which could wire to a
 * true persistent session across sends. Not implemented in this initial
 * integration to keep the first shape small and easy to verify.
 */

import { spawn, ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  type SessionConfig,
  type SessionStats,
  type StreamEvent,
  type ISession,
  type SessionSendOptions,
  type TurnResult,
  type EffortLevel,
  type CostBreakdown,
  getModelPricing as _getModelPricingBase,
} from './types.js';
import { estimateTokens, resolveAlias } from './models.js';

import { MAX_HISTORY_ITEMS, DEFAULT_HISTORY_LIMIT, SESSION_EVENT } from './constants.js';

function getModelPricing(model?: string) {
  // Copilot-CLI's default backend varies; we use a generic fallback until
  // copilot exposes per-response model identification.
  return _getModelPricingBase(model, 'claude-sonnet-4-5');
}

// ─── PersistentCopilotSession ───────────────────────────────────────────────

export class PersistentCopilotSession extends EventEmitter implements ISession {
  private options: SessionConfig;
  private copilotBin: string;
  private _isReady = false;
  private _isPaused = false;
  private _isBusy = false;
  private currentProc: ChildProcess | null = null;
  private currentRequestId = 0;
  private _startTime: string | null = null;
  private _history: Array<{ time: string; type: string; event: unknown }> = [];

  public sessionId?: string;
  private _stats = {
    turns: 0,
    toolCalls: 0,
    toolErrors: 0,
    tokensIn: 0,
    tokensOut: 0,
    cachedTokens: 0,
    costUsd: 0,
    lastActivity: null as string | null,
  };

  constructor(config: SessionConfig, copilotBin?: string) {
    super();
    this.copilotBin = copilotBin || process.env.COPILOT_BIN || 'copilot';
    this.options = {
      ...config,
      permissionMode: config.permissionMode || 'bypassPermissions',
    };
  }

  get pid(): number | undefined {
    return this.currentProc?.pid ?? undefined;
  }

  get isReady(): boolean {
    return this._isReady;
  }
  get isPaused(): boolean {
    return this._isPaused;
  }
  get isBusy(): boolean {
    return this._isBusy;
  }

  // ─── Start ───────────────────────────────────────────────────────────────

  async start(): Promise<this> {
    if (this.options.cwd) {
      this.options.cwd = path.resolve(this.options.cwd);
      if (!fs.existsSync(this.options.cwd)) {
        fs.mkdirSync(this.options.cwd, { recursive: true });
      }
    }

    this.sessionId = `copilot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this._startTime = new Date().toISOString();
    this._isReady = true;
    this.emit(SESSION_EVENT.READY);
    this.emit(SESSION_EVENT.INIT, { type: 'system', subtype: 'init', session_id: this.sessionId });
    return this;
  }

  // ─── Send ────────────────────────────────────────────────────────────────

  async send(
    message: string | unknown[],
    options: SessionSendOptions = {},
  ): Promise<TurnResult | { requestId: number; sent: boolean }> {
    if (!this._isReady) throw new Error('Session not ready. Call start() first.');

    const requestId = ++this.currentRequestId;
    const textMessage = typeof message === 'string' ? message : JSON.stringify(message);

    if (!options.waitForComplete) {
      this._runCopilot(textMessage, options).catch((err) => this.emit(SESSION_EVENT.ERROR, err));
      return { requestId, sent: true };
    }

    this._isBusy = true;
    try {
      return await this._runCopilot(textMessage, options);
    } finally {
      this._isBusy = false;
    }
  }

  private async _runCopilot(message: string, options: SessionSendOptions): Promise<TurnResult> {
    // Non-interactive mode: -p / --prompt for the prompt, --allow-all-tools
    // required for non-interactive operation (CLI refuses to proceed without
    // it since tool permissions would otherwise prompt for approval).
    const args: string[] = ['-p', message, '--allow-all-tools', '--no-color', '--output-format', 'text'];

    // Reasoning effort
    if (this.options.effort) {
      // copilot effort options: low | medium | high | xhigh
      args.push('--effort', this.options.effort);
    }

    // CWD as allowed directory (copilot allowlists paths; add the cwd so
    // file ops don't prompt for permission)
    if (this.options.cwd) {
      args.push('--add-dir', this.options.cwd);
    }

    const timeout = options.timeout || 300_000;

    return new Promise<TurnResult>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let settled = false;

      const proc = spawn(this.copilotBin, args, {
        cwd: this.options.cwd,
        env: { ...process.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.currentProc = proc;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          proc.kill('SIGTERM');
          reject(new Error('Timeout waiting for Copilot response'));
        }
      }, timeout);

      proc.stdout?.on('data', (data: Buffer) => {
        const chunk = data.toString();
        stdout += chunk;
        try {
          options.callbacks?.onText?.(chunk);
        } catch {
          // callback errors are non-fatal
        }
        this.emit(SESSION_EVENT.TEXT, chunk);
      });

      proc.stderr?.on('data', (data: Buffer) => {
        stderr += data.toString();
        this.emit(SESSION_EVENT.LOG, `[copilot-stderr] ${data.toString()}`);
      });

      proc.on('close', (code) => {
        clearTimeout(timer);
        this.currentProc = null;

        if (settled) return;
        settled = true;

        const now = new Date().toISOString();
        this._stats.turns++;
        this._stats.lastActivity = now;

        // Rough token estimate — copilot CLI doesn't surface usage in text
        // output. Future: parse --output-format stream-json if/when we switch
        // to streaming mode for token accuracy.
        const estimatedOutputTokens = estimateTokens(stdout);
        const estimatedInputTokens = estimateTokens(message);
        this._stats.tokensIn += estimatedInputTokens;
        this._stats.tokensOut += estimatedOutputTokens;
        this._updateCost();

        this._history.push({ time: now, type: 'result', event: { text: stdout, code } });
        if (this._history.length > MAX_HISTORY_ITEMS) this._history.shift();

        const event: StreamEvent = {
          type: 'result',
          result: stdout,
          stop_reason: code === 0 ? 'end_turn' : 'error',
        };

        this.emit(SESSION_EVENT.RESULT, event);
        this.emit(SESSION_EVENT.TURN_COMPLETE, event);

        if (code !== 0) {
          const errMsg = stderr || `Copilot exited with code ${code}`;
          reject(new Error(errMsg));
        } else {
          resolve({ text: stdout, event });
        }
      });

      proc.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    });
  }

  // ─── Utilities ───────────────────────────────────────────────────────────

  getStats(): SessionStats & { sessionId?: string; uptime: number } {
    return {
      turns: this._stats.turns,
      toolCalls: this._stats.toolCalls,
      toolErrors: this._stats.toolErrors,
      tokensIn: this._stats.tokensIn,
      tokensOut: this._stats.tokensOut,
      cachedTokens: this._stats.cachedTokens,
      costUsd: Math.round(this._stats.costUsd * 10000) / 10000,
      isReady: this._isReady,
      startTime: this._startTime,
      lastActivity: this._stats.lastActivity,
      contextPercent: 0,
      sessionId: this.sessionId,
      uptime: this._startTime ? Math.round((Date.now() - new Date(this._startTime).getTime()) / 1000) : 0,
    };
  }

  getHistory(limit = DEFAULT_HISTORY_LIMIT): Array<{ time: string; type: string; event: unknown }> {
    return this._history.slice(-limit);
  }

  async compact(_summary?: string): Promise<TurnResult> {
    // Copilot CLI doesn't support context compaction as an external op —
    // each send is a fresh process and the CLI manages its own context.
    const now = new Date().toISOString();
    const event: StreamEvent = {
      type: 'result',
      result: 'Copilot context is CLI-managed; no external compact supported.',
      stop_reason: 'end_turn',
    };
    this._history.push({ time: now, type: 'compact', event });
    return { text: '', event };
  }

  stop(): void {
    if (this.currentProc) {
      try {
        this.currentProc.kill('SIGTERM');
      } catch {
        // already exited
      }
      this.currentProc = null;
    }
    this._isReady = false;
    this._isPaused = false;
    this.emit(SESSION_EVENT.CLOSE, 143);
  }

  pause(): void {
    this._isPaused = true;
    this.emit(SESSION_EVENT.PAUSED, { sessionId: this.sessionId });
  }

  resume(): void {
    this._isPaused = false;
    this.emit(SESSION_EVENT.RESUMED, { sessionId: this.sessionId });
  }

  getEffort(): EffortLevel {
    return this.options.effort || 'auto';
  }

  setEffort(level: EffortLevel): void {
    this.options.effort = level;
  }

  getCost(): CostBreakdown {
    const pricing = getModelPricing(this.options.model);
    return {
      model: this.options.model || 'claude-sonnet-4-5',
      tokensIn: this._stats.tokensIn,
      tokensOut: this._stats.tokensOut,
      cachedTokens: 0,
      pricing: { inputPer1M: pricing.input, outputPer1M: pricing.output, cachedPer1M: undefined },
      breakdown: {
        inputCost: (this._stats.tokensIn / 1_000_000) * pricing.input,
        cachedCost: 0,
        outputCost: (this._stats.tokensOut / 1_000_000) * pricing.output,
      },
      totalUsd: this._stats.costUsd,
    };
  }

  resolveModel(alias: string): string {
    return resolveAlias(alias);
  }

  // ─── Cost calc (minimal, mirrors codex shape) ───────────────────────────

  private _updateCost(): void {
    const pricing = getModelPricing(this.options.model);
    if (!pricing) return;
    const inCost = (this._stats.tokensIn / 1_000_000) * pricing.input;
    const outCost = (this._stats.tokensOut / 1_000_000) * pricing.output;
    this._stats.costUsd = inCost + outCost;
  }
}
