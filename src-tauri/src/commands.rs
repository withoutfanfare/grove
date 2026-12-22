// Tauri IPC command handlers
//
// These commands are callable from the Vue frontend via Tauri's invoke API.
// Each command wraps the grove CLI executor and returns typed results.

use std::path::PathBuf;
use std::process::Command;

use tauri::{command, Emitter, Manager};
use tokio::task::spawn_blocking;

use crate::operation_state;
use crate::types::{
    BranchesResult, ChangesResult, CloneResult, Config, CreateWorktreeResponse, HealthResult,
    LogResult, PrBranchInfo, PruneResult, PullAllResult, PullResult, RecentWorktree,
    RemoveSelectedResult, RemoveWorktreeResponse, RepairResult, Repository,
    ResumableOperationSummary, ServicesStatusResult, SyncResult, UnlockResult, Worktree, WorktreeLockResult, WtError,
};
use crate::wt;

// ============================================================================
// Input Validation
// ============================================================================

/// Validate and canonicalise a filesystem path.
///
/// Returns the canonical path if valid, or an error if:
/// - The path doesn't exist
/// - The path contains null bytes or shell metacharacters
/// - The path fails to canonicalise
fn validate_path(path: &str) -> Result<PathBuf, WtError> {
    // Check for null bytes and dangerous shell characters
    if path.contains('\0') {
        return Err(WtError::new("INVALID_PATH", "Path contains null bytes"));
    }

    // Check for shell metacharacters that could be used for injection
    let dangerous_chars = [
        ';', '&', '|', '$', '`', '(', ')', '{', '}', '<', '>', '\n', '\r',
    ];
    if path.chars().any(|c| dangerous_chars.contains(&c)) {
        return Err(WtError::new(
            "INVALID_PATH",
            "Path contains invalid characters",
        ));
    }

    let path_buf = PathBuf::from(path);

    // Canonicalise to resolve symlinks and .. components
    let canonical = path_buf.canonicalize().map_err(|e| {
        WtError::new(
            "INVALID_PATH",
            format!("Path does not exist or is not accessible: {}", e),
        )
    })?;

    Ok(canonical)
}

/// Validate a URL for opening in browser.
///
/// Only allows http:// and https:// URLs to prevent file:// or javascript: attacks.
fn validate_url(url: &str) -> Result<(), WtError> {
    let url_lower = url.to_lowercase();

    // Only allow HTTP and HTTPS protocols
    if !url_lower.starts_with("http://") && !url_lower.starts_with("https://") {
        return Err(WtError::new(
            "INVALID_URL",
            "Only HTTP and HTTPS URLs are allowed",
        ));
    }

    // Check for dangerous characters
    if url.contains('\0') || url.contains('\n') || url.contains('\r') {
        return Err(WtError::new(
            "INVALID_URL",
            "URL contains invalid characters",
        ));
    }

    Ok(())
}

/// Validate a template name to prevent path traversal attacks (H4).
///
/// Template names must:
/// - Not be empty
/// - Only contain alphanumeric characters, hyphens, and underscores
/// - Not start with a hyphen (flag injection)
/// - Not contain dots (path traversal prevention)
///
/// The restriction on dots is critical because template names might be used
/// to construct file paths. Allowing dots could enable attacks like:
/// - `../../../etc/passwd` - directory traversal
/// - `.hidden` - hidden file access
fn validate_template_name(name: &str) -> Result<(), WtError> {
    if name.is_empty() {
        return Err(WtError::new(
            "INVALID_INPUT",
            "Template name cannot be empty",
        ));
    }

    // Only allow alphanumeric, hyphens, and underscores - NO DOTS
    if !name
        .chars()
        .all(|c| c.is_alphanumeric() || c == '-' || c == '_')
    {
        return Err(WtError::new(
            "INVALID_INPUT",
            "Template name contains invalid characters. Only alphanumeric, hyphens, and underscores are allowed. Dots are not permitted to prevent path traversal.",
        ));
    }

    // Prevent flag injection
    if name.starts_with('-') {
        return Err(WtError::new(
            "INVALID_INPUT",
            "Template name cannot start with a hyphen",
        ));
    }

    Ok(())
}

// ============================================================================
// Repository and Worktree Commands
// ============================================================================

