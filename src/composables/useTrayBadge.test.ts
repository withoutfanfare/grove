import { it, expect } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import { useWorktreeStore, useOverviewStore, useSettingsStore } from '@/stores'
import { mockTauriInvoke } from '@/test/setup'
import { useTrayBadge } from './useTrayBadge'

it('sends the cross-repository attention count and clears the tray when disabled', async () => {
  setActivePinia(createPinia())
  mockTauriInvoke.mockResolvedValue(undefined)
  const store = useWorktreeStore()
  store.setRepositories([{ name: 'one', worktrees: 1 }, { name: 'two', worktrees: 1 }])
  const dirty = { path: '/one/a', branch: 'a', sha: '1', dirty: true, ahead: 0, behind: 1 }
  store.selectRepository('one')
  store.setWorktrees([dirty])
  useOverviewStore().setWorktreeSnapshot('two', [{ ...dirty, path: '/two/b' }], 1)
  const scope = effectScope()
  scope.run(useTrayBadge)
  expect(mockTauriInvoke).toHaveBeenCalledWith('set_tray_badge', { count: 2 })
  useSettingsStore().settings.trayBadgeEnabled = false
  await nextTick()
  expect(mockTauriInvoke).toHaveBeenCalledWith('set_tray_badge', { count: 0 })
  scope.stop()
})
