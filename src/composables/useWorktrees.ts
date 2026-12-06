import { ref } from 'vue';
import { useWorktreeStore, useSettingsStore } from '../stores';
import { useWt } from './useWt';
import { ask } from '@tauri-apps/plugin-dialog';
import { useToast } from './useToast';
import { useNotifications } from './useNotifications';
import { recordActivity } from './useActivity';
import type {
  CreateWorktreeOptions,
  CreateWorktreeResponse,
  RemoveWorktreeOptions,
  RemoveWorktreeResponse,
  PullResult,
  SyncResult,
  BranchesResult,
  HealthResult,
  PullAllResult,
  RemoveSelectedResult,
  WtError,
} from '../types';

// Debounce delay for refresh operations (prevents UI flickering, reduced from 300ms)
const REFRESH_DEBOUNCE_MS = 200;

// Track pending refresh timeouts per repository
const pendingRefreshes = new Map<string, ReturnType<typeof setTimeout>>();

// Debounce delay for tray menu rebuilds. Larger than REFRESH_DEBOUNCE_MS because
// rebuilding the tray menu spawns the wt sidecar once per registered repo (N+1).
const TRAY_REFRESH_DEBOUNCE_MS = 500;

// Single shared timer coalescing tray refreshes across all useWorktrees() consumers
let trayRefreshTimeout: ReturnType<typeof setTimeout> | undefined;

// ============================================================================
// Race Condition Prevention (C2 Fix)
// ============================================================================

// Global fetch counter for race condition prevention
let globalFetchId = 0;

// Repos with a visible (non-silent) fetch in flight. Loading follows the selected
// repo's membership, so another repo's slower fetch cannot hold it on or clear it.
const visibleInFlight = new Map<string, number>();

// Track the expected fetch ID for the current repository
// Only updates from this fetch ID should be applied to the store
const expectedFetchId = new Map<string, number>();

// In-flight fetch per repo. Selecting a repo triggers fetches from more than
// one owner (RepoList's click handler and Dashboard's selectedRepoName watch);
// each `grove ls` spawns a process storm, so concurrent callers share one run
// rather than racing duplicates. A join could return a list captured before a
// mutation landed, so a request that joins also flags one trailing silent
// refresh (below) to pick up whatever the shared run's capture missed.
const inFlightFetches = new Map<string, Promise<void>>();
// Cache generation each in-flight fetch started in: a read from before a reset is never joined.
const inFlightGenerations = new Map<string, number>();

// Repos whose in-flight fetch was joined by a later request — each runs one
// trailing silent refresh after the shared run settles.
const rerunRequested = new Set<string>();

// ============================================================================
// Per-Worktree Operation State Tracking
// ============================================================================

export type WorktreeOperationState = 'idle' | 'pulling' | 'syncing' | 'deleting';

// Global state for per-worktree operations (keyed by `${repoName}:${branchSlug}`)
const worktreeOperations = ref<Record<string, WorktreeOperationState>>({});

/**
 * Get the operation key for a worktree
 */
function getWorktreeKey(repo: string, branch: string): string {
  return `${repo}:${branch}`;
}

/**
 * Set the operation state for a worktree
 */
function setWorktreeOperation(repo: string, branch: string, state: WorktreeOperationState): void {
  const key = getWorktreeKey(repo, branch);
  if (state === 'idle') {
    delete worktreeOperations.value[key];
  } else {
    worktreeOperations.value[key] = state;
  }
}

/**
 * Get the operation state for a worktree
 */
function getWorktreeOperation(repo: string, branch: string): WorktreeOperationState {
  const key = getWorktreeKey(repo, branch);
  return worktreeOperations.value[key] || 'idle';
}

/**
 * Check if a worktree has any operation in progress
 */
function isWorktreeBusy(repo: string, branch: string): boolean {
  return getWorktreeOperation(repo, branch) !== 'idle';
}

/**
 * Composable for worktree operations.
 * Wraps the useWt composable with store integration.
 */
