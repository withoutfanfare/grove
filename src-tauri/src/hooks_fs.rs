// Lifecycle hook file operations for wt hook management
//
// This module handles reading, writing, and managing wt lifecycle hooks.
// Hooks are shell scripts that run at various points in the worktree lifecycle:
// pre-add, post-add, post-pull, post-switch, post-sync, pre-rm, post-rm.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::fs_safety::{
    canonicalise_existing, delete_file, get_file_meta,
    get_wt_config_dir, read_text_file, validate_hook_filename, write_text_file_atomic,
};
use crate::types::WtError;

// ============================================================================
// Types
// ============================================================================

/// Lifecycle hook event types.
///
/// These correspond to the different phases of worktree operations
/// where hooks can be executed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HookEvent {
    /// Runs before creating a worktree
    PreAdd,
    /// Runs after creating a worktree
    PostAdd,
    /// Runs after pulling changes
    PostPull,
    /// Runs after switching worktrees
    PostSwitch,
    /// Runs after syncing (rebasing) a worktree
    PostSync,
    /// Runs before removing a worktree
    PreRm,
    /// Runs after removing a worktree
    PostRm,
}

impl HookEvent {
    /// Get the directory/file name for this hook event.
    pub fn as_str(&self) -> &'static str {
        match self {
            HookEvent::PreAdd => "pre-add",
            HookEvent::PostAdd => "post-add",
            HookEvent::PostPull => "post-pull",
            HookEvent::PostSwitch => "post-switch",
            HookEvent::PostSync => "post-sync",
            HookEvent::PreRm => "pre-rm",
            HookEvent::PostRm => "post-rm",
        }
    }

    /// Get all hook events in execution order.
    pub fn all() -> &'static [HookEvent] {
        &[
            HookEvent::PreAdd,
            HookEvent::PostAdd,
            HookEvent::PostPull,
            HookEvent::PostSwitch,
            HookEvent::PostSync,
            HookEvent::PreRm,
            HookEvent::PostRm,
        ]
    }
}

impl std::fmt::Display for HookEvent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.as_str())
    }
}

/// Scope of a hook script.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HookScope {
    /// Single hook file (e.g., post-add)
    Single,
    /// Global .d directory script (e.g., post-add.d/01-setup.sh)
    GlobalD,
    /// Repo-specific .d directory script (e.g., post-add.d/myrepo/01-setup.sh)
    RepoD,
}

impl std::fmt::Display for HookScope {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HookScope::Single => write!(f, "single"),
            HookScope::GlobalD => write!(f, "global.d"),
            HookScope::RepoD => write!(f, "repo.d"),
        }
    }
}

/// Security status of a hook script.
///
/// Mirrors the security checks performed by wt's `verify_hook_security` function.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HookSecurity {
    /// Whether the hook is owned by the current user (Unix only)
    pub owned_by_current_user: Option<bool>,
    /// Whether the hook is world-writable (security risk)
    pub world_writable: Option<bool>,
    /// Whether the hook has the executable bit set
    pub executable: bool,
    /// Whether wt would allow this hook to run
    pub allowed_to_run: bool,
    /// Reason if the hook is blocked from running
    pub blocked_reason: Option<String>,
}

/// Metadata about a hook script.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HookScriptMeta {
    /// Which event this hook runs on
    pub event: HookEvent,
    /// Scope of the hook (single, global.d, repo.d)
    pub scope: HookScope,
    /// Repository name (only for RepoD scope)
    pub repo: Option<String>,
    /// Filename of the hook script
    pub name: String,
    /// Full path to the hook script
    pub path: String,
    /// Whether the hook is a symlink
    pub is_symlink: bool,
    /// Target path if the hook is a symlink
    pub symlink_target: Option<String>,
    /// Key for stable sorting (filename-based)
    pub order_key: String,
    /// Security status
    pub security: HookSecurity,
}

