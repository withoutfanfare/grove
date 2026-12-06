# Changelog

All notable changes to Grove will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.7.0] - 6 December 2026

### Added

- Detached worktrees (not on a branch) can be locked and unlocked from the actions menu.

### Fixed

- Lock and unlock act on the folder shown on the card. If its branch has moved to another folder since you confirmed, Grove refuses instead of unlocking the other folder.
- Editing a disabled hook in Grove no longer re-enables it.
- The Help page's hook examples now back up a database before it is dropped (unless "Skip database backup" is ticked), and tear down Docker services before the worktree folder is removed.

## [0.6.0] - 6 December 2026

### Added

- The batch delete dialog can deselect worktrees it will skip, one at a time or all at once. They are also unticked in the main list.
- Removing a worktree with ignored files can offer a checked archive of those files first.

### Changed

- Batch delete removes the worktrees that are ready without waiting for every check to finish. Blocked worktrees stay selected.
- Updates the bundled grove command-line tool, which now publishes only recovery archives it has checked.

### Fixed

- Pull All and Pull selected could update a folder you never confirmed, because they matched worktrees by branch name only. Each pull, including a resumed one, now goes to the confirmed folder and is refused if the branch has moved.
- The Help page's database example dropped a worktree's database on every removal. It now drops it only when "Drop associated database" is chosen, after the worktree is gone, and uses each worktree's own database name.
- Switching a hook on or off could change the file a link pointed to rather than the hook. Creating a hook in a linked event folder is now refused.
- A removal preview that stalls now stops after a minute.
- Fixes to refreshing, pulls, the delete dialogs, the health report and the PR lookup. The lookup now says when `gh` is not installed.
- A locked worktree with no branch shows the safely quoted `git worktree unlock` command to unlock it.

## [0.5.0] - 30 November 2026

### Added

- Lock Worktree and Unlock Worktree in a worktree card's menu. Unlocking asks for confirmation.
- A Locked badge on locked worktrees, with the reason shown on hover. Delete is disabled for a locked worktree, and locked worktrees cannot be ticked for batch delete.

### Changed

- The Mismatch badge now means the branch has been switched since the folder was made. A short custom folder name is no longer a mismatch.

### Fixed

- The Help page and the starter hook template now list the real hook variables (`GROVE_REPO`, `GROVE_BRANCH`, `GROVE_PATH` and so on) instead of the old `WT_*` names, and describe the real hook and config locations.

## [0.4.11] - 10 November 2026

### Fixed

- Deleting a worktree could hang until it timed out when the command had finished but a background process it started was still running. Grove now waits a moment for the last output and carries on.
- The worktree list no longer refreshes part-way through deleting several worktrees, which could make the next deletion fail.
- The message after deleting several worktrees now also says how many were not started.

## [0.4.10] - 10 November 2026

### Fixed

- Activity receipts could still keep part of a password or token when a quoted value contained a backslash before a quote and ran over a line break, or was followed by a second credential. These are now hidden in full.
- A stray quote after a credential could hide the lines that followed it in a receipt.
- Updates the bundled grove command-line tool to the latest develop build: removal is allowed when a worktree's database is unknown unless a drop is requested, a worktree with no commits can be cleared, and status and removal checks no longer take optional Git locks.

## [0.4.9] - 10 November 2026

### Fixed

- Activity receipts could keep part of a password or token when extra text followed a closing quote, when a single-quoted value ended in a backslash, or when a quoted value ran over a line break. The whole value is now hidden.
- The worktree list could stay on its loading placeholders after its data had arrived, while another repository was still loading.
- Updates the bundled grove command-line tool with fixes to removal previews, pruning, status time limits, database drops and confirmed removals that were wrongly refused.

## [0.4.8] - 9 November 2026

### Fixed

- Worktrees with files offloaded to iCloud no longer fail the delete safety check or stall the worktree list. Grove now compares file size and modified time, so it does not download every file to check for changes.
- A worktree whose status cannot be read is shown as not clean, with "status unknown", instead of appearing clean.

