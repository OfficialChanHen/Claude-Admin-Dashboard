import { describe, expect, it, vi } from 'vitest'

// The budget module reads the database and starts prompts; tests use stand-ins.
vi.mock('./db.js', () => ({ all: vi.fn(() => []), get: vi.fn(), run: vi.fn(() => ({ changes: 0 })) }))
vi.mock('./bus.js', () => ({ bus: { publish: vi.fn(), on: vi.fn() } }))
vi.mock('./limits.js', () => ({ getLimits: vi.fn(() => null) }))
vi.mock('./projects.js', () => ({ listProjects: vi.fn(() => []) }))
vi.mock('./prompt.js', () => ({ MAX_PROMPT: 20_000, PERMISSION_MODES: ['auto', 'acceptEdits', 'default', 'plan'], MODELS: ['fable', 'opus', 'sonnet', 'haiku'], runningPrompts: vi.fn(() => []), startPrompt: vi.fn() }))
vi.mock('./config.js', () => ({
  ACTIVE_WINDOW_MS: 600_000,
  BUDGET: { on: true, guard: true, wrapAt: 72, stopAt: 79, spareMs: 30 * 60_000, spareWrapAt: 95, spareStopAt: 99 },
}))

const { readBudget, Governor, findContinuation, canSpend } = await import('./budget.js')

const NOW = Date.parse('2026-10-20T12:00:00Z')
const at = (pct: number, minutesLeft: number) => ({ pct, resetsAt: new Date(NOW + minutesLeft * 60_000).toISOString() })

describe('readBudget', () => {
  it('wraps up at 72% and stops at 79%, short of 80%', () => {
    expect(readBudget(at(71, 120), NOW).phase).toBe('ok')
    expect(readBudget(at(72, 120), NOW).phase).toBe('wrap')
    expect(readBudget(at(78.9, 120), NOW).phase).toBe('wrap')
    expect(readBudget(at(79, 120), NOW).phase).toBe('stop')
  })

  it('lets the last half hour use what is left', () => {
    const r = readBudget(at(90, 25), NOW)
    expect(r).toMatchObject({ spare: true, phase: 'ok' })
    expect(readBudget(at(96, 25), NOW).phase).toBe('wrap')
    expect(readBudget(at(99, 25), NOW).phase).toBe('stop')
    expect(readBudget(at(50, 31), NOW).spare).toBe(false)
  })

  it('ignores numbers for a window that has reset', () => {
    expect(readBudget(at(100, -1), NOW)).toMatchObject({ phase: 'ok', pct: null })
  })

  it('still guards when the reset time is unknown', () => {
    expect(readBudget({ pct: 90, resetsAt: null }, NOW)).toMatchObject({ phase: 'stop', spare: false })
  })

  it('does nothing when turned off or without numbers', () => {
    expect(readBudget(at(99, 120), NOW, { on: false, guard: true, wrapAt: 72, stopAt: 79, spareMs: 0, spareWrapAt: 95, spareStopAt: 99 }).phase).toBe('ok')
    expect(readBudget(null, NOW).phase).toBe('ok')
  })

  it('never wraps up or stops with the guard off, but still spots spare usage', () => {
    const cfg = { on: true, guard: false, wrapAt: 72, stopAt: 79, spareMs: 30 * 60_000, spareWrapAt: 95, spareStopAt: 99 }
    expect(readBudget(at(99, 120), NOW, cfg).phase).toBe('ok')
    expect(readBudget(at(99, 25), NOW, cfg)).toMatchObject({ phase: 'ok', spare: true })
  })
})

function governor() {
  const store = { pause: vi.fn(), takeOver: vi.fn() }
  return { g: new Governor(store), store }
}
const ok = readBudget(at(50, 120), NOW)
const wrap = readBudget(at(74, 120), NOW)
const stop = readBudget(at(80, 120), NOW)
const s = 'sess-1'

