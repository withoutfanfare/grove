<script setup lang="ts">
/**
 * BatchDeleteDialog
 *
 * Confirm-only dialog for deleting several worktrees at once. Lists any dirty
 * worktrees by name, exposes uniform delete options, and emits `confirm` with
 * the chosen options. The actual deletion + progress is handled by the parent
 * via the shared OperationProgressPanel.
 */
import { ref, computed, watch, onScopeDispose } from 'vue'
import type { Worktree, CheckState } from '../types'
import { SButton, SModal, SCheckbox } from '@stuntrocket/ui'
import { useWt } from '../composables'

const props = defineProps<{
  isOpen: boolean
  worktrees: Worktree[]
  repoName: string
}>()

const emit = defineEmits<{
  close: []
  confirm: [targets: string[], options: { deleteBranch: boolean; dropDb: boolean; skipBackup: boolean; keepIgnored: boolean }]
  deselect: [paths: string[]]
}>()

const keepIgnored = ref(false)
const deleteBranch = ref(false)
const dropDatabase = ref(false)
const skipBackup = ref(false)

const count = computed(() => props.worktrees.length)
const dirtyWorktrees = computed(() => props.worktrees.filter((w) => w.dirty))

const wtApi = useWt()
const target = (w: Worktree) => w.branch || w.path
const verdicts = ref(new Map<string, { state: CheckState; reason: string }>())
const ready = computed(() => props.worktrees.filter(w => verdicts.value.get(w.path)?.state === 'clear'))
const skipped = computed(() => props.worktrees.filter(w => verdicts.value.has(w.path) && verdicts.value.get(w.path)?.state !== 'clear'))
const active = ref(new Set<string>())
// Count only rows still listed: a deselected row's verdict stays in the map.
const checked = computed(() => props.worktrees.filter(w => verdicts.value.has(w.path)).length)
const checking = ref(false)
let run = 0
// Workers of the last started run; superseded workers stop after their in-flight check.
let settled: Promise<unknown> | null = null

async function runPreflight() {
  const current = ++run
  verdicts.value = new Map()
  active.value = new Set()
  checking.value = props.isOpen && count.value > 0
  if (!checking.value) return
  // Wait for superseded scans so option toggles never pile up removal-check processes.
  if (settled) {
    await settled
    if (current !== run) return
  }

  const queue = props.worktrees.values()
  const repo = props.repoName
  const options = [deleteBranch.value, dropDatabase.value, undefined, dropDatabase.value && skipBackup.value, keepIgnored.value] as const
  async function checkNext() {
    for (const w of queue) {
      active.value.add(w.path)
      let state: CheckState = 'unknown'
      let reason = 'The safety check returned no result.'
      try {
        const result = await wtApi.getRemovalPreflight(repo, target(w), ...options)
        if (result) {
          // Read the checks before trusting the verdict: a malformed reply must stay 'unknown'.
          reason = result.checks.filter(c => c.state !== 'clear')
            .map(c => [c.label, c.message].filter(Boolean).join(' — ')).join('\n') || result.verdict
          // A clear verdict beside a failed check is contradictory, so it is not trusted.
          state = result.verdict === 'clear' && result.checks.some(c => c.state !== 'clear') ? 'unknown' : result.verdict
        }
      } catch (e) {
        const error = wtApi.toWtError(e)
        reason = error.code === 'TIMEOUT' ? 'The check took longer than a minute. Choose Check again to retry.' : error.message
      }
      if (current !== run) return
      active.value.delete(w.path)
      verdicts.value.set(w.path, { state, reason })
    }
  }
  const workers = Promise.all(Array.from({ length: Math.min(3, count.value) }, checkNext))
  settled = workers
  await workers
  if (settled === workers) settled = null
  if (current === run) checking.value = false
}

watch(() => props.isOpen, open => {
  if (open) {
    keepIgnored.value = false
    deleteBranch.value = false
    dropDatabase.value = false
    skipBackup.value = false
  }
})

watch([() => props.isOpen, () => props.repoName,
  deleteBranch, dropDatabase, skipBackup, keepIgnored], runPreflight, { immediate: true })
// A background refresh replaces the row objects even when the selection is identical,
// and deselecting rows keeps the other verdicts; only a new or changed row needs a fresh check.
watch(() => props.worktrees.map(w => JSON.stringify([w.path, w.branch])).sort(), (now, before) => {
  if (props.isOpen && now.some(row => !before.includes(row))) runPreflight()
})
onScopeDispose(() => { run++ })

function handleConfirm() {
  if (!ready.value.length) return
  emit('confirm', ready.value.map(target), {
    keepIgnored: keepIgnored.value,
    deleteBranch: deleteBranch.value,
    dropDb: dropDatabase.value,
    skipBackup: dropDatabase.value && skipBackup.value,
  })
}
</script>

