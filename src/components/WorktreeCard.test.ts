import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import WorktreeCard from './WorktreeCard.vue'
import type { Worktree, DiffStats } from '../types'
import { mockTauriInvoke, resetTauriMocks } from '@/test/setup'
import { useRepoConfigStore } from '@/stores/repoConfig'
import { useWorktreeStore } from '@/stores'
import { resetWorktreeDiagnosticsForTests } from '@/composables/useWorktreeDiagnostics'

const worktree: Worktree = {
  path: '/repos/grove/feature-login',
  branch: 'feature/login',
  sha: 'abc1234',
  dirty: true,
  ahead: 0,
  behind: 0,
}

const diffStats: DiffStats = {
  files_changed: 5,
  lines_added: 120,
  lines_removed: 45,
  display: '5 files, +120/-45',
  file_list: ['src/a.ts', 'src/b.ts'],
}

function mountCard() {
  return mount(WorktreeCard, {
    props: { worktree, repoName: 'grove' },
    global: {
      stubs: {
        Dropdown: true,
        DropdownItem: true,
        WorktreeDetailsPanel: true,
      },
    },
  })
}

describe('WorktreeCard diff-stats badge', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetWorktreeDiagnosticsForTests()
    resetTauriMocks()
    mockTauriInvoke.mockImplementation((command: string) => {
      if (command === 'get_diff_stats') {
        return Promise.resolve(diffStats)
      }
      return Promise.resolve(undefined)
    })
  })

  it('renders additions in a success span and deletions in a danger span', async () => {
    const wrapper = mountCard()
    await flushPromises()

    // Scope to the diff-stats badge: other badges on the card (e.g. "Synced")
    // also render success-coloured spans, and an unscoped find takes whichever
    // comes first in the DOM.
    const badge = wrapper.find('[data-testid="diff-stats"]')
    const added = badge.find('span.text-success')
    const removed = badge.find('span.text-danger')

    expect(added.exists()).toBe(true)
    expect(added.text()).toBe('+120')
    expect(removed.exists()).toBe(true)
    expect(removed.text()).toBe('-45')
  })

  it('renders the file count without colour classes', async () => {
    const wrapper = mountCard()
    await flushPromises()

    const fileCountSpan = wrapper
      .findAll('span')
      .find((span) => span.text() === '5 files')

    expect(fileCountSpan).toBeTruthy()
    expect(fileCountSpan!.classes()).not.toContain('text-success')
    expect(fileCountSpan!.classes()).not.toContain('text-danger')
  })
})

describe('WorktreeCard diagnostics queue', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetWorktreeDiagnosticsForTests()
    resetTauriMocks()
  })

  it('caps concurrent diff-stat requests across mounted cards', async () => {
    let active = 0
    let maxActive = 0
    const resolveDiffs: Array<() => void> = []
    mockTauriInvoke.mockImplementation((command: string) => {
      if (command !== 'get_diff_stats') return Promise.resolve(undefined)

      active += 1
      maxActive = Math.max(maxActive, active)
      return new Promise((resolve) => {
        resolveDiffs.push(() => {
          active -= 1
          resolve(diffStats)
        })
      })
    })

    const wrappers = Array.from({ length: 8 }, (_, index) => mountCardWithWorktree({
      ...worktree,
      dirty: false,
      path: `/repos/grove/worktree-${index}`,
      branch: `feature/${index}`,
    }))
    await flushPromises()

    expect(diffStatCalls()).toBe(4)
    expect(maxActive).toBe(4)

    resolveDiffs.shift()!()
    await flushPromises()

    expect(diffStatCalls()).toBe(5)
    expect(maxActive).toBe(4)

    resolveDiffs.splice(0).forEach(resolve => resolve())
    await flushPromises()
    wrappers.forEach(wrapper => wrapper.unmount())
  })
})

