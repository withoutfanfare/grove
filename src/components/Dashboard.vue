<script setup lang="ts">
/**
 * Dashboard Component
 *
 * The main application shell with sidebar, header, and content area.
 * Premium desktop-native design inspired by Linear, Raycast, and Arc.
 */
import { onMounted, onUnmounted, watch, ref, computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useDebounceFn } from '@vueuse/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useWorktreeStore, useSettingsStore } from '../stores'
import { useRepos, useWorktrees, useWt, useOperationProgress, useAutoRefresh, useSearch, useKeyboardShortcuts, useListNavigation, useShortcutTooltip, useToast, useWorktreeWatcher, useCommandRegistry, useWorktreeFilters, useWorktreeSelection, useBackgroundFetch, useStaleDetection, useTrayBadge, useRecentSwitches, useUpdater, useOverview } from '../composables'
import type { Worktree, RemoveSelectedResult } from '../types'
import type { WorktreeFilter, WorktreeSort } from '../composables'

// Components
import RepoList from './RepoList.vue'
import OverviewDashboard from './OverviewDashboard.vue'
import WorktreeCard from './WorktreeCard.vue'
import VirtualWorktreeList from './VirtualWorktreeList.vue'
import CreateWorktreeModal from './CreateWorktreeModal.vue'
import DeleteWorktreeDialog from './DeleteWorktreeDialog.vue'
import SettingsPanel from './SettingsPanel.vue'
import HelpModal from './HelpModal.vue'
import RepoManagementPanel from './RepoManagementPanel.vue'
import HealthPanel from './HealthPanel.vue'
import ServicesPanel from './ServicesPanel.vue'
import ActivityPanel from './ActivityPanel.vue'
import PruneConfirmDialog from './overview/PruneConfirmDialog.vue'
import OperationProgressPanel from './OperationProgressPanel.vue'
import ErrorBoundary from './ErrorBoundary.vue'
import SearchInput from './SearchInput.vue'
import CommandPalette from './CommandPalette.vue'
import UpdateBanner from './UpdateBanner.vue'
import SelectionActionBar from './SelectionActionBar.vue'
import BatchDeleteDialog from './BatchDeleteDialog.vue'
import { SButton, SIconButton, SResizableSplit } from '@stuntrocket/ui'
import { SkeletonCard } from './ui'
import { copyPath, copyBranch, copyUrl, copyCdCommand, copyToClipboard } from '../utils/clipboard'
import { redactHome } from '../composables/useRepos'

/**
 * L4: Number of worktrees above which the list switches from animated
 * TransitionGroup to a virtualised scroller for performance.
 * Below this count, smooth enter/leave animations provide better UX.
 */
const VIRTUALISATION_THRESHOLD = 50

// Store and composables
const store = useWorktreeStore()
const {
  selectedRepo,
  selectedRepoName,
  worktrees,
  loadingWorktrees,
  error,
  wtAvailable,
  focusedBranch,
  expandOnFocus,
  focusTransient,
} = storeToRefs(store)

const { fetchRepositories, checkAvailability, startupError } = useRepos()
const {
  fetchWorktrees,
  pullAllWorktrees,
  pullSelectedWorktrees,
  removeSelectedWorktrees,
  cancelOperation,
  openInEditor,
  openInTerminal,
  openInBrowser,
  openAll,
  pullWorktree,
  syncWorktree,
  cleanup: cleanupWorktrees,
} = useWorktrees()
const {
  isRefreshing: isAutoRefreshing,
  lastUpdatedText,
  start: startAutoRefresh,
  stop: stopAutoRefresh,
  refresh: triggerAutoRefresh,
  pause: pauseAutoRefresh,
  resume: resumeAutoRefresh,
} = useAutoRefresh()

// Toolbar freshness: the selected repo's own last successful load, plus a failed latest attempt
const selectedRefreshError = computed(() => store.refreshErrors[selectedRepoName.value ?? ''])
const freshnessText = computed(() =>
  selectedRefreshError.value ? `Cached (${lastUpdatedText.value.toLowerCase()}) · refresh failed` : lastUpdatedText.value
)
const freshnessTitle = computed(() =>
  selectedRefreshError.value
    ? `Showing cached data. Latest refresh failed: ${selectedRefreshError.value}`
    : `${lastUpdatedText.value}: local worktree status. Ahead/behind uses remote refs from the last fetch.`
)

// Overview refresh (used by ⌘R when no repository is selected)
const { refreshAll: refreshOverview } = useOverview()

// Search functionality
const { query: worktreeSearchQuery, filterWorktrees: searchFilterWorktrees, clearQuery: clearWorktreeSearch } = useSearch()

// Filter and sort functionality
const {
  activeFilter,
  activeSort,
  filterOptions,
  sortOptions,
  setFilter,
  setSort,
  countWorktrees,
  applyFiltersAndSort,
} = useWorktreeFilters()

// L12: Ref for search input focus
const searchInputRef = ref<{ focus: () => void } | null>(null)

// Filtered worktrees: apply text search, then structured filters and sort
const filteredWorktrees = computed(() => {
  const searched = searchFilterWorktrees(worktrees.value, (wt) =>
    selectedRepoName.value ? settingsStore.getWorktreeNote(selectedRepoName.value, wt.branch) : ''
  )
  return applyFiltersAndSort(searched)
})

const filterOptionCounts = computed<Record<WorktreeFilter, number>>(() =>
  countWorktrees(worktrees.value)
)

// Multi-selection
const selection = useWorktreeSelection()
const selectionCount = selection.selectionCount
const selectAllState = computed(() => selection.selectAllState(filteredWorktrees.value))

function handleToggleSelect(payload: { path: string; shift: boolean }) {
  const wt = filteredWorktrees.value.find((w) => w.path === payload.path)
  if (wt) selection.toggle(wt, { shift: payload.shift }, filteredWorktrees.value)
}

function handleSelectAll() {
  selection.toggleSelectAll(filteredWorktrees.value)
}

// J/K worktree list navigation — moves the persistent focus through the visible list
const worktreeNav = useListNavigation(() => filteredWorktrees.value)

function selectPrevWorktree() {
  worktreeNav.navigateUp()
  const wt = worktreeNav.getCurrentItem()
  if (wt) store.focusWorktree(wt.branch)
}

function selectNextWorktree() {
  worktreeNav.navigateDown()
  const wt = worktreeNav.getCurrentItem()
  if (wt) store.focusWorktree(wt.branch)
}

// Content key for crossfade transitions when switching states
const contentKey = computed(() => {
  if (!selectedRepo.value) return 'empty'
  if (loadingWorktrees.value) return 'loading'
  return `repo-${selectedRepoName.value}`
})

// List stagger animation hooks
function onListBeforeEnter(el: Element) {
  const element = el as HTMLElement
  const index = Number(element.dataset.index) || 0
  const delay = Math.min(index * 40, 400)
  element.style.transitionDelay = `${delay}ms`
}

function onListAfterEnter(el: Element) {
  ;(el as HTMLElement).style.transitionDelay = ''
}