## [0.4.7] - 9 November 2026

### Fixed

- The worktree list still hung on a worktree offloaded to iCloud, because the fallback status checks had no time limit. They now do, and a worktree that has already timed out is not checked again.

### Changed

- Grove is now released under the MIT licence.

## [0.4.6] - 9 November 2026

### Fixed

- A worktree whose files are offloaded to iCloud no longer hangs the worktree list: its status check gives up after 10 seconds and shows as unknown.
- The activity log fully hides quoted passwords that contain an escaped quote.
- Switching repository while the previous one is still loading no longer hides the loading state of the new one.
- Read-only Git commands such as `git status` no longer trigger a rebuild of the app's build information.

## [0.4.5] - 8 November 2026

### Fixed

- Delete worktrees: the safety check no longer refuses worktrees whose database cannot be identified (such as Codex and t3 worktrees) unless you ask to drop the database.

## [0.4.4] - 8 November 2026

### Fixed

- Delete merged branches: a slow plan from an earlier opening no longer replaces the current list or interrupts a deletion in progress.
- Delete worktree: a safety check from an earlier opening can no longer mark the newly opened worktree as removed.
- The worktree list no longer stays stuck on loading placeholders after a batch delete.
- The activity log fully hides quoted passwords containing spaces and quoted keys such as `"password":"…"`.
- Pull all rejects detached worktrees straight away instead of re-listing the repository for each one.
- Build information now records the correct app revision after commits on any branch or worktree, and the bundled CLI is verified as the exact copy shipped.

## [0.4.3] - 3 November 2026

### Fixed

- Bundled CLI 4.2.1 permits Pull and Sync without a database. Explicit shared database settings are preserved; hooks are skipped when the database is unknown.
- Detached worktrees retain distinct path-based progress identities, avoiding blank failures and incomplete batch progress. Pull reports that a checked-out branch is required.

## [0.4.2] - 3 November 2026

### Fixed

- Packaged CLI diagnostics return a failing exit status when startup fails on macOS. The release check verifies both the working bundle and a temporary copy missing its CLI, including refusal to use a separate CLI from PATH.
- The 0.4.1 candidate was not installed after this failure was caught during package acceptance; 0.4.2 includes the bundled CLI startup fix.

## [0.4.1] - 3 November 2026

### Fixed

- Restored bundled CLI startup on macOS: completed commands no longer fail when their process group contains only zombies. Grove includes its CLI and needs no separate CLI installation.
- Startup errors retain their real reason and offer Retry and Copy diagnostics. Removed the placeholder installation link and corrected the help links.
- Added a read-only packaged CLI startup check and a minimal-PATH release gate to catch this failure before installation.

## [0.4.0] - 3 November 2026

### Added

- Authoritative read-only deletion checks and exact branch-cleanup previews, with checked commits, comparison bases and per-target outcomes.
- Session Activity receipts, health explanations, per-repository observation times and visible failed checks.
- Runtime CLI digest and compatibility diagnostics, a pinned CLI input and a clean macOS build lane.

### Fixed

- Missing cached worktrees reconcile without repeated deletion failures. Routine deletion keeps safety checks enabled and keeps branches by default.
- Failed merge, stale, diff and sync checks remain unknown; background errors, updater failures and effective configuration retain their actual meaning.
- Commands own bounded process groups, batch progress and cancellation have identities, and recovery checkpoints use ordered atomic writes.
- Updated dependencies and verified compatible test tooling to resolve the reported npm advisories.


## [0.3.12] - 6 October 2026

### Fixed

- Detached worktrees whose folder name contains two dots in a row (for example `app..backup`) can now be deleted. Previously they were rejected, and one such folder stopped a whole batch removal.

## [0.3.11] - 6 October 2026

### Added

- Detached worktrees (ones with no branch) can now be selected and deleted. The bundled CLI removes them by folder with the new `grove rm --path=`, which only accepts a genuinely detached worktree, and the removal safety check still runs.

### Fixed