/// Full contents of a hook script.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HookScriptContents {
    /// Hook metadata
    pub meta: HookScriptMeta,
    /// Script contents
    pub content: String,
}

// ============================================================================
// Hooks Directory Resolution
// ============================================================================

/// Get the hooks directory path.
///
/// Checks in order:
/// 1. GROVE_HOOKS_DIR environment variable
/// 2. ~/.grove/hooks (default)
pub fn get_hooks_dir(config_hooks_dir: Option<&str>) -> Result<PathBuf, WtError> {
    let dir = match config_hooks_dir.filter(|dir| !dir.is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => std::env::var_os("GROVE_HOOKS_DIR").filter(|dir| !dir.is_empty())
            .map(PathBuf::from).unwrap_or(get_wt_config_dir()?.join("hooks")),
    };
    if dir.exists() {
        dir.canonicalize().map_err(|e| WtError::new("IO_ERROR", e.to_string()))
    } else {
        Ok(dir)
    }
}

// ============================================================================
// Security Checks
// ============================================================================

/// Check the security status of a hook script.
///
/// This mirrors the security checks in wt's `verify_hook_security` function.
#[cfg(unix)]
fn check_hook_security(path: &Path) -> HookSecurity {
    use std::os::unix::fs::MetadataExt;

    let metadata = match fs::metadata(path) {
        Ok(m) => m,
        Err(_) => {
            return HookSecurity {
                owned_by_current_user: None,
                world_writable: None,
                executable: false,
                allowed_to_run: false,
                blocked_reason: Some("Cannot read file metadata".to_string()),
            };
        }
    };

    let mode = metadata.permissions().mode();
    let executable = mode & 0o111 != 0;
    let world_writable = mode & 0o002 != 0;

    // Check ownership
    // SAFETY: getuid() is always safe to call
    let current_uid = unsafe { libc::getuid() };
    let file_uid = metadata.uid();
    let owned_by_current_user = current_uid == file_uid;

    // Determine if allowed to run
    let (allowed_to_run, blocked_reason) = if !executable {
        (false, Some("Hook is not executable".to_string()))
    } else if world_writable {
        (false, Some("Hook is world-writable (security risk)".to_string()))
    } else if !owned_by_current_user && file_uid != 0 {
        (false, Some("Hook is not owned by current user or root".to_string()))
    } else {
        (true, None)
    };

    HookSecurity {
        owned_by_current_user: Some(owned_by_current_user),
        world_writable: Some(world_writable),
        executable,
        allowed_to_run,
        blocked_reason,
    }
}

#[cfg(not(unix))]
fn check_hook_security(path: &Path) -> HookSecurity {
    // On non-Unix, we can only check if the file exists
    let executable = path.exists();
    
    HookSecurity {
        owned_by_current_user: None,
        world_writable: None,
        executable,
        allowed_to_run: executable,
        blocked_reason: if executable { None } else { Some("File does not exist".to_string()) },
    }
}

// ============================================================================
// Hook Listing
// ============================================================================

