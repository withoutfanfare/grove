import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import type {
  Config,
  ConfigLayer,
  ConfigFileMeta,
  ConfigFileContents,
  ConfigKeyUpdate,
  WtError,
} from '../types';
import { isWtError } from '../types';

export const useRepoConfigStore = defineStore('repoConfig', () => {
  // State
  // No prototype, so a repository named like an Object method ("constructor") has no rules until loaded.
  const protectedBranches = ref<Record<string, string[]>>(Object.create(null));
  let lastRead = 0;
  const latestByRepo = new Map<string, object>();
  const effectiveConfig = ref<Config | null>(null);
  const configFiles = ref<ConfigFileMeta[]>([]);
  const openFile = ref<ConfigFileContents | null>(null);
  const loading = ref(false);
  const saving = ref(false);
  const error = ref<WtError | null>(null);

  // Getters
  const hasConfig = computed(() => effectiveConfig.value !== null);

  const globalConfig = computed(() => 
    configFiles.value.find(f => f.layer === 'global')
  );

  const projectConfig = computed(() =>
    configFiles.value.find(f => f.layer === 'project')
  );

  const repoConfig = computed(() =>
    configFiles.value.find(f => f.layer === 'repo')
  );

  // Actions
  async function loadEffectiveConfig(repoName?: string): Promise<void> {
    const read = ++lastRead;
    const token = {};
    if (repoName) latestByRepo.set(repoName, token);
    effectiveConfig.value = null;
    loading.value = true;
    error.value = null;
    try {
      const config = await invoke<Config>('get_config', {
        repoName: repoName ?? null,
      });
      if (repoName && latestByRepo.get(repoName) === token) {
        if (config?.protected_branches) protectedBranches.value[repoName] = config.protected_branches;
        else delete protectedBranches.value[repoName];
      }
      if (read === lastRead) effectiveConfig.value = config;
    } catch (e) {
      if (repoName && latestByRepo.get(repoName) === token) delete protectedBranches.value[repoName];
      if (read === lastRead) error.value = isWtError(e) ? e : { code: 'UNKNOWN', message: String(e) };
      throw e;
    } finally {
      if (read === lastRead) loading.value = false;
    }
  }

  /** A global or project edit can change any repository's rules: re-read every one read so far, including failed or in-flight reads. */
  async function reloadProtectedBranches(): Promise<void> {
    await Promise.all([...new Set([...Object.keys(protectedBranches.value), ...latestByRepo.keys()])].map(async (repoName) => {
      const token = {};
      latestByRepo.set(repoName, token);
      const config = await invoke<Config>('get_config', { repoName }).catch(() => undefined);
      if (latestByRepo.get(repoName) !== token) return;
      // A failed read leaves the rules unavailable, which blocks selection, as loadEffectiveConfig does.
      if (config?.protected_branches) protectedBranches.value[repoName] = config.protected_branches;
      else delete protectedBranches.value[repoName];
    }));
  }

  async function loadConfigFiles(repoName?: string): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      configFiles.value = await invoke<ConfigFileMeta[]>('get_config_files', {
        repoName: repoName ?? null,
      });
    } catch (e) {
      error.value = isWtError(e) ? e : { code: 'UNKNOWN', message: String(e) };
      throw e;
    } finally {
      loading.value = false;
    }
  }

  async function openConfigFile(layer: ConfigLayer, repoName?: string): Promise<ConfigFileContents> {
    loading.value = true;
    error.value = null;
    try {
      const contents = await invoke<ConfigFileContents>('read_config_file', {
        layer,
        repoName: repoName ?? null,
      });
      openFile.value = contents;
      return contents;
    } catch (e) {
      error.value = isWtError(e) ? e : { code: 'UNKNOWN', message: String(e) };
      throw e;
    } finally {
      loading.value = false;
    }
  }

  async function saveConfigFile(
    layer: ConfigLayer,
    content: string,
    repoName?: string
  ): Promise<void> {
    saving.value = true;
    error.value = null;
    try {
      await invoke('write_config_file', {
        layer,
        repoName: repoName ?? null,
        content,
      });
      // Reload the file to get updated metadata
      await openConfigFile(layer, repoName);
      if (layer !== 'repo') await reloadProtectedBranches();
      // Also refresh the effective config (with repo context for proper resolution)
      await loadEffectiveConfig(repoName);
    } catch (e) {
      error.value = isWtError(e) ? e : { code: 'UNKNOWN', message: String(e) };
      throw e;
    } finally {
      saving.value = false;
    }
  }

  async function updateConfigKeys(
    layer: ConfigLayer,
    updates: ConfigKeyUpdate[],
    repoName?: string
  ): Promise<ConfigFileContents> {
    saving.value = true;
    error.value = null;
    try {
      const contents = await invoke<ConfigFileContents>('update_config_keys', {
        layer,
        repoName: repoName ?? null,
        updates,
      });
      openFile.value = contents;
      if (layer !== 'repo') await reloadProtectedBranches();
      // Also refresh the effective config (with repo context for proper resolution)
      await loadEffectiveConfig(repoName);
      return contents;
    } catch (e) {
      error.value = isWtError(e) ? e : { code: 'UNKNOWN', message: String(e) };
      throw e;
    } finally {
      saving.value = false;
    }
  }

  function closeFile(): void {
    openFile.value = null;
  }

  function clearError(): void {
    error.value = null;
  }

  function reset(): void {
    lastRead++;
    latestByRepo.clear();
    protectedBranches.value = Object.create(null);
    effectiveConfig.value = null;
    configFiles.value = [];
    openFile.value = null;
    loading.value = false;
    saving.value = false;
    error.value = null;
  }

  return {
    // State
    effectiveConfig,
    protectedBranches,
    configFiles,
    openFile,
    loading,
    saving,
    error,
    // Getters
    hasConfig,
    globalConfig,
    projectConfig,
    repoConfig,
    // Actions
    loadEffectiveConfig,
    reloadProtectedBranches,
    loadConfigFiles,
    openConfigFile,
    saveConfigFile,
    updateConfigKeys,
    closeFile,
    clearError,
    reset,
  };
});
