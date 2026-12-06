import { ask } from '@tauri-apps/plugin-dialog'

export function confirmPull(targets: string[]) {
  return ask(`Pull and rebase these worktrees?\n\n${targets.join('\n')}`, {
    title: 'Confirm pull', okLabel: 'Pull', cancelLabel: 'Cancel',
  })
}