/// List all hooks for a given event.
fn list_hooks_for_event(
    hooks_dir: &Path,
    event: HookEvent,
    repo_name: Option<&str>,
) -> Vec<HookScriptMeta> {
    let mut hooks = Vec::new();
    let event_name = event.as_str();

    // 1. Single hook (e.g., post-add)
    let single_path = hooks_dir.join(event_name);
    if single_path.exists() && single_path.is_file() {
        if let Some(meta) = create_hook_meta(&single_path, event, HookScope::Single, None) {
            hooks.push(meta);
        }
    }

    // 2. Global .d scripts (e.g., post-add.d/*)
    let global_d_path = hooks_dir.join(format!("{}.d", event_name));
    if global_d_path.exists() && global_d_path.is_dir() {
        if let Ok(entries) = fs::read_dir(&global_d_path) {
            for entry in entries.flatten() {
                let path = entry.path();
                // Skip directories (they might be repo-specific subdirs)
                if path.is_file() && !should_exclude_hook_file(&path) {
                    if let Some(meta) = create_hook_meta(&path, event, HookScope::GlobalD, None) {
                        hooks.push(meta);
                    }
                }
            }
        }
    }

    // 3. Repo-specific .d scripts (e.g., post-add.d/myrepo/*)
    if let Some(repo) = repo_name {
        let repo_d_path = global_d_path.join(repo);
        if repo_d_path.exists() && repo_d_path.is_dir() {
            if let Ok(entries) = fs::read_dir(&repo_d_path) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_file() && !should_exclude_hook_file(&path) {
                        if let Some(meta) = create_hook_meta(&path, event, HookScope::RepoD, Some(repo.to_string())) {
                            hooks.push(meta);
                        }
                    }
                }
            }
        }
    }

    // Sort by order_key (filename) for consistent ordering
    hooks.sort_by(|a, b| a.order_key.cmp(&b.order_key));

    hooks
}

/// Create hook metadata from a file path.
/// Check if a filename should be excluded from hook listings.
/// Excludes hidden files (starting with .), backup files, and system files.
fn should_exclude_hook_file(path: &Path) -> bool {
    let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
        return true;
    };
    
    // Exclude hidden files (starting with .)
    if file_name.starts_with('.') {
        return true;
    }
    
    // Exclude backup files
    if file_name.ends_with('~') || file_name.ends_with(".bak") || file_name.ends_with(".swp") {
        return true;
    }
    
    // Exclude common editor temp files
    if file_name.starts_with('#') && file_name.ends_with('#') {
        return true;
    }
    
    false
}

fn create_hook_meta(
    path: &Path,
    event: HookEvent,
    scope: HookScope,
    repo: Option<String>,
) -> Option<HookScriptMeta> {
    let name = path.file_name()?.to_string_lossy().to_string();
    let file_meta = get_file_meta(path);
    let security = check_hook_security(path);

    Some(HookScriptMeta {
        event,
        scope,
        repo,
        name: name.clone(),
        path: path.to_string_lossy().to_string(),
        is_symlink: file_meta.is_symlink,
        symlink_target: file_meta.symlink_target,
        order_key: name,
        security,
    })
}

/// List all hooks, optionally filtered by repository.
pub fn list_hooks(
    hooks_dir: Option<&str>,
    repo_name: Option<&str>,
) -> Result<Vec<HookScriptMeta>, WtError> {
    if let Some(repo) = repo_name { crate::wt::validate_repo_name(repo)?; }
    let dir = get_hooks_dir(hooks_dir)?;
    
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut all_hooks = Vec::new();

    for event in HookEvent::all() {
        let event_hooks = list_hooks_for_event(&dir, *event, repo_name);
        all_hooks.extend(event_hooks);
    }

    Ok(all_hooks)
}

// ============================================================================
// Hook CRUD Operations
// ============================================================================

/// Read a hook script's contents.
pub fn read_hook(path: &str, hooks_dir: Option<&str>) -> Result<HookScriptContents, WtError> {
    let (canonical, target, event, scope, repo) = resolve_hook(path, hooks_dir, false)?;

    
    let name = canonical
        .file_name()
        .ok_or_else(|| WtError::new("INVALID_PATH", "Path has no filename"))?
        .to_string_lossy()
        .to_string();

    let file_meta = get_file_meta(&canonical);
    let security = check_hook_security(&canonical);
    let content = read_text_file(&target)?;

    Ok(HookScriptContents {
        meta: HookScriptMeta {
            event,
            scope,
            repo,
            name: name.clone(),
            path: canonical.to_string_lossy().to_string(),
            is_symlink: file_meta.is_symlink,
            symlink_target: file_meta.symlink_target,
            order_key: name,
            security,
        },
        content,
    })
}

