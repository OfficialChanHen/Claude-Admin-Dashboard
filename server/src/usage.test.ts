import { describe, expect, it, vi } from 'vitest'

// A real Claude model with cost history, so the fallback rate is nonzero.
const rows = [{ model: 'claude-sonnet-5', input: 100, output: 100, cache_read: 0, cache_write: 0, cost: 60 }]
vi.mock('./db.js', () => ({ all: vi.fn(() => rows), get: vi.fn() }))
vi.mock('./config.js', () => ({ DATA_DIR: '/unused', LOCAL_MODEL: { baseUrl: 'http://localhost:11434', name: 'qwen-test' } }))

const { cost } = await import('./usage.js')

describe('cost', () => {
  it('prices a known model off its own cost history', () => {
    expect(cost('claude-sonnet-5', { input: 100, output: 100, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(60)
  })

  it('is free for your local model, instead of Claude’s average rate', () => {
    expect(cost('qwen-test', { input: 100, output: 100, cacheRead: 0, cacheWrite: 0 })).toBe(0)
  })
})