- The operation results list now fills the side panel instead of stopping at 400px and leaving the rest of the panel empty.

## [0.3.10] - 5 October 2026

### Fixed

- Removing worktrees no longer fails with "cannot determine database" for worktrees Grove did not create (such as Codex worktrees with no `.env`). The bundled CLI now removes them and skips the database backup and drop rather than guessing a database.
- Keep the top-right toolbar buttons below the window drag strip so they can be clicked.

## [0.3.9] - 26 September 2026

### Fixed

- Show failed pulls as failures in bulk progress, resumed operations and the completion notification, preserving the CLI's error message.
- Report unlock deletion failures even when the CLI exits successfully.
- Bundle grove-cli PR #5 and add regression fixtures for unreachable remotes, invalid stale thresholds and lock deletion failures.

## [0.3.8] - 26 September 2026

### Fixed

- Handle updated grove-cli health output, including unknown grades and merge status, and preserve separate health issues throughout the overview.
- Display unlock results and explain why recent or active locks are retained.
- Respect configurable stale thresholds in badge text and avoid claiming merged worktrees are always safe to remove.
- Bundle the grove-cli fixes merged in PR #4, with captured-output regression coverage.

### Changed

- **Deleting a worktree runs the removal gate, and the dialogue relays its answer** - `grove rm` now refuses when a worktree has uncommitted changes, commits no remote has, or a live agent session, and says exactly what would be lost. The delete dialogue shows that account line by line and offers no way past it: save the work, or wait for the session to end, then try again

### Removed

- **The Worktree Ledger integration** - The ledger risk, drift, checkpoint and lease badges, the details panel's ledger section, the overview's "Drifted or at risk" group, "Record a checkpoint first" and "Open in Waypoint" are gone, and Grove no longer runs `way`. The ledger is retired; the removal gate and the per-worktree lease that replace it live in the CLI and the agent hooks

## [0.3.7] - 7 August 2026

### Changed

- **Release metadata only** - No functional change. `package-lock.json` was left at the previous number during the 0.3.6 release; this release brings every version file back into step

## [0.3.6] - 7 August 2026

### Changed

- **Bundled grove CLI updated to 4.1.0, cutting the cost of every worktree listing** - Listing a repository's worktrees previously spawned three Waypoint processes per worktree to fetch the ledger overlay, which was around three quarters of the time a listing took. The bundled CLI now fetches the whole overlay in a single batch per listing, so the cost no longer scales with the number of worktrees. This is the CLI-side fix that the app-side mitigations in 0.3.3 were working around

## [0.3.5] - 6 August 2026

### Changed

- **Tray menu rebuilds are 6× faster (measured 16.1s → 2.5s)** - The menu-bar tray rebuilds after every Grove action, and each rebuild listed every repository serially with the full ledger overlay — three Waypoint processes per worktree — despite the menu showing only branch names, dirty dots and behind-counts, none of which come from the ledger. Rebuilds now use a ledger-free listing and fetch all repositories concurrently
- **Disk usage no longer pays for a ledger listing it doesn't read** - Working out a repository's disk usage listed its worktrees with the full ledger overlay just to learn their paths. It now uses the same ledger-free listing
- **Health checks and disk scans respect their 5-minute throttle across relaunches** - The overview's expensive tier (repository health at ~3.5s per repo, plus a full directory walk of every worktree) was throttled to once per five minutes — but the throttle clock lived in memory, so every app launch started from zero and re-ran the lot. The timestamp is now saved with the cached snapshots, so relaunching within the window costs nothing
- **A failed worktree listing no longer runs the identical command a second time** - The "fallback" from the status fetch to the list fetch invoked the very same CLI command, doubling the wait on every failure before the error could surface

## [0.3.4] - 6 August 2026

### Fixed

- **Launching Grove shows the window immediately instead of thirteen seconds of nothing** - Startup built the tray menu before the hidden main window was allowed to appear, and building it runs `grove ls` for every repository in turn — so the app sat invisible for the duration, with the loading screen flashing up only after the wait was already over. The window now shows first, and the tray opens with a placeholder ("Loading worktrees…") that fills in off the main thread through the same refresh path every Grove action already uses

