import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { useKeyboardShortcuts, type KeyboardShortcutHandlers } from './useKeyboardShortcuts'

/**
 * Mount a trivial component whose setup runs useKeyboardShortcuts so the
 * onMounted registration (and onUnmounted cleanup) fire on a real window.
 */
function mountWithShortcuts(handlers: KeyboardShortcutHandlers): VueWrapper {
  const Host = defineComponent({
    setup() {
      useKeyboardShortcuts(handlers)
      return () => null
    },
  })
  return mount(Host)
}

/**
 * Dispatch a keydown on window (capture phase listener) and return whether
 * default was prevented.
 */
function dispatchKey(init: KeyboardEventInit): boolean {
  const event = new KeyboardEvent('keydown', { cancelable: true, ...init })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

describe('useKeyboardShortcuts focus gating', () => {
  beforeEach(() => {
    // Ensure no input is focused so isInputFocused() is false
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  })

  it.each(['Enter', 'ArrowDown', 'Escape'])('lets a focused control handle %s', key => {
    const action = vi.fn()
    const wrapper = mountWithShortcuts({ onSelectItem: action, onNavigateDown: action, onCloseModal: action })
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const button = document.createElement('button')
    dialog.append(button)
    document.body.append(dialog)
    button.focus()
    const local = vi.fn()
    button.addEventListener('keydown', local)
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    try {
      button.dispatchEvent(event)
      expect(local).toHaveBeenCalledOnce()
      expect(event.defaultPrevented).toBe(false)
      expect(action).not.toHaveBeenCalled()
    } finally {
      dialog.remove()
      wrapper.unmount()
    }
  })

  it.each([['/', 'onFocusSearch'], ['j', 'onSelectNextWorktree']] as const)('runs %s while a button has focus', (key, handler) => {
    const action = vi.fn()
    const wrapper = mountWithShortcuts({ [handler]: action })
    const button = document.body.appendChild(document.createElement('button'))
    button.focus()
    try {
      button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      expect(action).toHaveBeenCalledOnce()
    } finally {
      button.remove()
      wrapper.unmount()
    }
  })

  it('preserves copying selected text when a worktree is focused', () => {
    const wrapper = mountWithShortcuts({ onCopyPath: vi.fn(), onHasFocusedWorktree: () => true })
    const node = document.body.appendChild(document.createTextNode('commit hash'))
    const selection = window.getSelection()!
    const range = document.createRange()
    range.selectNodeContents(node)
    selection.addRange(range)
    try {
      expect(dispatchKey({ key: 'c', metaKey: true })).toBe(false)
    } finally {
      selection.removeAllRanges()
      node.remove()
      wrapper.unmount()
    }
  })

  describe('copy (⌘C → onCopyPath)', () => {
    it('does not fire or preventDefault when no worktree is focused', () => {
      const onCopyPath = vi.fn()
      const wrapper = mountWithShortcuts({
        onCopyPath,
        onHasFocusedWorktree: () => false,
      })

      const prevented = dispatchKey({ key: 'c', metaKey: true })

      expect(onCopyPath).not.toHaveBeenCalled()
      expect(prevented).toBe(false)

      wrapper.unmount()
    })

    it('fires and preventDefault when a worktree is focused', () => {
      const onCopyPath = vi.fn()
      const wrapper = mountWithShortcuts({
        onCopyPath,
        onHasFocusedWorktree: () => true,
      })

      const prevented = dispatchKey({ key: 'c', metaKey: true })

      expect(onCopyPath).toHaveBeenCalledTimes(1)
      expect(prevented).toBe(true)

      wrapper.unmount()
    })
  })

  describe('terminal (⌘T → onOpenTerminal)', () => {
    it('does not fire or preventDefault when no worktree is focused', () => {
      const onOpenTerminal = vi.fn()
      const wrapper = mountWithShortcuts({
        onOpenTerminal,
        onHasFocusedWorktree: () => false,
      })

      const prevented = dispatchKey({ key: 't', metaKey: true })

      expect(onOpenTerminal).not.toHaveBeenCalled()
      expect(prevented).toBe(false)

      wrapper.unmount()
    })

    it('fires and preventDefault when a worktree is focused', () => {
      const onOpenTerminal = vi.fn()
      const wrapper = mountWithShortcuts({
        onOpenTerminal,
        onHasFocusedWorktree: () => true,
      })

      const prevented = dispatchKey({ key: 't', metaKey: true })

      expect(onOpenTerminal).toHaveBeenCalledTimes(1)
      expect(prevented).toBe(true)

      wrapper.unmount()
    })
  })

  describe('open all (⌘Enter → onOpenAll)', () => {
    it('does not fire or preventDefault when no worktree is focused', () => {
      const onOpenAll = vi.fn()
      const wrapper = mountWithShortcuts({
        onOpenAll,
        onHasFocusedWorktree: () => false,
      })

      const prevented = dispatchKey({ key: 'Enter', metaKey: true })

      expect(onOpenAll).not.toHaveBeenCalled()
      expect(prevented).toBe(false)

      wrapper.unmount()
    })

    it('fires and preventDefault when a worktree is focused', () => {
      const onOpenAll = vi.fn()
      const wrapper = mountWithShortcuts({
        onOpenAll,
        onHasFocusedWorktree: () => true,
      })

      const prevented = dispatchKey({ key: 'Enter', metaKey: true })

      expect(onOpenAll).toHaveBeenCalledTimes(1)
      expect(prevented).toBe(true)

      wrapper.unmount()
    })
  })

  it('does not gate ungated shortcuts on focus (⌘R still fires)', () => {
    const onRefresh = vi.fn()
    const wrapper = mountWithShortcuts({
      onRefresh,
      onHasFocusedWorktree: () => false,
    })

    const prevented = dispatchKey({ key: 'r', metaKey: true })

    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(prevented).toBe(true)

    wrapper.unmount()
  })

  describe('go to overview (⌘0 → onGoToOverview)', () => {
    it('fires and prevents default with the modifier held', () => {
      const onGoToOverview = vi.fn()
      const wrapper = mountWithShortcuts({ onGoToOverview })

      const prevented = dispatchKey({ key: '0', metaKey: true })

      expect(onGoToOverview).toHaveBeenCalledTimes(1)
      expect(prevented).toBe(true)

      wrapper.unmount()
    })

    it('does not fire without the modifier', () => {
      const onGoToOverview = vi.fn()
      const wrapper = mountWithShortcuts({ onGoToOverview })

      const prevented = dispatchKey({ key: '0' })

      expect(onGoToOverview).not.toHaveBeenCalled()
      expect(prevented).toBe(false)

      wrapper.unmount()
    })
  })
})