/// Resolve and classify an existing script under the configured hooks directory.
///
/// Returns the hook's own path (a link stays a link, so rename and delete act on it)
/// and the file it resolves to (where edits are written). Both must stay under the root,
/// except with `link_only` (delete, rename), which touch only the hook's own entry.
fn resolve_hook(path: &str, hooks_dir: Option<&str>, link_only: bool) -> Result<(PathBuf, PathBuf, HookEvent, HookScope, Option<String>), WtError> {
    let root = get_hooks_dir(hooks_dir)?;
    let given = Path::new(path);
    let name = given.file_name().ok_or_else(|| WtError::new("INVALID_PATH", "Path has no filename"))?;
    let parent = given.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let hook = canonicalise_existing(&parent.to_string_lossy())?.join(name);
    let outside = || WtError::new("PERMISSION_DENIED", "File is outside the configured hooks directory");
    let (target, is_hook_file) = if link_only {
        let meta = fs::symlink_metadata(&hook).map_err(|e| WtError::new("INVALID_PATH", e.to_string()))?;
        (hook.clone(), meta.is_file() || meta.file_type().is_symlink())
    } else {
        let target = canonicalise_existing(path)?;
        target.strip_prefix(&root).map_err(|_| outside())?;
        let is_file = target.is_file();
        (target, is_file)
    };
    let relative = hook.strip_prefix(&root).map_err(|_| outside())?;
    let parts: Vec<_> = relative.iter().map(|part| part.to_str().unwrap_or("")).collect();
    if is_hook_file && !should_exclude_hook_file(&hook) {
        for &event in HookEvent::all() {
            let group = format!("{}.d", event.as_str());
            match parts.as_slice() {
                [single] if *single == event.as_str() => return Ok((hook, target, event, HookScope::Single, None)),
                [dir, _] if *dir == group => return Ok((hook, target, event, HookScope::GlobalD, None)),
                [dir, repo, _] if *dir == group => {
                    crate::wt::validate_repo_name(repo)?;
                    let repo = (*repo).to_string();
                    return Ok((hook, target, event, HookScope::RepoD, Some(repo)));
                }
                _ => {}
            }
        }
    }
    Err(WtError::new("INVALID_PATH", "File is not a lifecycle hook"))
}

/// Write a hook script.
pub fn write_hook(
    path: &str,
    content: &str,
    hooks_dir: Option<&str>,
) -> Result<(), WtError> {
    let (_, target, ..) = resolve_hook(path, hooks_dir, false)?;

    // Keep the hook's current permissions, so editing a disabled hook does not re-enable it;
    // a symlinked hook keeps its link
    let mode = fs::metadata(&target).map(|m| m.permissions().mode() & 0o777).unwrap_or(0o755);
    write_text_file_atomic(&target, content, mode, true)?;

    Ok(())
}