/// List all repositories managed by grove
///
/// Returns a list of repositories with their worktree counts.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('list_repositories')
#[command]
pub async fn list_repositories(app: tauri::AppHandle) -> Result<Vec<Repository>, WtError> {
    spawn_blocking(move || wt::get_repositories(&app))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

fn remember_list(repo: &str, rows: Vec<Worktree>) -> Vec<Worktree> {
    LISTED_PATHS.lock().unwrap_or_else(|e| e.into_inner())
        .insert(repo.into(), rows.iter().map(|w| w.path.clone()).collect());
    rows
}

lazy_static::lazy_static! {
    static ref LISTED_PATHS: std::sync::Mutex<std::collections::HashMap<String, Vec<String>>> = Default::default();
}

/// List worktrees for a given repository
///
/// Returns detailed information about each worktree including branch, status, and health.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('list_worktrees', { repoName: 'my-project' })
#[command(rename_all = "camelCase")]
pub async fn list_worktrees(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<Vec<Worktree>, WtError> {
    spawn_blocking(move || {
        let rows = wt::get_worktrees(&app, &repo_name)?;
        Ok(remember_list(&repo_name, rows))
    })
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Get status of worktrees in a repository
///
/// Returns the same information as list_worktrees (status is included in ls output).
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('get_worktree_status', { repoName: 'my-project' })
#[command(rename_all = "camelCase")]
pub async fn get_worktree_status(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<Vec<Worktree>, WtError> {
    list_worktrees(repo_name, app).await
}

/// Check if grove CLI is available
///
/// Callable from frontend as: invoke('check_wt_available')
#[command]
pub async fn check_wt_available(app: tauri::AppHandle) -> Result<bool, WtError> {
    let result = spawn_blocking(move || wt::is_wt_available(&app))
        .await.map_err(|error| WtError::spawn_error(error.to_string()))?;
    if let Err(ref error) = result {
        log::error!("Bundled CLI startup check failed [{}]: {}", error.code, error.message);
    }
    result
}

/// Get grove CLI version
///
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('get_wt_version')
#[command]
pub async fn get_wt_version(app: tauri::AppHandle) -> Result<String, WtError> {
    spawn_blocking(move || wt::get_version(&app))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

// ============================================================================
// System Integration Commands (Open in Editor/Terminal/Browser)
// ============================================================================

/// Get the application name for a given editor choice
fn get_editor_app(editor: &str) -> &'static str {
    match editor {
        "vscode" => "Visual Studio Code",
        "cursor" => "Cursor",
        "phpstorm" => "PhpStorm",
        "zed" => "Zed",
        "sublime" => "Sublime Text",
        "custom" => {
            // Custom path handling is done separately
            ""
        }
        // CLI editors are handled differently
        _ => "Visual Studio Code",
    }
}

/// Check if an editor is a CLI editor (runs in terminal)
fn is_cli_editor(editor: &str) -> bool {
    matches!(editor, "vim" | "nvim")
}

fn launch_application(command: &mut Command) -> Result<(), WtError> {
    let status = command.status().map_err(|e| WtError::new("OPEN_FAILED", e.to_string()))?;
    if !status.success() {
        return Err(WtError::new("OPEN_FAILED", format!("{} exited with {status}", command.get_program().to_string_lossy())));
    }
    Ok(())
}

/// Open a path in the configured code editor
///
/// Validates the path before opening to prevent path traversal attacks.
/// Callable from frontend as: invoke('open_in_editor', { path, editor, customEditorPath })
#[command]
pub async fn open_in_editor(
    path: String,
    editor: Option<String>,
    custom_editor_path: Option<String>,
) -> Result<(), WtError> {
    spawn_blocking(move || open_in_editor_blocking(path, editor, custom_editor_path)).await
        .map_err(|e| WtError::spawn_error(e.to_string()))?
}

fn open_in_editor_blocking(
    path: String,
    editor: Option<String>,
    custom_editor_path: Option<String>,
) -> Result<(), WtError> {
    let validated_path = validate_path(&path)?;
    let editor_choice = editor.unwrap_or_else(|| "vscode".to_string());

    #[cfg(target_os = "macos")]
    {
        // Handle CLI editors (vim, nvim) - open in terminal
        if is_cli_editor(&editor_choice) {
            let editor_cmd = if editor_choice == "nvim" {
                "nvim"
            } else {
                "vim"
            };
            let script = format!(
                r#"tell application "Terminal"
                    activate
                    do script "{} \"{}\""
                end tell"#,
                editor_cmd,
                validated_path.display()
            );
            return launch_application(Command::new("osascript").args(["-e", &script]));
        }

        // Handle custom editor path
        if editor_choice == "custom" {
            if let Some(custom_path) = custom_editor_path {
                return launch_application(Command::new("open").args(["-a", &custom_path]).arg(&validated_path));
            }
        }

        // Handle GUI editors
        let app_name = get_editor_app(&editor_choice);
        let result = Command::new("open")
            .args(["-a", app_name])
            .arg(&validated_path)
            .status();

        if let Ok(status) = result {
            if status.success() {
                return Ok(());
            }
        }

        launch_application(Command::new("open").arg(&validated_path))
    }

    #[cfg(target_os = "windows")]
    {
        let result = Command::new("cmd")
            .args(["/C", "code"])
            .arg(&validated_path)
            .status();

        if let Ok(status) = result {
            if status.success() {
                return Ok(());
            }
        }

        Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(&validated_path)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open in editor: {}", e)))?;

        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        let result = Command::new("code").arg(&validated_path).status();

        if let Ok(status) = result {
            if status.success() {
                return Ok(());
            }
        }

        Command::new("xdg-open")
            .arg(&validated_path)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open in editor: {}", e)))?;

        Ok(())
    }
}

/// Generate AppleScript for opening a terminal at a path
fn get_terminal_applescript(terminal: &str, path: &std::path::Path) -> String {
    let path_str = path.display();
    match terminal {
        "iterm2" => format!(
            r#"tell application "iTerm"
                activate
                create window with default profile
                tell current session of current window
                    write text "cd \"{}\" && clear"
                end tell
            end tell"#,
            path_str
        ),
        "warp" => format!(
            r#"tell application "Warp"
                activate
            end tell
            delay 0.5
            tell application "System Events"
                keystroke "t" using command down
                delay 0.2
                keystroke "cd \"{}\" && clear"
                keystroke return
            end tell"#,
            path_str
        ),
        "alacritty" => format!(
            r#"do shell script "open -a Alacritty --args --working-directory \"{}\""#,
            path_str
        ),
        "wezterm" => format!(
            r#"do shell script "open -a WezTerm --args start --cwd \"{}\""#,
            path_str
        ),
        _ => format!(
            r#"tell application "Terminal"
                activate
                do script "cd \"{}\" && clear"
            end tell"#,
            path_str
        ),
    }
}

/// Open a path in the configured terminal application
///
/// Uses platform-specific terminal application.
/// Validates the path before opening to prevent path traversal attacks.
/// Callable from frontend as: invoke('open_in_terminal', { path, terminal })
#[command]
pub async fn open_in_terminal(path: String, terminal: Option<String>) -> Result<(), WtError> {
    spawn_blocking(move || open_in_terminal_blocking(path, terminal)).await
        .map_err(|e| WtError::spawn_error(e.to_string()))?
}

fn open_in_terminal_blocking(path: String, terminal: Option<String>) -> Result<(), WtError> {
    let validated_path = validate_path(&path)?;
    let terminal_choice = terminal.unwrap_or_else(|| "terminal".to_string());

    #[cfg(target_os = "macos")]
    {
        let script = get_terminal_applescript(&terminal_choice, &validated_path);
        launch_application(Command::new("osascript").args(["-e", &script]))
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "cmd", "/K", "cd", "/D"])
            .arg(&validated_path)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open terminal: {}", e)))?;

        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        // M17: Try common terminal emulators and return error if none found
        // This provides clear feedback instead of silent failure
        let terminals = [
            ("gnome-terminal", vec!["--working-directory"]),
            ("konsole", vec!["--workdir"]),
            ("xfce4-terminal", vec!["--working-directory"]),
            ("xterm", vec!["-e", "cd"]),
        ];

        let mut last_error: Option<String> = None;

        for (term, args) in &terminals {
            let mut cmd = Command::new(term);
            for arg in args {
                cmd.arg(arg);
            }
            cmd.arg(&validated_path);

            match cmd.status() {
                Ok(status) if status.success() => return Ok(()),
                Ok(status) => {
                    last_error = Some(format!("{} exited with status: {}", term, status));
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    // Terminal not installed, try next
                    continue;
                }
                Err(e) => {
                    last_error = Some(format!("{} failed: {}", term, e));
                }
            }
        }

        Err(WtError::new(
            "TERMINAL_NOT_FOUND",
            format!(
                "No supported terminal emulator found. Please install one of: gnome-terminal, konsole, xfce4-terminal, or xterm. {}",
                last_error.map(|e| format!("Last error: {}", e)).unwrap_or_default()
            ),
        ))
    }
}


/// Get the application name for a Git client
fn get_git_client_app(client: &str) -> &'static str {
    match client {
        "gitkraken" => "GitKraken",
        "tower" => "Tower",
        "github-desktop" => "GitHub Desktop",
        "sourcetree" => "Sourcetree",
        "fork" => "Fork",
        "sublime-merge" => "Sublime Merge",
        _ => "",
    }
}

/// Open a path in the configured Git client application
///
/// Validates the path before opening to prevent path traversal attacks.
/// Callable from frontend as: invoke('open_in_git_client', { path, gitClient, customGitClientPath })
#[command]
pub async fn open_in_git_client(
    path: String,
    git_client: Option<String>,
    custom_git_client_path: Option<String>,
) -> Result<(), WtError> {
    spawn_blocking(move || open_in_git_client_blocking(path, git_client, custom_git_client_path)).await
        .map_err(|e| WtError::spawn_error(e.to_string()))?
}

fn open_in_git_client_blocking(
    path: String,
    git_client: Option<String>,
    custom_git_client_path: Option<String>,
) -> Result<(), WtError> {
    let validated_path = validate_path(&path)?;
    let client_choice = git_client.unwrap_or_else(|| "none".to_string());

    if client_choice == "none" {
        return Err(WtError::new(
            "NO_GIT_CLIENT",
            "No Git client configured. Please set a Git client in Settings.".to_string(),
        ));
    }

    #[cfg(target_os = "macos")]
    {
        // Handle custom Git client path
        if client_choice == "custom" {
            if let Some(custom_path) = custom_git_client_path {
                return launch_application(Command::new("open").args(["-a", &custom_path]).arg(&validated_path));
            } else {
                return Err(WtError::new(
                    "NO_CUSTOM_PATH",
                    "Custom Git client selected but no path configured.".to_string(),
                ));
            }
        }

        // Handle known Git clients
        let app_name = get_git_client_app(&client_choice);
        if app_name.is_empty() {
            return Err(WtError::new(
                "UNKNOWN_GIT_CLIENT",
                format!("Unknown Git client: {}", client_choice),
            ));
        }

        let result = Command::new("open")
            .args(["-a", app_name])
            .arg(&validated_path)
            .status();

        if let Ok(status) = result {
            if status.success() {
                return Ok(());
            }
        }

        Err(WtError::new(
            "OPEN_FAILED",
            format!("Failed to open {} - is it installed?", app_name),
        ))
    }

    #[cfg(target_os = "windows")]
    {
        // On Windows, try to open with the application
        let app_name = get_git_client_app(&client_choice);
        Command::new("cmd")
            .args(["/C", "start", "", app_name])
            .arg(&validated_path)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open Git client: {}", e)))?;
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        // On Linux, try common command names
        let cmd = match client_choice.as_str() {
            "gitkraken" => "gitkraken",
            "sublime-merge" => "smerge",
            _ => return Err(WtError::new("UNSUPPORTED", "Git client not supported on Linux".to_string())),
        };
        Command::new(cmd)
            .arg(&validated_path)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open Git client: {}", e)))?;
        Ok(())
    }
}

/// Open a URL in the default browser
///
/// Validates the URL to only allow HTTP/HTTPS protocols.
/// Callable from frontend as: invoke('open_in_browser', { url: 'https://example.test' })
#[command]
pub fn open_in_browser(url: String) -> Result<(), WtError> {
    validate_url(&url)?;

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&url)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open browser: {}", e)))?;

        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(&url)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open browser: {}", e)))?;

        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&url)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open browser: {}", e)))?;

        Ok(())
    }
}