// M7: Use virtual scrolling based on filtered count, not total
const useVirtualScroll = computed(() => filteredWorktrees.value.length >= VIRTUALISATION_THRESHOLD)

// Shortcut tooltip helper
const { tooltipWithShortcut } = useShortcutTooltip()

// Toast notifications
const { toast } = useToast()

// File system watching for real-time updates
const { isWatching, startWatching, stopWatching, onWorktreeChanged } = useWorktreeWatcher()


// Background fetch for remote tracking status
const { start: startBackgroundFetch, stop: stopBackgroundFetch } = useBackgroundFetch()

// Stale worktree detection
useStaleDetection()

// Tray badge
useTrayBadge()

// Recent switches
const { recordSwitch } = useRecentSwitches()

// Auto-updater
const settingsStore = useSettingsStore()
const { checkOnLaunch } = useUpdater()

// Drag-and-drop state
const isDragOver = ref(false)

// Track the latest fetch request to handle race conditions
const fetchCounter = ref(0)

// Handle file system change events - triggers refresh (debounced).
// Silent when the list is already painted: a watcher event must update the
// cards in place, never swap the whole list back to skeletons.
const handleWorktreeChange = useDebounceFn(async () => {
  // A batch refreshes once it finishes; listing mid-batch contends for the next item's Git locks.
  if (selectedRepoName.value && !isBatchRunning.value) {
    await fetchWorktrees({ silent: store.isRepoLoaded(selectedRepoName.value) })
  }
}, 500)

// Register worktree change handler
const unregisterWatcher = onWorktreeChanged(() => {
  handleWorktreeChange()
})

// Global quick-switch shortcut listener (⌘⇧W) — opens the command palette
let unlistenQuickSwitch: UnlistenFn | null = null

// Bundled CLI startup failure: only a genuinely missing sidecar needs a reinstall
const bundledCliMissing = computed(() => startupError.value?.code === 'BUNDLED_CLI_MISSING')
const retryingStartup = ref(false)

async function retryStartup() {
  retryingStartup.value = true
  try {
    if (await checkAvailability()) await fetchRepositories()
  } finally {
    retryingStartup.value = false
  }
}

async function copyStartupDiagnostics() {
  let build: string
  try {
    build = JSON.stringify(await useWt().getBuildInfo(), null, 2)
  } catch (e) {
    const err = useWt().toWtError(e)
    build = `Build info unavailable: ${err.code}: ${err.message}`
  }
  const failure = startupError.value
  const text = redactHome([
    'Grove startup diagnostics',
    `Startup check: ${failure ? `${failure.code}: ${failure.message}` : 'passed'}`,
    build,
  ].join('\n'))
  const result = await copyToClipboard(text)
  if (result.success) toast.success('Diagnostics copied')
  else toast.error('Could not copy diagnostics')
}

// Initial load
onMounted(async () => {
  // Repository list is already loaded by App.vue during loading screen
  // Just set up auto-refresh and file watching if a repo is selected
  if (selectedRepoName.value) {
    await fetchWorktrees({ silent: store.isRepoLoaded(selectedRepoName.value) })
    // Start auto-refresh after initial load
    startAutoRefresh()
    // Start file watching for real-time updates
    await startWatching(selectedRepoName.value)
  }
  // Start background fetch for remote tracking
  startBackgroundFetch()

  // Open the command palette when the global quick-switch shortcut fires.
  // Open (rather than toggle) so repeated presses from another app reliably show it.
  try {
    unlistenQuickSwitch = await listen('global_shortcut_quick_switch', () => {
      showCommandPalette.value = true
    })
  } catch (e) {
    console.error('[Dashboard] Failed to set up quick-switch listener:', e)
  }

  // Check for updates on launch
  checkOnLaunch(settingsStore.settings.autoCheckUpdates)
})

// Cleanup on unmount
onUnmounted(() => {
  stopAutoRefresh()
  stopBackgroundFetch()
  stopWatching()
  unregisterWatcher()
  cleanupWorktrees()
  if (unlistenQuickSwitch) {
    unlistenQuickSwitch()
    unlistenQuickSwitch = null
  }
  // H3: Debounced handler is 500ms; unregisterWatcher() above prevents new
  // triggers, and cleanupWorktrees() clears state, so pending calls are harmless.
})

// Record worktree switches in recent history
watch(focusedBranch, (branch) => {
  if (branch && selectedRepoName.value) {
    const wt = worktrees.value.find(w => w.branch === branch)
    if (wt) {
      recordSwitch(selectedRepoName.value, branch, wt.path)
    }
  }
})

let unlistenDrop: UnlistenFn | undefined
let disposed = false
onMounted(async () => {
  try {
    const stop = await getCurrentWindow().onDragDropEvent(({ payload }) => {
      isDragOver.value = payload.type === 'enter' || payload.type === 'over'
      if (payload.type === 'drop' && payload.paths[0]) return registerDroppedRepository(payload.paths[0])
    })
    if (disposed) stop()
    else unlistenDrop = stop
  } catch (e) {
    console.error('Could not listen for dropped folders', e)
  }
})
onUnmounted(() => {
  disposed = true
  unlistenDrop?.()
})

async function registerDroppedRepository(droppedPath: string) {
  try {
    const wtApi = useWt()
    await wtApi.registerRepository(droppedPath)
    toast.success('Repository registered successfully')
    await fetchRepositories()
  } catch (error: any) {
    const msg = error?.message || 'Failed to register repository'
    toast.error(msg)
  }
}

// Watch for repo selection changes with race condition protection
watch(selectedRepoName, async (newName, oldName) => {
  if (newName && newName !== oldName) {
    // Clear search when switching repositories; filter and sort persist
    clearWorktreeSearch()
    // Stop watching the old repo
    await stopWatching()
    const currentFetch = ++fetchCounter.value
    // Stale-while-revalidate: cached repos were painted synchronously by
    // selectRepository, so revalidate silently (no skeleton flash).
    const wasCached = store.isRepoLoaded(newName)
    await fetchWorktrees({ silent: wasCached })
    // H2: Guard against stale fetch — abort if another switch occurred during await
    if (currentFetch !== fetchCounter.value) return
    // Start auto-refresh for the new repository
    startAutoRefresh()
    // Start file watching for real-time updates
    if (currentFetch !== fetchCounter.value) return
    await startWatching(newName)
  } else if (!newName) {
    // Stop auto-refresh and watching when no repository is selected
    stopAutoRefresh()
    await stopWatching()
  }
})

function dismissError() {
  store.clearError()
}

function handleSortChange(event: Event) {
  setSort((event.target as HTMLSelectElement).value as WorktreeSort)
}

// Helper to scroll focused worktree into view (retries until element appears in DOM)
function scrollToFocusedWorktree() {
  const branch = focusedBranch.value
  if (!branch) return

  let attempts = 0
  const maxAttempts = 15

  const tryScroll = () => {
    // Stop if focus was cleared while we were retrying
    if (focusedBranch.value !== branch) return

    const element = document.getElementById(`worktree-${branch}`)
    if (element) {
      element.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setTimeout(() => store.clearExpandOnFocus(), 500)
      // Only auto-clear transient focus (tray/Recent pulse); click-driven focus persists
      if (focusTransient.value) {
        setTimeout(() => store.clearFocusedWorktree(), 3000)
      }
    } else if (++attempts < maxAttempts) {
      // Element not in DOM yet — retry (worktrees may still be loading)
      setTimeout(tryScroll, 200)
    }
  }

  setTimeout(tryScroll, 100)
}

