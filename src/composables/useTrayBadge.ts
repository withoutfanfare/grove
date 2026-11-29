import { computed, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useWorktreeStore, useOverviewStore, useSettingsStore } from '../stores';
import { useOverview } from './useOverview';
import { useWt } from './useWt';
import { useStaleDetection } from './useStaleDetection';
import type { Worktree } from '../types';

/**
 * Composable for calculating the system tray badge count.
 *
 * The badge shows the number of worktrees needing attention:
 * - Dirty (uncommitted changes)
 * - Behind remote (needs pull)
 * - Stale (not accessed within threshold)
 *
 * Which states count is configurable in settings.
 */
export function useTrayBadge() {
  const store = useWorktreeStore();
  const settingsStore = useSettingsStore();
  const overview = useOverviewStore();
  const { refreshRepos } = useOverview();
  const wt = useWt();
  const worktrees = computed(() => store.repositories.flatMap(({ name }) => {
    const snapshot = overview.snapshots[name];
    if (store.isRepoLoaded(name) && (!snapshot || (store.observedAt[name] ?? 0) >= snapshot.refreshedAt)) {
      return store.getCachedWorktrees(name);
    }
    return snapshot?.worktrees ?? [];
  }));
  const { settings } = storeToRefs(settingsStore);
  const { isStale } = useStaleDetection();

  /**
   * Check if a worktree needs attention based on configured states
   */
  function needsAttention(wt: Worktree): boolean {
    const states = settings.value.trayBadgeStates;
    if (states.includes('dirty') && wt.dirty) return true;
    if (states.includes('behind') && (wt.behind ?? 0) > 0) return true;
    if (states.includes('stale') && isStale(wt)) return true;
    return false;
  }

  /**
   * Total count of worktrees needing attention
   */
  const badgeCount = computed(() => {
    if (!settings.value.trayBadgeEnabled) return 0;
    return worktrees.value.filter(needsAttention).length;
  });

  watch(badgeCount, count => {
    void wt.setTrayBadge(count).catch(error => console.warn('Could not update tray badge', error));
  }, { immediate: true });

  // The overview loads its own snapshots. On a repository launch, fill any missing peers.
  watch([() => store.repositories, () => settings.value.trayBadgeEnabled, () => store.selectedRepoName],
    ([repos, enabled, selected]) => {
      if (enabled && selected) {
        void refreshRepos(repos.filter(r => r.name !== selected && !overview.snapshots[r.name]?.refreshedAt && !store.isRepoLoaded(r.name)).map(r => r.name));
      }
    }, { immediate: true });

  /**
   * List of worktrees needing attention with reasons
   */
  const attentionWorktrees = computed(() => {
    if (!settings.value.trayBadgeEnabled) return [];

    const states = settings.value.trayBadgeStates;

    return worktrees.value
      .filter(needsAttention)
      .map((wt) => {
        const reasons: string[] = [];
        if (states.includes('dirty') && wt.dirty) reasons.push('uncommitted changes');
        if (states.includes('behind') && (wt.behind ?? 0) > 0) reasons.push(`${wt.behind} behind`);
        if (states.includes('stale') && isStale(wt)) reasons.push('stale');
        return { worktree: wt, reasons };
      });
  });

  return {
    badgeCount,
    attentionWorktrees,
    needsAttention,
  };
}
