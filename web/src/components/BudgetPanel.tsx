import { useEffect, useState } from 'react'
import { api, type Budget, type Project } from '../lib/api'
import { ago } from '../lib/format'
import { useNow } from '../lib/useLive'

const PHASE: Record<Budget['phase'], string> = {
  ok: '',
  wrap: 'Sessions are wrapping up.',
  stop: 'New steps are on hold until the reset.',
}

/** The 5 hour budget under the plan meter: the rules, paused sessions and the prompts saved for later. */
export function BudgetPanel({ projects, refreshKey }: { projects: Map<string, Project>; refreshKey: number }) {
  const now = useNow(30_000)
  const [budget, setBudget] = useState<Budget | null>(null)
  const [error, setError] = useState('')
  // The saved prompt being rewritten, and its draft text.
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)

  useEffect(() => {
    api.budget().then(setBudget).catch(() => {})
  }, [refreshKey])

  if (!budget) return null
  if (!budget.on) return <p className="note">The 5 hour budget is off (HQ_BUDGET=off).</p>

  const name = (id: string | null) => (id && projects.get(id)?.name) || 'Other folder'
  const remove = (p: Promise<unknown>) => {
    setError('')
    p.then(() => api.budget().then(setBudget)).catch((e) => setError((e as Error).message))
  }
  const save = () => {
    if (!editing) return
    setError('')
    api.editQueued(editing.id, editing.text)
      .then(() => {
        setEditing(null)
        return api.budget().then(setBudget)
      })
      .catch((e) => setError((e as Error).message))
  }

  return (
    <div className="budget">
      <p className="note">
        {budget.guard
          ? `At ${budget.wrapAt}% of the 5 hour limit, sessions finish the step they are on and stop, leaving a prompt for what's left. At ${budget.stopAt}% new steps are held. `
          : 'Sessions are not stopped near the 5 hour limit for now (HQ_GUARD=off turned it off). '}
        In the last {budget.spareMin} minutes before a reset, if nothing else is running, HQ finishes paused work. Saved prompts start only when you run them.
        A prompt you type past the limit still runs.
      </p>
      {(PHASE[budget.phase] || budget.spare) && (
        <p className={`chip ${budget.phase === 'ok' ? '' : 'warn'}`} role="status">
          {budget.spare && budget.phase === 'ok' ? 'Spare usage: paused work can finish now.' : PHASE[budget.phase]}
        </p>
      )}
      {error && <p className="chip err" role="alert">{error}</p>}

      <h3 className="budget-head">Paused</h3>
      {budget.paused.length ? (
        <ul className="budget-list">
          {budget.paused.map((p) => (
            <li key={p.sessionId}>
              <span className="budget-text">
                <b>{name(p.projectId)}</b> {p.title ?? 'Untitled session'}
                <span className="note"> paused {ago(p.pausedAt, now)}</span>
              </span>
              <button className="btn small" onClick={() => remove(api.dropPaused(p.sessionId))}>Leave it</button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="note">Nothing paused.</p>
      )}

      <div className="budget-head-row">
        <h3 className="budget-head">Saved for later</h3>
        {budget.queue.length > 1 && <button className="btn small" onClick={() => remove(api.runQueued())}>Run all</button>}
      </div>
      {budget.queue.length ? (
        <ul className="budget-list">
          {budget.queue.map((q) =>
            editing?.id === q.id ? (
              <li key={q.id} className="budget-edit">
                <b>{name(q.projectId)}</b>
                <textarea
                  className="input"
                  aria-label="Saved prompt"
                  rows={4}
                  autoFocus
                  value={editing.text}
                  onChange={(e) => setEditing({ id: q.id, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save()
                    if (e.key === 'Escape') setEditing(null)
                  }}
                />
                <span className="budget-edit-actions">
                  <button className="btn small" onClick={save} disabled={!editing.text.trim()}>Save</button>
                  <button className="btn small" onClick={() => setEditing(null)}>Cancel</button>
                </span>
              </li>
            ) : (
              <li key={q.id}>
                <span className="budget-text">
                  <b>{name(q.projectId)}</b> {q.text.length > 120 ? `${q.text.slice(0, 120)}...` : q.text}
                  <span className="note"> {q.permissionMode === 'plan' ? 'plan first, ' : ''}added {ago(q.addedAt, now)}</span>
                </span>
                <button className="btn small" onClick={() => remove(api.runQueued(q.id))}>Run</button>
                <button className="btn small" onClick={() => setEditing({ id: q.id, text: q.text })}>Edit</button>
                <button className="btn small" onClick={() => remove(api.unqueue(q.id))}>Remove</button>
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="note">Nothing saved. Pick Save for later in a project's prompt box to keep a prompt here.</p>
      )}
    </div>
  )
}