describe('WorktreeCard selection', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetWorktreeDiagnosticsForTests()
    resetTauriMocks()
    mockTauriInvoke.mockImplementation((command: string) => {
      if (command === 'get_diff_stats') {
        return Promise.resolve(diffStats)
      }
      return Promise.resolve(undefined)
    })
  })

  it('emits select with the branch and toggles details when the content row is clicked', async () => {
    const wrapper = mountCard()
    await flushPromises()

    const contentRow = wrapper.find('button[aria-expanded]')
    expect(contentRow.exists()).toBe(true)

    await contentRow.trigger('click')

    const selectEvents = wrapper.emitted('select')
    expect(selectEvents).toBeTruthy()
    expect(selectEvents![0]).toEqual(['feature/login'])

    // Selection is additive — the click still expands the details panel
    expect(wrapper.find('[role="article"]').classes()).toContain('card-expanded')
  })
})

describe('WorktreeCard selection checkbox', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetWorktreeDiagnosticsForTests()
    resetTauriMocks()
    mockTauriInvoke.mockResolvedValue(undefined)
    useRepoConfigStore().protectedBranches.grove = []
  })

  const selectableWt: Worktree = {
    path: '/repos/grove/feature-x', branch: 'feature/x', sha: 'abc', dirty: false, ahead: 0, behind: 0,
  }

  function mountSelectable(wt: Worktree = selectableWt) {
    return mount(WorktreeCard, {
      props: { worktree: wt, repoName: 'grove' },
      global: { stubs: { Dropdown: true, DropdownItem: true, WorktreeDetailsPanel: true } },
    })
  }

  it('renders a selection checkbox', () => {
    const wrapper = mountSelectable()
    const checkbox = wrapper.get('[data-testid="wt-select"]')
    expect(checkbox.element.parentElement?.closest('[role="button"], button')).toBeNull()
    expect(checkbox.attributes('aria-label')).toContain('feature/x')
  })

  it('emits toggle-select with the path and shift flag on click', async () => {
    const wrapper = mountSelectable()
    await wrapper.find('[data-testid="wt-select"]').trigger('click', { shiftKey: true })
    const events = wrapper.emitted('toggle-select')
    expect(events).toBeTruthy()
    expect(events![0][0]).toEqual({ path: '/repos/grove/feature-x', shift: true })
  })

  it('disables the checkbox for protected branches and does not emit', async () => {
    const repoConfig = useRepoConfigStore()
    repoConfig.protectedBranches.grove = ['main']
    const wrapper = mountSelectable({ ...selectableWt, branch: 'main' })
    const box = wrapper.find('[data-testid="wt-select"]')
    expect(box.attributes('disabled')).toBeDefined()
    await box.trigger('click')
    expect(wrapper.emitted('toggle-select')).toBeFalsy()
  })

  it('shows the checked state when the path is selected', () => {
    const store = useWorktreeStore()
    store.setSelection(['/repos/grove/feature-x'])
    const wrapper = mountSelectable()
    expect(wrapper.find('[data-testid="wt-select"]').classes()).toContain('wt-select-checkbox--checked')
  })

  it('does not show the checkbox persistently when nothing is selected', () => {
    const wrapper = mountSelectable()
    expect(wrapper.find('[data-testid="wt-select"]').classes()).not.toContain('wt-select-checkbox--visible')
  })

  it('shows the checkbox persistently once any worktree is selected', () => {
    const store = useWorktreeStore()
    store.setSelection(['/some/other/path'])
    const wrapper = mountSelectable()
    expect(wrapper.find('[data-testid="wt-select"]').classes()).toContain('wt-select-checkbox--visible')
  })
})

function mountCardWithWorktree(wt: Worktree) {
  return mount(WorktreeCard, {
    props: { worktree: wt, repoName: 'grove' },
    global: {
      stubs: {
        Dropdown: true,
        DropdownItem: true,
        WorktreeDetailsPanel: true,
      },
    },
  })
}

function diffStatCalls(): number {
  return mockTauriInvoke.mock.calls.filter(([command]) => command === 'get_diff_stats').length
}