// Watch for focused branch changes and scroll into view
watch(focusedBranch, (branch) => {
  if (branch) {
    scrollToFocusedWorktree()
  }
})

// Keep J/K nav index in sync when focus changes from other sources (click/tray/Recent)
watch(focusedBranch, (branch) => {
  if (!branch) return
  const index = filteredWorktrees.value.findIndex(w => w.branch === branch)
  if (index !== -1) worktreeNav.selectIndex(index)
})

// Debounced refresh - uses auto-refresh to reset timer
const handleRefresh = useDebounceFn(async () => {
  await fetchRepositories()
  if (selectedRepoName.value) {
    // Use triggerAutoRefresh to fetch worktrees and reset the auto-refresh timer
    await triggerAutoRefresh()
  } else {
    // Overview is showing — force a full snapshot refresh (bypasses throttle)
    await refreshOverview({ force: true })
  }
}, 300)

// Modal state
const showCreateModal = ref(false)
const pendingCreatedBranch = ref<string | null>(null)
const showDeleteDialog = ref(false)
const showSettingsPanel = ref(false)
const showRepoManagementPanel = ref(false)
const repoManagementInitialTab = ref<'config' | 'hooks'>('config')
const showHelpModal = ref(false)
const showHealthPanel = ref(false)
const showServicesPanel = ref(false)
const showActivityPanel = ref(false)
const worktreeToDelete = ref<Worktree | null>(null)

// Batch operations
const showBatchDeleteDialog = ref(false)
const activeBatchOp = ref<'pull_all' | 'remove_all' | null>(null)
const lastBatchDeleteOptions = ref<{ deleteBranch: boolean; dropDb: boolean; skipBackup: boolean }>({
  deleteBranch: true,
  dropDb: false,
  skipBackup: false,
})

// Worktrees backing the open batch-delete dialog (snapshot of the selection)
const batchDeleteWorktrees = computed(() => selection.selectedWorktrees(worktrees.value))

// Operation state
const showPruneDialog = ref(false)
const isBatchRunning = ref(false)

// Progress panel state
const { progress, startListening, markStopping, reset: resetProgress, getFailedItems, hasFailures, hasConflicts } = useOperationProgress()
const showProgressPanel = ref(false)
const progressTitle = ref('')
const progressValue = computed(() => progress.value)
const progressHasFailures = computed(() => hasFailures())
const progressHasConflicts = computed(() => hasConflicts())

async function beginBatch(operation: string, items: string[], paths?: Map<string, string>): Promise<string | null> {
  if (isBatchRunning.value) return null
  isBatchRunning.value = true
  try {
    return await startListening(operation, items, paths)
  } catch {
    isBatchRunning.value = false
    toast.error('Could not subscribe to operation progress; no action was started')
    return null
  }
}


function openCreateModal() {
  showCreateModal.value = true
}

function handleWorktreeCreated(branch: string) {
  pendingCreatedBranch.value = branch
}

function handleCreateModalClose() {
  showCreateModal.value = false
  const branch = pendingCreatedBranch.value
  pendingCreatedBranch.value = null
  if (branch) {
    store.focusWorktree(branch, true)
  }
}

// Persist focus on card click so keyboard/palette actions have a target (non-transient)
function handleSelectWorktree(branch: string) {
  store.focusWorktree(branch)
}

function closeAllPanels() {
  showSettingsPanel.value = false
  showRepoManagementPanel.value = false
  showHealthPanel.value = false
  showServicesPanel.value = false
  showActivityPanel.value = false
  if (showProgressPanel.value) {
    handleProgressPanelClose()
  }
}

function openSettingsPanel() {
  if (showSettingsPanel.value) {
    showSettingsPanel.value = false
    return
  }
  closeAllPanels()
  showSettingsPanel.value = true
}

function openRepoManagementPanel(tab: 'config' | 'hooks' = 'config') {
  if (showRepoManagementPanel.value) {
    showRepoManagementPanel.value = false
    return
  }
  closeAllPanels()
  repoManagementInitialTab.value = tab
  showRepoManagementPanel.value = true
}

function openHelpModal() {
  showHelpModal.value = !showHelpModal.value
}

function handleDeleteWorktree(worktree: Worktree) {
  worktreeToDelete.value = worktree
  showDeleteDialog.value = true
}

function openHealthPanel() {
  closeAllPanels()
  showHealthPanel.value = true
}

function openActivityPanel() {
  const wasOpen = showActivityPanel.value
  closeAllPanels()
  showActivityPanel.value = !wasOpen
}

function openServicesPanel() {
  if (showServicesPanel.value) {
    showServicesPanel.value = false
    return
  }
  closeAllPanels()
  showServicesPanel.value = true
}

// Branch clean-up always goes through the exact read-only plan and its confirmation
function handlePrune() {
  if (!selectedRepoName.value) return
  closeAllPanels()
  showPruneDialog.value = true
}

async function handlePruneDone() {
  await fetchWorktrees({ silent: true })
}

async function handlePullAll() {
  if (!selectedRepoName.value || isBatchRunning.value) return

  activeBatchOp.value = 'pull_all'

  // Phase 5: Build a map of branch names to worktree paths for conflict resolution actions
  const worktreePathMap = new Map<string, string>()
  for (const wt of worktrees.value) {
    worktreePathMap.set(wt.branch || wt.path, wt.path)
  }

  // Don't pre-populate expected items - let the backend's progress events
  // tell us what's being processed (ensures we show the correct repo's worktrees)
  closeAllPanels()
  progressTitle.value = 'Pulling All Worktrees'
  const operationId = await beginBatch('pull_all', [], worktreePathMap)
  if (!operationId) return
  showProgressPanel.value = true

  // Pause auto-refresh during operation
  pauseAutoRefresh()
  try {
    const result = await pullAllWorktrees(selectedRepoName.value, operationId)
    const failed = result?.worktrees.find(worktree => !worktree.success)
    if (!result) {
      toast.error('Failed to pull worktrees')
    } else if (failed || result.summary.failed > 0) {
      toast.error(failed?.message || 'Failed to pull worktrees. Check the remote and your network, then try again.')
    } else {
      toast.success('Pull all completed successfully')
    }
  } catch {
    toast.error('Failed to pull worktrees')
  } finally {
    isBatchRunning.value = false
    resumeAutoRefresh()
  }
}