describe('Governor', () => {
  it('says nothing under the limit', () => {
    const { g } = governor()
    expect(g.advise({ hook_event_name: 'PostToolUse', session_id: s }, ok)).toEqual({})
    expect(g.advise({ hook_event_name: 'PreToolUse', session_id: s }, ok)).toEqual({})
  })

  it('reminds a typed prompt to weigh the cost before starting, under the limit', () => {
    const { g } = governor()
    const r = g.advise({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'add a feature' }, ok) as { hookSpecificOutput: { additionalContext: string } }
    expect(r.hookSpecificOutput.additionalContext).toMatch(/50%.*estimate the total cost.*follow-ups/)
    // No numbers yet: nothing to estimate against.
    expect(g.advise({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'add a feature' }, readBudget(null, NOW))).toEqual({})
  })

  it('asks for a wrap-up once per window, and marks the session paused', () => {
    const { g, store } = governor()
    const first = g.advise({ hook_event_name: 'PostToolUse', session_id: s }, wrap) as { hookSpecificOutput: { additionalContext: string } }
    expect(first.hookSpecificOutput.additionalContext).toMatch(/74%.*Finish the step.*NEXT:/)
    expect(store.pause).toHaveBeenCalledWith(s)
    expect(g.advise({ hook_event_name: 'PostToolUse', session_id: s }, wrap)).toEqual({})
    // Tools still run while wrapping up.
    expect(g.advise({ hook_event_name: 'PreToolUse', session_id: s }, wrap)).toEqual({})
  })

  it('refuses new steps past the stop mark, asking for a NEXT: line, then ends the turn if it keeps trying', () => {
    const { g } = governor()
    for (let i = 0; i < 3; i++) {
      const r = g.advise({ hook_event_name: 'PreToolUse', session_id: s }, stop) as { hookSpecificOutput: { permissionDecisionReason: string } }
      expect(r.hookSpecificOutput.permissionDecisionReason).toMatch(/NEXT:/)
    }
    expect(g.advise({ hook_event_name: 'PreToolUse', session_id: s }, stop)).toMatchObject({ continue: false })
  })

  it('catches the "NEXT:" line a session leaves once it is past the wrap mark, once per window', () => {
    const { g } = governor()
    expect(g.catch(s, 'Done for now.\nNEXT: finish the migration script', ok)).toBeNull()
    expect(g.catch(s, 'Done for now.\nNEXT: finish the migration script', wrap)).toBe('finish the migration script')
    // Already caught for this window.
    expect(g.catch(s, 'NEXT: finish the migration script', wrap)).toBeNull()
    // A later window (after a reset) can catch again.
    const nextWindow = readBudget({ pct: 74, resetsAt: new Date(NOW + 6 * 3600_000).toISOString() }, NOW)
    expect(g.catch(s, 'NEXT: and now the tests', nextWindow)).toBe('and now the tests')
  })

  it("says nothing was caught when there is no NEXT: line, or when it's blank", () => {
    const { g } = governor()
    expect(g.catch(s, 'All done, nothing left.', wrap)).toBeNull()
    expect(g.catch(s, 'NEXT:   ', wrap)).toBeNull()
  })

  it('lets you carry on when you prompt past the limit', () => {
    const { g, store } = governor()
    const r = g.advise({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'keep going' }, stop)
    expect(r).toHaveProperty('hookSpecificOutput.additionalContext')
    expect(store.takeOver).toHaveBeenCalledWith(s)
    expect(g.advise({ hook_event_name: 'PreToolUse', session_id: s }, stop)).toEqual({})
  })

  it('gives no pass to automatic prompts or to work HQ started on spare usage', () => {
    const { g } = governor()
    g.advise({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: '<task-notification>done</task-notification>' }, stop)
    expect(g.advise({ hook_event_name: 'PreToolUse', session_id: s }, stop)).toHaveProperty('hookSpecificOutput.permissionDecision', 'deny')
    g.pilot.add('sess-2')
    g.advise({ hook_event_name: 'UserPromptSubmit', session_id: 'sess-2', prompt: 'finish it' }, stop)
    expect(g.advise({ hook_event_name: 'PreToolUse', session_id: 'sess-2' }, stop)).toHaveProperty('hookSpecificOutput.permissionDecision', 'deny')
  })

  it('a pass ends when the window resets', () => {
    const { g } = governor()
    g.advise({ hook_event_name: 'UserPromptSubmit', session_id: s, prompt: 'go on' }, stop)
    const later = readBudget({ pct: 86, resetsAt: new Date(NOW + 6 * 3600_000).toISOString() }, NOW)
    expect(g.advise({ hook_event_name: 'PreToolUse', session_id: s }, later)).toHaveProperty('hookSpecificOutput.permissionDecision', 'deny')
  })
})

