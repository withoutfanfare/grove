// Grove Tauri backend
//
// This library provides the Rust backend for Grove.
// It bridges the Vue frontend to the grove CLI tool via Tauri IPC commands.

mod build_info;
mod commands;
mod config_files;
mod fs_safety;
mod hooks_fs;
mod operation_state;
mod process_runner;
mod tray;
mod trust_commands;
mod types;
mod watcher;
mod wt;

// Re-export types for external use
pub use types::{Repository, Worktree, WtError, WtResult};

mod updater;

use commands::{
    cancel_operation, check_wt_available, clone_repository, create_hook, create_worktree,
    delete_hook, derive_repo_name, dismiss_operation, fetch_pr_branch, generate_report,
    save_report_to_desktop, get_config,
    get_config_files, get_diff_stats, get_dirty_details, get_recent_commits, get_recent_worktrees,
    get_remote_branches, get_repo_disk_usage, get_repo_health,
    get_resumable_operations, get_uncommitted_files, get_worktree_status, get_wt_version,
    fetch_repo, is_watching, list_branches, list_hooks, list_repositories,
    list_services_status, list_worktrees,
    mark_interrupted_operations, open_config, open_in_browser, open_in_editor, open_in_finder, open_in_git_client,
    open_in_terminal, prune_repo, pull_all_worktrees, pull_selected_worktrees, pull_worktree,
    read_config_file, read_hook, refresh_tray_menu, register_repository, remove_selected_worktrees,
    remove_worktree, rename_hook,
    repair_repository, resume_operation, run_service_action, set_hook_executable,
    show_worktree_context_menu,
    start_watching, stop_watching,
    set_worktree_lock, switch_service_worktree, sync_worktree, unlock_repository, update_config_keys,
    write_config_file, write_hook,
};