async function handleBatchPull() {
  if (isBatchRunning.value) return
  if (!selectedRepoName.value) return
  const branches = selection.selectedWorktrees(worktrees.value).map(wt => wt.branch || wt.path)
  if (branches.length === 0) return

  const worktreePathMap = new Map<string, string>()
  for (const wt of worktrees.value) {
    worktreePathMap.set(wt.branch || wt.path, wt.path)
  }

  closeAllPanels()
  activeBatchOp.value = 'pull_all'
  progressTitle.value = `Pulling ${branches.length} Worktree${branches.length === 1 ? '' : 's'}`
  const operationId = await beginBatch('pull_all', branches, worktreePathMap)
  if (!operationId) return
  showProgressPanel.value = true

  pauseAutoRefresh()
  try {
    const result = await pullSelectedWorktrees(selectedRepoName.value, branches, operationId)
    if (!result) toast.error(error.value?.message || 'Failed to pull selected worktrees')
    else if (result.summary.failed || result.summary.cancelled) toast.warning('Some worktrees were not pulled; review the results')
    else selection.clear()
  } catch {
    toast.error('Failed to pull selected worktrees')
  } finally {
    isBatchRunning.value = false
    resumeAutoRefresh()
  }
}

function openBatchDeleteDialog() {
  if (isBatchRunning.value) return
  if (selectionCount.value === 0) return
  showBatchDeleteDialog.value = true
}

async function handleBatchDeleteConfirm(options: { deleteBranch: boolean; dropDb: boolean; skipBackup: boolean }) {
  if (isBatchRunning.value) return
  showBatchDeleteDialog.value = false
  if (!selectedRepoName.value) return
  // Detached worktrees have no branch, so they are removed by their path.
  const branches = selection.selectedRemovalTargets(worktrees.value)
  if (branches.length === 0) return

  lastBatchDeleteOptions.value = options

  const worktreePathMap = new Map<string, string>()
  for (const wt of worktrees.value) {
    worktreePathMap.set(wt.branch || wt.path, wt.path)
  }

  closeAllPanels()
  activeBatchOp.value = 'remove_all'
  progressTitle.value = `Deleting ${branches.length} Worktree${branches.length === 1 ? '' : 's'}`
  const operationId = await beginBatch('remove_all', branches, worktreePathMap)
  if (!operationId) return
  showProgressPanel.value = true

  pauseAutoRefresh()
  try {
    reportBatchRemoval(await removeSelectedWorktrees(selectedRepoName.value, branches, options, operationId))
  } catch {
    toast.error('Failed to delete selected worktrees')
  } finally {
    isBatchRunning.value = false
    resumeAutoRefresh()
  }
}

function reportBatchRemoval(result: RemoveSelectedResult | null) {
  if (!result) {
    // The batch never ran, so no item will ever leave "pending": close the panel and say why.
    handleProgressPanelClose()
    toast.error(error.value?.message || 'Failed to delete selected worktrees')
    return
  }
  const { succeeded, failed, cancelled } = result.summary
  if (failed > 0 || cancelled > 0) {
    toast.warning(`Deleted ${succeeded}, ${failed} failed, ${cancelled} not started`)
    // Keep the selection: the progress panel shows the failures for retry,
    // and the store prunes the successfully-deleted paths on the next refresh.
  } else {
    toast.success(`Deleted ${succeeded} worktree${succeeded === 1 ? '' : 's'}`)
    selection.clear()
  }
}

function handleProgressPanelClose() {
  showProgressPanel.value = false
  resetProgress()
  activeBatchOp.value = null
}

// M16: Auto-close progress panel after successful completion (no failures/conflicts)
watch(progressValue, (val) => {
  if (!val || !showProgressPanel.value) return
  const allDone = val.items.length > 0 && val.items.every(
    (item) => item.status === 'success' || item.status === 'skipped'
  )
  if (allDone && val.current >= val.total) {
    setTimeout(() => {
      // Re-check in case user interacted
      if (showProgressPanel.value && !hasFailures() && !hasConflicts()) {
        handleProgressPanelClose()
      }
    }, 2000)
  }
})

async function handleCancelOperation() {
  const operationId = progress.value?.operationId
  if (!operationId) return
  markStopping()
  await cancelOperation(operationId)
  // The operation will complete with remaining items marked as 'skipped'
  // We don't close the panel - user can see the final state
}

async function handleRetryFailed() {
  const failedBranches = getFailedItems()
  if (failedBranches.length === 0 || !selectedRepoName.value) return

  // Phase 5: Build a map of branch names to worktree paths for conflict resolution actions
  const worktreePathMap = new Map<string, string>()
  for (const wt of worktrees.value) {
    const key = wt.branch || wt.path
    if (failedBranches.includes(key)) {
      worktreePathMap.set(key, wt.path)
    }
  }

  await resetProgress()

  if (activeBatchOp.value === 'remove_all') {
    progressTitle.value = `Retrying ${failedBranches.length} Failed`
    const operationId = await beginBatch('remove_all', failedBranches, worktreePathMap)
    if (!operationId) return
    pauseAutoRefresh()
    try {
      reportBatchRemoval(await removeSelectedWorktrees(selectedRepoName.value, failedBranches, lastBatchDeleteOptions.value, operationId))
    } finally {
      isBatchRunning.value = false
      resumeAutoRefresh()
    }
    return
  }

  // Default: pull retry
  progressTitle.value = `Retrying ${failedBranches.length} Failed`
  const operationId = await beginBatch('pull_all', failedBranches, worktreePathMap)
  if (!operationId) return
  pauseAutoRefresh()
  try {
    await pullSelectedWorktrees(selectedRepoName.value, failedBranches, operationId)
  } finally {
    isBatchRunning.value = false
    resumeAutoRefresh()
  }
}

// Phase 5: Handle open in editor from progress panel (for conflict resolution)
async function handleOpenInEditor(path: string) {
  const success = await openInEditor(path)
  if (!success) {
    toast.error('Failed to open in editor')
  }
}

// Phase 5: Handle open in terminal from progress panel (for conflict resolution)
async function handleOpenInTerminal(path: string) {
  const success = await openInTerminal(path)
  if (!success) {
    toast.error('Failed to open in terminal')
  }
}

// Close all modals/panels (for Escape key)
function closeAllModals() {
  if (showCommandPalette.value) {
    showCommandPalette.value = false
  } else if (showProgressPanel.value) {
    handleProgressPanelClose()
  } else if (showBatchDeleteDialog.value) {
    showBatchDeleteDialog.value = false
  } else if (showPruneDialog.value) {
    showPruneDialog.value = false
  } else if (showActivityPanel.value) {
    showActivityPanel.value = false
  } else if (showHealthPanel.value) {
    showHealthPanel.value = false
  } else if (showServicesPanel.value) {
    showServicesPanel.value = false
  } else if (showRepoManagementPanel.value) {
    showRepoManagementPanel.value = false
  } else if (showSettingsPanel.value) {
    showSettingsPanel.value = false
  } else if (showHelpModal.value) {
    showHelpModal.value = false
  } else if (showDeleteDialog.value) {
    showDeleteDialog.value = false
  } else if (showCreateModal.value) {
    showCreateModal.value = false
  } else if (selectionCount.value > 0) {
    selection.clear()
  }
}

// L12: Focus search input handler
function focusSearch() {
  // Try to focus the worktree search input if visible
  if (selectedRepo.value && worktrees.value.length > 0) {
    searchInputRef.value?.focus()
  }
}

// Command palette state
const showCommandPalette = ref(false)

function toggleCommandPalette() {
  showCommandPalette.value = !showCommandPalette.value
}