describe('canSpend', () => {
  const spare = readBudget(at(60, 20), NOW)
  const fresh = { fetchedAt: NOW - 60_000 }
  it('spends only in the last half hour, on fresh numbers, with nobody working', () => {
    expect(canSpend(spare, fresh, false, NOW)).toBe(true)
    expect(canSpend(spare, fresh, true, NOW)).toBe(false)
    expect(canSpend(spare, { fetchedAt: NOW - 11 * 60_000 }, false, NOW)).toBe(false)
    expect(canSpend(ok, fresh, false, NOW)).toBe(false)
    expect(canSpend(readBudget(at(97, 20), NOW), fresh, false, NOW)).toBe(false)
  })
})

describe('findContinuation', () => {
  it('reads the text after a "NEXT:" line, case-insensitively, trimmed', () => {
    expect(findContinuation('Done with the draft.\nnext:   finish the migration script  ')).toBe('finish the migration script')
    expect(findContinuation('NEXT: one line only\nmore text after')).toBe('one line only')
  })

  it('finds nothing without a NEXT: line, or with nothing after it', () => {
    expect(findContinuation('All done here.')).toBeNull()
    expect(findContinuation('NEXT:   ')).toBeNull()
  })
})

describe('startBudget wiring', async () => {
  const db = await import('./db.js')
  const { getLimits } = await import('./limits.js')
  const { bus } = await import('./bus.js')
  const hq = await import('./budget.js')

  it('queues a "NEXT:" line only once the session is past the wrap mark, and only once per window', () => {
    vi.mocked(db.run).mockClear()
    hq.startBudget()
    const handler = vi.mocked(bus.on).mock.calls.find(([name]) => name === 'event')?.[1] as (ev: unknown) => void
    const say = (text: string) => handler({ kind: 'say', sessionId: 'sess-next', projectId: 'p', agentId: null, text, ts: Date.now() })
    // The handler reads the live clock, so resetsAt has to be live-relative too.
    const liveAt = (pct: number, minutesLeft: number) => ({ pct, resetsAt: new Date(Date.now() + minutesLeft * 60_000).toISOString() })

    const queuedCalls = () => vi.mocked(db.run).mock.calls.filter((c) => typeof c[0] === 'string' && c[0].includes('INSERT INTO queue'))

    vi.mocked(getLimits).mockReturnValue({ fiveHour: liveAt(50, 120) } as never) // ok: not caught
    say('NEXT: keep polishing the edit flow')
    expect(queuedCalls()).toHaveLength(0)

    vi.mocked(getLimits).mockReturnValue({ fiveHour: liveAt(74, 120) } as never) // wrap: caught
    say('Done with the draft.\nNEXT: keep polishing the edit flow')
    expect(db.run).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO queue'), expect.any(String), 'p', 'keep polishing the edit flow', 'auto', null, expect.any(Number))
    const callsSoFar = vi.mocked(db.run).mock.calls.length

    say('NEXT: keep polishing the edit flow') // same window: no duplicate
    expect(vi.mocked(db.run).mock.calls.length).toBe(callsSoFar)

    vi.mocked(getLimits).mockReturnValue(null)
  })
})