## [0.3.3] - 6 August 2026

### Fixed

- **Opening a repository no longer shows "Request timed out" while the list is still loading** - Selecting a repository raced the fetch against a 10-second timer, but `grove ls` on a fourteen-worktree repository legitimately takes ~8-9s warm and longer cold, so the toast fired while the data was seconds from arriving — an error message for something that was working. The timeout is now 60 seconds, and it should almost never be reached: the first visit to a repository after launch now paints instantly from the overview's persisted snapshot (the same `list_worktrees` data, saved across launches) and revalidates silently in the background, exactly as revisits within a session already did. The skeleton-and-wait now happens only for a repository the overview has never seen
- **Selecting a repository no longer runs the same CLI listing twice** - Both the repository list's click handler and the dashboard's selection watcher fetched the worktree list, so every click spawned two identical `grove ls` runs — each fanning out git status plus three `way` ledger processes per worktree — and one result was thrown away. Concurrent fetches for the same repository now share a single run
- **A file-watcher refresh no longer swaps the painted list back to skeletons** - The watcher's refresh used the visible loading path, so a change detected mid-view replaced real cards with placeholders for the length of a full CLI round trip. It now revalidates silently, updating the cards in place

### Changed

- **Auto-refresh polls less aggressively (60s active / 5m idle, was 10s / 60s)** - The poll re-runs `grove ls` for the selected repository, which costs seconds of CPU across dozens of processes on a large repository — every 10 seconds, indefinitely, mostly to discover nothing changed. Real changes already arrive through the file watcher and through the refresh that follows every Grove action; the poll is a backstop, and now behaves like one

## [0.3.2] - 6 August 2026

### Fixed

- **A worktree the ledger blocks removal of is no longer labelled "Clear"** - `removal_blocked` is relayed from the ledger, never derived from the risk level, so it can be true while no risk level is reported. The badge row checked only the risk, so a worktree the ledger was actively refusing to release was positively labelled **Clear**. An absent risk badge already reads as "nothing at risk"; stating "Clear" over a block is worse, because it is an explicit claim. The details panel had the same hole from the other side — it mentioned the block only when a risk level was also present, so a block on its own returned "Clear — the ledger found nothing". Both now treat the refusal as its own fact: "Clear" requires the removal not to be blocked, and a new **"Removal blocked"** badge appears whenever it is, including alongside a risk badge — the severity and the refusal are different things, and the refusal is the one that changes what you can do next
- **The background repository refresh works at all** - Grove refreshes every repository on a five-minute timer so ahead/behind counts stay honest between actions. It did this by calling `grove fetch`, a command the CLI did not have; every call failed and the counts silently went stale. The bundled CLI now provides it — remote refs only, no checkout, nothing merged or rebased, so it is safe against a repository you are working in
- **A hung `way` can no longer leak a thread on each timeout** - Terminating on timeout could only reach the direct child on Windows, so a surviving grandchild kept the output pipes open and the (deliberately detached) reader threads never exited, accumulating one per timeout. The whole process tree is now terminated, closing the pipes so those readers finish on their own. Compile-checked for Windows but not runtime-verified. macOS and Linux were already correct

## [0.3.1] - 6 August 2026

### Fixed

