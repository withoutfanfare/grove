<script setup lang="ts">
/**
 * WorktreeCard Component
 *
 * Displays a worktree with status, actions, and toast notifications.
 * Premium design with grouped action buttons and smooth transitions.
 * Includes copy actions and Quick Launch functionality (Phase 1 Quick Actions).
 * Phase 2: Added age display and status badges (MERGED, STALE, MISMATCH).
 */
import { computed, ref, watch } from 'vue'
import type { Worktree } from '../types'
import StatusBadge from './StatusBadge.vue'
import GradeBadge from './GradeBadge.vue'
import WorktreeStatusBadges from './WorktreeStatusBadges.vue'
import WorktreeDetailsPanel from './WorktreeDetailsPanel.vue'
import { useWorktrees, useToast, formatRelativeTime, useWorktreeDiagnostics, useOrphanedDetection, useWorktreeSelection } from '../composables'
import { useSettingsStore } from '../stores/settings'
import { matchesProtected } from '../composables/useWorktreeSelection'
import { useRepoConfigStore } from '../stores/repoConfig'
import { SKbd, SBadge, SDivider } from '@stuntrocket/ui'
import { Dropdown, DropdownItem } from './ui'
// Dropdown/DropdownItem kept custom — library SDropdownMenu has incompatible API (items prop vs slot-based)
import { copyPath, copyBranch, copyUrl, copyCdCommand, copyToClipboard } from '../utils/clipboard'

const props = defineProps<{
  worktree: Worktree
  repoName: string
  focused?: boolean
  initiallyExpanded?: boolean
}>()

const emit = defineEmits<{
  delete: [worktree: Worktree]
  select: [branch: string]
  'toggle-select': [payload: { path: string; shift: boolean }]
}>()

const { openInEditor, openInGitClient, openInTerminal, openInBrowser, openInFinder, openAll, pullWorktree, syncWorktree, setWorktreeLock, getWorktreeOperation, isWorktreeBusy } = useWorktrees()
const { toast } = useToast()
const diagnostics = useWorktreeDiagnostics()
const settingsStore = useSettingsStore()
const repoConfigStore = useRepoConfigStore()
const { isOrphaned } = useOrphanedDetection()
const selection = useWorktreeSelection()
const isSelected = computed(() => selection.isSelected(props.worktree.path))
const selectionActive = computed(() => selection.hasSelection.value)
const isSelectable = computed(() => !unselectableReason.value)
// A selected row that became unselectable must still be deselectable.
const canToggleSelection = computed(() => isSelectable.value || isSelected.value)
const unselectableReason = computed(() => selection.unselectableReason(props.worktree, props.repoName))

function handleCheckboxClick(e: MouseEvent) {
  e.stopPropagation()
  if (!canToggleSelection.value) return
  emit('toggle-select', { path: props.worktree.path, shift: e.shiftKey })
}

// Check if git client is configured
const hasGitClient = computed(() => settingsStore.settings.gitClient !== 'none')

const baseBranch = computed(() => props.worktree.base_ref || settingsStore.settings.defaultBaseBranch || undefined)
const comparisonRevision = computed(() => `${props.worktree.sha}:${props.worktree.base_sha ?? ""}`)
const diffEntry = diagnostics.getDiffStats(() => props.worktree.path, comparisonRevision, baseBranch)
const diffStats = computed(() => diffEntry.value?.value)

// Branch protection detection
const isProtectedBranch = computed(() => {
  const branch = props.worktree.branch
  return matchesProtected(branch, repoConfigStore.protectedBranches[props.repoName] ?? [])
})

// Orphaned worktree detection (remote branch deleted)
const isOrphanedWorktree = computed(() => isOrphaned(props.repoName, props.worktree))

// Stale detection
const isStaleWorktree = computed(() => {
  if (!props.worktree.lastAccessed) return false
  const thresholdMs = (settingsStore.settings.staleThresholdDays ?? 14) * 24 * 60 * 60 * 1000
  return Date.now() - new Date(props.worktree.lastAccessed).getTime() > thresholdMs
})

