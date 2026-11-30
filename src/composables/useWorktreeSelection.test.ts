import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useWorktreeSelection } from './useWorktreeSelection'
import { useWorktreeStore } from '../stores'
import { useRepoConfigStore } from '../stores/repoConfig'
import { mockTauriInvoke } from '@/test/setup'
import type { Worktree } from '../types'

const mk = (path: string, branch: string, dirty = false): Worktree => ({
  path, branch, sha: 's', dirty, ahead: 0, behind: 0,
})

const list: Worktree[] = [
  mk('/r/a', 'feature/a'),
  mk('/r/b', 'main'),          // protected
  mk('/r/c', 'feature/c', true),
  mk('/r/d', ''),              // detached
]

describe('useWorktreeSelection', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const repoConfig = useRepoConfigStore()
    useWorktreeStore().setRepositories([{ name: 'demo', worktrees: 4 }])
    useWorktreeStore().selectRepository('demo')
    repoConfig.protectedBranches.demo = ['main', 'release/*']
  })

  it('treats a repository named like an Object method as having no rules loaded', () => {
    expect(useWorktreeSelection().unselectableReason(list[0], 'constructor')).toBe('Branch protection unavailable')
  })

  it('marks protected worktrees unselectable but lets detached ones be selected', () => {
    const sel = useWorktreeSelection()
    expect(sel.isSelectable(list[0])).toBe(true)
    expect(sel.isSelectable(list[1])).toBe(false)
    expect(sel.unselectableReason(list[1])).toMatch(/Protected/)
    expect(sel.isSelectable(list[3])).toBe(true)
  })

  it('never uses repository or global patterns from another config load', async () => {
    const config = useRepoConfigStore()
    const store = useWorktreeStore()
    store.setRepositories([{ name: 'a', worktrees: 1 }, { name: 'b', worktrees: 1 }])
    store.selectRepository('a')
    const sel = useWorktreeSelection()
    mockTauriInvoke.mockResolvedValueOnce({ protected_branches: ['main'] })
    await config.loadEffectiveConfig('a')
    mockTauriInvoke.mockResolvedValueOnce({ protected_branches: [] })
    await config.loadEffectiveConfig()
    expect(sel.isSelectable(list[1])).toBe(false)
    store.selectRepository('b')
    mockTauriInvoke.mockRejectedValueOnce(new Error('unavailable'))
    await expect(config.loadEffectiveConfig('b')).rejects.toThrow('unavailable')
    expect(sel.unselectableReason(list[0])).toMatch(/unavailable/i)
  })

  it('re-reads cached rules after a global edit', async () => {
    const sel = useWorktreeSelection()
    expect(sel.isSelectable(list[0])).toBe(true)
    mockTauriInvoke.mockResolvedValueOnce({ protected_branches: ['main', 'feature/*'] })
    await useRepoConfigStore().reloadProtectedBranches()
    expect(mockTauriInvoke).toHaveBeenCalledWith('get_config', { repoName: 'demo' })
    expect(sel.isSelectable(list[0])).toBe(false)
  })

  it('ignores toggle on unselectable worktrees', () => {
    const sel = useWorktreeSelection()
    sel.toggle(list[1], {}, list)
    expect(sel.selectionCount.value).toBe(0)
  })

  it('lets a selected row that became locked be deselected', () => {
    const sel = useWorktreeSelection()
    sel.toggle(list[0], {}, list)
    const locked = { ...list[0], locked: true }
    expect(sel.isSelectable(locked)).toBe(false)
    sel.toggle(locked, {}, list)
    expect(sel.selectionCount.value).toBe(0)
  })

  it('range select only includes selectable items', () => {
    const sel = useWorktreeSelection()
    sel.toggle(list[0], {}, list)            // anchor on /r/a
    sel.toggle(list[2], { shift: true }, list) // range a..c, skipping protected main
    expect([...useWorktreeStore().selectedPaths].sort()).toEqual(['/r/a', '/r/c'])
  })

  it('select-all toggles the selectable members of the filtered list', () => {
    const sel = useWorktreeSelection()
    expect(sel.selectAllState(list)).toBe('none')
    sel.toggleSelectAll(list)
    expect([...useWorktreeStore().selectedPaths].sort()).toEqual(['/r/a', '/r/c', '/r/d'])
    expect(sel.selectAllState(list)).toBe('all')
    sel.toggleSelectAll(list)
    expect(sel.selectAllState(list)).toBe('none')
  })

  it('reports partial select-all as "some"', () => {
    const sel = useWorktreeSelection()
    sel.toggle(list[0], {}, list)
    expect(sel.selectAllState(list)).toBe('some')
  })

  it('derives selected branches and dirty selections', () => {
    const sel = useWorktreeSelection()
    sel.toggleSelectAll(list)
    expect(sel.selectedBranches(list).sort()).toEqual(['feature/a', 'feature/c'])
    expect(sel.selectedDirty(list).map((w) => w.path)).toEqual(['/r/c'])
  })

  it('targets detached worktrees for removal by their path', () => {
    const sel = useWorktreeSelection()
    sel.toggleSelectAll(list)
    expect(sel.selectedRemovalTargets(list).sort()).toEqual(['/r/d', 'feature/a', 'feature/c'])
  })
})
