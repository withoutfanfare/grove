import { it, expect, vi } from 'vitest'
import { mockTauriInvoke, mockTauriListen } from '@/test/setup'
import { useWorktreeWatcher } from './useWorktreeWatcher'

it('serialises repository switches and releases every native subscription', async () => {
  const unlisten = vi.fn()
  mockTauriListen.mockResolvedValue(unlisten)
  mockTauriInvoke.mockResolvedValue(undefined)
  const watcher = useWorktreeWatcher()
  await Promise.all([watcher.startWatching('one', ['/one']), watcher.startWatching('two', ['/two'])])
  expect(watcher.currentRepo.value).toBe('two')
  await watcher.stopWatching()
  expect(unlisten.mock.calls.length).toBe(mockTauriListen.mock.calls.length)
  expect(mockTauriInvoke).toHaveBeenCalledWith('start_watching', { repoName: 'two', paths: ['/two'] })
})