// Helper to get the currently focused worktree object
function getFocusedWorktree() {
  return worktrees.value.find((wt) => wt.branch === focusedBranch.value) ?? null
}

async function copyFocusedWorktreeValue(
  getValue: (worktree: Worktree) => string | null,
  copier: (value: string) => Promise<{ success: boolean }>,
  successMessage: string,
  missingMessage?: string
) {
  const wt = getFocusedWorktree()
  if (!wt) return

  const value = getValue(wt)
  if (!value) {
    if (missingMessage) {
      toast.warning(missingMessage)
    }
    return
  }

  const result = await copier(value)
  if (result.success) {
    toast.success(successMessage)
  } else {
    toast.error('Failed to copy to clipboard')
  }
}

async function handlePaletteOpenInEditor() {
  const wt = getFocusedWorktree()
  if (!wt) return
  const success = await openInEditor(wt.path)
  if (!success) {
    toast.error('Failed to open in editor')
  }
}

async function handlePaletteOpenInTerminal() {
  const wt = getFocusedWorktree()
  if (!wt) return
  const success = await openInTerminal(wt.path)
  if (!success) {
    toast.error('Failed to open in terminal')
  }
}

async function handlePaletteOpenInBrowser() {
  const wt = getFocusedWorktree()
  if (!wt) return
  if (!wt.url) {
    toast.warning('No URL available for this worktree')
    return
  }

  const success = await openInBrowser(wt.url)
  if (!success) {
    toast.error('Failed to open in browser')
  }
}

async function handlePaletteOpenAll() {
  const wt = getFocusedWorktree()
  if (!wt) return

  const result = await openAll(wt.path, wt.url)
  const openedCount = Number(result.terminal) + Number(result.editor) + Number(result.browser)
  const expectedCount = result.browserSkipped ? 2 : 3

  if (openedCount === 0) {
    toast.error('Failed to open any tools')
    return
  }

  if (openedCount < expectedCount) {
    toast.warning(`Opened ${openedCount}/${expectedCount} tools`)
    return
  }

  if (result.browserSkipped) {
    toast.info('Opened terminal and editor (no URL available for browser)')
  } else {
    toast.success('Opened terminal, editor, and browser')
  }
}

// Command registry for palette
const { commands: paletteCommands } = useCommandRegistry({
  onRefresh: () => handleRefresh(),
  onCreateWorktree: () => { if (selectedRepo.value) openCreateModal() },
  onOpenSettings: () => openSettingsPanel(),
  onOpenRepoManagement: () => { if (selectedRepo.value) openRepoManagementPanel() },
  onOpenHelp: () => openHelpModal(),
  onFocusSearch: () => focusSearch(),
  onPullAll: () => handlePullAll(),
  onPrune: () => handlePrune(),
  onOpenHealthPanel: () => openHealthPanel(),
  onOpenEditor: () => { void handlePaletteOpenInEditor() },
  onOpenTerminal: () => { void handlePaletteOpenInTerminal() },
  onOpenBrowser: () => { void handlePaletteOpenInBrowser() },
  onOpenAll: () => { void handlePaletteOpenAll() },
  onCopyPath: () => {
    void copyFocusedWorktreeValue(
      (wt) => wt.path,
      copyPath,
      'Copied path to clipboard'
    )
  },
  onCopyBranch: () => {
    void copyFocusedWorktreeValue(
      (wt) => wt.branch,
      copyBranch,
      'Copied branch name to clipboard'
    )
  },
  onCopyUrl: () => {
    void copyFocusedWorktreeValue(
      (wt) => wt.url ?? null,
      copyUrl,
      'Copied URL to clipboard',
      'No URL available for this worktree'
    )
  },
  onCopyCdCommand: () => {
    void copyFocusedWorktreeValue(
      (wt) => wt.path,
      copyCdCommand,
      'Copied cd command to clipboard'
    )
  },
  onPullWorktree: () => {
    const wt = getFocusedWorktree()
    if (wt && selectedRepoName.value) pullWorktree(selectedRepoName.value, wt.branch || wt.path)
  },
  onSyncWorktree: () => {
    const wt = getFocusedWorktree()
    if (wt && selectedRepoName.value) syncWorktree(selectedRepoName.value, wt.branch)
  },
  onDeleteWorktree: () => { const wt = getFocusedWorktree(); if (wt) handleDeleteWorktree(wt) },
  onSelectRepo: (index: number) => store.selectRepository(store.repositories[index]?.name),
  onGoToOverview: () => store.deselectRepository(),
})

// Keyboard shortcuts
useKeyboardShortcuts({
  onRefresh: () => handleRefresh(),
  onCreateWorktree: () => {
    if (selectedRepo.value) {
      openCreateModal()
    }
  },
  onOpenSettings: () => openSettingsPanel(),
  onOpenRepoManagement: () => {
    if (selectedRepo.value) {
      openRepoManagementPanel()
    }
  },
  onOpenHelp: () => openHelpModal(),
  onCloseModal: () => closeAllModals(),
  onFocusSearch: () => focusSearch(),  // L12
  onCommandPalette: () => toggleCommandPalette(),
  onGoToOverview: () => store.deselectRepository(),
  onOpenEditor: () => { void handlePaletteOpenInEditor() },
  onOpenTerminal: () => { void handlePaletteOpenInTerminal() },
  onOpenBrowser: () => { void handlePaletteOpenInBrowser() },
  onOpenAll: () => { void handlePaletteOpenAll() },
  onCopyPath: () => {
    void copyFocusedWorktreeValue(
      (wt) => wt.path,
      copyPath,
      'Copied path to clipboard'
    )
  },
  onCopyBranch: () => {
    void copyFocusedWorktreeValue(
      (wt) => wt.branch,
      copyBranch,
      'Copied branch name to clipboard'
    )
  },
  onCopyUrl: () => {
    void copyFocusedWorktreeValue(
      (wt) => wt.url ?? null,
      copyUrl,
      'Copied URL to clipboard',
      'No URL available for this worktree'
    )
  },
  onCopyCdCommand: () => {
    void copyFocusedWorktreeValue(
      (wt) => wt.path,
      copyCdCommand,
      'Copied cd command to clipboard'
    )
  },
  onHasFocusedWorktree: () => getFocusedWorktree() !== null,
  onSelectPrevWorktree: () => selectPrevWorktree(),
  onSelectNextWorktree: () => selectNextWorktree(),
})

async function handleTitlebarDrag(e: MouseEvent) {
  if (e.button === 0) {
    await getCurrentWindow().startDragging()
  }
}
</script>