/// Create a new hook script.
pub fn create_hook(
    hooks_dir: Option<&str>,
    event: HookEvent,
    scope: HookScope,
    repo_name: Option<&str>,
    file_name: &str,
    content: &str,
) -> Result<HookScriptMeta, WtError> {
    let dir = get_hooks_dir(hooks_dir)?;
    
    // Validate filename
    let is_d_script = matches!(scope, HookScope::GlobalD | HookScope::RepoD);
    validate_hook_filename(file_name, is_d_script)?;

    // Build the path
    let path = match scope {
        HookScope::Single => dir.join(event.as_str()),
        HookScope::GlobalD => dir.join(format!("{}.d", event.as_str())).join(file_name),
        HookScope::RepoD => {
            let repo = repo_name.ok_or_else(|| {
                WtError::new("INVALID_INPUT", "Repository name required for repo-specific hooks")
            })?;
            crate::wt::validate_repo_name(repo)?;
            dir.join(format!("{}.d", event.as_str())).join(repo).join(file_name)
        }
    };

    // Check if file already exists
    if path.exists() {
        return Err(WtError::new(
            "ALREADY_EXISTS",
            format!("Hook already exists: {}", path.display()),
        ));
    }

    let io_error = |e: std::io::Error| WtError::new("IO_ERROR", e.to_string());
    fs::create_dir_all(&dir).map_err(io_error)?;
    let root = dir.canonicalize().map_err(io_error)?;
    let mut parent = root.clone();
    for part in path.parent().unwrap().strip_prefix(&dir).unwrap() {
        parent.push(part);
        match fs::create_dir(&parent) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(io_error(e)),
        }
        // A linked event folder would hide the hook from the editor, which classifies by real location.
        if parent.canonicalize().map_err(io_error)? != parent {
            return Err(WtError::new("INVALID_PATH", "This hook folder is a link, so Grove could not manage a hook created in it"));
        }
    }
    let path = parent.join(path.file_name().unwrap());

    // Write the hook with executable permissions
    write_text_file_atomic(&path, content, 0o755, false)?;

    log::info!("Created hook: {} (scope: {}, event: {})", path.display(), scope, event);

    // Return the new hook's metadata
    create_hook_meta(&path, event, scope, repo_name.map(|s| s.to_string()))
        .ok_or_else(|| WtError::new("IO_ERROR", "Failed to read created hook"))
}

/// Delete a hook script.
pub fn delete_hook(path: &str, hooks_dir: Option<&str>) -> Result<(), WtError> {
    let (canonical, ..) = resolve_hook(path, hooks_dir, true)?;

    delete_file(&canonical)
}

/// Rename a hook script (used for reordering .d scripts).
pub fn rename_hook(
    path: &str,
    new_file_name: &str,
    hooks_dir: Option<&str>,
) -> Result<HookScriptMeta, WtError> {
    let (canonical, _, event, scope, repo) = resolve_hook(path, hooks_dir, true)?;
    if scope == HookScope::Single {
        return Err(WtError::new("INVALID_INPUT", "A single lifecycle hook must keep its event name"));
    }

    // Determine if this is a .d script for validation
    let is_d_script = matches!(scope, HookScope::GlobalD | HookScope::RepoD);
    validate_hook_filename(new_file_name, is_d_script)?;

    // Build new path
    let new_path = canonical
        .parent()
        .ok_or_else(|| WtError::new("INVALID_PATH", "Path has no parent"))?
        .join(new_file_name);

    // Check if new path already exists
    if new_path.exists() {
        return Err(WtError::new(
            "ALREADY_EXISTS",
            format!("A hook with that name already exists: {}", new_path.display()),
        ));
    }

    // Rename the file
    fs::rename(&canonical, &new_path).map_err(|e| {
        WtError::new("IO_ERROR", format!("Failed to rename hook: {}", e))
    })?;

    // Return updated metadata
    create_hook_meta(&new_path, event, scope, repo)
        .ok_or_else(|| WtError::new("IO_ERROR", "Failed to read renamed hook"))
}

/// Set or clear the executable bit on a hook.
#[cfg(unix)]
pub fn set_hook_executable(
    path: &str,
    executable: bool,
    hooks_dir: Option<&str>,
) -> Result<HookScriptMeta, WtError> {
    let (canonical, target, event, scope, repo) = resolve_hook(path, hooks_dir, false)?;

    // Read and change the mode through one handle opened without following links, so a file
    // swapped for a symlink since the check is refused rather than having its target changed.
    use std::os::unix::fs::OpenOptionsExt;
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&target)
        .map_err(|e| WtError::new("IO_ERROR", format!("Failed to open hook: {}", e)))?;
    let metadata = file.metadata().map_err(|e| {
        WtError::new("IO_ERROR", format!("Failed to read file metadata: {}", e))
    })?;
    if !metadata.is_file() {
        return Err(WtError::new("INVALID_PATH", "File is not a lifecycle hook"));
    }

    let mut perms = metadata.permissions();
    let current_mode = perms.mode();

    let new_mode = if executable {
        // Add execute bits where there are read bits
        current_mode | ((current_mode & 0o444) >> 2)
    } else {
        // Remove all execute bits
        current_mode & !0o111
    };

    perms.set_mode(new_mode);
    file.set_permissions(perms).map_err(|e| {
        WtError::new("IO_ERROR", format!("Failed to set permissions: {}", e))
    })?;

    // Return updated metadata
    create_hook_meta(&canonical, event, scope, repo)
        .ok_or_else(|| WtError::new("IO_ERROR", "Failed to read hook after permission change"))
}