/// Open a path in the file manager
///
/// Uses Finder on macOS, Explorer on Windows, or xdg-open on Linux.
/// Validates the path before opening to prevent path traversal attacks.
/// Callable from frontend as: invoke('open_in_finder', { path: '/path/to/worktree' })
#[command]
pub fn open_in_finder(path: String) -> Result<(), WtError> {
    let validated_path = validate_path(&path)?;

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R"])
            .arg(&validated_path)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open in Finder: {}", e)))?;

        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg("/select,")
            .arg(&validated_path)
            .status()
            .map_err(|e| {
                WtError::new("OPEN_FAILED", format!("Failed to open in Explorer: {}", e))
            })?;

        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        // L13: Explicitly handle None case for path parent
        // If the path has no parent (e.g., root path), open the path itself
        let path_to_open = match validated_path.parent() {
            Some(parent) if parent.as_os_str().is_empty() => &validated_path,
            Some(parent) => parent,
            None => &validated_path,
        };

        Command::new("xdg-open")
            .arg(path_to_open)
            .status()
            .map_err(|e| {
                WtError::new("OPEN_FAILED", format!("Failed to open file manager: {}", e))
            })?;

        Ok(())
    }
}

// ============================================================================
// Configuration Commands
// ============================================================================

/// Get the grove configuration with layered overrides.
///
/// Returns a structured Config object with grove configuration values.
/// When `repo_name` is provided, overlays project and repo config layers
/// on top of the CLI's global config, so "Resolved Values" reflects the
/// effective configuration for that repository.
///
/// Callable from frontend as: invoke('get_config', { repoName })
#[command(rename_all = "camelCase")]
pub async fn get_config(
    repo_name: Option<String>,
    app: tauri::AppHandle,
) -> Result<Config, WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        wt::get_config_for_repo(&handle, repo_name.as_deref())
    })
    .await
    .map_err(|e| WtError {
        code: "SPAWN_ERROR".to_string(),
        message: format!("Failed to spawn blocking task: {}", e),
    })?
}

// ============================================================================
// Worktree Management Commands
// ============================================================================

/// Create a new worktree
///
/// Creates a new worktree with the given branch name, optionally based on a specific branch.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('create_worktree', { repo, branch, base, template, force })
#[command]
pub async fn create_worktree(
    repo: String,
    branch: String,
    base: Option<String>,
    template: Option<String>,
    force: bool,
    app: tauri::AppHandle,
) -> Result<CreateWorktreeResponse, WtError> {
    // H4: Validate template name if provided (stricter than repo name validation)
    if let Some(ref t) = template {
        validate_template_name(t)?;
    }

    spawn_blocking(move || {
        let _guard = wt::CancellationToken::single()?;
        wt::create_worktree(
            &app,
            &repo,
            &branch,
            base.as_deref(),
            template.as_deref(),
            force,
        )
    })
    .await
    .map_err(|e| WtError {
        code: "SPAWN_ERROR".to_string(),
        message: format!("Failed to spawn background task: {}", e),
    })?
}

/// Remove a worktree
///
/// Removes a worktree with options to delete the branch and drop the database.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('remove_worktree', { repo, branch, deleteBranch, dropDb, skipBackup, force })
#[command(rename_all = "camelCase")]
pub async fn remove_worktree(
    repo: String,
    branch: String,
    delete_branch: bool,
    drop_db: bool,
    skip_backup: bool,
    keep_ignored: Option<bool>,
    force: bool,
    app: tauri::AppHandle,
) -> Result<RemoveWorktreeResponse, WtError> {
    spawn_blocking(move || {
        let _guard = wt::CancellationToken::single()?;
        wt::remove_worktree(
            &app,
            &repo,
            &branch,
            delete_branch,
            drop_db,
            skip_backup,
            keep_ignored.unwrap_or(false),
            force,
        )
    })
    .await
    .map_err(|e| WtError {
        code: "SPAWN_ERROR".to_string(),
        message: format!("Failed to spawn background task: {}", e),
    })?
}