- **Selecting a repository with many worktrees no longer looks like a freeze** - Grove reads its worktree list from `grove ls`, which walked worktrees one at a time — each costing its own git calls plus, with the ledger on, three `way` processes. The wait therefore grew in step with the worktree count, and a repository with fourteen took 15–17s (around 30s from cold) before anything appeared. At that length it does not read as slowness, it reads as a hang. The bundled CLI now gathers that status concurrently, roughly halving it (measured 15.4–17.2s to 7.8–8.5s on the same repository). Repositories with a single worktree are unaffected. Tune or disable with `GROVE_STATUS_PARALLEL` (default 8; `1` restores the old serial walk)
- **A hung `way` can no longer defeat its own timeout** - On timing out, the checkpoint call killed the process tree and then waited for its output-reader threads. That made the timeout conditional on every writer having died: where only the direct child can be killed, a surviving grandchild keeps the inherited pipe open, the readers block on it for ever, and the wait never returns — hanging the very call the timeout exists to bound. The readers are now detached, since that path discards their output anyway
- **The `way` lookup test no longer mutates the process-wide `PATH`** - Rust tests share one process and run concurrently, so it changed `PATH` for every test running alongside it, and left it changed if it failed part-way; anything resolving a command by name could fail intermittently. Lookup now takes an explicit search path that the test supplies

## [0.3.0] - 6 August 2026

### Changed

- **Grove now uses Waypoint's words for a ledger risk, not the service's** - A worktree read as `Risk: critical`, `Risk: warning` or `Risk: note`, while Waypoint — reading the same `way worktree removal-check` — said "At risk", "Needs a look" and "Worth knowing". Two apps answering the same question in two vocabularies is how a reader learns to trust neither, so Grove has adopted Waypoint's, which are plain English and already shipped. The badge, its tooltip, its screen-reader label, the details panel's Risk row and the overview's attention list all now say the same words. The raw level names stay where they belong — on the wire, and in the comparisons that decide what needs attention

### Added

- **A "Clear" badge for a worktree the ledger checked and cleared** - Previously a risk-free worktree showed no risk badge at all, which is a verdict delivered by silence: the reader cannot tell "the ledger checked and found nothing" from "nobody asked". Grove now says "Clear" when the check answered and found nothing, keeping "Risk unknown" for when it could not answer. A null risk still never reads as safe
- **A guard test that fails if a raw level name reaches user-facing text** - `src/components/guards.test.ts` mounts the three components that show a risk and asserts no rendered text, tooltip or `aria-label` contains `critical`, `warning` or `informational`, and that the words still match Waypoint's. Grove and Waypoint drifted apart on exactly this wording within one slice; the guard is what makes the next drift fail a test rather than reach a user. Waypoint carries the matching guard

## [0.2.3] - 6 August 2026

### Fixed

- **Six review findings in the Waypoint seam and the delete dialogue** - A missing worktree directory failed the same way a missing binary does, so users were wrongly told to install Waypoint; the directory is now checked first. Locating the binary no longer runs an untimed `way --version` that a hung `way` on `PATH` could wedge. Delete and checkpoint can no longer run concurrently in a way that conflicts. Documentation now distinguishes an *unstated* claim from an *expired* one

### Changed

- **`@stuntrocket/ui` upgraded to 0.9.3, and Grove's local token patch removed** - 0.9.3 carries the `tokens.css` ordering fix at source, so Grove no longer restates the dark-mode borders, hover surfaces, selection, scrollbars, status subtles and shadows in its own `.dark` block. No visual change — the resolved colours are identical either way; the fix simply now lives in the design system rather than being worked around downstream. The upgrade adds a success-coloured span to the status badge, which sits before the diff-stats badge in the DOM, so `WorktreeCard`'s unscoped `find('span.text-success')` began matching "Synced" instead of "+120"; the rendered output was never wrong, and the assertion is now scoped to the diff-stats badge by `data-testid`

## [0.2.2] - 6 August 2026

### Fixed

- **The header and filter toolbar were a different colour to the rest of the app** - Both carried a hard-coded `rgba(3, 7, 18, ...)` background — `#030712`, a near-black blue — dating from the original dark-theme redesign, before Grove moved to the `@stuntrocket/ui` palette. Everything else moved to the library's neutral surfaces and these two did not, so the top of the window read as a visibly darker, blue-tinted band against the `#171717` content and the `#1E1E1E` sidebar. Both now derive from `--color-surface-raised`, the same token the sidebar uses, keeping their existing translucency so the backdrop blur still reads
- **`package-lock.json` still claimed version 0.1.0** - The lockfile carries the app's own version and had never been refreshed through the 0.2.0 or 0.2.1 releases. It now tracks the real version alongside `Cargo.lock`