#[cfg(not(unix))]
pub fn set_hook_executable(
    path: &str,
    _executable: bool,
    hooks_dir: Option<&str>,
) -> Result<HookScriptMeta, WtError> {
    // On non-Unix, we can't change executable bit, just return current state
    let (canonical, _, event, scope, repo) = resolve_hook(path, hooks_dir, false)?;

    create_hook_meta(&canonical, event, scope, repo)
        .ok_or_else(|| WtError::new("IO_ERROR", "Failed to read hook"))
}

// ============================================================================
// Default Hook Templates
// ============================================================================

/// Get a default shebang and header for new hook scripts.
#[allow(dead_code)]
pub fn get_default_hook_template(event: HookEvent) -> String {
    format!(
        r#"#!/bin/bash
# {} hook
# This script runs {} a worktree is {}
#
# Available environment variables:
# - WT_REPO: Repository name
# - WT_BRANCH: Branch name
# - WT_PATH: Worktree path
# - WT_URL: Development URL (if configured)
# - WT_DB: Database name (if configured)

set -e

# Your hook code here
"#,
        event.as_str(),
        match event {
            HookEvent::PreAdd | HookEvent::PreRm => "before",
            _ => "after",
        },
        match event {
            HookEvent::PreAdd | HookEvent::PostAdd => "created",
            HookEvent::PreRm | HookEvent::PostRm => "removed",
            HookEvent::PostPull => "pulled",
            HookEvent::PostSwitch => "switched to",
            HookEvent::PostSync => "synced",
        }
    )
}