<template>
  <div class="h-screen flex flex-col bg-surface-base text-text-primary overflow-hidden">
    <!-- Draggable title bar region for window movement (overlay titlebar mode) -->
    <div class="titlebar-drag-region" @mousedown.left="handleTitlebarDrag" />

    <!-- Drag-and-drop overlay for repository registration -->
    <Transition name="fade">
      <div v-if="isDragOver"
        class="fixed inset-0 z-[9998] flex items-center justify-center bg-black/60 backdrop-blur-sm pointer-events-none">
        <div class="text-center">
          <div class="w-24 h-24 mx-auto mb-6 rounded-2xl bg-accent/20 flex items-center justify-center border-2 border-dashed border-accent/60">
            <svg class="w-12 h-12 text-accent" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"
                d="M12 4v16m8-8H4" />
            </svg>
          </div>
          <p class="text-lg font-semibold text-text-primary">Drop folder to register repository</p>
          <p class="text-sm text-text-muted mt-1">The folder must contain a .git directory</p>
        </div>
      </div>
    </Transition>

    <!-- Update notification banner -->
    <UpdateBanner />

    <!-- Bundled grove CLI failed its startup check -->
    <div v-if="!wtAvailable" class="flex-1 flex items-center justify-center p-8">
      <div class="max-w-md text-center animate-fade-in">
        <div class="w-20 h-20 mx-auto mb-8 rounded-2xl bg-danger-muted flex items-center justify-center shadow-lg">
          <svg class="w-10 h-10 text-danger" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
        </div>
        <h2 class="text-2xl font-semibold text-text-primary mb-3 tracking-tight">
          {{ bundledCliMissing ? 'Bundled CLI is missing' : 'Bundled CLI could not start' }}
        </h2>
        <p class="text-text-secondary mb-4 leading-relaxed">
          <template v-if="bundledCliMissing">
            The grove command-line tool that ships inside Grove is missing from this copy of the app.
            Reinstall Grove from the same download to restore it.
          </template>
          <template v-else>
            Grove includes its own grove command-line tool, but it failed to start.
          </template>
        </p>
        <p data-testid="startup-error-reason"
          class="mb-8 p-3 rounded-lg bg-surface-overlay text-left text-sm font-mono text-text-secondary break-words select-text">
          {{ startupError ? `${startupError.code}: ${startupError.message}` : 'No reason was reported.' }}
        </p>
        <div class="flex items-center justify-center gap-3">
          <button type="button" data-testid="startup-retry" :disabled="retryingStartup" @click="retryStartup"
            class="px-5 py-2.5 bg-accent hover:bg-accent-hover disabled:opacity-60 text-white font-medium rounded-xl transition-all duration-150">
            {{ retryingStartup ? 'Retrying…' : 'Retry' }}
          </button>
          <button type="button" data-testid="startup-copy-diagnostics" @click="copyStartupDiagnostics"
            class="px-5 py-2.5 bg-surface-overlay hover:bg-surface-raised text-text-primary font-medium rounded-xl transition-all duration-150">
            Copy diagnostics
          </button>
        </div>
      </div>
    </div>

    <!-- Main layout when grove is available -->
    <template v-else>
      <SResizableSplit direction="horizontal" :initial-size="21" :min-size="14" :max-size="28" storage-key="wt-sidebar-width" class="flex-1 min-h-0">
        <template #first>
          <RepoList @open-repo-management="openRepoManagementPanel" />
        </template>

        <template #second>
        <main class="flex flex-col min-w-0 h-full bg-surface-base overflow-y-auto relative">
          <!-- Header (Sticky & Glassmorphic) -->
          <header class="sticky top-0 border-b border-white/5"
            style="background-color: color-mix(in srgb, var(--color-surface-raised) 92%, transparent); backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px); z-index: 100;">
            <div class="px-5 py-2.5 flex items-center gap-3" style="padding-top: 28px;">
              <!-- Left: repo info -->
              <div class="flex items-center gap-2.5 flex-shrink-0 min-w-0">
                <h1 class="text-[17px] font-semibold text-text-primary tracking-tight truncate">
                  {{ selectedRepo?.name || 'Overview' }}
                </h1>
                <span v-if="selectedRepo" class="text-xs text-text-tertiary whitespace-nowrap">
                  {{ selectedRepo.worktrees }} worktree{{ selectedRepo.worktrees === 1 ? '' : 's' }}
                </span>
                <span v-if="selectedRepo" class="topbar-status">
                  <span v-if="isWatching" class="topbar-live" title="Watching for changes">
                    <span class="topbar-live-dot" />
                    <span class="text-success">Live</span>
                  </span>
                  <span class="topbar-updated" :title="freshnessTitle">
                    {{ isAutoRefreshing && !selectedRefreshError ? 'Refreshing...' : freshnessText }}
                  </span>
                </span>
              </div>

              <div class="flex-1" />

              <!-- Right: action buttons -->
              <div v-if="selectedRepo" class="topbar-actions">
                <button
                  class="topbar-action"
                  :disabled="isBatchRunning"
                  title="Pull all worktrees"
                  @click="handlePullAll"
                >
                  <svg class="w-3.5 h-3.5" :class="{ 'animate-pulse': isBatchRunning }" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  Pull
                </button>
                <button class="topbar-action" title="Repository health" @click="openHealthPanel">
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                  Health
                </button>
                <button
                  class="topbar-action"
                  :disabled="showPruneDialog"
                  title="Review and delete merged branches that have no worktree"
                  @click="handlePrune"
                >
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                  Clean
                </button>

                <span class="topbar-divider" />

                <button class="topbar-action topbar-action-primary" title="Create worktree" @click="openCreateModal">
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
                  </svg>
                  Create
                </button>

                <button class="topbar-icon" :title="tooltipWithShortcut('Refresh', 'R')" @click="handleRefresh">
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                </button>
                <button
                  class="topbar-icon"
                  :class="{ 'topbar-icon-active': showRepoManagementPanel }"
                  :title="tooltipWithShortcut('Repository Management', 'M')"
                  @click="() => openRepoManagementPanel()"
                >
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" />
                  </svg>
                </button>
                <button
                  class="topbar-icon"
                  :class="{ 'topbar-icon-active': showServicesPanel }"
                  title="Services"
                  @click="openServicesPanel"
                >
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01" />
                  </svg>
                </button>
                <button
                  class="topbar-icon"
                  :class="{ 'topbar-icon-active': showActivityPanel }"
                  title="Activity (this session)"
                  aria-label="Activity"
                  @click="openActivityPanel"
                >
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
                  </svg>
                </button>
                <button
                  class="topbar-icon"
                  :class="{ 'topbar-icon-active': showHelpModal }"
                  title="Help"
                  @click="openHelpModal"
                >
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </button>
                <button
                  class="topbar-icon"
                  :class="{ 'topbar-icon-active': showSettingsPanel }"
                  :title="tooltipWithShortcut('Settings', ',')"
                  @click="openSettingsPanel"
                >
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                </button>
              </div>
            </div>

          </header>

          <!-- Error banner -->
          <Transition name="slide-down">
            <div v-if="error"
              class="flex-shrink-0 bg-danger-muted border-b border-danger/20 px-6 py-3 flex items-center justify-between">
              <div class="flex items-center gap-3 min-w-0">
                <div class="flex-shrink-0 w-8 h-8 rounded-lg bg-danger/20 flex items-center justify-center">
                  <svg class="w-4 h-4 text-danger" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                      d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </div>
                <div class="min-w-0">
                  <p class="text-sm font-medium text-danger truncate">{{ error.code }}</p>
                  <p class="text-xs text-text-tertiary truncate">{{ error.message }}</p>
                </div>
              </div>
              <SIconButton variant="danger" size="sm" tooltip="Dismiss error" @click="dismissError">
                <svg class="w-full h-full" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </SIconButton>
            </div>
          </Transition>

          <!-- Filter/sort toolbar (visible when worktrees exist) -->
          <div v-if="selectedRepo && worktrees.length > 0"
            class="worktree-toolbar">
            <!-- Select all (filtered, selectable) -->
            <button
              type="button"
              role="checkbox"
              data-testid="select-all"
              :aria-checked="selectAllState === 'all'"
              :title="selectAllState === 'all' ? 'Deselect all' : 'Select all'"
              class="wt-select-all"
              :class="{
                'wt-select-all--checked': selectAllState === 'all',
                'wt-select-all--indeterminate': selectAllState === 'some',
              }"
              @click="handleSelectAll"
            >
              <svg v-if="selectAllState === 'all'" class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7" />
              </svg>
              <span v-else-if="selectAllState === 'some'" class="wt-select-all-dash" />
            </button>
            <!-- Filter toggles -->
            <div class="worktree-filter-group" role="tablist" aria-label="Worktree filters">
              <button
                v-for="option in filterOptions"
                :key="option.value"
                class="worktree-filter"
                :class="{ 'worktree-filter-active': activeFilter === option.value }"
                role="tab"
                :aria-selected="activeFilter === option.value"
                @click="setFilter(option.value)"
              >
                <span>{{ option.label }}</span>
                <span
                  v-if="option.value !== 'all' && filterOptionCounts[option.value] > 0"
                  class="worktree-filter-count">{{ filterOptionCounts[option.value] }}</span>
              </button>
            </div>

            <div class="flex-1" />

            <div class="worktree-search">
              <SearchInput ref="searchInputRef" v-model="worktreeSearchQuery"
                placeholder="Search worktrees..." shortcut compact />
            </div>

            <div class="worktree-sort">
              <label for="worktree-sort-select" class="worktree-sort-label">Sort</label>
              <select
                id="worktree-sort-select"
                class="worktree-sort-select"
                :value="activeSort"
                @change="handleSortChange">
                <option v-for="opt in sortOptions" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </select>
            </div>
          </div>

          <!-- Content area -->
          <div class="flex-1">
            <ErrorBoundary title="Failed to display worktrees"
              description="There was an error displaying the worktree list. Please try again." @retry="handleRefresh">
              <Transition name="crossfade" mode="out-in">
              <!-- No repo selected: cross-repository overview -->
              <OverviewDashboard v-if="!selectedRepo" :key="contentKey" />

              <!-- Loading worktrees with skeleton cards -->
              <div v-else-if="loadingWorktrees" key="loading" class="p-6 space-y-3">
                <SkeletonCard v-for="i in 6" :key="i" />
              </div>

              <!-- No worktrees -->
              <div v-else-if="worktrees.length === 0" key="no-worktrees" class="h-full flex items-center justify-center p-8">
                <div class="text-center animate-fade-in max-w-md">
                  <!-- Illustration -->
                  <div class="w-24 h-24 mx-auto mb-8 rounded-2xl bg-accent/10 flex items-center justify-center">
                    <svg class="w-12 h-12 text-accent" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"
                        d="M12 4v16m8-8H4" />
                    </svg>
                  </div>

                  <h2 class="text-xl font-bold text-text-primary tracking-tight">Get started with worktrees</h2>
                  <p class="text-sm text-text-muted mt-3 mb-8 leading-relaxed">
                    Worktrees let you work on multiple branches at the same time, each in its own directory. Create one to get started.
                  </p>

                  <SButton variant="primary" size="lg" @click="openCreateModal">
                    <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
                    </svg>
                    Create Your First Worktree
                  </SButton>
                </div>
              </div>

              <!-- Worktree list -->
              <div v-else :key="contentKey" class="p-5 space-y-3">
                <!-- No search results -->
                <div v-if="filteredWorktrees.length === 0 && worktreeSearchQuery.trim()"
                  class="py-12 text-center animate-fade-in">
                  <div class="w-16 h-16 mx-auto mb-4 rounded-xl bg-surface-overlay flex items-center justify-center">
                    <svg class="w-8 h-8 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"
                        d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>
                  </div>
                  <p class="text-sm font-medium text-text-secondary">No results for '{{ worktreeSearchQuery }}'</p>
                  <p class="text-xs text-text-muted mt-1 mb-4">No matches in {{ worktrees.length }} worktree{{ worktrees.length !== 1 ? 's' : '' }}</p>
                  <SButton variant="ghost" size="sm" @click="clearWorktreeSearch">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                    Clear search
                  </SButton>
                </div>

                <!-- Worktree cards: virtual scroll for large lists, animated TransitionGroup for smaller lists -->
                <template v-else>
                  <!-- Virtual scrolling for 50+ items (performance optimisation) -->
                  <VirtualWorktreeList v-if="useVirtualScroll" :worktrees="filteredWorktrees"
                    :repo-name="selectedRepoName!" :focused-branch="focusedBranch" :expand-on-focus="expandOnFocus"
                    @delete="handleDeleteWorktree" @select="handleSelectWorktree" @toggle-select="handleToggleSelect" />

                  <!-- Animated list for smaller lists (better UX with transitions) -->
                  <div v-else class="space-y-2.5">
                    <TransitionGroup name="list" appear @before-enter="onListBeforeEnter" @after-enter="onListAfterEnter">
                      <WorktreeCard v-for="(wt, index) in filteredWorktrees" :id="`worktree-${wt.branch}`" :key="wt.path"
                        :data-index="index"
                        :worktree="wt" :repo-name="selectedRepoName!" :focused="focusedBranch === wt.branch"
                        :initially-expanded="expandOnFocus && focusedBranch === wt.branch"
                        @delete="handleDeleteWorktree" @select="handleSelectWorktree" @toggle-select="handleToggleSelect" />
                    </TransitionGroup>
                  </div>
                </template>
              </div>
              </Transition>
            </ErrorBoundary>
          </div>

          <SelectionActionBar :busy="isBatchRunning"
            :count="selectionCount"
            @pull="handleBatchPull"
            @delete="openBatchDeleteDialog"
            @clear="selection.clear()"
          />
        </main>
        </template>
      </SResizableSplit>
    </template>

    <!-- Modals and Panels -->
    <CreateWorktreeModal :is-open="showCreateModal" @created="handleWorktreeCreated" @close="handleCreateModalClose" />

    <DeleteWorktreeDialog :is-open="showDeleteDialog" :worktree="worktreeToDelete" :repo-name="selectedRepoName || ''"
      @close="showDeleteDialog = false" />

    <BatchDeleteDialog
      :is-open="showBatchDeleteDialog"
      :worktrees="batchDeleteWorktrees"
      :repo-name="selectedRepoName || ''"
      @close="showBatchDeleteDialog = false"
      @confirm="handleBatchDeleteConfirm"
    />

    <SettingsPanel :is-open="showSettingsPanel" @close="showSettingsPanel = false" />

    <RepoManagementPanel :is-open="showRepoManagementPanel" :initial-tab="repoManagementInitialTab"
      @close="showRepoManagementPanel = false" />

    <HelpModal :is-open="showHelpModal" @close="showHelpModal = false" />

    <CommandPalette :is-open="showCommandPalette" :commands="paletteCommands"
      @close="showCommandPalette = false" />

    <HealthPanel :is-open="showHealthPanel" :repo-name="selectedRepoName || ''" @close="showHealthPanel = false" />

    <ServicesPanel :is-open="showServicesPanel" @close="showServicesPanel = false" />

    <ActivityPanel :is-open="showActivityPanel" @close="showActivityPanel = false" />

    <PruneConfirmDialog :is-open="showPruneDialog" :repos="selectedRepoName ? [selectedRepoName] : []"
      @close="showPruneDialog = false" @done="handlePruneDone" />

    <!-- M6: ErrorBoundary around progress panel to prevent malformed data crashing app -->
    <ErrorBoundary>
      <OperationProgressPanel :is-open="showProgressPanel" :title="progressTitle" :progress="progressValue"
        :has-failures="progressHasFailures" :has-conflicts="progressHasConflicts" @close="handleProgressPanelClose"
        @cancel="handleCancelOperation" @retry="handleRetryFailed" @open-in-editor="handleOpenInEditor"
        @open-in-terminal="handleOpenInTerminal" />
    </ErrorBoundary>
  </div>
