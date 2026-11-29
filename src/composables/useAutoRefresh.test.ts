import { it, expect } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useWorktreeStore } from '@/stores'
import { mockTauriInvoke } from '@/test/setup'
import { useAutoRefresh } from './useAutoRefresh'

it('awaits a trailing manual refresh during an existing refresh', async () => {
  setActivePinia(createPinia())
  const store = useWorktreeStore()
  store.setRepositories([{ name: 'repo', worktrees: 1 }])
  store.selectRepository('repo')
  store.observedAt.repo = Date.now()
  const releases: Array<() => void> = []
  mockTauriInvoke.mockImplementation(() => new Promise(resolve => releases.push(() => resolve([]))))
  let api!: ReturnType<typeof useAutoRefresh>
  const wrapper = mount(defineComponent({ setup() { api = useAutoRefresh(); return () => null } }))
  api.start()
  const first = api.refresh()
  const manual = api.refresh()
  releases.shift()!()
  await flushPromises()
  const trailing = releases.shift()
  trailing?.()
  await Promise.all([first, manual])
  wrapper.unmount()
  expect(trailing).toBeDefined()
})
