// System tray (menu bar) functionality
//
// Provides macOS menu bar integration with:
// - Dynamic worktree list grouped by repository
// - Quick access to show/hide window and quit
// - Click on worktree to open it in the app

use std::sync::Mutex;

use tauri::{
    image::Image,
    menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Wry,
};

use crate::types::{Repository, Worktree};
use crate::wt;

// ============================================================================
// Constants
// ============================================================================

/// Tray icon embedded at compile time (22x22 monochromatic PNG for macOS template)
const TRAY_ICON_BYTES: &[u8] = include_bytes!("../icons/tray-icon.png");

// ============================================================================
// Types
// ============================================================================

/// Event emitted when a worktree is selected from the tray menu
#[derive(Clone, serde::Serialize)]
pub struct TrayWorktreeSelectedEvent {
    pub repo: String,
    pub branch: String,
}

// ============================================================================
// Global State
// ============================================================================

lazy_static::lazy_static! {
    /// Stores the tray icon ID for menu updates
    static ref TRAY_ID: Mutex<Option<String>> = Mutex::new(None);
}

// ============================================================================
// Tray Setup
// ============================================================================

/// Set up the system tray icon and menu.
///
/// Creates a tray icon with:
/// - Dynamic worktree list grouped by repository
/// - Separator
/// - Show Window option
/// - Quit option
pub fn setup_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // Start with a placeholder menu: the real one needs `grove ls` for every
    // repository (seconds each), and setup blocks the main thread before the
    // window is allowed to show. The full menu is filled in just below, off
    // the main thread, via the same path the frontend's refresh already uses.
    let menu = build_placeholder_menu(app)?;

    // Load dedicated tray icon (monochromatic for template mode)
    let icon = Image::from_bytes(TRAY_ICON_BYTES)?;

    let tray = TrayIconBuilder::new()
        .icon(icon)
        .icon_as_template(true) // Adapts to macOS light/dark mode
        .tooltip("Grove")
        .menu(&menu)
        .show_menu_on_left_click(false) // Left-click toggles window, right-click shows menu
        .on_menu_event(handle_menu_event)
        .on_tray_icon_event(handle_tray_icon_event)
        .build(app)?;

    // Store tray ID for later menu updates
    match TRAY_ID.lock() {
        Ok(mut id) => { *id = Some(tray.id().0.clone()); }
        Err(e) => { *e.into_inner() = Some(tray.id().0.clone()); }
    }

    // Populate the real menu in the background so startup never waits on it
    drop(refresh_tray_menu(app));

    log::info!("System tray set up successfully");

    Ok(())
}

/// Build the instant startup menu: a disabled loading row plus the standard
/// items, so the tray is usable while the worktree data is still being fetched.
fn build_placeholder_menu(app: &AppHandle) -> Result<Menu<Wry>, Box<dyn std::error::Error>> {
    let mut menu_builder = MenuBuilder::new(app);
    let loading = MenuItemBuilder::with_id("loading", "Loading worktrees…")
        .enabled(false)
        .build(app)?;
    menu_builder = menu_builder.item(&loading);
    menu_builder = append_standard_items(menu_builder, app)?;
    Ok(menu_builder.build()?)
}

/// Build the tray menu with worktrees grouped by repository.
fn build_tray_menu(app: &AppHandle) -> Result<Menu<Wry>, Box<dyn std::error::Error>> {
    let mut menu_builder = MenuBuilder::new(app);

    let repos_result = wt::get_repositories(app);

    // Try to fetch repositories and their worktrees
    if let Ok(repos) = repos_result {
        if repos.is_empty() {
            // No repositories - show a placeholder
            let no_repos = MenuItemBuilder::with_id("no_repos", "No repositories")
                .enabled(false)
                .build(app)?;
            menu_builder = menu_builder.item(&no_repos);
        } else {
            // Fetch repositories' worktrees concurrently, bounded: each fetch
            // is its own sidecar run (which parallelises internally), so one
            // thread per repository would let a large registry spawn an
            // unbounded process storm. Chunks keep the win over the old serial
            // walk without that ceiling.
            const TRAY_FETCH_CONCURRENCY: usize = 4;
            for chunk in repos.chunks(TRAY_FETCH_CONCURRENCY) {
                let fetch_handles: Vec<_> = chunk
                    .iter()
                    .map(|repo| {
                        let app_clone = app.clone();
                        let repo_name = repo.name.clone();
                        std::thread::spawn(move || wt::get_worktrees(&app_clone, &repo_name))
                    })
                    .collect();

                for (repo, handle) in chunk.iter().zip(fetch_handles) {
                    let worktrees_result = handle
                        .join()
                        .map_err(|_| "Failed to fetch worktrees on background thread")?;
                    let submenu = build_repo_submenu(app, repo, worktrees_result)?;
                    menu_builder = menu_builder.item(&submenu);
                }
            }
        }
    } else {
        // Failed to fetch repos - show error state
        let error_item = MenuItemBuilder::with_id("error", "Unable to load repositories")
            .enabled(false)
            .build(app)?;
        menu_builder = menu_builder.item(&error_item);
    }

    menu_builder = append_standard_items(menu_builder, app)?;

    Ok(menu_builder.build()?)
}