/// Pull changes for a worktree
///
/// Pulls the latest changes and rebases the worktree.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('pull_worktree', { repo, branch })
#[command]
pub async fn pull_worktree(
    repo: String,
    branch: String,
    app: tauri::AppHandle,
) -> Result<PullResult, WtError> {
    spawn_blocking(move || {
        let _guard = wt::CancellationToken::single()?;
        wt::pull_worktree(&app, &repo, &branch)
    })
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Sync (rebase) a worktree onto its base branch
///
/// Rebases the worktree onto origin/staging (or configured base).
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('sync_worktree', { repo, branch })
#[command]
pub async fn sync_worktree(
    repo: String,
    branch: String,
    app: tauri::AppHandle,
) -> Result<SyncResult, WtError> {
    spawn_blocking(move || {
        let _guard = wt::CancellationToken::single()?;
        wt::sync_worktree(&app, &repo, &branch)
    })
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Lock or unlock a worktree (`grove lock` / `grove unlock`)
///
/// A locked worktree cannot be removed by grove (with any flags) until it is unlocked.
/// Callable from frontend as: invoke('set_worktree_lock', { repo, branch, path, locked, reason })
#[command]
pub async fn set_worktree_lock(
    repo: String,
    branch: String,
    path: String,
    locked: bool,
    reason: Option<String>,
    app: tauri::AppHandle,
) -> Result<WorktreeLockResult, WtError> {
    spawn_blocking(move || {
        wt::set_worktree_lock(&app, &repo, &branch, &path, locked, reason.as_deref().unwrap_or(""))
    })
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Get recently accessed worktrees
///
/// Returns the most recently accessed worktrees across all repositories.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('get_recent_worktrees', { count })
#[command]
pub async fn get_recent_worktrees(
    count: Option<u32>,
    app: tauri::AppHandle,
) -> Result<Vec<RecentWorktree>, WtError> {
    spawn_blocking(move || wt::get_recent_worktrees(&app, count))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

// ============================================================================
// Phase 3: Branches, Health, Prune, Pull-All
// ============================================================================

/// List branches in a repository
///
/// Returns all local and remote branches with their worktree status.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('list_branches', { repoName })
#[command]
pub async fn list_branches(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<BranchesResult, WtError> {
    spawn_blocking(move || wt::get_branches(&app, &repo_name))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Get repository health report
///
/// Returns health grades, scores, and issues for all worktrees.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('get_repo_health', { repoName })
#[command]
pub async fn get_repo_health(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<HealthResult, WtError> {
    spawn_blocking(move || wt::get_health(&app, &repo_name))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Get service status for all registered apps
///
/// Returns daemon health plus per-app Supervisor and scheduler state.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('list_services_status')
#[command]
pub async fn list_services_status(
    app: tauri::AppHandle,
) -> Result<ServicesStatusResult, WtError> {
    spawn_blocking(move || wt::get_services_status(&app))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Run a service action (start/stop/restart) for a registered app
///
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('run_service_action', { appName, action })
#[command(rename_all = "camelCase")]
pub async fn run_service_action(
    app_name: String,
    action: String,
    app: tauri::AppHandle,
) -> Result<(), WtError> {
    spawn_blocking(move || wt::run_service_action(&app, &app_name, &action))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Switch the worktree an app's -current symlink points at
///
/// Stops services, repoints the symlink, clears config cache, restarts.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('switch_service_worktree', { appName, worktree })
#[command(rename_all = "camelCase")]
pub async fn switch_service_worktree(
    app_name: String,
    worktree: String,
    app: tauri::AppHandle,
) -> Result<(), WtError> {
    spawn_blocking(move || {
        let _guard = wt::CancellationToken::single()?;
        wt::switch_service_worktree(&app, &app_name, &worktree)
    })
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Get recent commits for a worktree
///
/// Returns the most recent commits for the specified worktree.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('get_recent_commits', { repoName, branch, count })
#[command(rename_all = "camelCase")]
pub async fn get_recent_commits(
    repo_name: String,
    branch: String,
    count: Option<u32>,
    app: tauri::AppHandle,
) -> Result<LogResult, WtError> {
    spawn_blocking(move || wt::get_recent_commits(&app, &repo_name, &branch, count))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Get uncommitted file changes for a worktree
///
/// Returns a list of files with their change status (M, A, D, ?, etc.).
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('get_uncommitted_files', { repoName, branch })
#[command(rename_all = "camelCase")]
pub async fn get_uncommitted_files(
    repo_name: String,
    branch: String,
    app: tauri::AppHandle,
) -> Result<ChangesResult, WtError> {
    spawn_blocking(move || wt::get_uncommitted_files(&app, &repo_name, &branch))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Prune stale worktrees and merged branches
///
/// Removes stale worktree references and optionally deletes merged branches.
/// Emits `operation_progress` events for real-time feedback.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('prune_repo', { repoName, force })
#[command(rename_all = "camelCase")]
pub async fn prune_repo(
    _repo_name: String,
    _force: bool,
    _operation_id: String,
    _app: tauri::AppHandle,
) -> Result<PruneResult, WtError> {
    Err(WtError::new("PREVIEW_REQUIRED", "Preview the exact branch cleanup plan before running it"))
}

/// Pull all worktrees in a repository
///
/// Pulls the latest changes for all worktrees sequentially, emitting
/// `operation_progress` events for each worktree for real-time feedback.
/// Runs on a background thread to keep the UI responsive.
/// Callable from frontend as: invoke('pull_all_worktrees', { repoName })
#[command(rename_all = "camelCase")]
pub async fn pull_all_worktrees(
    repo_name: String,
    expected_targets: Option<Vec<(String, String)>>,
    operation_id: String,
    app: tauri::AppHandle,
) -> Result<PullAllResult, WtError> {
    spawn_blocking(move || wt::pull_all_with_progress_identified(&repo_name, &app, &operation_id, expected_targets.as_deref()))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Pull selected worktrees in a repository (for retry functionality)
///
/// Pulls the latest changes for specified worktrees only, emitting
/// `operation_progress` events for each worktree for real-time feedback.
/// Used to retry failed items from a previous pull-all operation.
/// Callable from frontend as: invoke('pull_selected_worktrees', { repoName, branches })
#[command(rename_all = "camelCase")]
pub async fn pull_selected_worktrees(
    repo_name: String,
    branches: Vec<String>,
    paths: Vec<String>,
    operation_id: String,
    app: tauri::AppHandle,
) -> Result<PullAllResult, WtError> {
    spawn_blocking(move || wt::pull_selected_with_progress_identified(&repo_name, branches, paths, &app, &operation_id))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Remove several worktrees in one batch operation.
///
/// Emits `operation_progress` events (operation `"remove_all"`) per worktree.
/// Options apply uniformly; current-site and protected-branch safeguards remain enabled.
/// Callable from frontend as: invoke('remove_selected_worktrees', { repoName, branches, deleteBranch, dropDb, skipBackup })
#[command(rename_all = "camelCase")]
pub async fn remove_selected_worktrees(
    repo_name: String,
    branches: Vec<String>,
    delete_branch: bool,
    drop_db: bool,
    skip_backup: bool,
    keep_ignored: Option<bool>,
    operation_id: String,
    app: tauri::AppHandle,
) -> Result<RemoveSelectedResult, WtError> {
    spawn_blocking(move || {
        wt::remove_selected_with_progress_identified(&app, &repo_name, branches, delete_branch, drop_db, skip_backup, keep_ignored.unwrap_or(false), &operation_id)
    })
    .await
    .map_err(|e| WtError {
        code: "SPAWN_ERROR".to_string(),
        message: format!("Failed to spawn background task: {}", e),
    })?
}

/// Cancel the current long-running operation
///
/// Sets the global cancellation flag, which will be checked by operations
/// like pull-all and prune between individual items.
/// Callable from frontend as: invoke('cancel_operation')
#[command(rename_all = "camelCase")]
pub fn cancel_operation(operation_id: String) {
    wt::request_cancel_by_id(&operation_id);
}

// ============================================================================
// Operation State Persistence
// ============================================================================

/// Get all resumable operations (interrupted or paused).
///
/// Returns a list of operations that can be resumed, sorted by most
/// recently updated first.
/// Callable from frontend as: invoke('get_resumable_operations')
#[command]
pub async fn get_resumable_operations() -> Result<Vec<ResumableOperationSummary>, WtError> {
    spawn_blocking(operation_state::get_resumable_operations)
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Resume an interrupted operation.
///
/// Continues processing a previously interrupted batch operation from
/// where it left off.
/// Callable from frontend as: invoke('resume_operation', { operationId })
#[command]
pub async fn resume_operation(
    operation_id: String,
    app: tauri::AppHandle,
) -> Result<PullAllResult, WtError> {
    spawn_blocking(move || wt::resume_pull_all_operation(&operation_id, &app))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Dismiss (delete) an operation state without resuming.
///
/// Removes the state file for an interrupted operation that the user
/// does not want to resume.
/// Callable from frontend as: invoke('dismiss_operation', { operationId })
#[command]
pub async fn dismiss_operation(operation_id: String) -> Result<(), WtError> {
    spawn_blocking(move || operation_state::delete_state(&operation_id))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Mark any running operations as interrupted (called on app startup).
///
/// This handles the case where the app was closed while an operation
/// was in progress.
/// Callable from frontend as: invoke('mark_interrupted_operations')
#[command]
pub async fn mark_interrupted_operations() -> Result<u32, WtError> {
    spawn_blocking(operation_state::mark_running_as_interrupted)
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

// ============================================================================
// Phase 4: Repository Management Commands
// ============================================================================

/// Clone a git repository
///
/// Clones a git repository using the grove CLI.
/// Supports HTTPS and SSH URLs.
/// Callable from frontend as: invoke('clone_repository', { url, name, defaultBranch })
#[command(rename_all = "camelCase")]
pub async fn clone_repository(
    url: String,
    name: Option<String>,
    default_branch: Option<String>,
    app: tauri::AppHandle,
) -> Result<CloneResult, WtError> {
    spawn_blocking(move || {
        let _guard = wt::CancellationToken::single()?;
        wt::clone_repository(
            &app,
            &url,
            name.as_deref(),
            default_branch.as_deref(),
        )
    })
    .await
    .map_err(|e| WtError {
        code: "SPAWN_ERROR".to_string(),
        message: format!("Failed to spawn background task: {}", e),
    })?
}

/// Repair a repository
///
/// Fixes common repository issues like stale worktree references.
/// Callable from frontend as: invoke('repair_repository', { repoName })
#[command(rename_all = "camelCase")]
pub async fn repair_repository(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<RepairResult, WtError> {
    spawn_blocking(move || {
        let _guard = wt::CancellationToken::single()?;
        wt::repair_repository(&app, &repo_name)
    })
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Unlock a repository (remove stale lock files)
///
/// Removes git lock files that may have been left behind after crashes.
/// Callable from frontend as: invoke('unlock_repository', { repoName })
#[command(rename_all = "camelCase")]
pub async fn unlock_repository(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<UnlockResult, WtError> {
    spawn_blocking(move || {
        let _guard = wt::CancellationToken::single()?;
        wt::unlock_repository(&app, &repo_name)
    })
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}

/// Open the grove config file in the default editor
///
/// Opens the grove config in the system default text editor.
/// Callable from frontend as: invoke('open_config')
#[command]
pub fn open_config() -> Result<(), WtError> {
    let config_path = wt::get_config_path()?;

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-t") // Open in default text editor
            .arg(&config_path)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open config: {}", e)))?;

        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "notepad"])
            .arg(&config_path)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open config: {}", e)))?;

        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&config_path)
            .status()
            .map_err(|e| WtError::new("OPEN_FAILED", format!("Failed to open config: {}", e)))?;

        Ok(())
    }
}

/// Generate a markdown health report for a repository
///
/// Returns a formatted markdown report of the repository health.
/// Callable from frontend as: invoke('generate_report', { repoName })
#[command(rename_all = "camelCase")]
pub async fn generate_report(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<String, WtError> {
    spawn_blocking(move || wt::generate_health_report(&app, &repo_name))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })?
}


/// Save a health report to the user's Desktop
///
/// Generates a health report and saves it to ~/Desktop/grove-report-{repoName}-{timestamp}.md
/// Returns the path to the saved file.
/// Callable from frontend as: invoke('save_report_to_desktop', { repoName })
#[command(rename_all = "camelCase")]
pub async fn save_report_to_desktop(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<String, WtError> {
    let repo_for_report = repo_name.clone();

    // Generate the report
    let report = spawn_blocking(move || wt::generate_health_report(&app, &repo_for_report))
        .await
        .map_err(|e| WtError {
            code: "SPAWN_ERROR".to_string(),
            message: format!("Failed to spawn background task: {}", e),
        })??;

    // Get Desktop path
    let desktop_path = dirs::desktop_dir().ok_or_else(|| WtError {
        code: "PATH_ERROR".to_string(),
        message: "Could not find Desktop directory".to_string(),
    })?;

    // Create filename with timestamp
    let timestamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let filename = format!("grove-report-{}-{}.md", repo_name, timestamp);
    let file_path = desktop_path.join(&filename);

    // Write the report
    std::fs::write(&file_path, &report).map_err(|e| WtError {
        code: "IO_ERROR".to_string(),
        message: format!("Failed to write report: {}", e),
    })?;

    Ok(file_path.to_string_lossy().to_string())
}

/// Derive a repository name from a Git URL
///
/// Extracts the repository name from a Git URL.
/// Useful for auto-filling the name field in the clone form.
/// Callable from frontend as: invoke('derive_repo_name', { url })
#[command]
pub fn derive_repo_name(url: String) -> Option<String> {
    wt::derive_repo_name_from_url(&url)
}

/// Run `gh` by name so the OS search skips a candidate it cannot launch
/// (no permission, broken shim) and tries the next directory.
fn gh_command(dirs: impl Iterator<Item = PathBuf>) -> Result<Command, WtError> {
    let dirs: Vec<PathBuf> = dirs.filter(|dir| dir.is_absolute()).collect();
    if !dirs.iter().any(|dir| dir.join("gh").is_file()) {
        return Err(WtError::new("GH_NOT_FOUND", "The GitHub CLI (gh) is not installed. Install it with: brew install gh"));
    }
    let path = std::env::join_paths(dirs)
        .map_err(|e| WtError::new("GH_NOT_FOUND", format!("Invalid PATH for the GitHub CLI: {}", e)))?;
    let mut cmd = Command::new("gh");
    cmd.env("PATH", path);
    Ok(cmd)
}

/// Fetch PR branch name and title from GitHub using the `gh` CLI
///
/// Executes `gh pr view <number> --json headRefName,title` in the context
/// of a repository's working directory. Requires `gh` CLI to be installed
/// and authenticated.
/// Callable from frontend as: invoke('fetch_pr_branch', { repoName, prNumber })
#[command(rename_all = "camelCase")]
pub async fn fetch_pr_branch(
    repo_name: String,
    pr_number: u32,
    app: tauri::AppHandle,
) -> Result<PrBranchInfo, WtError> {
    let worktrees = spawn_blocking({
        let app = app.clone();
        let repo = repo_name.clone();
        move || wt::get_worktrees(&app, &repo)
    })
    .await
    .map_err(|e| WtError::new("SPAWN_ERROR", format!("Failed to spawn task: {}", e)))??;

    let repo_path = worktrees
        .first()
        .map(|w| w.path.clone())
        .ok_or_else(|| WtError::new("NO_WORKTREES", "Repository has no worktrees".to_string()))?;

    let output = spawn_blocking(move || {
        let env_path = std::env::var_os("PATH").unwrap_or_default();
        let dirs = std::env::split_paths(&env_path).chain(["/opt/homebrew/bin".into(), "/usr/local/bin".into()]);
        let mut cmd = gh_command(dirs)?;
        cmd.args(["pr", "view", &pr_number.to_string(), "--json", "headRefName,title"]).current_dir(repo_path);
        crate::process_runner::run(cmd, std::time::Duration::from_secs(30), 1024 * 1024)
    }).await.map_err(|e| WtError::spawn_error(e.to_string()))??;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(WtError::new(
            "GH_ERROR",
            format!("gh pr view failed: {}", stderr.trim()),
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str::<PrBranchInfo>(stdout.trim()).map_err(|e| {
        WtError::new(
            "PARSE_ERROR",
            format!("Failed to parse gh output: {}", e),
        )
    })
}

// ============================================================================
// File System Watching
// ============================================================================

fn watch_paths(known: Option<Vec<String>>, requested: Option<&[String]>, list: impl FnOnce() -> Result<Vec<String>, WtError>) -> Result<Vec<String>, WtError> {
    if let Some(known) = known {
        if requested.is_none_or(|paths| paths == known) { return Ok(known); }
    }
    list()
}

/// Start watching a repository's worktrees for changes.
///
/// Watches git directories for changes and emits `worktree_changed` events.
/// Callable from frontend as: invoke('start_watching', { repoName })
#[command]
pub async fn start_watching(repo_name: String, paths: Option<Vec<String>>, app: tauri::AppHandle) -> Result<(), WtError> {
    spawn_blocking(move || {
        let known = LISTED_PATHS.lock().unwrap_or_else(|e| e.into_inner()).get(&repo_name).cloned();
        let paths = watch_paths(known, paths.as_deref(), || {
            Ok(wt::get_worktrees(&app, &repo_name)?.into_iter().map(|w| w.path).collect())
        })?;
        crate::watcher::start_watching(&repo_name, paths, app)
    }).await.map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Stop watching a repository.
///
/// Callable from frontend as: invoke('stop_watching', { repoName })
#[command]
pub fn stop_watching(repo_name: String) -> Result<(), WtError> {
    crate::watcher::stop_watching(&repo_name)
}

/// Check if a repository is being watched.
///
/// Callable from frontend as: invoke('is_watching', { repoName })
#[command]
pub fn is_watching(repo_name: String) -> bool {
    crate::watcher::is_watching(&repo_name)
}

// ============================================================================
// Configuration File Management Commands
// ============================================================================

use crate::config_files::{
    self, ConfigFileContents, ConfigFileMeta, ConfigKeyUpdate, ConfigLayer,
};

/// Get metadata for all configuration files.
///
/// Returns information about the global, project, and repo config files.
/// Callable from frontend as: invoke('get_config_files', { repoName })
#[command(rename_all = "camelCase")]
pub async fn get_config_files(
    repo_name: Option<String>,
    app: tauri::AppHandle,
) -> Result<Vec<ConfigFileMeta>, WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        let herd_root = config.herd_root;
        config_files::get_config_files(herd_root.as_deref(), repo_name.as_deref())
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Read a configuration file with parsed entries.
///
/// Callable from frontend as: invoke('read_config_file', { layer, repoName })
#[command(rename_all = "camelCase")]
pub async fn read_config_file(
    layer: ConfigLayer,
    repo_name: Option<String>,
    app: tauri::AppHandle,
) -> Result<ConfigFileContents, WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        let herd_root = config.herd_root;
        config_files::read_config_file(layer, herd_root.as_deref(), repo_name.as_deref())
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Write a configuration file.
///
/// Callable from frontend as: invoke('write_config_file', { layer, repoName, content })
#[command(rename_all = "camelCase")]
pub async fn write_config_file(
    layer: ConfigLayer,
    repo_name: Option<String>,
    content: String,
    app: tauri::AppHandle,
) -> Result<(), WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        let herd_root = config.herd_root;
        config_files::write_config_file(layer, herd_root.as_deref(), repo_name.as_deref(), &content)
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Update specific keys in a configuration file.
///
/// Callable from frontend as: invoke('update_config_keys', { layer, repoName, updates })
#[command(rename_all = "camelCase")]
pub async fn update_config_keys(
    layer: ConfigLayer,
    repo_name: Option<String>,
    updates: Vec<ConfigKeyUpdate>,
    app: tauri::AppHandle,
) -> Result<ConfigFileContents, WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        let herd_root = config.herd_root;
        config_files::update_config_keys(layer, herd_root.as_deref(), repo_name.as_deref(), &updates)
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

// ============================================================================
// Hook Management Commands
// ============================================================================

use crate::hooks_fs::{self, HookEvent, HookScope, HookScriptContents, HookScriptMeta};

/// List all hooks, optionally filtered by repository.
///
/// Callable from frontend as: invoke('list_hooks', { repoName })
#[command(rename_all = "camelCase")]
pub async fn list_hooks(
    repo_name: Option<String>,
    app: tauri::AppHandle,
) -> Result<Vec<HookScriptMeta>, WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        let hooks_dir = config.hooks_dir;
        hooks_fs::list_hooks(hooks_dir.as_deref(), repo_name.as_deref())
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Read a hook script's contents.
///
/// Callable from frontend as: invoke('read_hook', { path })
#[command]
pub async fn read_hook(
    path: String,
    app: tauri::AppHandle,
) -> Result<HookScriptContents, WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        hooks_fs::read_hook(&path, config.hooks_dir.as_deref())
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Write a hook script.
///
/// Callable from frontend as: invoke('write_hook', { path, content })
#[command]
pub async fn write_hook(
    path: String,
    content: String,
    app: tauri::AppHandle,
) -> Result<(), WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        hooks_fs::write_hook(&path, &content, config.hooks_dir.as_deref())
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Create a new hook script.
///
/// Callable from frontend as: invoke('create_hook', { event, scope, repoName, fileName, content })
#[command(rename_all = "camelCase")]
pub async fn create_hook(
    event: HookEvent,
    scope: HookScope,
    repo_name: Option<String>,
    file_name: String,
    content: String,
    app: tauri::AppHandle,
) -> Result<HookScriptMeta, WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        let hooks_dir = config.hooks_dir;
        hooks_fs::create_hook(
            hooks_dir.as_deref(),
            event,
            scope,
            repo_name.as_deref(),
            &file_name,
            &content,
        )
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Delete a hook script.
///
/// Callable from frontend as: invoke('delete_hook', { path })
#[command]
pub async fn delete_hook(path: String, app: tauri::AppHandle) -> Result<(), WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        hooks_fs::delete_hook(&path, config.hooks_dir.as_deref())
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Rename a hook script (used for reordering .d scripts).
///
/// Callable from frontend as: invoke('rename_hook', { path, newFileName })
#[command(rename_all = "camelCase")]
pub async fn rename_hook(
    path: String,
    new_file_name: String,
    app: tauri::AppHandle,
) -> Result<HookScriptMeta, WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        hooks_fs::rename_hook(&path, &new_file_name, config.hooks_dir.as_deref())
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Set or clear the executable bit on a hook.
///
/// Callable from frontend as: invoke('set_hook_executable', { path, executable })
#[command]
pub async fn set_hook_executable(
    path: String,
    executable: bool,
    app: tauri::AppHandle,
) -> Result<HookScriptMeta, WtError> {
    let handle = app.clone();
    spawn_blocking(move || {
        let config = wt::get_config(&handle)?;
        hooks_fs::set_hook_executable(&path, executable, config.hooks_dir.as_deref())
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

// ============================================================================
// Dirty State Details
// ============================================================================

/// Get detailed dirty state for a worktree via `git status --porcelain`
///
/// Runs `git status --porcelain` on the worktree path and counts files by
/// status category (staged, modified, untracked). Used for richer status
/// display on worktree cards.
///
/// Callable from frontend as: invoke('get_dirty_details', { worktreePath })
#[command]
pub async fn get_dirty_details(
    worktree_path: String,
) -> Result<crate::types::DirtyDetails, WtError> {
    let path = validate_path(&worktree_path)?;

    spawn_blocking(move || {
        let output = Command::new("git")
            .args(["status", "--porcelain"])
            .current_dir(&path)
            .output()
            .map_err(|e| WtError::new("COMMAND_FAILED", format!("Failed to run git status: {}", e)))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(WtError::command_failed(stderr.to_string()));
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut staged: u32 = 0;
        let mut modified: u32 = 0;
        let mut untracked: u32 = 0;

        for line in stdout.lines() {
            if line.len() < 2 {
                continue;
            }
            let index_status = line.as_bytes()[0];
            let worktree_status = line.as_bytes()[1];

            match (index_status, worktree_status) {
                (b'?', b'?') => untracked += 1,
                (b'!', b'!') => {} // ignored
                _ => {
                    // Staged: index has A, M, D, R, C (not space or ?)
                    if index_status != b' ' && index_status != b'?' {
                        staged += 1;
                    }
                    // Modified in worktree: worktree has M, D (not space or ?)
                    if worktree_status != b' ' && worktree_status != b'?' {
                        modified += 1;
                    }
                }
            }
        }

        Ok(crate::types::DirtyDetails {
            staged,
            modified,
            untracked,
        })
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

// ============================================================================
// Disk Usage
// ============================================================================

/// Get disk usage for all worktrees in a repository.
///
/// Calculates the size of each worktree's working directory.
/// Runs asynchronously to avoid blocking the UI.
/// Callable from frontend as: invoke('get_repo_disk_usage', { repoName })
#[command(rename_all = "camelCase")]
pub async fn get_repo_disk_usage(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<crate::types::RepoDiskUsage, WtError> {
    spawn_blocking(move || {
        let worktrees = wt::get_worktrees(&app, &repo_name)?;
        let mut wt_usages = Vec::new();
        let mut total_bytes: u64 = 0;

        for worktree in &worktrees {
            let size = calculate_dir_size(std::path::Path::new(&worktree.path));
            total_bytes += size;
            wt_usages.push(crate::types::WorktreeDiskUsage {
                branch: worktree.branch.clone(),
                path: worktree.path.clone(),
                size_bytes: size,
                size_display: format_size(size),
            });
        }

        Ok(crate::types::RepoDiskUsage {
            repo: repo_name,
            total_bytes,
            total_display: format_size(total_bytes),
            worktrees: wt_usages,
        })
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

/// Calculate the total size of a directory recursively.
fn calculate_dir_size(path: &std::path::Path) -> u64 {
    let mut total: u64 = 0;
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            let path = entry.path();
            if let Ok(metadata) = entry.metadata() {
                if metadata.is_dir() {
                    // Skip .git directory for worktrees (shared objects)
                    if path.file_name().map(|n| n == ".git").unwrap_or(false) {
                        continue;
                    }
                    total += calculate_dir_size(&path);
                } else {
                    total += metadata.len();
                }
            }
        }
    }
    total
}

/// Format a byte count as a human-readable string.
fn format_size(bytes: u64) -> String {
    const KB: u64 = 1024;
    const MB: u64 = KB * 1024;
    const GB: u64 = MB * 1024;

    if bytes >= GB {
        format!("{:.1} GB", bytes as f64 / GB as f64)
    } else if bytes >= MB {
        format!("{:.1} MB", bytes as f64 / MB as f64)
    } else if bytes >= KB {
        format!("{:.0} KB", bytes as f64 / KB as f64)
    } else {
        format!("{} B", bytes)
    }
}

// ============================================================================
// Diff Stats
// ============================================================================

/// Get diff statistics for a worktree relative to its base branch.
///
/// Runs `git diff --stat` against the merge base to calculate files changed
/// and lines added/removed.
/// Callable from frontend as: invoke('get_diff_stats', { worktreePath, baseBranch })
#[command(rename_all = "camelCase")]
pub async fn get_diff_stats(
    worktree_path: String,
    base_branch: Option<String>,
) -> Result<crate::types::DiffStats, WtError> {
    let path = validate_path(&worktree_path)?;

    spawn_blocking(move || {
        let sidecar_output = Command::new("git")
            .args(["rev-parse", "--git-path", "grove-base"])
            .current_dir(&path)
            .output()
            .map_err(|e| WtError::new("COMMAND_FAILED", format!("Failed to locate worktree base: {}", e)))?;
        if !sidecar_output.status.success() {
            return Err(WtError::new("COMMAND_FAILED", "Could not resolve the worktree's base metadata"));
        }
        let sidecar = path.join(String::from_utf8_lossy(&sidecar_output.stdout).trim());
        let recorded_base = match std::fs::read_to_string(sidecar) {
            Ok(value) => Some(value),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(WtError::new("IO_ERROR", format!("Could not read the worktree base: {}", error))),
        };
        let base = recorded_base.as_deref().map(str::trim).filter(|value| !value.is_empty())
            .or(base_branch.as_deref()).unwrap_or("origin/main");

        // Get the merge base
        let merge_base_output = Command::new("git")
            .args(["merge-base", "--", "HEAD", base])
            .current_dir(&path)
            .output()
            .map_err(|e| WtError::new("COMMAND_FAILED", format!("Failed to find merge base: {}", e)))?;

        if !merge_base_output.status.success() {
            return Err(WtError::new("COMPARISON_UNAVAILABLE", "Could not compare HEAD with the worktree base; merge status and changes are unknown"));
        }
        let merge_base = String::from_utf8_lossy(&merge_base_output.stdout).trim().to_string();
        if merge_base.is_empty() {
            return Err(WtError::new("COMPARISON_UNAVAILABLE", "Git returned no merge base; changes are unknown"));
        }

        // Get numstat for accurate line counts
        let numstat_output = Command::new("git")
            .args(["diff", "--numstat", &merge_base, "HEAD"])
            .current_dir(&path)
            .output()
            .map_err(|e| WtError::new("COMMAND_FAILED", format!("Failed to get diff stats: {}", e)))?;

        if !numstat_output.status.success() {
            return Err(WtError::new("COMPARISON_UNAVAILABLE", "Git could not calculate changes; the diff is unknown"));
        }

        let numstat_str = String::from_utf8_lossy(&numstat_output.stdout);
        let mut files_changed: u32 = 0;
        let mut lines_added: u32 = 0;
        let mut lines_removed: u32 = 0;
        let mut file_list: Vec<String> = Vec::new();

        for line in numstat_str.lines() {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() >= 3 {
                files_changed += 1;
                if let Ok(added) = parts[0].parse::<u32>() {
                    lines_added += added;
                }
                if let Ok(removed) = parts[1].parse::<u32>() {
                    lines_removed += removed;
                }
                file_list.push(parts[2].to_string());
            }
        }

        let display = if files_changed == 0 {
            "No changes".to_string()
        } else {
            format!(
                "{} file{}, +{}/-{}",
                files_changed,
                if files_changed == 1 { "" } else { "s" },
                lines_added,
                lines_removed
            )
        };

        Ok(crate::types::DiffStats {
            files_changed,
            lines_added,
            lines_removed,
            display,
            file_list,
        })
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

// ============================================================================
// Background Fetch
// ============================================================================

/// Run git fetch for a repository.
///
/// Executes `git fetch --all` in the repository's bare directory.
/// Callable from frontend as: invoke('fetch_repo', { repoName })
#[command(rename_all = "camelCase")]
pub async fn fetch_repo(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<(), WtError> {
    spawn_blocking(move || wt::fetch_repository(&app, &repo_name))
        .await
        .map_err(|e| WtError::spawn_error(e.to_string()))?
}

// ============================================================================
// Remote Branches
// ============================================================================

/// Get remote branches for a repository.
///
/// Filters the branches list to return only remote branches.
/// Callable from frontend as: invoke('get_remote_branches', { repoName })
#[command(rename_all = "camelCase")]
pub async fn get_remote_branches(
    repo_name: String,
    app: tauri::AppHandle,
) -> Result<crate::types::BranchesResult, WtError> {
    spawn_blocking(move || {
        let result = wt::get_branches(&app, &repo_name)?;
        // Filter to remote branches only
        let remote_branches: Vec<_> = result
            .branches
            .into_iter()
            .filter(|b| b.branch_type == crate::types::BranchType::Remote)
            .collect();
        Ok(crate::types::BranchesResult {
            repo: result.repo,
            branches: remote_branches,
        })
    })
    .await
    .map_err(|e| WtError::spawn_error(e.to_string()))?
}

// ============================================================================
// Repository Registration
// ============================================================================

fn registration_path(path: &str) -> Result<PathBuf, WtError> {
    let validated = validate_path(path)?;

    if !validated.is_dir() {
        return Err(WtError::new("INVALID_REPO", "Choose a Git repository directory"));
    }

    Ok(validated)
}

/// Register an existing git repository by path.
///
/// Validates the path is a git repository, then calls `wt register`.
/// Callable from frontend as: invoke('register_repository', { path })
#[command(rename_all = "camelCase")]
pub async fn register_repository(
    path: String,
    app: tauri::AppHandle,
) -> Result<(), WtError> {
    let validated = registration_path(&path)?;

    spawn_blocking(move || wt::register_repo(&app, &validated))
        .await
        .map_err(|e| WtError::spawn_error(e.to_string()))?
}

// ============================================================================
// System Tray
// ============================================================================
///
/// Call this after worktree changes (add/remove/pull) to update the menu.
/// Callable from frontend as: invoke('refresh_tray_menu')
#[command]
pub async fn refresh_tray_menu(app: tauri::AppHandle) -> Result<(), WtError> {
    crate::tray::refresh_tray_menu(&app).await.map_err(|e| WtError::new("TRAY_ERROR", e.to_string()))
}

// ============================================================================
// Context Menus (Phase 4.2)
// ============================================================================

use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem};

struct WorktreeMenu {
    id: String,
    repo: String,
    branch: String,
    path: Option<String>,
    /// The path as the card shows it: copying needs no validation or symlink resolution.
    copy_path: String,
    url: Option<String>,
}

lazy_static::lazy_static! {
    static ref WORKTREE_MENU: std::sync::Mutex<Option<WorktreeMenu>> = Default::default();
}

fn take_worktree_menu(slot: &mut Option<WorktreeMenu>, id: &str) -> Option<WorktreeMenu> {
    if slot.as_ref().is_some_and(|menu| menu.id == id) { slot.take() } else { None }
}

/// Show a native context menu for a worktree card.
///
/// Creates a native right-click context menu with actions for the specified worktree.
/// Callable from frontend as: invoke('show_worktree_context_menu', { repoName, branch, path, url })
#[command(rename_all = "camelCase")]
pub async fn show_worktree_context_menu(
    app: tauri::AppHandle,
    repo_name: String,
    branch: String,
    path: String,
    url: Option<String>,
) -> Result<(), WtError> {
    let webview_window = app.get_webview_window("main").ok_or_else(|| WtError {
        code: "WINDOW_ERROR".to_string(),
        message: "Main window not found".to_string(),
    })?;

    // A missing checkout or unusable URL still gets Pull, Delete and the Copy actions; only their own actions need them.
    let copy_path = path;
    let path = validate_path(&copy_path).ok().map(|p| p.to_string_lossy().into_owned());
    let url = url.filter(|url| validate_url(url).is_ok());
    let id = uuid::Uuid::new_v4().to_string();
    let menu = build_worktree_context_menu(&app, &id, path.is_some(), url.as_deref()).map_err(|e| WtError::new("MENU_ERROR", e.to_string()))?;
    *WORKTREE_MENU.lock().unwrap_or_else(|e| e.into_inner()) = Some(WorktreeMenu { id, repo: repo_name, branch, path, copy_path, url });

    webview_window.popup_menu(&menu).map_err(|e| WtError {
        code: "MENU_ERROR".to_string(),
        message: format!("Failed to show context menu: {}", e),
    })?;

    Ok(())
}

pub(crate) fn handle_worktree_menu_event(app: &tauri::AppHandle, event: tauri::menu::MenuEvent) {
    let Some((menu_id, action)) = event.id.0.split_once(':') else { return };
    let Some(WorktreeMenu { repo, branch: br, path: p, copy_path, url: u, .. }) =
        take_worktree_menu(&mut WORKTREE_MENU.lock().unwrap_or_else(|e| e.into_inner()), menu_id) else { return };
    match action {
        "ctx_open_editor" => if let Some(p) = &p {
            let _ = std::process::Command::new("open")
                .args(["-a", "Visual Studio Code", p])
                .spawn();
        }
        "ctx_open_terminal" => if let Some(p) = &p {
            let _ = std::process::Command::new("open")
                .args(["-a", "Terminal", p])
                .spawn();
        }
        "ctx_open_browser" => {
            if let Some(ref url) = u {
                let _ = std::process::Command::new("open").arg(url).spawn();
            }
        }
        "ctx_copy_path" => {
            let _ = app.emit("context_menu_action", serde_json::json!({
                "action": "copy_path",
                "value": &copy_path,
            }));
        }
        "ctx_copy_branch" => {
            let _ = app.emit("context_menu_action", serde_json::json!({
                "action": "copy_branch",
                "value": &br,
            }));
        }
        "ctx_copy_url" => {
            if let Some(ref url) = u {
                let _ = app.emit("context_menu_action", serde_json::json!({
                    "action": "copy_url",
                    "value": url,
                }));
            }
        }
        "ctx_pull" => {
            let _ = app.emit("context_menu_action", serde_json::json!({
                "action": "pull",
                "repo": &repo,
                "branch": &br,
            }));
        }
        "ctx_delete" => {
            let _ = app.emit("context_menu_action", serde_json::json!({
                "action": "delete",
                "repo": &repo,
                "branch": &br,
            }));
        }
        _ => {}
    }
}

/// Build a native context menu for a worktree card.
fn build_worktree_context_menu(
    app: &tauri::AppHandle,
    menu_id: &str,
    has_path: bool,
    url: Option<&str>,
) -> Result<Menu<tauri::Wry>, Box<dyn std::error::Error>> {
    let mut builder = MenuBuilder::new(app);

    // Open actions
    if has_path {
        let open_editor = MenuItemBuilder::with_id(format!("{menu_id}:ctx_open_editor"), "Open in Editor").build(app)?;
        let open_terminal = MenuItemBuilder::with_id(format!("{menu_id}:ctx_open_terminal"), "Open in Terminal").build(app)?;
        builder = builder.item(&open_editor).item(&open_terminal);
    }

    if url.is_some() {
        let open_browser = MenuItemBuilder::with_id(format!("{menu_id}:ctx_open_browser"), "Open in Browser").build(app)?;
        builder = builder.item(&open_browser);
    }

    // Separator
    let sep1 = PredefinedMenuItem::separator(app)?;
    builder = builder.item(&sep1);

    // Copy actions
    let copy_path = MenuItemBuilder::with_id(format!("{menu_id}:ctx_copy_path"), "Copy Path").build(app)?;
    builder = builder.item(&copy_path);
    let copy_branch = MenuItemBuilder::with_id(format!("{menu_id}:ctx_copy_branch"), "Copy Branch Name").build(app)?;
    builder = builder.item(&copy_branch);

    if url.is_some() {
        let copy_url = MenuItemBuilder::with_id(format!("{menu_id}:ctx_copy_url"), "Copy URL").build(app)?;
        builder = builder.item(&copy_url);
    }

    // Separator
    let sep2 = PredefinedMenuItem::separator(app)?;
    builder = builder.item(&sep2);

    // Worktree actions
    let pull = MenuItemBuilder::with_id(format!("{menu_id}:ctx_pull"), "Pull").build(app)?;
    let delete = MenuItemBuilder::with_id(format!("{menu_id}:ctx_delete"), "Delete\u{2026}").build(app)?;
    builder = builder.item(&pull).item(&delete);

    Ok(builder.build()?)
}

#[cfg(test)]
mod tests {
    #[test]
    fn status_listing_supplies_watcher_paths() {
        let repo = "status-list-watcher-fixture";
        let row: Worktree = serde_json::from_value(serde_json::json!({"branch":"main","path":"/fixture/main","sha":"abcd","dirty":false})).unwrap();
        remember_list(repo, vec![row]);
        let known = LISTED_PATHS.lock().unwrap().remove(repo);
        assert_eq!(watch_paths(known, None, || Err(WtError::new("DUPLICATE_LS", "Repeated query"))).unwrap(), vec!["/fixture/main"]);
    }

    #[test]
    fn launchers_relay_nonzero_exit_status() {
        let err = launch_application(&mut Command::new("/usr/bin/false")).unwrap_err();
        assert_eq!(err.code, "OPEN_FAILED");
        assert!(launch_application(&mut Command::new("/usr/bin/true")).is_ok());
    }

    #[test]
    fn popup_actions_only_consume_the_current_menu_once() {
        let mut slot = Some(WorktreeMenu { id: "current".into(), repo: "repo".into(), branch:"topic".into(), path:Some("/fixture/topic".into()), copy_path:"/fixture/topic".into(), url:None });
        assert!(take_worktree_menu(&mut slot, "old").is_none());
        assert_eq!(take_worktree_menu(&mut slot, "current").unwrap().branch, "topic");
        assert!(take_worktree_menu(&mut slot, "current").is_none());
    }

    #[test]
    fn watcher_reuses_the_confirmed_listing() {
        let known = vec!["/fixture/one".to_string()];
        let confirmed = Some(known.as_slice());
        assert_eq!(watch_paths(Some(known.clone()), confirmed, || Err(WtError::new("DUPLICATE_LS", "Unexpected query"))).unwrap(), known);
        assert_eq!(watch_paths(None, Some(&["/unverified".into()]), || Ok(known.clone())).unwrap(), known);
    }

    #[test]
    #[cfg(unix)]
    fn pr_lookup_skips_a_gh_it_cannot_run() {
        use std::os::unix::fs::PermissionsExt;
        let (broken, working) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::write(broken.path().join("gh"), "#!/nonexistent/interpreter\n").unwrap();
        std::fs::set_permissions(broken.path().join("gh"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(working.path().join("gh"), "#!/bin/sh\necho ok\n").unwrap();
        std::fs::set_permissions(working.path().join("gh"), std::fs::Permissions::from_mode(0o755)).unwrap();
        let dirs = [broken.path().into(), "relative".into(), working.path().into()];
        let output = gh_command(dirs.into_iter()).unwrap().output().unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "ok");
        assert_eq!(gh_command([broken.path().join("empty")].into_iter()).unwrap_err().code, "GH_NOT_FOUND");
    }

    #[test]
    fn registration_accepts_bare_repository_directories() {
        let dir = tempfile::tempdir().unwrap();
        assert!(Command::new("git").args(["init", "--bare", "--quiet"]).arg(dir.path()).status().unwrap().success());
        assert_eq!(registration_path(dir.path().to_str().unwrap()).unwrap(), dir.path().canonicalize().unwrap());
    }

    #[test]
    fn tray_refresh_dispatches_sidecar_work_off_the_event_thread() {
        fn needs_future<F: std::future::Future>(_: fn(tauri::AppHandle) -> F) {}
        needs_future(super::refresh_tray_menu);
        fn needs_worker(_: fn(&tauri::AppHandle) -> tauri::async_runtime::JoinHandle<()>) {}
        needs_worker(crate::tray::refresh_tray_menu);
    }

    use super::*;

    #[test]
    fn diff_stats_use_each_worktrees_recorded_base() {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo");
        let sibling = temp.path().join("sibling");
        std::fs::create_dir(&repo).unwrap();
        let git = |dir: &std::path::Path, args: &[&str]| {
            let output = Command::new("git").current_dir(dir).args(args)
                .env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_CONFIG_NOSYSTEM", "1").output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            String::from_utf8(output.stdout).unwrap().trim().to_string()
        };
        git(&repo, &["init", "-b", "main"]);
        git(&repo, &["config", "user.name", "Grove Test"]);
        git(&repo, &["config", "user.email", "test@example.invalid"]);
        git(&repo, &["-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "initial"]);
        git(&repo, &["checkout", "-b", "topic"]);
        std::fs::write(repo.join("change.txt"), "change\n").unwrap();
        git(&repo, &["add", "change.txt"]);
        git(&repo, &["-c", "commit.gpgsign=false", "commit", "-m", "topic"]);
        git(&repo, &["worktree", "add", "-b", "sibling", sibling.to_str().unwrap()]);
        for (path, base) in [(&repo, "topic"), (&sibling, "main")] {
            let relative = git(path, &["rev-parse", "--git-path", "grove-base"]);
            let base_path = path.join(relative);
            std::fs::write(base_path, base).unwrap();
        }
        let topic_stats = tauri::async_runtime::block_on(get_diff_stats(repo.to_str().unwrap().into(), Some("main".into()))).unwrap();
        let sibling_stats = tauri::async_runtime::block_on(get_diff_stats(sibling.to_str().unwrap().into(), Some("main".into()))).unwrap();
        assert_eq!(topic_stats.files_changed, 0);
        assert_eq!(sibling_stats.files_changed, 1);
        let relative = git(&repo, &["rev-parse", "--git-path", "grove-base"]);
        std::fs::write(repo.join(relative), "missing-ref").unwrap();
        let unknown = tauri::async_runtime::block_on(get_diff_stats(repo.to_str().unwrap().into(), None)).unwrap_err();
        assert_eq!(unknown.code, "COMPARISON_UNAVAILABLE");
    }

    #[test]
    fn test_validate_url_valid() {
        assert!(validate_url("https://example.com").is_ok());
        assert!(validate_url("http://localhost:8080").is_ok());
        assert!(validate_url("https://sub.domain.com/path?query=1").is_ok());
    }

    #[test]
    fn test_validate_url_invalid_protocol() {
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("javascript:alert(1)").is_err());
        assert!(validate_url("ftp://example.com").is_err());
        assert!(validate_url("/local/path").is_err());
    }

    #[test]
    fn test_validate_url_injection_attempts() {
        assert!(validate_url("https://example.com\nX-Injected: header").is_err());
        assert!(validate_url("https://example.com\0").is_err());
    }

    #[test]
    fn test_validate_path_injection_attempts() {
        // Shell metacharacter injection
        assert!(validate_path("; rm -rf /").is_err());
        assert!(validate_path("path; echo pwned").is_err());
        assert!(validate_path("path && cat /etc/passwd").is_err());
        assert!(validate_path("$(whoami)").is_err());
        assert!(validate_path("`id`").is_err());
        assert!(validate_path("path | cat /etc/passwd").is_err());
    }

    #[test]
    fn test_validate_path_null_byte() {
        assert!(validate_path("/valid/path\0/more").is_err());
    }

    // H4: Template name validation tests
    #[test]
    fn test_validate_template_name_valid() {
        assert!(validate_template_name("my-template").is_ok());
        assert!(validate_template_name("my_template").is_ok());
        assert!(validate_template_name("MyTemplate123").is_ok());
        assert!(validate_template_name("template").is_ok());
    }

    #[test]
    fn test_validate_template_name_empty() {
        assert!(validate_template_name("").is_err());
    }

    #[test]
    fn test_validate_template_name_with_dots() {
        // Dots are NOT allowed to prevent path traversal
        assert!(validate_template_name("my.template").is_err());
        assert!(validate_template_name("..").is_err());
        assert!(validate_template_name("../etc").is_err());
        assert!(validate_template_name(".hidden").is_err());
    }

    #[test]
    fn test_validate_template_name_flag_injection() {
        assert!(validate_template_name("-rf").is_err());
        assert!(validate_template_name("--help").is_err());
        assert!(validate_template_name("-").is_err());
    }

    #[test]
    fn test_validate_template_name_invalid_chars() {
        assert!(validate_template_name("template/path").is_err());
        assert!(validate_template_name("template;cmd").is_err());
        assert!(validate_template_name("template name").is_err());
    }
}
