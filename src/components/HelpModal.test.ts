import { it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import HelpModal from './HelpModal.vue'

it('explains registration and exposes the active Help tab and working shortcuts', async () => {
  const wrapper = mount(HelpModal, {
    props: { isOpen: true },
    global: { stubs: { SModal: { template: '<section><slot /></section>' } } },
  })
  expect(wrapper.text()).toContain('grove register /path/to/your/repo')
  const tabs = wrapper.get('[role="tablist"]').findAll('[role="tab"]')
  expect(tabs[0].attributes('aria-selected')).toBe('true')
  await tabs[0].trigger('keydown', { key: 'End' })
  expect(tabs.at(-1)!.attributes('aria-selected')).toBe('true')
  const shortcuts = wrapper.get('[role="tabpanel"]').text()
  expect(shortcuts).toContain('Copy worktree path')
  expect(shortcuts).toContain('Focus search')
  expect(shortcuts).not.toContain('Pull all worktrees')
  expect(shortcuts.replace(/\s/g, '')).toContain('Quickworktreeswitcher⌘⇧W')
  wrapper.unmount()
})