use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // A packaged, read-only startup check exercises the exact sidecar resolver
    // and execution path without opening windows or starting normal UI work.
    let startup_check = std::env::args().any(|arg| arg == "--check-bundled-cli");
    let mut context = tauri::generate_context!();
    if startup_check {
        context.config_mut().app.windows.clear();
        tauri::Builder::default()
            .plugin(tauri_plugin_shell::init())
            .setup(|app| {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let result = wt::get_version(&handle).and_then(|version| {
                        wt::get_repositories(&handle).map(|repos| serde_json::json!({
                            "success": true,
                            "app_version": env!("CARGO_PKG_VERSION"),
                            "cli_version": version,
                            "repository_count": repos.len(),
                            "source": "bundled-sidecar"
                        }))
                    });
                    let code = if result.is_ok() { 0 } else { 1 };
                    let output = match result {
                        Ok(output) => output,
                        Err(error) => serde_json::json!({ "success": false, "error": error }),
                    };
                    println!("{}", output);
                    use std::io::Write;
                    let _ = std::io::stdout().flush();
                    // This diagnostic has no stores or windows to close. On
                    // macOS the event loop can return zero after exit(1), so
                    // finish the process with the actual probe result.
                    std::process::exit(code);
                });
                Ok(())
            })
            .run(context)
            .expect("error while checking the bundled CLI");
        return;
    }
    let builder = tauri::Builder::default();

    // Single instance must be registered first
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        // Focus existing window when a duplicate launch is attempted
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    builder
        // Phase 1: Foundation plugins
        .plugin(tauri_plugin_window_state::Builder::new().build())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::new().build())
        // Phase 2: Desktop integration plugins
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        // Existing plugins
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_shell::init())
        // Phase 4: Visual polish
        .plugin(tauri_plugin_positioner::init())
        // Phase 5: Distribution — auto-updater
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // Show main window FIRST (window-state plugin handles position
            // restoration). Nothing below may run before it: setup blocks the
            // main thread, and a slow step here is a blank screen, not a
            // loading screen.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
            }

            // Set up system tray with worktree menu (placeholder now, filled
            // in off the main thread)
            if let Err(e) = tray::setup_tray(app.handle()) {
                log::error!("[tray] Failed to set up system tray: {}", e);
            }

            // Handle window close to hide instead of quit (macOS behaviour)
            tray::setup_window_close_handler(app.handle());

            // Register global shortcuts
            setup_global_shortcuts(app.handle());

            log::info!("Grove started successfully");

            Ok(())
        })
        .on_menu_event(commands::handle_worktree_menu_event)
        .invoke_handler(tauri::generate_handler![
            // Repository and worktree commands
            list_repositories,
            list_worktrees,
            get_worktree_status,
            check_wt_available,
            get_wt_version,
            get_recent_worktrees,
            // Worktree management commands
            create_worktree,
            remove_worktree,
            pull_worktree,
            sync_worktree,
            // Phase 3: Branches, health, prune, pull-all
            list_branches,
            get_repo_health,
            // Services (Supervisor/Horizon/scheduler)
            list_services_status,
            run_service_action,
            switch_service_worktree,
            get_recent_commits,
            get_uncommitted_files,
            prune_repo,
            pull_all_worktrees,
            pull_selected_worktrees,
            remove_selected_worktrees,
            // Operation control
            cancel_operation,
            // Operation state persistence
            get_resumable_operations,
            resume_operation,
            dismiss_operation,
            mark_interrupted_operations,
            // Phase 4: Repository management
            clone_repository,
            repair_repository,
            unlock_repository,
            set_worktree_lock,
            generate_report,
            save_report_to_desktop,
            derive_repo_name,
            // File system watching
            start_watching,
            stop_watching,
            is_watching,
            // Dirty state details
            get_dirty_details,
            // Disk usage
            get_repo_disk_usage,
            // Diff stats
            get_diff_stats,
            // Background fetch
            fetch_repo,
            // Remote branches
            get_remote_branches,
            // Repository registration (drag-and-drop)
            register_repository,
            // GitHub PR integration
            fetch_pr_branch,
            // System integration commands
            open_in_editor,
            open_in_git_client,
            open_in_terminal,
            open_in_browser,
            open_in_finder,
            open_config,
            // Configuration commands
            get_config,
            get_config_files,
            read_config_file,
            write_config_file,
            update_config_keys,
            // Hook management commands
            list_hooks,
            read_hook,
            write_hook,
            create_hook,
            delete_hook,
            rename_hook,
            set_hook_executable,
            // System tray
            refresh_tray_menu,
            tray::set_tray_badge,
            // Context menus
            show_worktree_context_menu,
            // Auto-updater
            trust_commands::get_prune_plan,
            trust_commands::prune_repo_confirmed,
            trust_commands::get_removal_preflight,
            build_info::get_build_info,
            updater::check_for_update,
            updater::get_app_version,
        ])
        .run(context)
        .expect("error while running tauri application");
}

/// Register global keyboard shortcuts for toggling the Grove window.
fn setup_global_shortcuts(app: &tauri::AppHandle) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;

    let app_handle = app.clone();

    // Ctrl+Shift+G: Toggle Grove window visibility
    if let Err(e) = app.global_shortcut().on_shortcut("CmdOrCtrl+Shift+G", move |_app, _shortcut, event| {
        if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
            if let Some(window) = app_handle.get_webview_window("main") {
                if window.is_visible().unwrap_or(false) {
                    let _ = window.hide();
                } else {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        }
    }) {
        log::warn!("Failed to register Ctrl+Shift+G shortcut: {}", e);
    }

    let app_handle = app.clone();

    // Ctrl+Shift+W: Quick worktree switcher (show window and emit event)
    if let Err(e) = app.global_shortcut().on_shortcut("CmdOrCtrl+Shift+W", move |_app, _shortcut, event| {
        if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
                // Emit event to focus the search/command palette
                let _ = app_handle.emit("global_shortcut_quick_switch", ());
            }
        }
    }) {
        log::warn!("Failed to register Ctrl+Shift+W shortcut: {}", e);
    }

    log::info!("Global shortcuts registered");
}

#[cfg(test)]
mod capability_tests {
    #[test]
    fn the_main_webview_has_no_shell_grants() {
        let manifest: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        for grant in manifest["permissions"].as_array().unwrap() {
            let id = grant.as_str().or_else(|| grant["identifier"].as_str()).unwrap();
            assert!(!id.starts_with("shell:"), "unexpected shell grant {id}");
        }
    }
}
