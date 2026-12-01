import { useWorktreeStore, useOverviewStore } from '../stores';
import { useWt } from './useWt';

/** Maximum repos queried concurrently during the cheap tier */
const CHEAP_TIER_CONCURRENCY = 3;
const fullRuns = new WeakMap<ReturnType<typeof useOverviewStore>, Promise<void>>();
const followUps = new WeakMap<ReturnType<typeof useOverviewStore>, Promise<void>>();
const forcedFollowUps = new WeakSet<ReturnType<typeof useOverviewStore>>();
const latestCheap = new Map<string, symbol>();
const latestExpensive = new Map<string, symbol>();

/**
 * Refresh orchestration for the overview dashboard.
 *
 * Cheap tier: list_worktrees per repo with limited concurrency; the store
 * updates progressively as each repo answers. Expensive tier: health and
 * disk usage, one repo at a time after the cheap tier completes, throttled
 * to once per 5 minutes per repo unless forced (manual refresh).
 *
 * Orchestrated entirely in the frontend, reusing existing per-repo Tauri
 * commands — no Rust aggregate command (negligible IPC cost at <20 repos).
 */
export function useOverview() {
  const worktreeStore = useWorktreeStore();
  const overviewStore = useOverviewStore();
  const wt = useWt();

  async function runWithConcurrency(
    repoNames: string[],
    limit: number,
    worker: (repo: string) => Promise<void>
  ): Promise<void> {
    const queue = [...repoNames];
    const runners = Array.from({ length: Math.min(limit, queue.length) }, async () => {
      let repo = queue.shift();
      while (repo !== undefined) {
        await worker(repo);
        repo = queue.shift();
      }
    });
    await Promise.all(runners);
  }

  /** Cheap tier: refresh worktree lists, updating the store per repo */
  async function refreshCheap(repoNames: string[]): Promise<void> {
    // Captured when queued: a reset while a repository waits for a worker must drop it.
    const cache = worktreeStore.cacheGeneration;
    await runWithConcurrency(repoNames, CHEAP_TIER_CONCURRENCY, async (repo) => {
      if (cache !== worktreeStore.cacheGeneration) return;
      const current = Symbol();
      latestCheap.set(repo, current);
      const generation = worktreeStore.removalGenerations[repo] ?? 0;
      const superseded = () => latestCheap.get(repo) !== current || cache !== worktreeStore.cacheGeneration
        || generation !== (worktreeStore.removalGenerations[repo] ?? 0);
      // Stamp the snapshot with when the read began, so the tray can compare it with newer reads.
      const startedAt = Date.now();
      try {
        const worktrees = await wt.listWorktrees(repo);
        if (superseded()) return;
        overviewStore.setWorktreeSnapshot(repo, worktrees, startedAt);
      } catch (error) {
        if (superseded()) return;
        // Per-repo failure isolation: record the error, keep stale data
        overviewStore.setSnapshotError(repo, wt.toWtError(error).message, Date.now());
      }
    });
  }

  /** Expensive tier: health + disk usage, staggered and throttled */
  async function refreshExpensive(repoNames: string[], force = false): Promise<void> {
    const cache = worktreeStore.cacheGeneration;
    for (const repo of repoNames) {
      if (cache !== worktreeStore.cacheGeneration) return;
      const generation = worktreeStore.removalGenerations[repo] ?? 0;
      const now = Date.now();
      if (!force && !overviewStore.shouldRefreshExpensive(repo, now)) continue;
      // Skip repos whose cheap tier failed — health would fail the same way
      if (overviewStore.snapshots[repo]?.error) continue;
      const current = Symbol();
      latestExpensive.set(repo, current);
      const superseded = () => latestExpensive.get(repo) !== current || cache !== worktreeStore.cacheGeneration
        || generation !== (worktreeStore.removalGenerations[repo] ?? 0);
      let failed = false;
      try {
        const health = await wt.getRepoHealth(repo);
        if (superseded()) continue;
        overviewStore.setHealth(repo, health);
      } catch (error) {
        if (superseded()) continue;
        failed = true;
        console.warn(`[useOverview] Health refresh failed for ${repo}:`, error);
        overviewStore.setCheckError(repo, 'health', wt.toWtError(error).message);
      }
      try {
        const diskUsage = await wt.getRepoDiskUsage(repo);
        if (superseded()) continue;
        overviewStore.setDiskUsage(repo, diskUsage);
      } catch (error) {
        if (superseded()) continue;
        failed = true;
        console.warn(`[useOverview] Disk usage refresh failed for ${repo}:`, error);
        overviewStore.setCheckError(repo, 'disk', wt.toWtError(error).message);
      }
      // A failed check must not count as fresh: let the next refresh retry it.
      if (!failed) overviewStore.markExpensiveRefreshed(repo, now);
    }
  }

  /**
   * Full refresh: cheap tier first (progressive), then the expensive tier.
   * Pass force to bypass the expensive-tier throttle (manual ⌘R).
   */
  async function refreshAll(opts?: { force?: boolean }): Promise<void> {
    const pending = fullRuns.get(overviewStore);
    if (pending) {
      // The active run may have listed a repository before this request: share one follow-up run,
      // forced if any caller asked for it.
      if (opts?.force) forcedFollowUps.add(overviewStore);
      let next = followUps.get(overviewStore);
      if (!next) {
        // A failed run must still clear this entry and run the follow-up.
        next = pending.catch(() => {}).then(() => {
          followUps.delete(overviewStore);
          return refreshAll({ force: forcedFollowUps.delete(overviewStore) });
        });
        followUps.set(overviewStore, next);
      }
      return next;
    }
    const repoNames = worktreeStore.repositories.map((r) => r.name);
    // A transient empty repo list must not wipe the snapshot cache
    if (repoNames.length === 0) return;
    overviewStore.pruneSnapshots(repoNames);
    const run = (async () => {
      overviewStore.setRefreshing(true);
      const cache = worktreeStore.cacheGeneration;
      try {
        await refreshCheap(repoNames);
        // A reset during the listing makes repoNames stale: do not check them.
        if (cache !== worktreeStore.cacheGeneration) return;
        await refreshExpensive(repoNames, opts?.force ?? false);
      } finally {
        overviewStore.setRefreshing(false);
        fullRuns.delete(overviewStore);
      }
    })();
    fullRuns.set(overviewStore, run);
    await run;
  }

  /** Re-fetch the cheap tier for specific repos only (after an action) */
  async function refreshRepos(repoNames: string[], includeChecks = false): Promise<void> {
    if (repoNames.length === 0) return;
    const cache = worktreeStore.cacheGeneration;
    await refreshCheap(repoNames);
    // A reset during the listing makes repoNames stale: do not check them.
    if (includeChecks && cache === worktreeStore.cacheGeneration) await refreshExpensive(repoNames, true);
  }

  return { refreshAll, refreshRepos };
}