// ============================================================================
// Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_hook_location_is_preserved_before_first_use() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("custom-hooks");
        assert_eq!(get_hooks_dir(root.to_str()).unwrap(), root);
    }

    #[test]
    fn single_lifecycle_hook_keeps_its_event_name() {
        let dir = tempfile::tempdir().unwrap();
        let hook = dir.path().join("post-add");
        fs::write(&hook, "#!/bin/sh\n").unwrap();
        assert!(rename_hook(hook.to_str().unwrap(), "post-add.sh", dir.path().to_str()).is_err());
        assert!(hook.exists());
    }

    #[test]
    fn symlinked_hooks_edit_their_target_but_delete_only_the_link() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("scripts")).unwrap();
        fs::create_dir_all(root.join("post-add.d")).unwrap();
        let script = root.join("scripts/setup.sh");
        fs::write(&script, "original").unwrap();
        let link = root.join("post-add.d/01-setup");
        std::os::unix::fs::symlink(&script, &link).unwrap();
        let hooks = root.to_str();

        let read = read_hook(link.to_str().unwrap(), hooks).unwrap();
        assert!(read.meta.is_symlink);
        assert_eq!(read.meta.name, "01-setup");
        write_hook(link.to_str().unwrap(), "edited", hooks).unwrap();
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(&script).unwrap(), "edited");
        delete_hook(link.to_str().unwrap(), hooks).unwrap();
        assert!(!link.exists() && script.exists());

        let escape = outside.path().join("elsewhere.sh");
        fs::write(&escape, "outside").unwrap();
        std::os::unix::fs::symlink(&escape, &link).unwrap();
        assert!(write_hook(link.to_str().unwrap(), "edited", hooks).is_err());
        assert_eq!(fs::read_to_string(&escape).unwrap(), "outside");
        // Rename and delete touch only the link, so an outside or dangling target does not block them.
        let renamed = rename_hook(link.to_str().unwrap(), "02-setup", hooks).unwrap();
        let moved = root.join("post-add.d/02-setup");
        assert_eq!(renamed.name, "02-setup");
        delete_hook(moved.to_str().unwrap(), hooks).unwrap();
        assert!(moved.symlink_metadata().is_err() && escape.exists());
        std::os::unix::fs::symlink(outside.path().join("missing.sh"), &link).unwrap();
        delete_hook(link.to_str().unwrap(), hooks).unwrap();
        assert!(link.symlink_metadata().is_err());
    }

    #[test]
    fn linked_hook_folders_and_permission_changes_stay_on_checked_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("shared")).unwrap();
        std::os::unix::fs::symlink(root.join("shared"), root.join("post-add.d")).unwrap();
        let hooks = root.to_str();
        let refused = create_hook(hooks, HookEvent::PostAdd, HookScope::GlobalD, None, "01-setup.sh", "#!/bin/sh\n");
        assert_eq!(refused.unwrap_err().code, "INVALID_PATH");
        assert!(!root.join("shared/01-setup.sh").exists());

        fs::create_dir_all(root.join("post-rm.d")).unwrap();
        let script = root.join("shared/run.sh");
        fs::write(&script, "#!/bin/sh\n").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let link = root.join("post-rm.d/01-run");
        std::os::unix::fs::symlink(&script, &link).unwrap();
        set_hook_executable(link.to_str().unwrap(), false, hooks).unwrap();
        assert_eq!(fs::metadata(&script).unwrap().permissions().mode() & 0o777, 0o644);
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
    }

    #[test]
    fn editing_a_disabled_hook_keeps_it_disabled() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("post-add.d")).unwrap();
        let hook = dir.path().join("post-add.d/01-setup.sh");
        fs::write(&hook, "original").unwrap();
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o644)).unwrap();
        write_hook(hook.to_str().unwrap(), "edited", dir.path().to_str()).unwrap();
        assert_eq!(fs::read_to_string(&hook).unwrap(), "edited");
        assert_eq!(fs::metadata(&hook).unwrap().permissions().mode() & 0o777, 0o644);
    }

    #[test]
    fn only_registered_hook_shapes_are_editable() {
        let dir = tempfile::tempdir().unwrap();
        let note = dir.path().join("notes");
        fs::write(&note, "original").unwrap();
        assert!(write_hook(note.to_str().unwrap(), "edited", dir.path().to_str()).is_err());
        assert_eq!(fs::read_to_string(note).unwrap(), "original");
    }

    #[test]
    fn test_hook_event_as_str() {
        assert_eq!(HookEvent::PreAdd.as_str(), "pre-add");
        assert_eq!(HookEvent::PostAdd.as_str(), "post-add");
        assert_eq!(HookEvent::PostPull.as_str(), "post-pull");
        assert_eq!(HookEvent::PostSwitch.as_str(), "post-switch");
        assert_eq!(HookEvent::PostSync.as_str(), "post-sync");
        assert_eq!(HookEvent::PreRm.as_str(), "pre-rm");
        assert_eq!(HookEvent::PostRm.as_str(), "post-rm");
    }

    #[test]
    fn test_hook_scope_display() {
        assert_eq!(HookScope::Single.to_string(), "single");
        assert_eq!(HookScope::GlobalD.to_string(), "global.d");
        assert_eq!(HookScope::RepoD.to_string(), "repo.d");
    }

    #[test]
    fn test_default_hook_template() {
        let template = get_default_hook_template(HookEvent::PostAdd);
        assert!(template.starts_with("#!/bin/bash"));
        assert!(template.contains("post-add"));
        assert!(template.contains("WT_REPO"));
    }
}
