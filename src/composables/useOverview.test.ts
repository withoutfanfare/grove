import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useOverview } from './useOverview'
import { useWorktreeStore, useOverviewStore } from '../stores'
import { mockTauriInvoke, resetTauriMocks } from '@/test/setup'
import type { Worktree, HealthResult, RepoDiskUsage } from '../types'

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    path: '/repos/demo/main',
    branch: 'main',
    sha: 'abc1234',
    dirty: false,
    ahead: 0,
    behind: 0,
    ...overrides,
  }
}

const healthFixture: HealthResult = {
  repo: 'demo',
  overall_grade: 'B',
  overall_score: 82,
  worktree_count: 1,
  summary: { healthy: 0, warning: 1, critical: 0 },
  issues: [{ severity: 'warning', worktree: 'main', message: 'Behind by 12 commits' }],
  worktrees: [],
}

const diskFixture: RepoDiskUsage = {
  repo: 'demo',
  total_bytes: 2048,
  total_display: '2 KB',
  worktrees: [],
}

/** Mock all overview-related commands; per-repo worktree lists or errors */
function mockCommands(worktreesByRepo: Record<string, Worktree[] | { error: string }>) {
  mockTauriInvoke.mockImplementation((command: string, args?: Record<string, unknown>) => {
    const repoName = (args?.repoName as string) ?? ''
    if (command === 'list_worktrees') {
      const entry = worktreesByRepo[repoName]
      if (entry && 'error' in entry && !Array.isArray(entry)) {
        return Promise.reject({ code: 'GIT_ERROR', message: entry.error })
      }
      return Promise.resolve(entry ?? [])
    }
    if (command === 'get_repo_health') return Promise.resolve({ ...healthFixture, repo: repoName })
    if (command === 'get_repo_disk_usage') return Promise.resolve({ ...diskFixture, repo: repoName })
    return Promise.resolve(undefined)
  })
}

function healthCallCount(): number {
  return mockTauriInvoke.mock.calls.filter((call) => call[0] === 'get_repo_health').length
}