// Every list refresh delivers a new worktree object; the cache skips checks younger than its expiry.
watch([() => props.worktree, baseBranch], () => {
  diagnostics.requestDiffStats(props.worktree.path, comparisonRevision.value, baseBranch.value)
  if (props.worktree.dirty) diagnostics.requestDirtyDetails(props.worktree.path)
}, { immediate: true })

// M8: Local refs for double-click prevention on git actions
const isLocalPulling = ref(false)
const isLocalSyncing = ref(false)

const dirtyDetails = diagnostics.getDirtyDetails(() => props.worktree.path)

// Refresh dirty details when the worktree dirty state changes
watch(() => props.worktree.dirty, (isDirty) => {
  if (isDirty) {
    diagnostics.requestDirtyDetails(props.worktree.path)
  } else {
    diagnostics.clearDirtyDetails(props.worktree.path)
  }
})

// Phase 3: Details panel expansion state
const isDetailsExpanded = ref(false)

// Auto-expand details when card becomes focused with initiallyExpanded flag
watch(
  () => props.focused,
  (isFocused) => {
    if (isFocused && props.initiallyExpanded) {
      isDetailsExpanded.value = true
    }
  },
  { immediate: true }
)

// Also watch initiallyExpanded in case it becomes true after mount (e.g., after worktrees load)
watch(
  () => props.initiallyExpanded,
  (shouldExpand) => {
    if (shouldExpand && props.focused) {
      isDetailsExpanded.value = true
    }
  }
)

function toggleDetails() {
  isDetailsExpanded.value = !isDetailsExpanded.value
}

function handleSelect() {
  emit('select', props.worktree.branch || props.worktree.path)
  toggleDetails()
}

// Computed properties for operation state from centralised tracking
const operationState = computed(() => getWorktreeOperation(props.repoName, props.worktree.branch || props.worktree.path))
const isPulling = computed(() => operationState.value === 'pulling' || isLocalPulling.value)
const isSyncing = computed(() => operationState.value === 'syncing' || isLocalSyncing.value)
const isBusy = computed(() => isWorktreeBusy(props.repoName, props.worktree.branch || props.worktree.path) || isLocalPulling.value || isLocalSyncing.value)

// ── Worktree Notes ───────────────────────────────────────────────────
const noteText = computed(() => settingsStore.getWorktreeNote(props.repoName, props.worktree.branch || props.worktree.path))
const isEditingNote = ref(false)
const editNoteValue = ref('')

function startEditNote() {
  editNoteValue.value = noteText.value
  isEditingNote.value = true
}

function saveNote() {
  settingsStore.setWorktreeNote(props.repoName, props.worktree.branch || props.worktree.path, editNoteValue.value)
  isEditingNote.value = false
}

function cancelEditNote() {
  isEditingNote.value = false
  editNoteValue.value = ''
}

function deleteNote() {
  settingsStore.deleteWorktreeNote(props.repoName, props.worktree.branch || props.worktree.path)
  isEditingNote.value = false
}

const branchName = computed(() => props.worktree.branch || 'detached HEAD')
// M13: Handle empty/null SHA gracefully
const shortSha = computed(() => {
  const sha = props.worktree.sha
  if (!sha || sha.trim() === '') return 'unknown'
  return sha.slice(0, 7)
})
const hasUrl = computed(() => Boolean(props.worktree.url))

// Get shortened path (just the last folder name)
const shortPath = computed(() => {
  const parts = props.worktree.path.split('/')
  return parts[parts.length - 1] || props.worktree.path
})

// Phase 2: Age display from lastAccessed
const ageDisplay = computed(() => {
  const result = formatRelativeTime(props.worktree.lastAccessed)
  return result
})