<template>
  <SModal :open="isOpen" max-width="max-w-md" @close="emit('close')">
    <template #header>
      <div class="flex items-center gap-3">
        <div class="text-danger">
          <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          </svg>
        </div>
        <h3 class="text-[14px] font-semibold tracking-tight text-text-primary">
          Delete {{ count }} worktree{{ count === 1 ? '' : 's' }}
        </h3>
      </div>
    </template>

    <div class="space-y-5">
      <div class="space-y-1">
        <p class="text-text-secondary text-sm leading-relaxed">
          Only folders marked ready will be deleted. This cannot be undone.
          {{ deleteBranch ? 'Their local branches will also be requested for deletion.' : 'Their branches will be kept.' }}
        </p>
      </div>

      <div class="p-3 rounded-lg bg-surface-overlay/50 space-y-2" data-testid="batch-preflight">
        <p role="status" class="text-sm text-text-primary">
          Checked {{ checked }} of {{ count }} · {{ ready.length }} ready
        </p>
        <p v-if="checking" class="text-xs text-text-muted">
          Checking local files (including ignored files), commits, locks, active sessions, the current site, branch protection and database settings.
        </p>
        <ul class="max-h-48 overflow-y-auto text-xs space-y-1" data-testid="batch-targets">
          <li v-for="wt in worktrees" :key="wt.path" class="break-words">
            <div v-if="skipped.includes(wt)" class="flex items-start gap-2">
              <details class="flex-1 min-w-0">
                <summary class="cursor-pointer text-warning">{{ target(wt) }} · {{ verdicts.get(wt.path)?.state === 'unknown' ? 'Could not check' : 'Blocked' }}</summary>
                <p class="text-text-muted">{{ wt.path }}</p>
                <p class="text-text-secondary whitespace-pre-wrap">{{ verdicts.get(wt.path)?.reason }}</p>
              </details>
              <SButton variant="ghost" size="sm" :aria-label="`Deselect ${target(wt)}`" @click="emit('deselect', [wt.path])">Deselect</SButton>
            </div>
            <span v-else class="text-text-secondary" :title="wt.path">
              {{ target(wt) }} · {{ verdicts.has(wt.path) ? 'Ready' : active.has(wt.path) ? 'Checking…' : 'Pending' }}
            </span>
          </li>
        </ul>
        <p v-if="skipped.length" class="text-xs text-text-muted">
          Expand a row to see why Grove skipped it, or deselect it.
        </p>
        <div v-if="skipped.length" class="flex gap-2">
          <SButton v-if="!checking" variant="ghost" @click="runPreflight">Check again</SButton>
          <SButton variant="ghost" data-testid="batch-deselect-skipped" @click="emit('deselect', skipped.map(w => w.path))">
            Deselect {{ skipped.length }} skipped
          </SButton>
        </div>
      </div>

      <!-- Dirty warning -->
      <div v-if="dirtyWorktrees.length > 0" class="p-3 bg-warning-muted rounded-lg border border-warning/20">
        <div class="flex items-start gap-2">
          <svg class="w-4 h-4 text-warning flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <div>
            <p class="text-warning text-sm font-medium">
              {{ dirtyWorktrees.length }} with uncommitted changes
            </p>
            <p class="text-warning/80 text-xs">Uncommitted changes block removal; these will be refused.</p>
            <ul class="text-warning/80 text-xs mt-1 space-y-0.5">
              <li v-for="wt in dirtyWorktrees" :key="wt.path" class="font-mono truncate">{{ wt.branch }}</li>
            </ul>
          </div>
        </div>
      </div>

      <!-- Options (applied to every selected worktree) -->
      <div class="space-y-3 pt-1">
        <SCheckbox
          v-model="deleteBranch"
          label="Also delete the branches"
          description="Off by default. Applies to the ready worktrees only."
        />
        <SCheckbox
          v-model="dropDatabase"
          label="Drop associated databases"
          description="Asks the removal hooks to drop each worktree's database"
        />
        <Transition
          enter-active-class="transition ease-out duration-150"
          enter-from-class="opacity-0 -translate-y-1"
          enter-to-class="opacity-100 translate-y-0"
          leave-active-class="transition ease-in duration-100"
          leave-from-class="opacity-100 translate-y-0"
          leave-to-class="opacity-0 -translate-y-1"
        >
          <div v-if="dropDatabase" class="ml-7">
            <SCheckbox
              v-model="skipBackup"
              label="Skip database backup"
              description="Delete without creating a backup (dangerous)"
              danger
            />
          </div>
        </Transition>
        <SCheckbox
          v-model="keepIgnored"
          label="Keep ignored files in a recovery archive"
          description="Allow removal when only ignored files remain. Grove compresses them in ~/.grove/recovery/ignored before deleting."
        />
      </div>
    </div>

    <template #footer>
      <div class="flex items-center justify-end gap-3">
        <SButton variant="ghost" @click="emit('close')">Cancel</SButton>
        <SButton variant="danger" data-testid="batch-delete-confirm" :disabled="!ready.length" @click="handleConfirm">
          Delete {{ ready.length }} ready
        </SButton>
      </div>
    </template>
  </SModal>
</template>
