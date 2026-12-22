import { invoke } from '@tauri-apps/api/core';
import type {
  Repository,
  Worktree,
  WtError,
  DirtyDetails,
  DiffStats,
  RepoDiskUsage,
  CreateWorktreeResponse,
  CreateWorktreeOptions,
  RemoveWorktreeResponse,
  RemoveWorktreeOptions,
  PullResult,
  SyncResult,
  WorktreeLockResult,
  RecentWorktree,
  BranchesResult,
  HealthResult,
  PrunePlan,
  PruneExecution,
  RemovalPreflight,
  BuildInfo,
  PullAllResult,
  ResumableOperationSummary,
  CloneResult,
  RepairResult,
  UnlockResult,
  LogResult,
  ChangesResult,
  ConfigLayer,
  ConfigFileContents,
  ConfigKeyUpdate,
  PrBranchInfo,
  RemoveSelectedResult,
  ServiceAction,
  ServicesStatusResult,
} from '../types';
import { isWtError } from '../types';
import { useWorktreeStore } from '../stores/worktrees';

/**
 * Low-level wrapper for Tauri invoke calls to the grove backend.
 * Provides type-safe access to all grove CLI commands.
 */
export function useWt() {
  /**
   * Check that the bundled grove CLI starts. Resolves true, or rejects with
   * the backend's WtError so the real reason reaches the user.
   */
  async function checkWtAvailable(): Promise<boolean> {
    let ok: boolean;
    try {
      ok = await invoke<boolean>('check_wt_available');
    } catch (error) {
      throw toWtError(error);
    }
    if (!ok) {
      // Older backends answer a bare false with no reason
      throw { code: 'COMMAND_FAILED', message: 'The bundled CLI check failed without giving a reason.' } satisfies WtError;
    }
    return true;
  }

  /**
   * Get the grove CLI version string
   */
  /** Exact app and bundled-CLI build identity */
  async function getBuildInfo(): Promise<BuildInfo> {
    return await invoke<BuildInfo>('get_build_info');
  }

  async function getWtVersion(): Promise<string> {
    try {
      return await invoke<string>('get_wt_version');
    } catch (error) {
      throw toWtError(error);
    }
  }

  /**
   * List all repositories managed by grove
   */
  async function listRepositories(): Promise<Repository[]> {
    return await invoke<Repository[]>('list_repositories');
  }

  /**
   * List all worktrees for a given repository
   */
  async function listWorktrees(repoName: string): Promise<Worktree[]> {
    return await invoke<Worktree[]>('list_worktrees', { repoName });
  }

  /**
   * Get detailed status for worktrees in a repository
   */
  async function getWorktreeStatus(repoName: string): Promise<Worktree[]> {
    return await invoke<Worktree[]>('get_worktree_status', { repoName });
  }

  /**
   * Open a worktree path in the configured editor
   */
  async function openInEditor(
    path: string,
    editor?: string,
    customEditorPath?: string
  ): Promise<void> {
    await invoke('open_in_editor', {
      path,
      editor: editor ?? null,
      customEditorPath: customEditorPath ?? null,
    });
  }

  /**
   * Open a terminal at the worktree path
   */
  async function openInTerminal(path: string, terminal?: string): Promise<void> {
    await invoke('open_in_terminal', {
      path,
      terminal: terminal ?? null,
    });
  }

  /**
   * Open a path in the configured Git client application
   */
  async function openInGitClient(
    path: string,
    gitClient?: string,
    customGitClientPath?: string
  ): Promise<void> {
    await invoke('open_in_git_client', {
      path,
      gitClient: gitClient ?? null,
      customGitClientPath: customGitClientPath ?? null,
    });
  }

  /**
   * Open a URL in the default browser
   */
  async function openInBrowser(url: string): Promise<void> {
    await invoke('open_in_browser', { url });
  }

  /**
   * Open the worktree path in Finder
   */
  async function openInFinder(path: string): Promise<void> {
    await invoke('open_in_finder', { path });
  }

  /**
   * Create a new worktree
   */
  async function createWorktree(
    options: CreateWorktreeOptions
  ): Promise<CreateWorktreeResponse> {
    return await invoke<CreateWorktreeResponse>('create_worktree', {
      repo: options.repo,
      branch: options.branch,
      base: options.base ?? null,
      template: options.template ?? null,
      force: options.force ?? true, // Default to true for GUI usage
    });
  }

  /**
   * Remove a worktree
   */
  async function removeWorktree(
    options: RemoveWorktreeOptions
  ): Promise<RemoveWorktreeResponse> {
    return await invoke<RemoveWorktreeResponse>('remove_worktree', {
      repo: options.repo,
      branch: options.branch,
      deleteBranch: options.deleteBranch ?? false,
      dropDb: options.dropDb ?? false,
      skipBackup: options.skipBackup ?? false,
      keepIgnored: options.keepIgnored ?? false,
      force: options.force ?? false,
    });
  }

  /**
   * Pull changes for a worktree
   */
  async function pullWorktree(
    repo: string,
    branch: string
  ): Promise<PullResult> {
    return await invoke<PullResult>('pull_worktree', { repo, branch });
  }

  /**
   * Sync (rebase) a worktree onto its base branch
   */
  async function syncWorktree(
    repo: string,
    branch: string
  ): Promise<SyncResult> {
    return await invoke<SyncResult>('sync_worktree', { repo, branch });
  }

  /**
   * Get recently accessed worktrees
   */
  async function getRecentWorktrees(
    count?: number
  ): Promise<RecentWorktree[]> {
    return await invoke<RecentWorktree[]>('get_recent_worktrees', {
      count: count ?? null,
    });
  }

  // ============================================================================
  // Phase 3: Branches, Health, Prune, Pull-All
  // ============================================================================

  /**
   * List branches for a repository
   */
  async function listBranches(repoName: string): Promise<BranchesResult> {
    return await invoke<BranchesResult>('list_branches', { repoName });
  }

  /**
   * Get health report for a repository
   */
  async function getRepoHealth(repoName: string): Promise<HealthResult> {
    return await invoke<HealthResult>('get_repo_health', { repoName });
  }

  /**
   * Get service status for all registered apps (Supervisor/Horizon/scheduler)
   */
  async function listServicesStatus(): Promise<ServicesStatusResult> {
    return await invoke<ServicesStatusResult>('list_services_status');
  }

  /**
   * Run a service action (start/stop/restart) for a registered app
   */
  async function runServiceAction(appName: string, action: ServiceAction): Promise<void> {
    return await invoke<void>('run_service_action', { appName, action });
  }

  /**
   * Switch the worktree an app's -current symlink points at
   * (stop services, repoint, clear config cache, restart)
   */
  async function switchServiceWorktree(appName: string, worktree: string): Promise<void> {
    return await invoke<void>('switch_service_worktree', { appName, worktree });
  }

  /**
   * Get recent commits for a worktree
   */
  async function getRecentCommits(
    repoName: string,
    branch: string,
    count?: number
  ): Promise<LogResult> {
    return await invoke<LogResult>('get_recent_commits', {
      repoName,
      branch,
      count: count ?? null,
    });
  }

  /**
   * Get uncommitted file changes for a worktree
   */
  async function getUncommittedFiles(
    repoName: string,
    branch: string
  ): Promise<ChangesResult> {
    return await invoke<ChangesResult>('get_uncommitted_files', {
      repoName,
      branch,
    });
  }

  /** Read-only exact branch clean-up plan; the backend keeps it under plan_id */
  async function getPrunePlan(repoName: string): Promise<PrunePlan> {
    return await invoke<PrunePlan>('get_prune_plan', { repoName });
  }

  /** Delete only the confirmed branches of that plan; the CLI re-checks each one */
  async function pruneRepoConfirmed(repoName: string, branches: string[], planId: string): Promise<PruneExecution> {
    return await invoke<PruneExecution>('prune_repo_confirmed', { repoName, branches, planId });
  }

  /** Read-only removal checks (same gate rm re-runs); unknown means blocked */
  async function getRemovalPreflight(
    repoName: string,
    branch: string,
    deleteBranch: boolean,
    dropDb: boolean,
    allowProtected?: boolean,
    noBackup = false,
    keepIgnored = false
  ): Promise<RemovalPreflight> {
    return await invoke<RemovalPreflight>('get_removal_preflight', { repoName, branch, deleteBranch, dropDb, allowProtected, noBackup, keepIgnored });
  }

  /**
   * Pull all worktrees in a repository
   */
  /** expectedTargets: the confirmed [label, path] of each worktree; the pull is refused if any changed. */
  async function pullAllWorktrees(repoName: string, operationId?: string, expectedTargets?: [string, string][]): Promise<PullAllResult> {
    return await invoke<PullAllResult>('pull_all_worktrees', { repoName, operationId, expectedTargets });
  }

  /**
   * Pull selected worktrees in a repository (for retry functionality)
   */
  async function pullSelectedWorktrees(repoName: string, branches: string[], paths: string[], operationId?: string): Promise<PullAllResult> {
    return await invoke<PullAllResult>('pull_selected_worktrees', { repoName, branches, paths, operationId });
  }

  /**
   * Remove several worktrees in one batch (emits operation_progress events).
   */
  async function removeSelectedWorktrees(
    repoName: string,
    branches: string[],
    options: { deleteBranch: boolean; dropDb: boolean; skipBackup: boolean; keepIgnored?: boolean },
    operationId?: string
  ): Promise<RemoveSelectedResult> {
    return await invoke<RemoveSelectedResult>('remove_selected_worktrees', {
      repoName,
      branches,
      deleteBranch: options.deleteBranch,
      dropDb: options.dropDb,
      skipBackup: options.skipBackup,
      keepIgnored: options.keepIgnored ?? false,
      operationId,
    });
  }

  /**
   * Cancel one long-running operation by the ID the frontend gave it
   */
  async function cancelOperation(operationId: string): Promise<void> {
    await invoke<void>('cancel_operation', { operationId });
  }

  // ============================================================================
  // Operation State Persistence
  // ============================================================================

  /**
   * Get all resumable (interrupted or paused) operations.
   * Returns a list sorted by most recently updated first.
   */
  async function getResumableOperations(): Promise<ResumableOperationSummary[]> {
    return await invoke<ResumableOperationSummary[]>('get_resumable_operations');
  }

  /**
   * Resume an interrupted operation.
   * Continues processing from where it left off.
   */
  async function resumeOperation(operationId: string): Promise<PullAllResult> {
    return await invoke<PullAllResult>('resume_operation', { operationId });
  }

  /**
   * Dismiss (delete) an operation state without resuming.
   * Use when the user doesn't want to resume an interrupted operation.
   */
  async function dismissOperation(operationId: string): Promise<void> {
    await invoke<void>('dismiss_operation', { operationId });
  }

  /**
   * Mark any running operations as interrupted.
   * Should be called on app startup to handle operations that were
   * in progress when the app crashed or was force-quit.
   * Returns the number of operations marked as interrupted.
   */
  async function markInterruptedOperations(): Promise<number> {
    return await invoke<number>('mark_interrupted_operations');
  }

  // ============================================================================
  // File System Watching
  // ============================================================================

  /**
   * Start watching a repository's worktrees for changes.
   * Emits `worktree_changed` events when changes are detected.
   */
  async function setTrayBadge(count: number): Promise<void> {
    await invoke('set_tray_badge', { count });
  }

  async function startWatchingRepo(repoName: string, paths: string[]): Promise<void> {
    await invoke('start_watching', { repoName, paths });
  }

  /**
   * Stop watching a repository.
   */
  async function stopWatchingRepo(repoName: string): Promise<void> {
    await invoke('stop_watching', { repoName });
  }

  /**
   * Check if a repository is currently being watched.
   */
  async function isWatchingRepo(repoName: string): Promise<boolean> {
    return await invoke<boolean>('is_watching', { repoName });
  }

  // ============================================================================
  // Phase 4: Repository Management
  // ============================================================================

  /**
   * Clone a git repository
   */
  async function cloneRepository(
    url: string,
    name?: string,
    defaultBranch?: string
  ): Promise<CloneResult> {
    return await invoke<CloneResult>('clone_repository', {
      url,
      name: name ?? null,
      defaultBranch: defaultBranch ?? null,
    });
  }

  /**
   * Repair a repository
   */
  async function repairRepository(repoName: string): Promise<RepairResult> {
    return await invoke<RepairResult>('repair_repository', { repoName });
  }

  /**
   * Unlock a repository (remove stale lock files)
   */
  async function setWorktreeLock(
    repo: string,
    branch: string,
    path: string,
    locked: boolean,
    reason?: string
  ): Promise<WorktreeLockResult> {
    return await invoke<WorktreeLockResult>('set_worktree_lock', { repo, branch, path, locked, reason: reason ?? null });
  }

  async function unlockRepository(repoName: string): Promise<UnlockResult> {
    return await invoke<UnlockResult>('unlock_repository', { repoName });
  }

  /**
   * Open the grove config file in the default editor
   */
  async function openConfig(): Promise<void> {
    await invoke('open_config');
  }

  /**
   * Read a config file by layer
   */
  async function readConfigFile(layer: ConfigLayer, repoName?: string): Promise<ConfigFileContents> {
    return await invoke<ConfigFileContents>('read_config_file', { layer, repoName: repoName ?? null });
  }

  /**
   * Update specific config keys in a layer
   */
  async function updateConfigKeys(layer: ConfigLayer, updates: ConfigKeyUpdate[], repoName?: string): Promise<ConfigFileContents> {
    return await invoke<ConfigFileContents>('update_config_keys', { layer, updates, repoName: repoName ?? null });
  }

  /**
   * Generate a markdown health report for a repository
   */
  async function generateReport(repoName: string): Promise<string> {
    return await invoke<string>('generate_report', { repoName });
  }

  /**
   * Save a health report to the user's Desktop
   */
  async function saveReportToDesktop(repoName: string): Promise<string> {
    return await invoke<string>('save_report_to_desktop', { repoName });
  }

  /**
   * Derive a repository name from a Git URL
   */
  async function deriveRepoName(url: string): Promise<string | null> {
    return await invoke<string | null>('derive_repo_name', { url });
  }

  /**
   * Get detailed dirty state (staged, modified, untracked counts) for a worktree
   */
  async function getDirtyDetails(worktreePath: string): Promise<DirtyDetails> {
    return await invoke<DirtyDetails>('get_dirty_details', { worktreePath });
  }

  /**
   * Show a native context menu for a worktree card
   */
  async function showWorktreeContextMenu(
    repoName: string,
    branch: string,
    path: string,
    url?: string
  ): Promise<void> {
    await invoke('show_worktree_context_menu', {
      repoName,
      branch,
      path,
      url: url ?? null,
    });
  }

  // ============================================================================
  // Disk Usage
  // ============================================================================

  /**
   * Get disk usage for all worktrees in a repository
   */
  async function getRepoDiskUsage(repoName: string): Promise<RepoDiskUsage> {
    return await invoke<RepoDiskUsage>('get_repo_disk_usage', { repoName });
  }

  // ============================================================================
  // Diff Stats
  // ============================================================================

  /**
   * Get diff statistics for a worktree relative to its base branch
   */
  async function getDiffStats(worktreePath: string, baseBranch?: string): Promise<DiffStats> {
    return await invoke<DiffStats>('get_diff_stats', {
      worktreePath,
      baseBranch: baseBranch ?? null,
    });
  }

  // ============================================================================
  // Background Fetch
  // ============================================================================

  /**
   * Run git fetch for a repository
   */
  async function fetchRepo(repoName: string): Promise<void> {
    const store = useWorktreeStore();
    try {
      await invoke<void>('fetch_repo', { repoName });
      store.remoteFetchedAt[repoName] = Date.now();
      delete store.remoteFetchErrors[repoName];
    } catch (error) {
      store.remoteFetchErrors[repoName] = toWtError(error).message;
      throw error;
    }
  }

  // ============================================================================
  // Remote Branches
  // ============================================================================

  /**
   * Get remote branches for a repository
   */
  async function getRemoteBranches(repoName: string): Promise<BranchesResult> {
    return await invoke<BranchesResult>('get_remote_branches', { repoName });
  }

  // ============================================================================
  // GitHub PR Integration
  // ============================================================================

  /**
   * Fetch PR branch name and title from GitHub via the `gh` CLI
   */
  async function fetchPrBranch(repoName: string, prNumber: number): Promise<PrBranchInfo> {
    return await invoke<PrBranchInfo>('fetch_pr_branch', { repoName, prNumber });
  }

  // ============================================================================
  // Repository Registration
  // ============================================================================

  /**
   * Register an existing git repository by path (for drag-and-drop)
   */
  async function registerRepository(path: string): Promise<void> {
    await invoke<void>('register_repository', { path });
  }

  // ============================================================================
  // System Tray
  // ============================================================================

  /**
   * Rebuild the system tray menu so its quick-switch list and status
   * indicators reflect the current worktree state. Takes no arguments;
   * the backend injects the AppHandle.
   */
  async function refreshTrayMenu(): Promise<void> {
    await invoke('refresh_tray_menu');
  }

  /**
   * Convert an unknown error to a WtError
   */
  function toWtError(error: unknown): WtError {
    if (isWtError(error)) {
      return error;
    }
    if (error instanceof Error) {
      return { code: 'UNKNOWN_ERROR', message: error.message };
    }
    if (typeof error === 'string') {
      return { code: 'UNKNOWN_ERROR', message: error };
    }
    return { code: 'UNKNOWN_ERROR', message: 'An unexpected error occurred' };
  }

  return {
    checkWtAvailable,
    getWtVersion,
    getBuildInfo,
    listRepositories,
    listWorktrees,
    getWorktreeStatus,
    openInEditor,
    openInGitClient,
    openInTerminal,
    openInBrowser,
    openInFinder,
    createWorktree,
    removeWorktree,
    pullWorktree,
    syncWorktree,
    getRecentWorktrees,
    // Phase 3: Branches, Health, Prune, Pull-All
    listBranches,
    getRepoHealth,
    listServicesStatus,
    runServiceAction,
    switchServiceWorktree,
    getRecentCommits,
    getUncommittedFiles,
    getPrunePlan,
    pruneRepoConfirmed,
    getRemovalPreflight,
    pullAllWorktrees,
    pullSelectedWorktrees,
    removeSelectedWorktrees,
    // Operation control
    cancelOperation,
    // Operation state persistence
    getResumableOperations,
    resumeOperation,
    dismissOperation,
    markInterruptedOperations,
    // File system watching
    setTrayBadge,
    startWatchingRepo,
    stopWatchingRepo,
    isWatchingRepo,
    // Phase 4: Repository management
    cloneRepository,
    repairRepository,
    unlockRepository,
    setWorktreeLock,
    openConfig,
    readConfigFile,
    updateConfigKeys,
    generateReport,
    saveReportToDesktop,
    deriveRepoName,
    getDirtyDetails,
    showWorktreeContextMenu,
    // Disk usage
    getRepoDiskUsage,
    // Diff stats
    getDiffStats,
    // Background fetch
    fetchRepo,
    // Remote branches
    getRemoteBranches,
    // GitHub PR integration
    fetchPrBranch,
    // Repository registration
    registerRepository,
    // System tray
    refreshTrayMenu,
    toWtError,
  };
}