## [0.2.1] - 6 August 2026

### Fixed

- **The interface lost its borders, hover states and selection highlights** - `@stuntrocket/ui` declares its light-mode `:root` token block *after* its `.dark` block. Both selectors carry the same specificity, so source order decided it and the light values silently replaced the dark ones. Every alpha border, hover surface, selected-row surface and scrollbar was therefore painted black-on-black — `rgba(0,0,0,0.08)` over a `#171717` surface — leaving panels, cards and list rows with no visible edges and no response to the mouse. Surface, text and accent colours were unaffected, which is why the app looked drained rather than obviously broken. Fixed at source in the library by moving the light-mode block above the dark one; Grove restates the correct dark values in its own `.dark` block meanwhile, since it installs the published 0.8.2 and cannot see the source fix until the library is republished. The restatement in `src/styles.css` can be deleted at that point

## [0.2.0] - 6 August 2026

> First entry to carry the app's real version. Earlier headings are calendar
> months from before the version was tracked; they are left as they were.

### Added

- **Worktree Ledger risk and agent lease on worktree rows** - The ledger overlay now carries the worktree's risk and its agent lease, so the risk badge finally has something to show and Grove can say when an agent session is working in a worktree ("claude working here", with the session, machine and expiry on hover). Expired claims and the full holder appear in the details panel
- **"Risk unknown" is now stated, never implied** - Risk and lease each arrive with their own availability flag, and Grove reads that rather than the value alone: a null risk from a check that answered means nothing was found, a null risk from a check that could not run means nobody could tell. The second gets its own badge, because the *absence* of a risk badge is itself a claim ("nothing at risk"). A risk nobody could establish also joins the Overview's "Drifted or at risk" group, named as unknown rather than described as drifted — that panel is the one place that aggregates safety, so an unknown left out of it is silently counted as fine
- **"Open in Waypoint"** - A worktree with a ledger record gains an Open in Waypoint entry in its Actions menu, opening Waypoint on that record via `waypoint://worktree?worktree_id=<id>`. Read-only in both directions: Waypoint displays the record and has no removal, acknowledge or override control to offer back. The id is validated before it goes into the URL, and the entry is hidden when there is no record to open

### Fixed

- **Ledger badges never actually appeared** - The overlay was produced only by `grove status --json`, but Grove reads `grove ls --json`, so no overlay had ever reached the app and the badges shipped alongside it had nothing to render. The bundled CLI now emits it from both

### Changed

- **Listing worktrees is slower when the ledger is in use** - Ledger facts now cost roughly 600 ms per worktree, because Grove asks the ledger for a risk and a lease it previously did not have. The three `way` calls behind each row run concurrently rather than one after another, which keeps it well under a second and a half per worktree; without `way` installed nothing changes

## [2026.06] - June 2026

### Added

- **Services Panel** - A new topbar panel showing app service status from `grove services status --json`: Supervisor and Redis daemon health, then each registered app with its Supervisor worker state, scheduler LaunchAgent state, active worktree, and Start/Stop/Restart actions, plus a one-click Horizon dashboard link for Horizon apps. Includes a worktree switcher per app (points the `-current` symlink at a chosen worktree via `grove services switch`, cycling services around the change) and silent auto-refresh every 15 seconds while the panel is open. Replaces the need for the retired `devctl status` and `devctl switch` workflows

