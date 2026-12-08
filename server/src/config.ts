import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

export const ROOT = path.resolve(here, '../..')
export const HOME = os.homedir()
export const PORT = Number(process.env.HQ_PORT ?? 4317)
// Loopback only: this server can start agents that run shell commands.
export const HOST = '127.0.0.1'

export const DATA_DIR = path.join(ROOT, 'data')
export const DB_PATH = path.join(DATA_DIR, 'hq.db')
export const WEB_DIST = path.join(ROOT, 'web', 'dist')

// Where a chat about no project runs. It is outside this repo and every
// project, so the chat picks up none of their files, settings or git state.
export const CHAT_DIR = process.env.HQ_CHAT_DIR ?? path.join(HOME, '.claude-hq', 'chat')

// The local model picker runs Claude Code against this server instead of
// Anthropic's API (an Ollama or llama.cpp instance serving /v1/messages).
export const LOCAL_MODEL = {
  baseUrl: process.env.HQ_LOCAL_MODEL_URL ?? 'http://localhost:11434',
  name: process.env.HQ_LOCAL_MODEL_NAME ?? 'qwen3.6:35b-a3b',
}

export const CLAUDE_DIR = path.join(HOME, '.claude')
export const TRANSCRIPTS_DIR = path.join(CLAUDE_DIR, 'projects')
export const CLAUDE_STATE = path.join(HOME, '.claude.json')
export const CLAUDE_CREDENTIALS = path.join(CLAUDE_DIR, '.credentials.json')

// Where to look for git repos on first run. More can be added from the app.
export const SCAN_ROOTS = (process.env.HQ_SCAN_ROOTS ?? path.join(HOME, 'Programming'))
  .split(':')
  .filter(Boolean)

// A session with no activity for this long is shown as asleep.
export const ACTIVE_WINDOW_MS = 10 * 60 * 1000

// How long a permission request waits for an answer in HQ before Claude Code
// asks in the terminal instead. scripts/install-hooks.mjs reads the same variable.
export const APPROVAL_WAIT_MS = Number(process.env.HQ_APPROVAL_WAIT ?? 120) * 1000

// Sessions HQ starts ask through its MCP prompt tool, and Claude Code drops an
// MCP request after about 60 seconds. HQ answers before that, so the session
// is told nobody answered instead of failing with a bare timeout.
export const HEADLESS_APPROVAL_WAIT_MS = Math.min(APPROVAL_WAIT_MS, 50_000)

// Managers and the boss (see hierarchy.ts). Each round is a real prompt on your
// plan, so a manager or the boss reports at most once per HQ_REPORT_MIN
// minutes, and only when something new happened. HQ_HIERARCHY=off turns them off.
export const HIERARCHY = {
  on: process.env.HQ_HIERARCHY !== 'off',
  everyMs: Number(process.env.HQ_REPORT_MIN ?? 10) * 60_000,
  // Prompts one round may send to the rank below, so a round can't start a storm.
  promptsPerRound: 2,
  // A round waits until this share of the rank below is done (not working).
  // Work that runs on and on still gets a report after HQ_REPORT_MAX_WAIT_MIN.
  doneShare: 0.75,
  maxWaitMs: Number(process.env.HQ_REPORT_MAX_WAIT_MIN ?? 45) * 60_000,
  // An agent counts as done once it has been quiet this long, so the moment
  // between one step and the next doesn't count.
  quietMs: 60_000,
  // Reading a digest and writing a summary doesn't need the biggest model.
  model: process.env.HQ_ROLE_MODEL ?? 'sonnet',
  effort: process.env.HQ_ROLE_EFFORT ?? 'low',
  // Every resume re-reads the whole conversation, so after this many rounds a
  // manager or the boss starts a fresh session with only its last report.
  roundsPerSession: Number(process.env.HQ_ROLE_ROUNDS ?? 6),
}

// The 5 hour budget (see budget.ts). Sessions are asked to wrap up at
// HQ_WRAP_AT percent (a check point in the 70-75% range) and kept from
// starting new steps at HQ_STOP_AT, a hard stop short of 80%. In the
// last HQ_SPARE_MIN minutes before the window resets, whatever is left goes to
// paused and queued work. HQ_BUDGET=off turns all of it off. The guard is back
// on by default; HQ_GUARD=off turns the wrap-up and stop off again.
export const BUDGET = {
  on: process.env.HQ_BUDGET !== 'off',
  guard: process.env.HQ_GUARD !== 'off',
  wrapAt: Number(process.env.HQ_WRAP_AT ?? 72),
  stopAt: Number(process.env.HQ_STOP_AT ?? 79),
  spareMs: Number(process.env.HQ_SPARE_MIN ?? 30) * 60_000,
  spareWrapAt: 95,
  spareStopAt: 99,
}