/// Append the separator and the Refresh / Show Window / Quit items shared by
/// the placeholder and the full menu.
fn append_standard_items<'a>(
    menu_builder: MenuBuilder<'a, Wry, AppHandle>,
    app: &AppHandle,
) -> Result<MenuBuilder<'a, Wry, AppHandle>, Box<dyn std::error::Error>> {
    let separator = PredefinedMenuItem::separator(app)?;
    let refresh_item = MenuItemBuilder::with_id("refresh", "Refresh")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;
    let show_item = MenuItemBuilder::with_id("show", "Show Window")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "Quit")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;

    Ok(menu_builder
        .item(&separator)
        .item(&refresh_item)
        .item(&show_item)
        .item(&quit_item))
}

/// Build a submenu for a single repository from its already-fetched worktrees.
fn build_repo_submenu(
    app: &AppHandle,
    repo: &Repository,
    worktrees_result: crate::types::WtResult<Vec<Worktree>>,
) -> Result<tauri::menu::Submenu<Wry>, Box<dyn std::error::Error>> {
    let mut submenu_builder = SubmenuBuilder::new(app, &repo.name);

    if let Ok(worktrees) = worktrees_result {
        if worktrees.is_empty() {
            let no_worktrees =
                MenuItemBuilder::with_id(format!("{}:empty", repo.name), "No worktrees")
                    .enabled(false)
                    .build(app)?;
            submenu_builder = submenu_builder.item(&no_worktrees);
        } else {
            for wt in worktrees {
                let item = build_worktree_item(app, &repo.name, &wt)?;
                submenu_builder = submenu_builder.item(&item);
            }
        }
    } else {
        let error_item = MenuItemBuilder::with_id(
            format!("{}:error", repo.name),
            "Unable to load worktrees",
        )
        .enabled(false)
        .build(app)?;
        submenu_builder = submenu_builder.item(&error_item);
    }

    Ok(submenu_builder.build()?)
}

/// Build a menu item for a single worktree.
fn build_worktree_item(
    app: &AppHandle,
    repo_name: &str,
    worktree: &Worktree,
) -> Result<tauri::menu::MenuItem<Wry>, Box<dyn std::error::Error>> {
    let (item_id, display_name) = worktree_item(repo_name, worktree);
    Ok(MenuItemBuilder::with_id(item_id, display_name).build(app)?)
}

fn worktree_item(repo_name: &str, worktree: &Worktree) -> (String, String) {
    // Build display name with status indicators
    let target = wt::pull_target_label(worktree);
    let mut display_name = if worktree.branch.is_empty() { format!("Detached HEAD — {target}") } else { target.clone() };

    // Add dirty indicator if worktree has uncommitted changes
    if worktree.dirty {
        display_name = format!("● {}", display_name);
    }

    // Add sync status if behind (None means the base ref was unresolvable)
    if let Some(behind) = worktree.behind.filter(|&b| b > 0) {
        display_name = format!("{} ↓{}", display_name, behind);
    }

    // Menu item ID encodes repo:branch for the event handler
    let item_id = format!("wt:{}:{}", repo_name, target);

    (item_id, display_name)
}

// ============================================================================
// Event Handlers
// ============================================================================

