import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useWorktreeStore } from './worktrees'
import { useOverviewStore } from './overview'
import type { Repository, Worktree, RecentWorktree } from '@/types'

describe('useWorktreeStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('retains selected worktrees when selecting the active repository again', () => {
    const store = useWorktreeStore()
    store.setRepositories([{ name: 'repo', worktrees: 1 }])
    store.selectRepository('repo')
    store.setSelection(['/fixtures/feature'])
    store.selectRepository('repo')
    expect([...store.selectedPaths]).toEqual(['/fixtures/feature'])
  })

  describe('initial state', () => {
    it('should have empty repositories', () => {
      const store = useWorktreeStore()
      expect(store.repositories).toEqual([])
    })

    it('should have no selected repository', () => {
      const store = useWorktreeStore()
      expect(store.selectedRepoName).toBeNull()
    })

    it('should not be loading', () => {
      const store = useWorktreeStore()
      expect(store.loading).toBe(false)
      expect(store.loadingWorktrees).toBe(false)
    })

    it('should have no error', () => {
      const store = useWorktreeStore()
      expect(store.error).toBeNull()
    })

    it('should assume wt is available', () => {
      const store = useWorktreeStore()
      expect(store.wtAvailable).toBe(true)
    })
  })

  describe('setRepositories', () => {
    it('should set repositories', () => {
      const store = useWorktreeStore()
      const repos: Repository[] = [
        { name: 'repo-a', worktrees: 3 },
        { name: 'repo-b', worktrees: 5 },
      ]

      store.setRepositories(repos)

      expect(store.repositories).toEqual(repos)
    })

    it('should not auto-select a repository (launch lands on the overview)', () => {
      const store = useWorktreeStore()
      const repos: Repository[] = [
        { name: 'repo-a', worktrees: 3 },
        { name: 'repo-b', worktrees: 5 },
      ]

      store.setRepositories(repos)

      expect(store.selectedRepoName).toBeNull()
    })

    it('should not change selection if already selected', () => {
      const store = useWorktreeStore()

      const repos: Repository[] = [
        { name: 'repo-a', worktrees: 3 },
        { name: 'repo-b', worktrees: 5 },
      ]
      store.setRepositories(repos)

      // Manually select repo-b
      store.selectRepository('repo-b')
      expect(store.selectedRepoName).toBe('repo-b')

      // Setting repos again should not change the selection
      store.setRepositories(repos)

      expect(store.selectedRepoName).toBe('repo-b')
    })
  })

  describe('selectRepository', () => {
    it('should select a repository', () => {
      const store = useWorktreeStore()
      store.setRepositories([{ name: 'test-repo', worktrees: 2 }])

      store.selectRepository('test-repo')

      expect(store.selectedRepoName).toBe('test-repo')
    })

    it('should not select non-existent repository', () => {
      const store = useWorktreeStore()
      store.setRepositories([{ name: 'existing', worktrees: 1 }])
      store.selectRepository('existing')

      store.selectRepository('non-existent')

      expect(store.selectedRepoName).toBe('existing')
    })

    it('should clear worktrees when selecting an uncached repo', () => {
      const store = useWorktreeStore()
      store.setRepositories([
        { name: 'repo-a', worktrees: 2 },
        { name: 'repo-b', worktrees: 3 },
      ])
      store.setWorktrees([{ path: '/test', branch: 'main', dirty: false, ahead: 0, behind: 0, sha: 'abc' }])

      // repo-b has never been loaded this session
      expect(store.isRepoLoaded('repo-b')).toBe(false)
      store.selectRepository('repo-b')

      expect(store.worktrees).toEqual([])
    })

    it('should set loadingWorktrees when selecting an uncached repo', () => {
      const store = useWorktreeStore()
      store.setRepositories([{ name: 'repo', worktrees: 2 }])
      store.setLoadingWorktrees(false)

      // repo has never been loaded this session
      expect(store.isRepoLoaded('repo')).toBe(false)
      store.selectRepository('repo')

      expect(store.loadingWorktrees).toBe(true)
    })

    it('should paint from the overview snapshot instead of loading when unfetched this session', () => {
      const store = useWorktreeStore()
      const overview = useOverviewStore()
      const snapshotWorktrees: Worktree[] = [
        { path: '/wt/feature', branch: 'feature', dirty: false, ahead: 1, behind: 0, sha: 'def' },
      ]
      overview.setWorktreeSnapshot('repo', snapshotWorktrees, Date.now())
      store.setRepositories([{ name: 'repo', worktrees: 1 }])
      store.setLoadingWorktrees(false)

      store.selectRepository('repo')

      // Stale-while-revalidate across launches: the persisted snapshot paints
      // immediately and no skeleton shows; revalidation happens silently.
      expect(store.worktrees).toEqual(snapshotWorktrees)
      expect(store.loadingWorktrees).toBe(false)
      expect(store.isRepoLoaded('repo')).toBe(true)
    })

    it('should clear focused branch when selecting', () => {
      const store = useWorktreeStore()
      store.setRepositories([{ name: 'repo', worktrees: 2 }])
      store.focusWorktree('feature-branch')

      store.selectRepository('repo')

      expect(store.focusedBranch).toBeNull()
    })

    it('should paint cached worktrees and skip loading when selecting a previously-loaded repo', () => {
      const store = useWorktreeStore()
      store.setRepositories([
        { name: 'repo-a', worktrees: 2 },
        { name: 'repo-b', worktrees: 3 },
      ])
      // Load repo-a's worktrees (setWorktrees caches them against the selected repo)
      store.selectRepository('repo-a')
      const cached: Worktree[] = [
        { path: '/a/main', branch: 'main', dirty: false, ahead: 0, behind: 0, sha: 'abc' },
      ]
      store.setWorktrees(cached)
      expect(store.isRepoLoaded('repo-a')).toBe(true)

      // Switch away to an uncached repo, then back to the cached one
      store.selectRepository('repo-b')
      store.selectRepository('repo-a')

      expect(store.worktrees).toEqual(cached)
      expect(store.loadingWorktrees).toBe(false)
    })

    it('should blank and set loading when selecting a never-loaded repo', () => {
      const store = useWorktreeStore()
      store.setRepositories([
        { name: 'repo-a', worktrees: 2 },
        { name: 'repo-b', worktrees: 3 },
      ])
      // Cache repo-a, then select the never-loaded repo-b
      store.selectRepository('repo-a')
      store.setWorktrees([{ path: '/a/main', branch: 'main', dirty: false, ahead: 0, behind: 0, sha: 'abc' }])

      expect(store.isRepoLoaded('repo-b')).toBe(false)
      store.selectRepository('repo-b')

      expect(store.worktrees).toEqual([])
      expect(store.loadingWorktrees).toBe(true)
    })
  })

  describe('deselectRepository', () => {
    it('clears the selection and focused worktree', () => {
      const store = useWorktreeStore()
      store.setRepositories([{ name: 'repo-a', worktrees: 1 }])
      store.selectRepository('repo-a')
      store.focusWorktree('main')

      store.deselectRepository()

      expect(store.selectedRepoName).toBeNull()
      expect(store.focusedBranch).toBeNull()
    })

    it('is a no-op when nothing is selected', () => {
      const store = useWorktreeStore()

      store.deselectRepository()

      expect(store.selectedRepoName).toBeNull()
    })
  })

  describe('getters', () => {
    it('selectedRepo should return the selected repository', () => {
      const store = useWorktreeStore()
      store.setRepositories([
        { name: 'repo-a', worktrees: 2 },
        { name: 'repo-b', worktrees: 3 },
      ])
      store.selectRepository('repo-b')

      expect(store.selectedRepo).toEqual({ name: 'repo-b', worktrees: 3 })
    })

    it('selectedRepo should return null when nothing selected', () => {
      const store = useWorktreeStore()
      expect(store.selectedRepo).toBeNull()
    })

    it('hasRepositories should be false when empty', () => {
      const store = useWorktreeStore()
      expect(store.hasRepositories).toBe(false)
    })

    it('hasRepositories should be true when has repos', () => {
      const store = useWorktreeStore()
      store.setRepositories([{ name: 'repo', worktrees: 1 }])
      expect(store.hasRepositories).toBe(true)
    })

    it('totalWorktrees should sum all worktrees', () => {
      const store = useWorktreeStore()
      store.setRepositories([
        { name: 'repo-a', worktrees: 3 },
        { name: 'repo-b', worktrees: 5 },
      ])

      expect(store.totalWorktrees).toBe(8)
    })

    it('dirtyWorktrees should filter dirty worktrees', () => {
      const store = useWorktreeStore()
      store.setWorktrees([
        { path: '/a', branch: 'clean', dirty: false, ahead: 0, behind: 0, sha: 'abc' },
        { path: '/b', branch: 'dirty', dirty: true, ahead: 0, behind: 0, sha: 'def' },
        { path: '/c', branch: 'also-dirty', dirty: true, ahead: 0, behind: 0, sha: 'ghi' },
      ])

      expect(store.dirtyWorktrees).toHaveLength(2)
      expect(store.dirtyWorktrees.map(w => w.branch)).toContain('dirty')
      expect(store.dirtyWorktrees.map(w => w.branch)).toContain('also-dirty')
    })

    it('cleanWorktrees should filter non-dirty worktrees', () => {
      const store = useWorktreeStore()
      store.setWorktrees([
        { path: '/a', branch: 'clean', dirty: false, ahead: 0, behind: 0, sha: 'abc' },
        { path: '/b', branch: 'dirty', dirty: true, ahead: 0, behind: 0, sha: 'def' },
      ])

      expect(store.cleanWorktrees).toHaveLength(1)
      expect(store.cleanWorktrees[0].branch).toBe('clean')
    })
  })

  describe('worktree operations', () => {
    it('setWorktrees should set worktrees', () => {
      const store = useWorktreeStore()
      const worktrees: Worktree[] = [
        { path: '/test/main', branch: 'main', dirty: false, ahead: 0, behind: 0, sha: 'abc' },
      ]

      store.setWorktrees(worktrees)

      expect(store.worktrees).toEqual(worktrees)
    })

    it('setWorktrees should replace existing worktrees', () => {
      const store = useWorktreeStore()
      store.setWorktrees([{ path: '/old', branch: 'old', dirty: false, ahead: 0, behind: 0, sha: 'old' }])

      const newWorktrees: Worktree[] = [
        { path: '/new', branch: 'new', dirty: false, ahead: 0, behind: 0, sha: 'new' },
      ]
      store.setWorktrees(newWorktrees)

      expect(store.worktrees).toEqual(newWorktrees)
    })
  })

  describe('recent worktrees', () => {
    it('setRecentWorktrees should set recent worktrees', () => {
      const store = useWorktreeStore()
      const recent: RecentWorktree[] = [
        { repo: 'test', branch: 'feature', path: '/test', accessed_at: 1234567890, accessed_ago: '1 hour ago', dirty: false },
      ]

      store.setRecentWorktrees(recent)

      expect(store.recentWorktrees).toEqual(recent)
    })
  })

  describe('focus worktree', () => {
    it('focusWorktree should set focused branch', () => {
      const store = useWorktreeStore()
      store.focusWorktree('my-feature-branch')

      expect(store.focusedBranch).toBe('my-feature-branch')
    })

    it('focusWorktree with expand should set expandOnFocus', () => {
      const store = useWorktreeStore()
      store.focusWorktree('my-feature-branch', true)

      expect(store.focusedBranch).toBe('my-feature-branch')
      expect(store.expandOnFocus).toBe(true)
    })

    it('focusWorktree should leave focusTransient false by default', () => {
      const store = useWorktreeStore()
      store.focusWorktree('my-feature-branch')

      expect(store.focusTransient).toBe(false)
    })

    it('focusWorktree with transient flag should set focusTransient', () => {
      const store = useWorktreeStore()
      store.focusWorktree('my-feature-branch', false, true)

      expect(store.focusedBranch).toBe('my-feature-branch')
      expect(store.focusTransient).toBe(true)
    })

    it('focusWorktree should reset focusTransient to false when omitted', () => {
      const store = useWorktreeStore()
      store.focusWorktree('first', false, true)
      expect(store.focusTransient).toBe(true)

      store.focusWorktree('second')
      expect(store.focusTransient).toBe(false)
    })

    it('clearFocusedWorktree should clear focused branch', () => {
      const store = useWorktreeStore()
      store.focusWorktree('my-feature-branch')
      store.clearFocusedWorktree()

      expect(store.focusedBranch).toBeNull()
    })

    it('clearExpandOnFocus should clear expand flag', () => {
      const store = useWorktreeStore()
      store.focusWorktree('my-feature-branch', true)
      store.clearExpandOnFocus()

      expect(store.expandOnFocus).toBe(false)
    })
  })

  describe('loading state', () => {
    it('setLoading should set loading', () => {
      const store = useWorktreeStore()
      store.setLoading(true)

      expect(store.loading).toBe(true)

      store.setLoading(false)

      expect(store.loading).toBe(false)
    })

    it('setLoadingWorktrees should set loadingWorktrees', () => {
      const store = useWorktreeStore()
      store.setLoadingWorktrees(true)

      expect(store.loadingWorktrees).toBe(true)
    })

    it('setLoadingRecent should set loadingRecent', () => {
      const store = useWorktreeStore()
      store.setLoadingRecent(true)

      expect(store.loadingRecent).toBe(true)
    })
  })

  describe('error handling', () => {
    it('setError should set error', () => {
      const store = useWorktreeStore()
      const error = { code: 'TEST_ERROR', message: 'Test error' }

      store.setError(error)

      expect(store.error).toEqual(error)
    })

    it('clearError should clear error', () => {
      const store = useWorktreeStore()
      store.setError({ code: 'TEST', message: 'Test' })
      store.clearError()

      expect(store.error).toBeNull()
    })

    it('setWtAvailable should set availability', () => {
      const store = useWorktreeStore()
      store.setWtAvailable(false)

      expect(store.wtAvailable).toBe(false)
    })

    it('setWtVersion should set version', () => {
      const store = useWorktreeStore()
      store.setWtVersion('1.0.0')

      expect(store.wtVersion).toBe('1.0.0')
    })
  })

  describe('reset', () => {
    it('reset should clear all state', () => {
      const store = useWorktreeStore()
      store.setRepositories([{ name: 'repo', worktrees: 2 }])
      store.selectRepository('repo')
      store.removalGenerations.repo = 1
      store.setWorktrees([{ path: '/test', branch: 'main', dirty: false, ahead: 0, behind: 0, sha: 'abc' }])
      store.setError({ code: 'TEST', message: 'Test' })
      store.setLoading(true)
      store.focusWorktree('feature', false, true)

      store.reset()
      expect(store.isRepoLoaded('repo')).toBe(false)
      expect(store.getCachedWorktrees('repo')).toEqual([])
      expect(store.removalGenerations).toEqual({})

      expect(store.repositories).toEqual([])
      expect(store.selectedRepoName).toBeNull()
      expect(store.worktrees).toEqual([])
      expect(store.error).toBeNull()
      expect(store.loading).toBe(false)
      expect(store.focusedBranch).toBeNull()
      expect(store.focusTransient).toBe(false)
    })
  })

  describe('multi-selection', () => {
    const wts: Worktree[] = [
      { path: '/r/a', branch: 'a', sha: 's', dirty: false, ahead: 0, behind: 0 },
      { path: '/r/b', branch: 'b', sha: 's', dirty: false, ahead: 0, behind: 0 },
      { path: '/r/c', branch: 'c', sha: 's', dirty: false, ahead: 0, behind: 0 },
    ]

    it('starts with an empty selection', () => {
      const store = useWorktreeStore()
      expect(store.selectedPaths.size).toBe(0)
      expect(store.selectionCount).toBe(0)
    })

    it('toggles a path on and off and tracks the anchor', () => {
      const store = useWorktreeStore()
      store.toggleSelection('/r/a')
      expect(store.selectedPaths.has('/r/a')).toBe(true)
      expect(store.lastSelectedPath).toBe('/r/a')
      store.toggleSelection('/r/a')
      expect(store.selectedPaths.has('/r/a')).toBe(false)
    })

    it('selects an inclusive range between the anchor and target', () => {
      const store = useWorktreeStore()
      store.toggleSelection('/r/a')
      store.selectRange('/r/c', ['/r/a', '/r/b', '/r/c'])
      expect([...store.selectedPaths].sort()).toEqual(['/r/a', '/r/b', '/r/c'])
    })

    it('replaces the selection with setSelection', () => {
      const store = useWorktreeStore()
      store.toggleSelection('/r/a')
      store.setSelection(['/r/b', '/r/c'])
      expect([...store.selectedPaths].sort()).toEqual(['/r/b', '/r/c'])
    })

    it('clears selection when switching repository', () => {
      const store = useWorktreeStore()
      store.setRepositories([{ name: 'r1', worktrees: 1 }, { name: 'r2', worktrees: 1 }])
      store.selectRepository('r1')
      store.toggleSelection('/r/a')
      store.selectRepository('r2')
      expect(store.selectedPaths.size).toBe(0)
      expect(store.lastSelectedPath).toBeNull()
    })

    it('prunes selected paths that disappear after a refresh', () => {
      const store = useWorktreeStore()
      store.setRepositories([{ name: 'r1', worktrees: 3 }])
      store.selectRepository('r1')
      store.setWorktrees(wts)
      store.setSelection(['/r/a', '/r/b'])
      store.setWorktrees([wts[0]]) // /r/b removed
      expect([...store.selectedPaths]).toEqual(['/r/a'])
    })

    it('selects a range in reverse (anchor after target)', () => {
      const store = useWorktreeStore()
      store.toggleSelection('/r/c')
      store.selectRange('/r/a', ['/r/a', '/r/b', '/r/c'])
      expect([...store.selectedPaths].sort()).toEqual(['/r/a', '/r/b', '/r/c'])
    })

    it('adds only the target when there is no valid anchor', () => {
      const store = useWorktreeStore()
      store.selectRange('/r/b', ['/r/a', '/r/b', '/r/c'])
      expect([...store.selectedPaths]).toEqual(['/r/b'])
    })
  })
})