describe('useOverview', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    resetTauriMocks()
  })

  it('discards a listing that started before a cache reset', async () => {
    const worktreeStore = useWorktreeStore()
    worktreeStore.setRepositories([{ name: 'demo', worktrees: 1 }])
    let release!: (rows: Worktree[]) => void
    mockTauriInvoke.mockImplementation((command: string) =>
      command === 'list_worktrees' ? new Promise((resolve) => { release = resolve }) : Promise.resolve(undefined))
    const pending = useOverview().refreshRepos(['demo'])
    worktreeStore.reset()
    release([makeWorktree()])
    await pending
    expect(useOverviewStore().snapshots.demo).toBeUndefined()
  })

  it('populates a snapshot per repo from list_worktrees', async () => {
    const worktreeStore = useWorktreeStore()
    worktreeStore.setRepositories([
      { name: 'api', worktrees: 1 },
      { name: 'demo', worktrees: 1 },
    ])
    mockCommands({
      api: [makeWorktree({ path: '/repos/api/main', branch: 'main', dirty: true })],
      demo: [makeWorktree()],
    })

    const { refreshAll } = useOverview()
    await refreshAll()

    const overviewStore = useOverviewStore()
    expect(Object.keys(overviewStore.snapshots).sort()).toEqual(['api', 'demo'])
    expect(overviewStore.snapshots['api'].worktrees[0].dirty).toBe(true)
    expect(overviewStore.refreshing).toBe(false)
  })

  it('isolates per-repo failures and retains stale data', async () => {
    const worktreeStore = useWorktreeStore()
    worktreeStore.setRepositories([
      { name: 'broken', worktrees: 1 },
      { name: 'demo', worktrees: 1 },
    ])

    const overviewStore = useOverviewStore()
    // Stale data from a previous session
    overviewStore.setWorktreeSnapshot('broken', [makeWorktree({ branch: 'stale-branch' })], 1)

    mockCommands({
      broken: { error: 'cannot read repository' },
      demo: [makeWorktree()],
    })

    const { refreshAll } = useOverview()
    await refreshAll()

    expect(overviewStore.snapshots['broken'].error).toBe('cannot read repository')
    expect(overviewStore.snapshots['broken'].worktrees[0].branch).toBe('stale-branch')
    expect(overviewStore.snapshots['demo'].error).toBeUndefined()
  })

  it('does not restore removed rows from an overview capture started before removal', async () => {
    const worktrees = useWorktreeStore()
    worktrees.setRepositories([{ name: 'demo', worktrees: 1 }])
    worktrees.selectRepository('demo')
    const removed = makeWorktree()
    worktrees.setWorktrees([removed])
    const overview = useOverviewStore()
    overview.setWorktreeSnapshot('demo', [removed], 1)
    let finish!: (rows: Worktree[]) => void
    mockTauriInvoke.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const refresh = useOverview().refreshRepos(['demo'])
    worktrees.removeWorktreeTargets('demo', [removed.branch])
    finish([removed])
    await refresh
    expect(overview.snapshots.demo.worktrees).toEqual([])
  })

  it('runs the expensive tier after the cheap tier and stores health + disk usage', async () => {
    const worktreeStore = useWorktreeStore()
    worktreeStore.setRepositories([{ name: 'demo', worktrees: 1 }])
    mockCommands({ demo: [makeWorktree()] })

    const { refreshAll } = useOverview()
    await refreshAll()

    const overviewStore = useOverviewStore()
    expect(overviewStore.snapshots['demo'].health?.issues).toHaveLength(1)
    expect(overviewStore.snapshots['demo'].diskUsage?.total_bytes).toBe(2048)
  })

  it('skips the expensive tier inside the throttle window unless forced', async () => {
    const worktreeStore = useWorktreeStore()
    worktreeStore.setRepositories([{ name: 'demo', worktrees: 1 }])
    mockCommands({ demo: [makeWorktree()] })

    const { refreshAll } = useOverview()
    await refreshAll()
    expect(healthCallCount()).toBe(1)

    // Within the 5-minute window: expensive tier throttled
    await refreshAll()
    expect(healthCallCount()).toBe(1)

    // Forced (manual refresh): throttle bypassed
    await refreshAll({ force: true })
    expect(healthCallCount()).toBe(2)
  })

  it('runs a forced refresh during an automatic read and keeps the newer snapshot', async () => {
    const store = useWorktreeStore()
    store.setRepositories([{ name: 'demo', worktrees: 1 }])
    mockCommands({ demo: [makeWorktree()] })
    await useOverview().refreshAll()
    mockTauriInvoke.mockClear()
    let release!: (rows: Worktree[]) => void
    mockTauriInvoke.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const automatic = useOverview().refreshAll()
    const forced = useOverview().refreshAll({ force: true })
    await useOverview().refreshRepos(['demo'])
    release([makeWorktree({ branch: 'old' })])
    await Promise.all([automatic, forced])
    expect(healthCallCount()).toBe(1)
    expect(useOverviewStore().snapshots.demo.worktrees[0].branch).toBe('main')
  })

  it('re-lists once for automatic refreshes that arrive while checks are running', async () => {
    useWorktreeStore().setRepositories([{ name: 'demo', worktrees: 1 }])
    let rows = [makeWorktree()]
    let releaseHealth!: () => void
    mockTauriInvoke.mockImplementation((command: string) => {
      if (command === 'list_worktrees') return Promise.resolve(rows)
      if (command === 'get_repo_health') return new Promise(resolve => { releaseHealth = () => resolve(healthFixture) })
      if (command === 'get_repo_disk_usage') return Promise.resolve(diskFixture)
      return Promise.resolve(undefined)
    })
    const first = useOverview().refreshAll()
    await vi.waitFor(() => expect(healthCallCount()).toBe(1))
    rows = [makeWorktree(), makeWorktree({ branch: 'added', path: '/repos/demo/added' })]
    const focus = useOverview().refreshAll()
    const again = useOverview().refreshAll()
    releaseHealth()
    await Promise.all([first, focus, again])
    const listings = mockTauriInvoke.mock.calls.filter(call => call[0] === 'list_worktrees').length
    expect(listings).toBe(2)
    expect(useOverviewStore().snapshots.demo.worktrees.map(w => w.branch)).toEqual(['main', 'added'])
  })

  it('shares one forced follow-up between forced refreshes that arrive during a run', async () => {
    useWorktreeStore().setRepositories([{ name: 'demo', worktrees: 1 }])
    mockCommands({ demo: [makeWorktree()] })
    const first = useOverview().refreshAll()
    const repeats = [1, 2, 3].map(() => useOverview().refreshAll({ force: true }))
    await Promise.all([first, ...repeats])
    expect(mockTauriInvoke.mock.calls.filter(call => call[0] === 'list_worktrees')).toHaveLength(2)
    expect(healthCallCount()).toBe(2)
  })

  it('still runs the follow-up after a run that fails', async () => {
    useWorktreeStore().setRepositories([{ name: 'demo', worktrees: 1 }])
    mockCommands({ demo: [makeWorktree()] })
    vi.spyOn(useOverviewStore(), 'markExpensiveRefreshed').mockImplementationOnce(() => { throw new Error('boom') })
    const first = useOverview().refreshAll()
    const followUp = useOverview().refreshAll({ force: true })
    await expect(first).rejects.toThrow('boom')
    await followUp
    // A later request during a new run must queue its own follow-up, not reuse a dead one.
    const third = useOverview().refreshAll()
    const fourth = useOverview().refreshAll({ force: true })
    await Promise.all([third, fourth])
    expect(mockTauriInvoke.mock.calls.filter(call => call[0] === 'list_worktrees')).toHaveLength(4)
  })

  it('drops a queued listing when the cache resets before a worker frees up', async () => {
    const worktreeStore = useWorktreeStore()
    const names = ['a', 'b', 'c', 'd']
    worktreeStore.setRepositories(names.map(name => ({ name, worktrees: 1 })))
    const releases: Array<() => void> = []
    mockTauriInvoke.mockImplementation((command: string) => command === 'list_worktrees'
      ? new Promise(resolve => { releases.push(() => resolve([makeWorktree()])) })
      : Promise.resolve(undefined))
    const pending = useOverview().refreshRepos(names)
    worktreeStore.reset()
    releases.forEach(release => release())
    await pending
    expect(releases).toHaveLength(3)
    expect(useOverviewStore().snapshots.d).toBeUndefined()
  })

  it('refreshRepos only re-fetches the given repos', async () => {
    const worktreeStore = useWorktreeStore()
    worktreeStore.setRepositories([
      { name: 'api', worktrees: 1 },
      { name: 'demo', worktrees: 1 },
    ])
    mockCommands({ api: [makeWorktree()], demo: [makeWorktree()] })

    const { refreshRepos } = useOverview()
    await refreshRepos(['api'])

    const listCalls = mockTauriInvoke.mock.calls.filter((call) => call[0] === 'list_worktrees')
    expect(listCalls).toHaveLength(1)
    expect(listCalls[0][1]).toEqual({ repoName: 'api' })
  })

  it('does nothing when no repositories are registered (cache retained)', async () => {
    const overviewStore = useOverviewStore()
    overviewStore.setWorktreeSnapshot('cached', [makeWorktree()], 1)
    mockCommands({})

    const { refreshAll } = useOverview()
    await refreshAll()

    expect(Object.keys(overviewStore.snapshots)).toEqual(['cached'])
    expect(mockTauriInvoke).not.toHaveBeenCalled()
  })
})