/// Handle menu item clicks.
fn handle_menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let id = event.id.0.as_str();

    match id {
        "show" => {
            show_and_focus_window(app);
        }
        "quit" => {
            app.exit(0);
        }
        "refresh" => {
            drop(refresh_tray_menu(app));
        }
        _ if id.starts_with("wt:") => {
            // Worktree selection: "wt:repo_name:branch_name"
            let parts: Vec<&str> = id.splitn(3, ':').collect();
            if parts.len() == 3 {
                let repo = parts[1].to_string();
                let branch = parts[2].to_string();

                // Emit event to frontend
                let _ = app.emit(
                    "tray_worktree_selected",
                    TrayWorktreeSelectedEvent {
                        repo: repo.clone(),
                        branch: branch.clone(),
                    },
                );

                // Show and focus the window
                show_and_focus_window(app);
            }
        }
        _ => {
            // Ignore other IDs (disabled items, separators, etc.)
        }
    }
}

/// Handle tray icon events (clicks on the icon itself).
fn handle_tray_icon_event(tray: &tauri::tray::TrayIcon, event: TrayIconEvent) {
    if let TrayIconEvent::Click {
        button: MouseButton::Left,
        button_state: MouseButtonState::Up,
        ..
    } = event
    {
        let app = tray.app_handle();
        toggle_window_visibility(app);
    }
}

// ============================================================================
// Window Helpers
// ============================================================================

/// Show and focus the main window.
fn show_and_focus_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Toggle main window visibility.
fn toggle_window_visibility(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

/// Set up window close handler to hide instead of quit.
pub fn setup_window_close_handler(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let window_clone = window.clone();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window_clone.hide();
            }
        });
    }
}

// ============================================================================
// Menu Refresh
// ============================================================================

/// Refresh the tray menu with current worktree data.
pub fn refresh_tray_menu(app: &AppHandle) -> tauri::async_runtime::JoinHandle<()> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || rebuild_tray_menu(&app))
}

fn rebuild_tray_menu(app: &AppHandle) {
    // One rebuild at a time, so a slow older listing cannot publish over a newer menu.
    static REBUILD: Mutex<()> = Mutex::new(());
    // A caller already waiting will read after this request was made, so it covers it.
    static WAITING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if WAITING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let _turn = REBUILD.lock().unwrap_or_else(|e| e.into_inner());
    WAITING.store(false, std::sync::atomic::Ordering::SeqCst);
    let tray_id = match TRAY_ID.lock() {
        Ok(guard) => guard.clone(),
        Err(e) => e.into_inner().clone(),
    };

    if let Some(id) = tray_id {
        if let Some(tray) = app.tray_by_id(&tauri::tray::TrayIconId(id)) {
            if let Ok(menu) = build_tray_menu(app) {
                let _ = tray.set_menu(Some(menu));
            }
        }
    }
}


fn badge_title(count: u32) -> Option<String> {
    (count > 0).then(|| count.to_string())
}

#[tauri::command]
pub fn set_tray_badge(app: AppHandle, count: u32) -> Result<(), crate::types::WtError> {
    let tray = TRAY_ID.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        .and_then(|id| app.tray_by_id(&tauri::tray::TrayIconId(id.clone())))
        .ok_or_else(|| crate::types::WtError::new("TRAY_ERROR", "Menu bar icon is unavailable"))?;
    #[cfg(not(target_os = "windows"))]
    tray.set_title(badge_title(count)).map_err(|e| crate::types::WtError::new("TRAY_ERROR", e.to_string()))?;
    let tip = if count == 0 { "Grove".to_string() } else { format!("Grove — {count} worktrees need attention") };
    tray.set_tooltip(Some(tip)).map_err(|e| crate::types::WtError::new("TRAY_ERROR", e.to_string()))
}

#[cfg(test)]
mod tests {
    #[test]
    fn attention_count_shows_and_clears_the_menu_bar_title() {
        assert_eq!(super::badge_title(3).as_deref(), Some("3"));
        assert_eq!(super::badge_title(0), None);
    }

    #[test]
    fn detached_menu_rows_focus_their_individual_paths() {
        for path in ["/fixture/one", "/fixture/two"] {
            let wt = serde_json::from_value(serde_json::json!({"branch":"","path":path,"sha":"abcd","dirty":false})).unwrap();
            let (id, label) = super::worktree_item("repo", &wt);
            assert_eq!(id, format!("wt:repo:{path}"));
            assert!(label.contains(path));
        }
    }
}