export function useWorktrees() {
  const store = useWorktreeStore();
  const notifications = useNotifications();
  const settingsStore = useSettingsStore();
  const wt = useWt();
  const { toast } = useToast();

  /**
   * Schedule a debounced rebuild of the system tray menu so its quick-switch
   * list and status indicators reflect the latest worktree state. Called on the
   * success path of mutating operations only. Failures are swallowed (via void)
   * so a tray issue never breaks the worktree mutation flow.
   */
  function scheduleTrayRefresh(): void {
    if (trayRefreshTimeout) {
      clearTimeout(trayRefreshTimeout);
    }
    trayRefreshTimeout = setTimeout(() => {
      trayRefreshTimeout = undefined;
      void wt.refreshTrayMenu();
    }, TRAY_REFRESH_DEBOUNCE_MS);
  }

  function trackVisible(repo: string, delta: 1 | -1): void {
    const count = (visibleInFlight.get(repo) ?? 0) + delta;
    if (count > 0) visibleInFlight.set(repo, count);
    else visibleInFlight.delete(repo);
    if (repo === store.selectedRepoName) store.setLoadingWorktrees(count > 0);
  }

  /**
   * Internal function to fetch worktrees with proper error handling.
   * Tries getWorktreeStatus first, falls back to listWorktrees.
   * Uses fetch IDs to prevent race conditions when rapidly switching repos (C2 fix).
   */
  async function fetchWorktreesInternal(repoName: string, opts?: { silent?: boolean }): Promise<void> {
    const inFlight = inFlightFetches.get(repoName);
    if (inFlight && inFlightGenerations.get(repoName) === store.cacheGeneration) {
      // The running CLI capture may predate whatever prompted this request
      // (e.g. a mutation that just landed), so joining alone could leave the
      // UI stale. Flag one trailing silent refresh to run after it settles.
      rerunRequested.add(repoName);
      await inFlight;
      const trailing = inFlightFetches.get(repoName);
      if (trailing) await trailing;
      return;
    }
    const run: Promise<void> = doFetchWorktrees(repoName, opts).finally(() => {
      // A replacement started after a cache reset owns the entry now.
      if (inFlightFetches.get(repoName) !== run) return;
      inFlightFetches.delete(repoName);
      if (rerunRequested.delete(repoName) && store.repositories.some(repo => repo.name === repoName)) {
        // Silent: the shared run has just painted a list; this correction
        // must update it in place, never flash skeletons over it.
        void fetchWorktreesInternal(repoName, { silent: true });
      }
    });
    inFlightFetches.set(repoName, run);
    inFlightGenerations.set(repoName, store.cacheGeneration);
    return run;
  }

  async function doFetchWorktrees(repoName: string, opts?: { silent?: boolean }): Promise<void> {
    // Generate a unique fetch ID for this request
    const fetchId = ++globalFetchId;
    expectedFetchId.set(repoName, fetchId);
    const generation = store.cacheGeneration;
    const current = () => expectedFetchId.get(repoName) === fetchId && store.cacheGeneration === generation;

    // Silent revalidation keeps the cached list painted (no skeleton); only the
    // visible (non-silent) path toggles the loading state.
    if (!opts?.silent) {
      trackVisible(repoName, 1);
    }
    // The banner belongs to the selected repo; another repo's refresh must not hide it.
    if (store.selectedRepoName === repoName) store.clearError();

    try {
      // get_worktree_status and list_worktrees run the identical CLI command,
      // so there is no fallback here: retrying the same command after a
      // failure only doubled the error-path latency.
      try {
        const startedAt = Date.now();
        const worktrees = await wt.getWorktreeStatus(repoName);

        // C2 Fix: Validate fetch ID before updating store
        // If the expected fetch ID for this repo has changed, a newer request superseded this one
        if (!current()) {
          console.debug(`[useWorktrees] Stale fetch response for ${repoName}, discarding (fetchId: ${fetchId}, expected: ${expectedFetchId.get(repoName)})`);
          return;
        }

        store.setWorktrees(worktrees, repoName);
        store.observedAt[repoName] = startedAt;
      } catch (error) {
        if (current()) {
          store.refreshErrors[repoName] = wt.toWtError(error).message;
          store.refreshFailedAt[repoName] = Date.now();
        }
        // C2 Fix: Only set error if this is still the active fetch.
        // Silent revalidation must never surface an error banner over the
        // usable cached list (plan item 4 risk note) — a transient background
        // fetch failure keeps the cached rows, with a freshness warning in the toolbar.
        if (!opts?.silent && current() && store.selectedRepoName === repoName) {
          const wtError = wt.toWtError(error);
          store.setError({
            code: 'FETCH_FAILED',
            message: `Failed to fetch worktrees: ${wtError.message}`,
          });
        }
      }
    } finally {
      // A removal may have invalidated this run's result, but its loading state still ends
      // here; the flag stays on only if the selected repo has its own visible fetch running.
      // Silent revalidation never toggled loading, so it must not clear it either.
      if (!opts?.silent) {
        trackVisible(repoName, -1);
      }
    }
  }

  /**
   * Fetch worktrees for the currently selected repository
   */
  async function fetchWorktrees(opts?: { silent?: boolean }): Promise<void> {
    const repoName = store.selectedRepoName;
    if (!repoName) {
      return;
    }
    await fetchWorktreesInternal(repoName, opts);
  }

  /**
   * Debounced fetch worktrees - prevents UI flickering during rapid updates.
   * Cancels any pending refresh for the same repo before scheduling a new one.
   */
  function fetchWorktreesDebounced(repoName = store.selectedRepoName): void {
    if (!repoName) {
      return;
    }

    // Cancel any existing pending refresh for this repo
    const existing = pendingRefreshes.get(repoName);
    if (existing) {
      clearTimeout(existing);
    }

    // Schedule a new debounced refresh
    const generation = store.cacheGeneration;
    const timeout = setTimeout(async () => {
      pendingRefreshes.delete(repoName);
      // A cache reset since scheduling may have removed the repo; do not refill it.
      if (store.cacheGeneration !== generation) return;
      await fetchWorktreesInternal(repoName);
    }, REFRESH_DEBOUNCE_MS);

    pendingRefreshes.set(repoName, timeout);
  }

  /**
   * Cancel any pending debounced refresh
   */
  function cancelPendingRefresh(): void {
    const repoName = store.selectedRepoName;
    if (repoName) {
      const existing = pendingRefreshes.get(repoName);
      if (existing) {
        clearTimeout(existing);
        pendingRefreshes.delete(repoName);
      }
    }
  }

  /**
   * Fetch worktrees for a specific repository
   */
  async function fetchWorktreesForRepo(repoName: string): Promise<void> {
    await fetchWorktreesInternal(repoName);
  }

  /**
   * Open a worktree in the configured editor
   */
  async function openInEditor(path: string): Promise<boolean> {
    try {
      const { editor, customEditorPath } = settingsStore.settings;
      await wt.openInEditor(path, editor, customEditorPath || undefined);
      return true;
    } catch (error) {
      store.setError(wt.toWtError(error));
      return false;
    }
  }

  /**
   * Open a terminal at the worktree path using the configured terminal
   */
  async function openInTerminal(path: string): Promise<boolean> {
    try {
      const { terminal } = settingsStore.settings;
      await wt.openInTerminal(path, terminal);
      return true;
    } catch (error) {
      store.setError(wt.toWtError(error));
      return false;
    }
  }

  /**
   * Open the worktree in the configured Git client
   */
  async function openInGitClient(path: string): Promise<boolean> {
    try {
      const { gitClient, customGitClientPath } = settingsStore.settings;
      if (gitClient === 'none') {
        throw new Error('No Git client configured. Please set a Git client in Settings.');
      }
      await wt.openInGitClient(path, gitClient, customGitClientPath || undefined);
      return true;
    } catch (error) {
      store.setError(wt.toWtError(error));
      return false;
    }
  }

  /**
   * Open the worktree URL in the browser
   */
  async function openInBrowser(url: string): Promise<boolean> {
    try {
      await wt.openInBrowser(url);
      return true;
    } catch (error) {
      store.setError(wt.toWtError(error));
      return false;
    }
  }

  /**
   * Open the worktree path in Finder
   */
  async function openInFinder(path: string): Promise<boolean> {
    try {
      await wt.openInFinder(path);
      return true;
    } catch (error) {
      store.setError(wt.toWtError(error));
      return false;
    }
  }

  /**
   * Open All: Opens terminal, editor, and optionally browser for a worktree.
   * Opens all three (or two if no URL) simultaneously for maximum efficiency.
   *
   * @param path - Full filesystem path to the worktree
   * @param url - Optional development URL (browser skipped if not provided)
   * @returns An object indicating which apps were opened and if browser was skipped
   */
  async function openAll(
    path: string,
    url?: string
  ): Promise<{ terminal: boolean; editor: boolean; browser: boolean; browserSkipped: boolean }> {
    const results = {
      terminal: false,
      editor: false,
      browser: false,
      browserSkipped: !url,
    };

    // Fire all open operations in parallel for speed
    const promises: Promise<boolean>[] = [
      openInTerminal(path),
      openInEditor(path),
    ];

    // Only open browser if URL is available
    if (url) {
      promises.push(openInBrowser(url));
    }

    const settled = await Promise.allSettled(promises);
    const outcomes = settled.map((result) => (result.status === 'fulfilled' ? result.value : false));

    results.terminal = outcomes[0] ?? false;
    results.editor = outcomes[1] ?? false;
    if (url) {
      results.browser = outcomes[2] ?? false;
    }

    return results;
  }

  /**
   * Create a new worktree
   * Returns the CreateWorktreeResponse on success, null on failure
   */
  async function createWorktree(options: CreateWorktreeOptions): Promise<CreateWorktreeResponse | null> {
    trackVisible(options.repo, 1);
    store.clearError();

    try {
      const response = await wt.createWorktree(options);
      const failedHooks = (response.hooks ?? []).filter((h) => h.status === 'failed').map((h) => `Hook ${h.name} failed`);
      recordActivity({ action: 'Create worktree', repo: options.repo, target: response.result?.path || options.branch, status: failedHooks.length ? 'partial' : 'succeeded', warnings: failedHooks });
      // Refresh the worktree list after creation
      await fetchWorktreesInternal(options.repo);
      scheduleTrayRefresh();
      return response;
    } catch (error) {
      const wtError = wt.toWtError(error);
      recordActivity({ action: 'Create worktree', repo: options.repo, target: options.branch, status: 'failed', details: wtError.message });
      store.setError(wtError);
      return null;
    } finally {
      trackVisible(options.repo, -1);
    }
  }

  /**
   * Remove a worktree
   * Returns the RemoveWorktreeResponse on success, null on failure
   */
  async function removeWorktree(options: RemoveWorktreeOptions): Promise<RemoveWorktreeResponse | null> {
    trackVisible(options.repo, 1);
    store.clearError();

    try {
      const response = await wt.removeWorktree(options);
      if (response.result?.success) {
        reconcileRemovedTargets(options.repo, [response.result.path || options.branch]);
      }
      recordActivity({
        action: 'Delete worktree',
        repo: options.repo,
        target: `${response.result?.path || options.branch}${options.branch ? ` (branch ${options.branch})` : ''}`,
        status: !response.result?.success ? 'failed' : (response.hooks ?? []).some((h) => h.status === 'failed') ? 'partial' : 'succeeded',
        warnings: [
          ...(response.hooks ?? []).filter((h) => h.status === 'failed').map((h) => `Hook ${h.name} failed after the worktree was removed`),
          ...(response.result?.db_drop_requested ? ['Database drop was requested from hooks; Grove did not confirm it happened'] : []),
          ...(options.deleteBranch && response.result?.success && !response.result.branch_deleted ? ['Branch was kept: Git did not delete it'] : []),
        ],
        details: [response.result?.branch_deleted ? 'Branch deleted' : 'Branch kept', response.result?.ignored_archive].filter(Boolean).join(' · '),
      });
      // Refresh the worktree list after removal
      await fetchWorktreesInternal(options.repo);
      scheduleTrayRefresh();
      return response;
    } catch (error) {
      const wtError = wt.toWtError(error);
      if (wtError.code === 'WORKTREE_NOT_FOUND') {
        reconcileRemovedTargets(options.repo, [options.branch]);
      }
      recordActivity({ action: 'Delete worktree', repo: options.repo, target: options.branch, status: 'failed', details: wtError.message });
      store.setError(wtError);
      return null;
    } finally {
      trackVisible(options.repo, -1);
    }
  }

  /**
   * Pull changes for a specific worktree
   * Returns the pull result on success, null on failure
   */
  async function pullWorktree(repo: string, branch: string): Promise<PullResult | null> {
    setWorktreeOperation(repo, branch, 'pulling');
    try {
      const result = await wt.pullWorktree(repo, branch);
      if (result.conflicts) toast.warning(`${branch}: Conflicts detected during pull`);
      else if (!result.success) toast.error(`${branch}: ${result.message || 'Pull failed'}`);
      else if (result.already_up_to_date) toast.info(`${branch}: Already up to date`);
      else toast.success(`${branch}: Pulled ${result.commits_pulled} commit${result.commits_pulled === 1 ? '' : 's'}`);
      recordActivity({ action: 'Pull', repo, target: branch, status: result.success && !result.conflicts ? 'succeeded' : 'failed', details: result.message });
      // Refresh the worktree list to update status
      await fetchWorktreesInternal(repo);
      scheduleTrayRefresh();
      return result;
    } catch (error) {
      const wtError = wt.toWtError(error);
      recordActivity({ action: 'Pull', repo, target: branch, status: 'failed', details: wtError.message });
      store.setError(wtError);
      toast.error(`${branch}: ${wtError.message}`);
      return null;
    } finally {
      setWorktreeOperation(repo, branch, 'idle');
    }
  }

  /**
   * Sync (rebase) a worktree onto its base branch
   * Returns the sync result on success, null on failure
   */
  async function syncWorktree(repo: string, branch: string): Promise<SyncResult | null> {
    if (!branch) {
      toast.warning('Select a branch to sync. This worktree has a detached HEAD.');
      return null;
    }
    const confirmed = await ask(`Rebase ${repo}/${branch} onto its base branch?`, {
      title: 'Confirm sync', okLabel: 'Sync', cancelLabel: 'Cancel',
    }).catch((error) => {
      toast.error(`${branch}: Could not ask for confirmation: ${wt.toWtError(error).message}`);
      return false;
    });
    if (!confirmed) return null;
    setWorktreeOperation(repo, branch, 'syncing');
    try {
      const result = await wt.syncWorktree(repo, branch);
      if (result.dirty) toast.warning(`${branch}: Uncommitted changes - commit or stash first`);
      else if (result.conflicts) toast.error(`${branch}: Conflicts detected during rebase`);
      else if (!result.success) toast.error(`${branch}: ${result.message || 'Sync failed'}`);
      else toast.success(`${branch}: Synced with ${result.base}`);
      recordActivity({ action: `Sync onto ${result.base}`, repo, target: branch, status: result.success && !result.conflicts ? 'succeeded' : 'failed', details: result.message });
      // Refresh the worktree list to update status
      await fetchWorktreesInternal(repo);
      scheduleTrayRefresh();
      return result;
    } catch (error) {
      const wtError = wt.toWtError(error);
      recordActivity({ action: 'Sync', repo, target: branch, status: 'failed', details: wtError.message });
      store.setError(wtError);
      toast.error(`${branch}: ${wtError.message}`);
      return null;
    } finally {
      setWorktreeOperation(repo, branch, 'idle');
    }
  }

  /**
   * Lock a worktree so nothing removes it by mistake, or unlock it (after asking).
   */
  async function setWorktreeLock(repo: string, branch: string, path: string, locked: boolean): Promise<boolean> {
    // The folder is the target: it names a detached worktree, and the CLI refuses if the branch moved.
    const label = branch || path;
    if (!locked) {
      const confirmed = await ask(`Unlock ${repo}/${label}? It can then be deleted again.`, {
        title: 'Unlock worktree', okLabel: 'Unlock', cancelLabel: 'Cancel',
      }).catch((error) => {
        toast.error(`${label}: Could not ask to unlock: ${wt.toWtError(error).message}`);
        return false;
      });
      if (!confirmed) return false;
    }
    try {
      const result = await wt.setWorktreeLock(repo, branch, path, locked);
      toast.success(`${label}: ${result.locked ? 'Locked - it cannot be deleted until you unlock it' : 'Unlocked'}`);
      recordActivity({ action: locked ? 'Lock' : 'Unlock', repo, target: label, status: 'succeeded' });
      await fetchWorktreesInternal(repo);
      return true;
    } catch (error) {
      const wtError = wt.toWtError(error);
      recordActivity({ action: locked ? 'Lock' : 'Unlock', repo, target: label, status: 'failed', details: wtError.message });
      toast.error(`${label}: ${wtError.message}`);
      return false;
    }
  }

  // ============================================================================
  // Phase 3: Branches, Health, Prune, Pull-All
  // ============================================================================

  /**
   * List branches for a repository
   * Returns the branches result on success, null on failure
   */
  async function listBranches(repoName: string): Promise<BranchesResult | null> {
    try {
      return await wt.listBranches(repoName);
    } catch (error) {
      store.setError(wt.toWtError(error));
      return null;
    }
  }

  /**
   * Get health report for a repository
   * Returns the health result on success, null on failure
   */
  async function getRepoHealth(repoName: string): Promise<HealthResult | null> {
    try {
      return await wt.getRepoHealth(repoName);
    } catch (error) {
      store.setError(wt.toWtError(error));
      return null;
    }
  }

  /**
   * Pull all worktrees in a repository
   * Returns the pull-all result on success, null on failure
   */
  async function pullAllWorktrees(repoName: string, operationId?: string, expectedTargets?: [string, string][]): Promise<PullAllResult | null> {
    try {
      const result = await wt.pullAllWorktrees(repoName, operationId, expectedTargets);
      recordBatch('Pull all', repoName, result.worktrees.map((w) => ({ target: w.branch, ok: w.success, message: w.message })));
      // Refresh the worktree list after pulling all (debounced to prevent flicker)
      fetchWorktreesDebounced(repoName);
      scheduleTrayRefresh();
      // Notify if window not focused
      if (result?.summary) {
        notifications.notifyPullAllComplete(result.summary.succeeded, result.summary.failed);
      }
      return result;
    } catch (error) {
      const wtError = operationError(wt.toWtError(error));
      recordActivity({ action: 'Pull all', repo: repoName, target: 'repository', status: 'failed', details: wtError.message });
      store.setError(wtError);
      return null;
    }
  }

  /**
   * Pull selected worktrees in a repository (for retry functionality)
   * Returns the pull-all result on success, null on failure
   */
  async function pullSelectedWorktrees(repoName: string, branches: string[], paths: string[], operationId?: string): Promise<PullAllResult | null> {
    try {
      const result = await wt.pullSelectedWorktrees(repoName, branches, paths, operationId);
      recordBatch('Pull selected', repoName, result.worktrees.map((w) => ({ target: w.branch, ok: w.success, message: w.message })), branches);
      // Refresh the worktree list after pulling (debounced to prevent flicker)
      fetchWorktreesDebounced(repoName);
      scheduleTrayRefresh();
      return result;
    } catch (error) {
      const wtError = operationError(wt.toWtError(error));
      recordActivity({ action: 'Pull selected', repo: repoName, target: 'repository', status: 'failed', details: wtError.message });
      store.setError(wtError);
      return null;
    }
  }

  /**
   * Remove selected worktrees in a batch. Refreshes the list and tray on
   * completion. Returns the aggregated result, or null on a hard failure.
   */
  async function removeSelectedWorktrees(
    repoName: string,
    branches: string[],
    options: { deleteBranch: boolean; dropDb: boolean; skipBackup: boolean; keepIgnored?: boolean },
    operationId?: string
  ): Promise<RemoveSelectedResult | null> {
    try {
      const result = await wt.removeSelectedWorktrees(repoName, branches, options, operationId);
      recordBatch('Delete worktrees', repoName, result.worktrees.map((w) => ({
        target: w.branch,
        ok: w.success,
        message: `${w.message}${w.success ? (w.branch_deleted ? ' (branch deleted)' : ' (branch kept)') : ''}`,
      })), branches);
      reconcileRemovedTargets(repoName, result.worktrees
        .filter(item => item.success || item.error_code === 'WORKTREE_NOT_FOUND')
        .map(item => item.branch));
      // Refresh after batch removal (debounced to prevent flicker)
      fetchWorktreesDebounced(repoName);
      scheduleTrayRefresh();
      return result;
    } catch (error) {
      const wtError = operationError(wt.toWtError(error));
      recordActivity({ action: 'Delete worktrees', repo: repoName, target: 'repository', status: 'failed', details: wtError.message });
      store.setError(wtError);
      return null;
    }
  }

  /** A second batch while one runs is refused by the backend; say so plainly */
  function operationError(error: WtError): WtError {
    return error.code === 'OPERATION_BUSY'
      ? { ...error, message: `Another operation is still running. Wait for it to finish, then try again. (${error.message})` }
      : error;
  }

    /** One receipt per batch; items the backend never reached are listed as not started */
  function recordBatch(action: string, repo: string, items: { target: string; ok: boolean; message: string }[], requested: string[] = []) {
    const reached = new Set(items.map((i) => i.target));
    // This sentinel is the backend's explicit cancellation outcome, also used by its summary.
    const cancelled = (item: { message: string }) => item.message === 'Operation cancelled';
    const notStarted = [...new Set([...requested.filter((t) => !reached.has(t)), ...items.filter(cancelled).map((i) => i.target)])];
    const failed = items.filter((i) => !i.ok && !cancelled(i)).length;
    const succeeded = items.filter((i) => i.ok).length;
    recordActivity({
      action,
      repo,
      target: `${requested.length || items.length} worktree(s)`,
      status: notStarted.length ? 'cancelled' : failed === 0 ? 'succeeded' : succeeded === 0 ? 'failed' : 'partial',
      warnings: notStarted.length ? [`${notStarted.length} not started: ${notStarted.join(', ')}`] : [],
      details: items.map((i) => `${cancelled(i) ? 'NOT STARTED' : i.ok ? 'OK' : 'FAILED'}  ${i.target}: ${i.message}`).join('\n'),
    });
  }

  function reconcileRemovedTargets(repoName: string, targets: string[]) {
    if (targets.length === 0) return;
    // A listing captured before removal must not restore these rows afterwards.
    expectedFetchId.set(repoName, ++globalFetchId);
    store.removeWorktreeTargets(repoName, targets);
  }

  // ============================================================================
  // Operation Control
  // ============================================================================

  /**
   * Cancel the current long-running operation.
   * This signals the backend to stop processing remaining items.
   */
  async function cancelOperation(operationId: string): Promise<void> {
    try {
      await wt.cancelOperation(operationId);
    } catch (error) {
      // Log but don't set error - cancellation failure is not critical
      console.warn('Failed to cancel operation:', error);
    }
  }

  // ============================================================================
  // Cleanup (C4 Fix: Memory Leak Prevention)
  // ============================================================================

  /**
   * Clean up all pending operations and state.
   * Call this when the composable is no longer needed (e.g., on unmount).
   * This prevents memory leaks from pending timeouts.
   */
  function cleanup(): void {
    // Clear all pending refresh timeouts
    for (const timeout of pendingRefreshes.values()) {
      clearTimeout(timeout);
    }
    pendingRefreshes.clear();

    // Clear any pending tray refresh debounce
    if (trayRefreshTimeout) {
      clearTimeout(trayRefreshTimeout);
      trayRefreshTimeout = undefined;
    }

    // Clear expected fetch IDs
    expectedFetchId.clear();
  }

  return {
    fetchWorktrees,
    fetchWorktreesDebounced,
    cancelPendingRefresh,
    fetchWorktreesForRepo,
    openInEditor,
    openInGitClient,
    openInTerminal,
    openInBrowser,
    openInFinder,
    openAll,
    createWorktree,
    removeWorktree,
    reconcileRemovedTargets,
    pullWorktree,
    syncWorktree,
    setWorktreeLock,
    // Phase 3: Branches, Health, Prune, Pull-All
    listBranches,
    getRepoHealth,
    pullAllWorktrees,
    pullSelectedWorktrees,
    removeSelectedWorktrees,
    // Operation control
    cancelOperation,
    // Per-worktree operation state (Phase 2)
    getWorktreeOperation,
    isWorktreeBusy,
    // Cleanup (C4 fix)
    cleanup,
  };
}
