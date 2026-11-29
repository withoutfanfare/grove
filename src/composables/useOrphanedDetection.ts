import { ref, computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useWorktreeStore } from '../stores'
import { useWt } from './useWt'
import type { Worktree } from '../types'

/**
 * Information about an orphaned worktree
 */
export interface OrphanedWorktreeInfo {
  worktree: Worktree
  repoName: string
  isCleanupCandidate: boolean
}

/**
 * Composable for detecting orphaned worktrees.
 *
 * A worktree is considered orphaned when its branch's remote tracking
 * reference has been deleted (typically after a PR merge and branch
 * cleanup on GitHub). Detection runs after background fetch by
 * checking Git’s configured upstream for each local branch.
 */
// Module-level state — shared across all composable instances
const orphanedBranches = ref<Set<string>>(new Set())

export function useOrphanedDetection() {
  const store = useWorktreeStore()
  const { worktrees } = storeToRefs(store)
  const wt = useWt()

  /**
   * Check all worktree branches against remote branches for a repository.
   * Call this after each background fetch to update orphan status.
   */
  async function detectOrphaned(repoName: string): Promise<void> {
    try {
      const result = await wt.listBranches(repoName)

      const next = new Set([...orphanedBranches.value].filter(key => !key.startsWith(`${repoName}:`)))
      for (const branch of result.branches) {
        if (branch.type === 'local' && branch.has_worktree && branch.upstream_gone) {
          next.add(`${repoName}:${branch.name}`)
        }
      }
      orphanedBranches.value = next
    } catch {
      // Non-fatal: orphan detection is supplementary
      console.debug(`[useOrphanedDetection] Failed to detect orphans for ${repoName}`)
    }
  }

  /**
   * Check if a specific worktree is orphaned
   */
  function isOrphaned(repoName: string, worktree: Worktree): boolean {
    return orphanedBranches.value.has(`${repoName}:${worktree.branch}`)
  }

  /**
   * Check if an orphaned worktree is a cleanup candidate
   * (merged into base and no uncommitted changes). Only a hint: the removal
   * checks decide whether deletion is actually safe.
   */
  function isCleanupCandidate(worktree: Worktree): boolean {
    return worktree.merged === true && !worktree.dirty
  }

  /**
   * Get all orphaned worktrees for the current repository
   */
  const orphanedWorktrees = computed<OrphanedWorktreeInfo[]>(() => {
    const repoName = store.selectedRepoName
    if (!repoName) return []

    return worktrees.value
      .filter(wt => isOrphaned(repoName, wt))
      .map(wt => ({
        worktree: wt,
        repoName,
        isCleanupCandidate: isCleanupCandidate(wt),
      }))
  })

  /**
   * Count of orphaned worktrees
   */
  const orphanedCount = computed(() => orphanedWorktrees.value.length)

  return {
    detectOrphaned,
    isOrphaned,
    isCleanupCandidate,
    orphanedWorktrees,
    orphanedCount,
  }
}