// Phase 2: Compute mismatch by comparing directory name to branch slug
const hasMismatch = computed(() => {
  // If mismatch is explicitly set by CLI, use that
  if (props.worktree.mismatch !== undefined) {
    return props.worktree.mismatch
  }

  // Otherwise, compute client-side by comparing directory to branch slug
  const branch = props.worktree.branch
  if (!branch) return false

  // Convert branch to slug: feature/login-form -> feature-login-form
  const branchSlug = branch.replace(/\//g, '-').toLowerCase()
  const dirName = shortPath.value.toLowerCase()

  // Check if directory matches the branch slug
  return dirName !== branchSlug && !dirName.includes(branchSlug)
})

function handleOpenInEditor() {
  openInEditor(props.worktree.path)
}

function handleOpenInTerminal() {
  openInTerminal(props.worktree.path)
}

function handleOpenInBrowser() {
  if (props.worktree.url) {
    openInBrowser(props.worktree.url)
  }
}

function handleOpenInFinder() {
  openInFinder(props.worktree.path)
}

function handleOpenInGitClient() {
  openInGitClient(props.worktree.path)
}

async function handlePull() {
  // M8: Set local flag immediately to prevent double-clicks
  if (isLocalPulling.value) return
  isLocalPulling.value = true

  try {
    await pullWorktree(props.repoName, props.worktree.branch || props.worktree.path)
  } finally {
    isLocalPulling.value = false
  }
}

async function handleSync() {
  // M8: Set local flag immediately to prevent double-clicks
  if (isLocalSyncing.value) return
  isLocalSyncing.value = true

  try {
    await syncWorktree(props.repoName, props.worktree.branch)
  } finally {
    isLocalSyncing.value = false
  }
}

const isLocked = computed(() => props.worktree.locked === true)
// shortcut: Grove can only unlock by branch; drop this once grove unlock accepts a folder path.
// -C lets the command run from any folder, not only inside the repository.
const detachedUnlockCommand = computed(() => {
  const quoted = `'${props.worktree.path.replace(/'/g, `'\\''`)}'`
  return `git -C ${quoted} worktree unlock ${quoted}`
})
const lockTitle = computed(() =>
  `Locked${props.worktree.lock_reason ? `: ${props.worktree.lock_reason}` : ''}. Grove will not delete it until you unlock it` +
  (props.worktree.branch ? '.' : ` with: ${detachedUnlockCommand.value}`)
)

async function handleCopyUnlockCommand() {
  const result = await copyToClipboard(detachedUnlockCommand.value)
  if (result.success) {
    toast.success('Copied unlock command to clipboard')
  } else {
    toast.error('Failed to copy unlock command')
  }
}

function handleToggleLock() {
  void setWorktreeLock(props.repoName, props.worktree.branch, !isLocked.value)
}

function handleDelete() {
  if (isLocked.value) {
    toast.warning(`${props.worktree.branch || props.worktree.path} is locked. Unlock it first if you really mean to delete it.`)
    return
  }
  emit('delete', props.worktree)
}

// ============================================================================
// Phase 1 Quick Actions: Copy and Quick Launch
// ============================================================================

async function handleCopyPath() {
  const result = await copyPath(props.worktree.path)
  if (result.success) {
    toast.success('Copied path to clipboard')
  } else {
    toast.error('Failed to copy path')
  }
}

async function handleCopyBranch() {
  const result = await copyBranch(props.worktree.branch)
  if (result.success) {
    toast.success('Copied branch name to clipboard')
  } else {
    toast.error('Failed to copy branch name')
  }
}

async function handleCopyUrl() {
  if (!props.worktree.url) {
    toast.warning('No URL available for this worktree')
    return
  }
  const result = await copyUrl(props.worktree.url)
  if (result.success) {
    toast.success('Copied URL to clipboard')
  } else {
    toast.error('Failed to copy URL')
  }
}

async function handleCopyCdCommand() {
  const result = await copyCdCommand(props.worktree.path)
  if (result.success) {
    toast.success('Copied cd command to clipboard')
  } else {
    toast.error('Failed to copy cd command')
  }
}

async function handleOpenAll() {
  const result = await openAll(props.worktree.path, props.worktree.url)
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
</script>

<template>
  <div class="card card-interactive group relative"
    role="article"
    :aria-label="`Worktree ${branchName}${worktree.dirty ? ', has uncommitted changes' : ''}${isStaleWorktree ? ', stale' : ''}${isOrphanedWorktree ? ', orphaned' : ''}`"
    :class="{
      'opacity-75': isBusy,
      'ring-2 ring-accent ring-offset-2 ring-offset-surface-primary': focused,
      'card-expanded': isDetailsExpanded
    }">
    <!-- Main content row (click to toggle details) -->
    <div class="px-3.5 py-3 flex items-center gap-3 cursor-pointer" @click="handleSelect">
      <!-- Selection checkbox (hover-revealed, persistent once selecting) -->
      <button
        type="button"
        role="checkbox"
        data-testid="wt-select"
        :aria-label="`${isSelected ? 'Deselect' : 'Select'} ${branchName}`"
        :aria-checked="isSelected"
        :disabled="!canToggleSelection"
        :title="isSelected ? 'Deselect' : (unselectableReason || 'Select')"
        class="wt-select-checkbox flex-shrink-0"
        :class="{
          'wt-select-checkbox--visible': selectionActive,
          'wt-select-checkbox--checked': isSelected,
          'wt-select-checkbox--disabled': !canToggleSelection,
        }"
        @click="handleCheckboxClick"
      >
        <svg v-if="isSelected" class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7" />
        </svg>
      </button>
      <!-- Left: Branch info -->
      <div class="flex-1 min-w-0">
        <!-- Branch name and metadata -->
        <div class="flex items-center gap-2">
          <h3 class="truncate">
            <button type="button" :aria-expanded="isDetailsExpanded" :title="branchName"
              class="block truncate max-w-full text-text-primary text-[13px] font-semibold tracking-tight" @click.stop="handleSelect">
              {{ branchName }}
            </button>
          </h3>

          <!-- SHA -->
          <SKbd class="flex-shrink-0 compact-kbd">{{ shortSha }}</SKbd>

          <!-- Health grade -->
          <GradeBadge v-if="worktree.health_grade" :grade="worktree.health_grade" :score="worktree.health_score"
            class="flex-shrink-0" />
        </div>

        <!-- Purpose note (inline edit or display) -->
        <div v-if="isEditingNote" class="flex items-center gap-1.5 mt-1" @click.stop>
          <input
            v-model="editNoteValue"
            type="text"
            class="flex-1 min-w-0 px-2 py-0.5 text-xs bg-surface-overlay border border-border-subtle rounded text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
            placeholder="What's this branch for?"
            maxlength="120"
            @keydown.enter="saveNote"
            @keydown.escape="cancelEditNote"
          />
          <button class="p-0.5 text-success hover:text-success/80 transition-colors" @click="saveNote" title="Save">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
            </svg>
          </button>
          <button class="p-0.5 text-text-muted hover:text-text-secondary transition-colors" @click="cancelEditNote" title="Cancel">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <button v-else-if="noteText" class="block text-2xs text-text-muted italic truncate mt-0.5 hover:text-text-secondary transition-colors text-left" @click.stop="startEditNote" :title="noteText">
          {{ noteText }}
        </button>

        <!-- Status row -->
        <div class="flex items-center gap-1.5 mt-1.5 min-w-0">
          <StatusBadge :dirty="worktree.dirty" :ahead="worktree.ahead" :behind="worktree.behind" :dirty-details="dirtyDetails" />

          <!-- Phase 2: Status badges (MERGED, STALE, MISMATCH) -->
          <WorktreeStatusBadges :merged="worktree.merged" :stale="worktree.stale" :mismatch="hasMismatch" />

          <!-- Locked worktree badge (grove lock) -->
          <SBadge v-if="isLocked"
            variant="info"
            class="!border-transparent gap-1 compact-badge"
            data-testid="locked-badge"
            :title="lockTitle">
            <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
            </svg>
            Locked
          </SBadge>

          <!-- Protected branch badge -->
          <SBadge v-if="isProtectedBranch"
            variant="default"
            class="!border-transparent gap-1 compact-badge"
            title="Branch is protected — deletion requires confirmation">
            <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
            </svg>
            Protected
          </SBadge>

          <!-- Orphaned worktree badge (remote branch deleted) -->
          <SBadge v-if="isOrphanedWorktree"
            variant="warning"
            class="!border-transparent gap-1 compact-badge"
            title="The configured upstream branch is missing from the last-fetched remote references.">
            <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.878 9.878L3 3m6.878 6.878l4.242 4.242M15 12a3 3 0 00-3-3m0 0l7.5 7.5" />
            </svg>
            Upstream gone
          </SBadge>

          <!-- Stale worktree badge (configurable threshold) -->
          <SBadge v-if="isStaleWorktree && !worktree.stale"
            variant="warning"
            class="!border-transparent gap-1 compact-badge"
            :title="`Worktree last modified more than ${settingsStore.settings.staleThresholdDays ?? 14} days ago (includes tracked and non-ignored files). Not a reason to remove it.`">
            Idle folder
          </SBadge>

          <!-- Diff stats badge -->
          <SBadge v-if="diffStats && diffStats.files_changed > 0"
            variant="default"
            class="font-mono compact-badge"
            data-testid="diff-stats"
            :title="diffStats.file_list.join('\n')">
            <span>{{ diffStats.files_changed }} file{{ diffStats.files_changed === 1 ? '' : 's' }}</span>,&#32;
            <span class="text-success">+{{ diffStats.lines_added }}</span><span class="text-text-muted">/</span><span class="text-danger">-{{ diffStats.lines_removed }}</span>
          </SBadge>
          <SBadge v-else-if="diffEntry?.error"
            variant="default"
            class="compact-badge text-text-muted"
            data-testid="diff-stats-unknown"
            :title="`Changes against ${baseBranch || 'the base'} could not be checked: ${diffEntry.error}`">
            Diff unknown
          </SBadge>

          <span class="text-text-muted text-[11px] font-mono truncate" :title="worktree.path">
            {{ shortPath }}
          </span>

          <!-- Phase 2: Age display -->
          <span v-if="worktree.lastAccessed" class="text-text-muted text-[11px] flex-shrink-0"
            :title="`Worktree last modified: ${ageDisplay.full}`">
            {{ ageDisplay.short }}
          </span>
        </div>
      </div>

      <!-- Right: Open in Editor button + Actions menu -->
      <div class="flex items-center gap-1 flex-shrink-0" @click.stop>
        <!-- Open in Editor icon button -->
        <button
          class="w-7 h-7 rounded-md text-text-secondary hover:text-accent bg-surface-overlay hover:bg-surface-raised flex items-center justify-center transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100"
          aria-label="Open in editor"
          title="Open in editor (⌘O)"
          @click="handleOpenInEditor"
        >
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
          </svg>
        </button>

        <!-- Open in Terminal icon button -->
        <button
          class="w-7 h-7 rounded-md text-text-secondary hover:text-accent bg-surface-overlay hover:bg-surface-raised flex items-center justify-center transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100"
          aria-label="Open in terminal"
          title="Open in terminal (⌘T)"
          @click="handleOpenInTerminal"
        >
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
        </button>

        <Dropdown align="right">
          <template #trigger>
            <button class="w-7 h-7 rounded-md text-text-secondary bg-surface-overlay hover:bg-surface-raised flex items-center justify-center transition-colors" aria-label="Worktree actions" title="Actions">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M12 5v.01M12 12v.01M12 19v.01M12 6a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2zm0 7a1 1 0 110-2 1 1 0 010 2z" />
              </svg>
            </button>
          </template>

          <template #default="{ close }">
            <!-- Toggle details -->
            <DropdownItem @click="() => { toggleDetails(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              {{ isDetailsExpanded ? 'Hide Details' : 'Show Details' }}
            </DropdownItem>

            <!-- Note actions -->
            <DropdownItem @click="() => { startEditNote(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
              {{ noteText ? 'Edit Note' : 'Add Note' }}
            </DropdownItem>
            <DropdownItem v-if="noteText" danger @click="() => { deleteNote(); close() }">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
              Delete Note
            </DropdownItem>

            <!-- Quick actions -->
            <DropdownItem @click="() => { handleOpenAll(); close() }">
              <svg class="w-4 h-4 text-accent" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 5a1 1 0 011-1h14a1 1 0 011 1v2a1 1 0 01-1 1H5a1 1 0 01-1-1V5zM4 13a1 1 0 011-1h6a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6zM16 13a1 1 0 011-1h2a1 1 0 011 1v6a1 1 0 01-1 1h-2a1 1 0 01-1-1v-6z" />
              </svg>
              Quick Launch
            </DropdownItem>
            <DropdownItem :disabled="isBusy && !isPulling" @click="() => { handlePull(); close() }">
              <svg class="w-4 h-4 text-success" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
              </svg>
              Pull
            </DropdownItem>
            <DropdownItem :disabled="worktree.dirty || (isBusy && !isSyncing)" @click="() => { handleSync(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              Sync with Base
            </DropdownItem>

            <!-- Divider -->
            <SDivider />

            <!-- Open actions -->
            <div class="px-2 py-1.5 text-2xs font-medium text-text-muted uppercase tracking-wider">Open in</div>
            <DropdownItem @click="() => { handleOpenInEditor(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
              </svg>
              Editor
            </DropdownItem>
            <DropdownItem @click="() => { handleOpenInTerminal(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              Terminal
            </DropdownItem>
            <DropdownItem v-if="hasGitClient" @click="() => { handleOpenInGitClient(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
              </svg>
              Git Client
            </DropdownItem>
            <DropdownItem v-if="hasUrl" @click="() => { handleOpenInBrowser(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
              </svg>
              Browser
            </DropdownItem>
            <DropdownItem @click="() => { handleOpenInFinder(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
              </svg>
              Finder
            </DropdownItem>

            <!-- Divider -->
            <SDivider />

            <!-- Copy actions -->
            <div class="px-2 py-1.5 text-2xs font-medium text-text-muted uppercase tracking-wider">Copy</div>
            <DropdownItem @click="() => { handleCopyPath(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
              </svg>
              Path
            </DropdownItem>
            <DropdownItem @click="() => { handleCopyBranch(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
              </svg>
              Branch Name
            </DropdownItem>
            <DropdownItem v-if="hasUrl" @click="() => { handleCopyUrl(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
              </svg>
              URL
            </DropdownItem>
            <DropdownItem @click="() => { handleCopyCdCommand(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              cd Command
            </DropdownItem>

            <!-- Divider -->
            <SDivider />

            <!-- Lock: stops Grove deleting this worktree by mistake -->
            <DropdownItem v-if="worktree.branch" :disabled="isBusy" @click="() => { handleToggleLock(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path v-if="isLocked" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z" />
                <path v-else stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
              {{ isLocked ? 'Unlock Worktree' : 'Lock Worktree' }}
            </DropdownItem>
            <DropdownItem v-else-if="isLocked" data-testid="copy-unlock-command" @click="() => { handleCopyUnlockCommand(); close() }">
              <svg class="w-4 h-4 text-text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z" />
              </svg>
              Copy Unlock Command
            </DropdownItem>

            <!-- Danger zone -->
            <DropdownItem danger :disabled="isBusy || isLocked" :title="isLocked ? lockTitle : undefined" @click="() => { handleDelete(); close() }">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
              Delete Worktree
            </DropdownItem>
          </template>
        </Dropdown>
      </div>
    </div>

    <!-- Phase 3: Details Panel -->
    <WorktreeDetailsPanel :worktree="worktree" :repo-name="repoName" :is-expanded="isDetailsExpanded" />
  </div>
</template>

<style scoped>
.wt-select-checkbox {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  border: 1.5px solid rgba(255, 255, 255, 0.25);
  color: #fff;
  opacity: 0;
  transition: opacity var(--duration-fast, 120ms) ease, background-color var(--duration-fast, 120ms) ease, border-color var(--duration-fast, 120ms) ease;
}

/* `.card` is this component's root; reveal on hover */
.card:hover .wt-select-checkbox,
.wt-select-checkbox:focus-visible {
  opacity: 1;
}

.wt-select-checkbox--visible {
  opacity: 1;
}

.wt-select-checkbox--checked {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.wt-select-checkbox--disabled {
  opacity: 0;
  cursor: not-allowed;
}

.card:hover .wt-select-checkbox--disabled {
  opacity: 0.3;
}
</style>
