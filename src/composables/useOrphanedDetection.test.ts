import { it, expect } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mockTauriInvoke } from '@/test/setup'
import { useOrphanedDetection } from './useOrphanedDetection'

it('marks only a configured upstream that is gone and forgets removed worktrees', async () => {
  setActivePinia(createPinia())
  const api = useOrphanedDetection()
  const wt = { path: '/repo/topic', branch: 'topic', sha: '1', dirty: false, ahead: 0, behind: 0 }
  const branch = { name: 'topic', type: 'local', has_worktree: true }
  for (const [branches, expected] of [[[branch], false], [[{ ...branch, upstream_gone: true }], true], [[], false]] as const) {
    mockTauriInvoke.mockResolvedValue({ branches })
    await api.detectOrphaned('repo')
    expect(api.isOrphaned('repo', wt)).toBe(expected)
  }
})