describe('runQueued', async () => {
  const db = await import('./db.js')
  const { listProjects } = await import('./projects.js')
  const { startPrompt } = await import('./prompt.js')
  const hq = await import('./budget.js')
  const task = (id: string, project_id: string) => ({ id, project_id, text: `do ${id}`, permission_mode: 'plan' })

  it('starts the tasks you ask for now, as yours, and drops one whose project is gone', () => {
    vi.mocked(listProjects).mockReturnValue([{ id: 'p', path: process.cwd() }] as never)
    vi.mocked(db.all).mockReturnValueOnce([task('a', 'p'), task('b', 'gone')] as never)
    vi.mocked(startPrompt).mockReturnValue({ sessionId: 'sess-a' } as never)
    expect(hq.runQueued(undefined, NOW)).toEqual({ found: 2, started: ['a'], missing: ['b'] })
    expect(startPrompt).toHaveBeenCalledWith({ projectId: 'p', text: 'do a', mode: 'new', permissionMode: 'plan' }, process.cwd())
    expect(db.run).toHaveBeenCalledWith(expect.stringContaining('started_at'), NOW, 'b')
    expect(hq.governor.pilot.has('sess-a')).toBe(false)
  })

  it('starts a queued task on the model it was queued with', () => {
    vi.mocked(listProjects).mockReturnValue([{ id: 'p', path: process.cwd() }] as never)
    vi.mocked(db.all).mockReturnValueOnce([{ ...task('a', 'p'), model: 'haiku' }, { ...task('b', 'p'), model: 'bogus' }] as never)
    vi.mocked(startPrompt).mockReturnValue({ sessionId: 'sess-a' } as never)
    hq.runQueued(undefined, NOW)
    expect(startPrompt).toHaveBeenCalledWith({ projectId: 'p', text: 'do a', mode: 'new', permissionMode: 'plan', model: 'haiku' }, process.cwd())
    expect(startPrompt).toHaveBeenCalledWith({ projectId: 'p', text: 'do b', mode: 'new', permissionMode: 'plan' }, process.cwd())
  })

  it('finds nothing when the task already started', () => {
    vi.mocked(db.all).mockReturnValueOnce([])
    expect(hq.runQueued('x', NOW)).toEqual({ found: 0, started: [], missing: [] })
  })
})

describe('editQueued', async () => {
  const db = await import('./db.js')
  const hq = await import('./budget.js')

  it('saves the new text, trimmed, while the prompt has not started', () => {
    vi.mocked(db.run).mockReturnValueOnce({ changes: 1 } as never)
    expect(hq.editQueued('a', '  do it better  ')).toEqual({ ok: true })
    expect(db.run).toHaveBeenLastCalledWith(expect.stringContaining('started_at IS NULL'), 'do it better', 'a')
  })

  it('refuses empty or too-long text without touching the queue', () => {
    vi.mocked(db.run).mockClear()
    expect(hq.editQueued('a', '   ')).toEqual({ error: 'Write a prompt first.' })
    expect(hq.editQueued('a', 'x'.repeat(20_001))).toEqual({ error: 'That prompt is too long.' })
    expect(db.run).not.toHaveBeenCalled()
  })

  it('says so when the prompt already ran or was removed', () => {
    vi.mocked(db.run).mockReturnValueOnce({ changes: 0 } as never)
    expect(hq.editQueued('gone', 'new text')).toEqual({ gone: true })
  })
})

describe('spendSpare', async () => {
  const db = await import('./db.js')
  const { getLimits } = await import('./limits.js')
  const { listProjects } = await import('./projects.js')
  const { startPrompt } = await import('./prompt.js')
  const hq = await import('./budget.js')

  it('never starts saved prompts on its own; they wait for you to run them', () => {
    vi.mocked(startPrompt).mockClear()
    vi.mocked(getLimits).mockReturnValue({ fiveHour: at(60, 20), fetchedAt: NOW - 60_000 } as never)
    vi.mocked(listProjects).mockReturnValue([{ id: 'p', path: process.cwd() }] as never)
    vi.mocked(db.all).mockImplementation(((sql: string) =>
      sql.includes('FROM queue') ? [{ id: 'a', project_id: 'p', text: 'do a', permission_mode: 'auto', model: null }] : []) as never)
    expect(hq.spendSpare(NOW)).toBeNull()
    expect(startPrompt).not.toHaveBeenCalled()
    vi.mocked(db.all).mockReset().mockReturnValue([])
    vi.mocked(getLimits).mockReturnValue(null)
  })
})