</template>

<style scoped>
/* Draggable title bar region for overlay mode (no native chrome) */
.titlebar-drag-region {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 28px;
  -webkit-app-region: drag;
  app-region: drag;
  z-index: 9999;
  pointer-events: auto;
}

/* Prevent drag on interactive elements within the title bar zone */
button, a, input, select, textarea,
[role="button"], [role="menuitem"] {
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.topbar-status {
  display: inline-grid;
  grid-template-columns: 30px 92px;
  align-items: center;
  column-gap: 6px;
  flex: 0 0 128px;
  color: var(--color-text-muted);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}

.topbar-live {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.topbar-live-dot {
  width: 4px;
  height: 4px;
  flex-shrink: 0;
  border-radius: 999px;
  background: var(--color-success);
  animation: pulse-subtle var(--duration-pulse) infinite;
}

.topbar-updated {
  display: inline-block;
  width: 92px;
  overflow: hidden;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
  text-overflow: clip;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.topbar-action,
.topbar-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  border-radius: 6px;
  color: var(--color-text-secondary);
  background: transparent;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.topbar-action {
  gap: 6px;
  padding: 0 9px;
  border: 1px solid rgba(255, 255, 255, 0.04);
  background: rgba(255, 255, 255, 0.025);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
}

.topbar-action:hover,
.topbar-icon:hover {
  color: var(--color-text-primary);
  background: rgba(255, 255, 255, 0.055);
}

.topbar-action-primary {
  color: var(--color-text-primary);
  border-color: color-mix(in srgb, var(--color-accent) 28%, transparent);
  background: color-mix(in srgb, var(--color-accent) 18%, transparent);
}

.topbar-action-primary:hover {
  background: color-mix(in srgb, var(--color-accent) 24%, transparent);
}

.topbar-action:disabled {
  cursor: wait;
  opacity: 0.55;
}

.topbar-icon {
  width: 28px;
  border: 1px solid transparent;
}

.topbar-icon-active {
  color: var(--color-text-primary);
  border-color: rgba(255, 255, 255, 0.07);
  background: rgba(255, 255, 255, 0.055);
}

.topbar-divider {
  width: 1px;
  height: 18px;
  margin: 0 2px;
  background: rgba(255, 255, 255, 0.06);
}

.worktree-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 42px;
  padding: 6px 20px;
  background-color: color-mix(in srgb, var(--color-surface-raised) 80%, transparent);
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
}

.worktree-filter-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid rgba(255, 255, 255, 0.045);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.025);
}