- **Batch worktree operations** — select multiple worktrees with hover checkboxes (shift-click for ranges, select-all in the toolbar) and delete or pull them in one action, with live progress and cancellation. Protected branches are excluded from multi-select; dirty worktrees are flagged before a batch delete
- **Overview Dashboard** - A cross-repository home screen shown whenever no repository is selected: portfolio stat strip (repos, worktrees, dirty, behind, disk usage), a grouped "Needs Attention" panel (repository errors with Repair, health issues, dirty, behind remote, cleanup candidates) and a Recent worktrees panel. Includes bulk **Pull all** (sequential, with live progress, cancel and retry) and bulk **Prune all** behind a mandatory confirmation listing exactly what will be deleted. Snapshots cache to localStorage for instant paint, with a tiered background refresh (worktree lists ×3 concurrent; health and disk usage throttled to once per five minutes per repository). Reachable via the sidebar Overview button, Cmd+0, or the command palette
- **Worktree Focus Persistence** - Selecting a worktree (click, Enter, or J/K navigation) keeps it focused so keyboard shortcuts and palette actions always have a target; tray and recents navigation use transient focus that auto-clears
- **Filter Count Chips** - Live per-filter match counts on the worktree filter segmented control
- **Broader Worktree Search** - Search now matches worktree path and purpose note as well as branch name
- **Auto-Focus on Creation** - Newly created worktrees are focused and scrolled into view when the create modal closes
- **Tray Menu Auto-Refresh** - The system tray menu rebuilds (debounced) after create, delete, pull, sync, and prune operations so its quick-switch list always reflects current state
- **Coloured Diff Stats** - Worktree card diff badge now shows insertions in green and deletions in red instead of a single neutral figure
- **Plain-English Health Findings** - The health report now groups findings by worktree and explains each in plain English (e.g. "37 uncommitted changes") with why it matters, the exact points deducted, and inline fix actions (Pull, Sync, Open in Editor, Go to Worktree, and Remove… via the usual delete confirmation). Severity chips and summary tiles explain themselves on hover, and an expandable "How scoring works" section shows the full deduction table, grade bands, and severity brackets. The Overview's health attention items show the same translated findings

### Changed

- **Tidier Sidebar Header** - The sidebar's top section is now three rows instead of four: clone and global-config buttons sit beside the Overview button as a header toolbar, both tabs show live count chips (repositories and recent), and the floating "n repos · n worktrees" line is gone (portfolio totals live on the Overview page)
- **Launch Lands on the Overview** - The app no longer auto-selects (or restores) a repository at launch; it opens onto the new Overview home screen instead
- **Global Shortcuts Wired Up** - Cmd+T/Cmd+B/copy/Cmd+Enter shortcuts now act on the focused worktree, gated so they no longer swallow native keystrokes (notably Cmd+C) when no worktree is focused
- **Cmd+Shift+W Quick Switch** - The global quick-switch shortcut now opens the command palette instead of doing nothing
- **Instant Repo Switching** - Previously loaded repositories render their cached worktrees immediately on switch with a silent background revalidation, instead of a blank loading state
- **Persistent Filter and Sort** - Worktree filter and sort selections survive repo switches and app restarts
- **Compact UI Density** - Tighter badges, keyboard hints, and spacing with softer card shadows across the dashboard for a denser, more scannable layout

### Fixed

- **Worktree Deletion Reported False Failures** - Deleting a worktree showed "Failed to delete worktree" (and the row lingered until a manual refresh) even though the worktree had already been removed. The bundled `grove` CLI renamed its `rm --json` field `db_dropped` to `db_drop_requested` (the database drop is hook-delegated, so the CLI reports the request rather than a confirmed outcome) and Grove's mirrored types had drifted, so strict JSON parsing failed with `missing field 'db_dropped'`. The types now match the CLI, the response parses cleanly, and the list refreshes immediately; a Rust contract test pins the CLI's JSON shape to catch future drift
- **Nullable Sync Counts** - Worktree ahead/behind counts may legitimately arrive as null from the CLI when the base ref cannot be resolved (e.g. a detached-HEAD worktree before a fetch); Grove now accepts this instead of failing the whole repository snapshot with "invalid type: null, expected u32"
- **Silent Revalidation Errors** - Background refresh failures on cached repositories no longer raise the error banner over a perfectly usable cached list
- **Accurate Health Issue Counts** - Health findings are counted individually (one per finding) even with older `grove` CLI builds that joined a worktree's findings into a single comma-separated message, and summary tiles now reflect worktree score brackets rather than issue rows
- **Stale Toast Tests** - Rewrote useToast tests against the current @stuntrocket/ui wrapper API, eliminating 24 pre-existing failures left over from the component library migration

