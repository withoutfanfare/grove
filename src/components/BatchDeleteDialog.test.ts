import { describe, it, expect, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import BatchDeleteDialog from './BatchDeleteDialog.vue'
import type { Worktree } from '../types'
import { mockTauriInvoke, resetTauriMocks } from '@/test/setup'

function preflightReturns(verdictFor: (branch: string) => 'clear' | 'blocked' | 'unknown') {
  mockTauriInvoke.mockImplementation((command: string, args?: Record<string, unknown>) => {
    if (command !== 'get_removal_preflight') return Promise.resolve(undefined)
    const verdict = verdictFor(args?.branch as string)
    return Promise.resolve({
      repo: 'grove', branch: args?.branch, path: `/r/${args?.branch}`, verdict,
      checks: [{ id: 'lease', state: verdict, message: verdict === 'clear' ? 'no live session' : 'a live agent session' }],
    })
  })
}

const mk = (branch: string, dirty = false): Worktree => ({
  path: `/r/${branch}`, branch, sha: 's', dirty, ahead: 0, behind: 0,
})

function mountDialog(worktrees: Worktree[]) {
  return mount(BatchDeleteDialog, {
    props: { isOpen: true, worktrees, repoName: 'grove' },
    global: {
      stubs: {
        SModal: { template: '<div><slot /><slot name="footer" /></div>' },
        SButton: { props: ['disabled'], template: '<button :data-disabled="disabled ? \'true\' : \'false\'" @click="$emit(\'click\')"><slot /></button>' },
        SCheckbox: {
          props: ['modelValue'],
          template: '<input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />',
        },
      },
    },
  })
}

describe('BatchDeleteDialog', () => {
  beforeEach(() => {
    resetTauriMocks()
    preflightReturns(() => 'clear')
  })

  it('shows the checked count and labels the exact deletion', async () => {
    const wrapper = mountDialog([mk('a'), mk('b'), mk('c')])
    await flushPromises()
    expect(wrapper.text()).toContain('Checked 3 of 3')
    expect(wrapper.text()).toContain('Delete 3 ready')
  })

  it('lists dirty worktrees by name', () => {
    const wrapper = mountDialog([mk('clean'), mk('messy', true)])
    expect(wrapper.text()).toContain('messy')
    expect(wrapper.text()).toMatch(/uncommitted changes/i)
  })

  it('does not warn when nothing is dirty', () => {
    const wrapper = mountDialog([mk('a'), mk('b')])
    expect(wrapper.text()).not.toMatch(/uncommitted changes/i)
  })

  it('emits confirm with the chosen options, keeping branches by default', async () => {
    const wrapper = mountDialog([mk('a')])
    await flushPromises()
    // First checkbox is "Also delete the branches" (default off); toggle "Drop databases" (second)
    const boxes = wrapper.findAll('input[type="checkbox"]')
    await boxes[1].setValue(true) // drop databases
    await flushPromises()
    await wrapper.find('[data-testid="batch-delete-confirm"]').trigger('click')
    const events = wrapper.emitted('confirm')
    expect(events).toBeTruthy()
    expect(events![0][1]).toMatchObject({ deleteBranch: false, dropDb: true, skipBackup: false })
  })

  it('checks newly selected targets with the chosen backup setting', async () => {
    const wrapper = mountDialog([mk('a')])
    await flushPromises()
    await wrapper.findAll('input')[1].setValue(true)
    await wrapper.findAll('input')[2].setValue(true)
    await flushPromises()
    await wrapper.setProps({ worktrees: [mk('b')] })
    await flushPromises()
    expect(mockTauriInvoke).toHaveBeenCalledWith('get_removal_preflight',
      expect.objectContaining({ branch: 'b', dropDb: true, noBackup: true }))
    expect(wrapper.get('[data-testid="batch-delete-confirm"]').attributes('data-disabled')).toBe('false')
  })

  it('rechecks with recovery enabled and sends that choice with the deletion', async () => {
    const wrapper = mountDialog([mk('a')])
    await flushPromises()
    await wrapper.findAll('input').at(-1)!.setValue(true)
    await flushPromises()
    expect(mockTauriInvoke).toHaveBeenLastCalledWith('get_removal_preflight', expect.objectContaining({ keepIgnored: true }))
    await wrapper.get('[data-testid="batch-delete-confirm"]').trigger('click')
    expect(wrapper.emitted('confirm')?.[0][1]).toMatchObject({ keepIgnored: true })
  })

  it('submits only cleared targets, including detached paths', async () => {
    preflightReturns(branch => branch === 'unknown' || branch === 'blocked' ? branch : 'clear')
    const wrapper = mountDialog([mk('a'), mk('blocked'), mk('unknown'), { ...mk('detached'), branch: '' }])
    await flushPromises()
    expect(wrapper.get('[data-testid="batch-preflight"]').text()).toContain('a live agent session')
    expect(wrapper.text()).toContain('unknown · Could not check')
    expect(wrapper.text()).toContain('Delete 2 ready')
    await wrapper.get('[data-testid="batch-delete-confirm"]').trigger('click')
    expect(wrapper.emitted('confirm')?.[0][0]).toEqual(['a', '/r/detached'])
  })

  it('deselects skipped rows and keeps the other verdicts without rechecking', async () => {
    preflightReturns(branch => branch.startsWith('blocked') ? 'blocked' : 'clear')
    const rows = [mk('a'), mk('blocked1'), mk('blocked2')]
    const wrapper = mountDialog(rows)
    await flushPromises()
    await wrapper.get('[aria-label="Deselect blocked1"]').trigger('click')
    expect(wrapper.emitted('deselect')?.[0][0]).toEqual(['/r/blocked1'])
    await wrapper.get('[data-testid="batch-deselect-skipped"]').trigger('click')
    expect(wrapper.emitted('deselect')?.at(-1)?.[0]).toEqual(['/r/blocked1', '/r/blocked2'])
    const calls = mockTauriInvoke.mock.calls.length
    await wrapper.setProps({ worktrees: [rows[0], rows[2]] })
    await flushPromises()
    expect(mockTauriInvoke.mock.calls.length).toBe(calls)
    expect(wrapper.text()).toContain('Checked 2 of 2 · 1 ready')
  })

  it('keeps Delete disabled when every result is blocked or unavailable', async () => {
    preflightReturns(() => 'blocked')
    const wrapper = mountDialog([mk('a')])
    await flushPromises()
    expect(wrapper.get('[data-testid="batch-delete-confirm"]').attributes('data-disabled')).toBe('true')
    await wrapper.get('[data-testid="batch-delete-confirm"]').trigger('click')
    expect(wrapper.emitted('confirm')).toBeUndefined()
  })

  it('continues across refreshes, reports partial progress and stops scheduling on close', async () => {
    const worktrees = Array.from({ length: 21 }, (_, i) => mk(String(i)))
    const releases: Array<() => void> = []
    mockTauriInvoke.mockImplementation(() => new Promise(resolve => {
      releases.push(() => resolve({ verdict: 'clear', checks: [] }))
    }))
    const wrapper = mountDialog(worktrees)
    expect(releases).toHaveLength(3)
    await wrapper.setProps({ worktrees: worktrees.map(w => ({ ...w, ahead: 1 })) })
    expect(releases).toHaveLength(3)
    releases[1]()
    await flushPromises()
    expect(wrapper.text()).toContain('Checked 1 of 21')
    await wrapper.get('[data-testid="batch-delete-confirm"]').trigger('click')
    expect(wrapper.emitted('confirm')?.[0][0]).toEqual(['1'])
    await wrapper.setProps({ isOpen: false })
    releases.forEach(release => release())
    await flushPromises()
    expect(releases).toHaveLength(4)
    expect(wrapper.text()).toContain('Checked 0 of 21')
  })
})