.wt-select-all {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  border-radius: 5px;
  border: 1.5px solid rgba(255, 255, 255, 0.25);
  color: #fff;
  transition: background-color var(--duration-fast, 120ms) ease, border-color var(--duration-fast, 120ms) ease;
}

.wt-select-all:hover {
  border-color: rgba(255, 255, 255, 0.45);
}

.wt-select-all--checked {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.wt-select-all--indeterminate {
  border-color: var(--color-accent);
}

.wt-select-all-dash {
  width: 9px;
  height: 2px;
  border-radius: 1px;
  background: var(--color-accent);
}

.worktree-filter {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 8px;
  border-radius: 5px;
  color: var(--color-text-secondary);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  transition: background-color 120ms ease, color 120ms ease;
}

.worktree-filter:hover {
  color: var(--color-text-primary);
  background: rgba(255, 255, 255, 0.04);
}

.worktree-filter-active {
  color: var(--color-text-primary);
  background: rgba(255, 255, 255, 0.075);
}

.worktree-filter-count {
  min-width: 16px;
  padding: 1px 4px;
  border-radius: 999px;
  color: var(--color-text-muted);
  background: rgba(255, 255, 255, 0.045);
  font-size: 10px;
  font-weight: 600;
  line-height: 14px;
  text-align: center;
}

.worktree-filter-active .worktree-filter-count {
  color: var(--color-text-primary);
  background: rgba(255, 255, 255, 0.08);
}

.worktree-search {
  flex: 1 1 320px;
  min-width: 220px;
  max-width: 420px;
}

.worktree-sort {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.worktree-sort-label {
  color: var(--color-text-muted);
  font-size: 11px;
  font-weight: 500;
}

.worktree-sort-select {
  height: 28px;
  min-width: 132px;
  border: 1px solid rgba(255, 255, 255, 0.055);
  border-radius: 7px;
  background-color: rgba(255, 255, 255, 0.035);
  color: var(--color-text-primary);
  padding: 0 28px 0 9px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
}

.worktree-sort-select:hover {
  border-color: rgba(255, 255, 255, 0.09);
  background-color: rgba(255, 255, 255, 0.055);
}

/* Dashboard animations using design tokens */

/* Fade animation for refresh indicator */
.fade-enter-active,
.fade-leave-active {
  transition: opacity var(--duration-modal) var(--ease-out);
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* Slide down animation for error banner */
.slide-down-enter-active,
.slide-down-leave-active {
  transition: all var(--duration-modal) var(--ease-out);
}

.slide-down-enter-from,
.slide-down-leave-to {
  opacity: 0;
  transform: translateY(-100%);
}

/* List animation for worktree cards with stagger support */
.list-enter-active,
.list-leave-active {
  transition: all var(--duration-slow) var(--ease-spring);
}

.list-enter-from {
  opacity: 0;
  transform: translateY(10px) scale(0.98);
}

.list-leave-to {
  opacity: 0;
  transform: translateX(-10px) scale(0.95);
}

.list-move {
  transition: transform var(--duration-slow) var(--ease-spring);
}

/* Crossfade animation for content switching */
.crossfade-enter-active,
.crossfade-leave-active {
  transition: opacity var(--duration-slow) var(--ease-out);
}

.crossfade-enter-from,
.crossfade-leave-to {
  opacity: 0;
}
</style>