describe('WorktreeCard diagnostics freshness', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    resetWorktreeDiagnosticsForTests()
    resetTauriMocks()
  })
  afterEach(() => vi.useRealTimers())

  it('re-checks after a new commit instead of showing the old diff', async () => {
    const results = [diffStats, { ...diffStats, files_changed: 1, file_list: ['x'] }]
    mockTauriInvoke.mockImplementation((command: string) =>
      command === 'get_diff_stats' ? Promise.resolve(results.shift()) : Promise.resolve(undefined)
    )
    const wrapper = mountCardWithWorktree({ ...worktree, dirty: false })
    await flushPromises()
    expect(wrapper.get('[data-testid="diff-stats"]').text()).toContain('5 files')

    await wrapper.setProps({ worktree: { ...worktree, dirty: false, sha: 'def5678' } })
    await flushPromises()
    expect(diffStatCalls()).toBe(2)
    expect(wrapper.get('[data-testid="diff-stats"]').text()).toContain('1 file')
    wrapper.unmount()
  })

  it('reuses a fresh result but re-checks once it has expired', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    mockTauriInvoke.mockImplementation((command: string) =>
      command === 'get_diff_stats' ? Promise.resolve(diffStats) : Promise.resolve(undefined)
    )
    const wrapper = mountCardWithWorktree({ ...worktree, dirty: false })
    await flushPromises()
    await wrapper.setProps({ worktree: { ...worktree, dirty: false } })
    await flushPromises()
    expect(diffStatCalls()).toBe(1)

    vi.setSystemTime(Date.now() + 61_000)
    await wrapper.setProps({ worktree: { ...worktree, dirty: false } })
    await flushPromises()
    expect(diffStatCalls()).toBe(2)
    wrapper.unmount()
  })

  it('shows a failed comparison as unknown, never as no changes', async () => {
    mockTauriInvoke.mockImplementation((command: string) =>
      command === 'get_diff_stats' ? Promise.reject({ code: 'GIT_ERROR', message: 'bad revision origin/main' }) : Promise.resolve(undefined)
    )
    const wrapper = mountCardWithWorktree({ ...worktree, dirty: false })
    await flushPromises()
    const badge = wrapper.get('[data-testid="diff-stats-unknown"]')
    expect(badge.text()).toBe('Diff unknown')
    expect(badge.attributes('title')).toContain('bad revision origin/main')
    wrapper.unmount()
  })
})

describe('WorktreeCard locked worktrees', () => {
  const lockedWt: Worktree = {
    path: '/repos/grove/events',
    branch: 'events-handover',
    sha: 'abc1234',
    dirty: false,
    ahead: 0,
    behind: 0,
    locked: true,
    lock_reason: 'Events work still to finish',
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    resetWorktreeDiagnosticsForTests()
    resetTauriMocks()
    mockTauriInvoke.mockResolvedValue(undefined)
    useRepoConfigStore().protectedBranches.grove = ['main']
  })

  function mountLocked(wt: Worktree = lockedWt) {
    return mount(WorktreeCard, {
      props: { worktree: wt, repoName: 'grove' },
      global: { stubs: { Dropdown: false, DropdownItem: false, WorktreeDetailsPanel: true } },
    })
  }

  it('shows a Locked badge carrying the reason', () => {
    const badge = mountLocked().get('[data-testid="locked-badge"]')
    expect(badge.text()).toBe('Locked')
    expect(badge.attributes('title')).toContain('Events work still to finish')
  })

  it('quotes a detached worktree path in the unlock command so the shell cannot expand it', () => {
    const badge = mountLocked({ ...lockedWt, branch: '', path: "/repos/$HOME/it's" }).get('[data-testid="locked-badge"]')
    expect(badge.attributes('title')).toContain(`git -C '/repos/$HOME/it'\\''s' worktree unlock '/repos/$HOME/it'\\''s'`)
  })

  it('shows no Locked badge on an unlocked worktree', () => {
    const wrapper = mountLocked({ ...lockedWt, locked: false, lock_reason: '' })
    expect(wrapper.find('[data-testid="locked-badge"]').exists()).toBe(false)
  })

  it('cannot be ticked for batch delete', async () => {
    const wrapper = mountLocked()
    const box = wrapper.find('[data-testid="wt-select"]')
    expect(box.attributes('disabled')).toBeDefined()
    await box.trigger('click')
    expect(wrapper.emitted('toggle-select')).toBeFalsy()
  })
})