## [2026.02] - February 2026

### Added

- **Tauri 2 Platform Plugins** - Integrated 10 new Tauri 2 plugins: single-instance, window-state, log, store, notification, global-shortcut, process, dialog, positioner, and vibrancy for a fully native desktop experience
- **Single Instance Enforcement** - Prevents multiple app windows from opening simultaneously; re-focuses the existing window when a second launch is attempted
- **Window State Persistence** - Remembers window position, size, and maximised state across app restarts using `tauri-plugin-window-state`
- **Structured Logging** - Replaced all `eprintln!` calls with structured `log::info!`, `log::warn!`, `log::debug!`, and `log::error!` calls via `tauri-plugin-log` for better diagnostics
- **Persistent Preferences Store** - New `useAppStore` composable backed by `tauri-plugin-store` to persist user preferences (last selected repo, sidebar width, sort order, expanded sections, notification preference) across restarts
- **Native OS Notifications** - Desktop notifications for long-running operations (pull-all completion, prune completion) via `tauri-plugin-notification`, only shown when the app window is unfocused
- **Global Keyboard Shortcuts** - System-wide shortcuts: Cmd+Shift+G to toggle app visibility, Cmd+Shift+W to quickly switch worktrees via `tauri-plugin-global-shortcut`
- **Native Context Menus** - Right-click context menu on worktree cards using native OS menus built with Tauri's `MenuBuilder`, with actions for open in editor/terminal/browser, copy path/branch/URL, pull, and delete
- **Window Vibrancy** - macOS translucent window effect using private API for a premium native appearance
- **Window Positioner** - Tray-icon-aware window positioning via `tauri-plugin-positioner`
- **Native Dialogs** - OS-native confirmation dialogs for destructive operations (delete worktree) via `tauri-plugin-dialog`
- **Process Control** - App quit and relaunch support via `tauri-plugin-process`
- **Last Selected Repo Persistence** - The previously selected repository is remembered and restored on app restart
- **Global Shortcuts in Help Modal** - New "Global Shortcuts" section in the keyboard shortcuts help tab documenting Cmd+Shift+G and Cmd+Shift+W

### Changed

- **Plugin Housekeeping** - Removed unused `tauri-plugin-opener` dependency from both Rust and npm packages
- **Tauri Configuration** - Enabled `macOSPrivateApi` for vibrancy support, set window to start hidden (restored by window-state plugin), enabled transparency
- **Capabilities** - Updated `capabilities/default.json` with permissions for all new plugins, removed opener permission
- **Sidecar Execution Logging** - CLI command execution and failures now logged via structured logging instead of stderr prints
- **File Watcher Logging** - File system watcher events use structured logging for better debugging
- **Config Resolution Logging** - Config layer resolution steps logged at debug level for troubleshooting

### Fixed

- **Repository Selection Race Condition** - `setRepositories` now sets the first repo synchronously before async-restoring the persisted preference, preventing test failures and potential UI flash

## [2026.02] - Early February 2026

### Added

- **Comprehensive Testing Infrastructure** - 87+ Rust backend tests and 245+ frontend Vitest tests covering stores, composables, types, and utilities
- **Command Palette** - Quick-access command palette for power users
- **Global Config UI** - Enhanced global configuration panel with full settings management

### Changed

- **Premium Dark Theme Redesign** - Complete UI overhaul with premium dark theme, improved visual hierarchy, and polished component styling
- **Help Modal** - Comprehensive help modal with keyboard shortcuts reference, feature documentation, and getting started guide

## [2026.01] - January 2026

### Added

- **Git Client Integration** - Open worktrees directly in configured Git clients (Fork, Tower, GitKraken, SourceTree, or custom)
- **Report Export** - Export repository health reports to desktop
- **Initial Release** - Grove desktop application with worktree management, repository health monitoring, system tray integration, hook management, and configuration editing
