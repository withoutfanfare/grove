# grove JSON API

> Last checked against grove-cli: 2026-11-29
> Source of truth: `lib/commands/*.sh` in [grove-cli](https://github.com/withoutfanfare/grove-cli). Where this page and the CLI disagree, the CLI wins.

## Overview

The `grove` CLI can print JSON instead of text, so that Grove (the Tauri app), scripts and other tools can drive it. Grove runs the CLI as a bundled sidecar and parses this output. The Rust side lives in `src-tauri/src/wt.rs` and `src-tauri/src/types.rs`.

### Design principles

1. **CLI first** - JSON output complements the human-readable output.
2. **Consistent schemas** - field names and types are predictable across commands.
3. **Structured errors** - failures return a JSON error object and a non-zero exit code.
4. **Additive changes** - new fields may be added; existing fields keep their type.

---

## Global conventions

### Enabling JSON output

Pass `--json`. Put it before or after the command name; both work.

```bash
grove ls my-repo --json
grove --json ls my-repo
```

`--pretty` pretty-prints the output.

### Field naming

- `snake_case` for field names, with one exception: `ls` emits `lastAccessed` in camelCase.
- Common names: `path`, `branch`, `repo`, `url`, `sha` (short form), `dirty`, `ahead`, `behind`.
- Counts that cannot be worked out (for example, no upstream) are `null`, never a placeholder string.

### Timestamps

Most commands give Unix timestamps in seconds (`accessed_at`, `last_commit_at`). `ls` is the exception: `lastAccessed` and `checked_at` are ISO 8601 strings in UTC.

### Exit codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | General error |
| 2 | Invalid input (`INVALID_INPUT`) |
| 3 | Not found (`REPO_NOT_FOUND`, `BRANCH_NOT_FOUND`, `WORKTREE_NOT_FOUND`) or already registered (`REPO_EXISTS`) |
| 4 | Git failure, worktree already exists, protected branch, or a database or site in use (`GIT_ERROR`, `WORKTREE_EXISTS`, `PROTECTED_BRANCH`, `DATABASE_IN_USE`, `SITE_IN_USE`) |
| 5 | Database, hook or I/O failure (`DATABASE_UNKNOWN`, `DATABASE_UNSAFE`, `HOOK_FAILED`, `IO_ERROR`, `COMMAND_FAILED`) |
| 6 | Removal refused (`REMOVAL_BLOCKED`, `WORKTREE_IN_USE`, `WORKTREE_LOCKED`) |

To see every code in use, search the CLI for `error_exit`.

### Error format

With `--json`, an error is printed to stdout as:

```json
{
  "success": false,
  "error": {
    "code": "WORKTREE_LOCKED",
    "message": "worktree is locked (reason); run 'grove unlock my-repo feature/x' first if you really mean to remove it"
  }
}
```

The exit code follows the table above. `error.code` is the stable part; `error.message` is for people.

---

## Commands

### `grove repos`

```bash
grove repos --json
```

Array of `{ "name": string, "worktrees": integer }`.

### `grove ls`

Lists the worktrees of one repository.

```bash
grove ls <repo> --json
```

Response: an array of worktree objects (`[]` when there are none).

```json
{
  "path": "/Users/example/Herd/example-app-worktrees/staging",
  "branch": "staging",
  "sha": "8e8b50d",
  "url": "https://example-app.test",
  "dirty": false,
  "ahead": 0,
  "behind": 0,
  "mismatch": false,
  "locked": false,
  "lock_reason": "",
  "health_grade": "A",
  "health_score": 95,
  "lastAccessed": "2026-09-25T07:28:30Z",
  "merged": false,
  "stale": false,
  "base_ref": "origin/develop",
  "base_sha": "9a7501bf96f0...",
  "head_sha": "8e8b50d55627...",
  "behind_base": 1,
  "behind_threshold": 50,
  "checked_at": "2026-11-29T22:47:55Z"
}
```

| Field | Type | Description |
|-------|------|-------------|
| `path` | string | Absolute path of the worktree |
| `branch` | string | Branch name (empty for a detached HEAD) |
| `sha` | string | Short commit SHA |
| `url` | string | Site URL (may be empty) |
| `dirty` | boolean | Has uncommitted changes, or the status could not be read |
| `ahead` / `behind` | integer or null | Commits ahead of or behind the branch's upstream; `null` when unknown |
| `mismatch` | boolean | The branch has been switched since the folder was made, so the folder name no longer matches the branch |
| `locked` | boolean | The worktree is locked with `grove lock`; removal is refused until it is unlocked |
| `lock_reason` | string | Why it was locked; empty when `locked` is false or no reason was given |
| `health_grade` | string | `A`, `B`, `C`, `D`, `F`, or `?` when the comparison could not be trusted |
| `health_score` | integer | 0 to 100 |
| `lastAccessed` | string or null | ISO 8601 timestamp |
| `merged` | boolean or null | The branch is contained in the base branch; `null` when unknown |
| `stale` | boolean or null | Behind the base by more than `behind_threshold` |
| `base_ref`, `base_sha`, `head_sha` | string | What the merge and stale checks compared |
| `behind_base` | integer or null | Commits behind the base branch |
| `behind_threshold` | integer | The stale threshold in use (`GROVE_STALE_THRESHOLD`, default 50) |
| `checked_at` | string | When the comparison was made |

### `grove status`

```bash
grove status <repo> --json
```

Array of `{ branch, path, sha, dirty, changes, ahead, behind, stale, age, age_days, merged }`. `changes` is the number of changed files; `age` is text such as `3mo`; `age_days` is an integer.

### `grove add`

```bash
grove add <repo> <branch> --json
```

Response: `{ "path", "url", "branch", "database" }`, all strings. Hooks run as part of the command.

### `grove rm`

```bash
grove rm <repo> <branch> --json
```

Response: `{ "success": true, "repo", "branch", "path", "branch_deleted": boolean, "db_drop_requested": boolean, "ignored_archive": string }`.

With `--keep-ignored`, `ignored_archive` gives the path to the verified compressed archive. It is empty when no archive was needed. A failed archive or a change to the ignored files before removal stops that worktree with `RECOVERY_FAILED`. Pass the same option to `removal-check` for a read-only preview.

A locked worktree is refused even with `-f`: the command fails with `WORKTREE_LOCKED` (exit 6). Other safety refusals use `REMOVAL_BLOCKED` or `WORKTREE_IN_USE` (exit 6) and `PROTECTED_BRANCH` (exit 4).

### `grove lock` and `grove unlock`

```bash
grove lock --path=<folder> <repo> <branch> [reason] --json
grove unlock --path=<folder> <repo> <branch> --json
```

Grove always passes `--path=`, so the command acts on the worktree the user confirmed. With a branch, it fails with `WORKTREE_NOT_FOUND` (exit 3) if the branch is no longer checked out in that folder. For a detached worktree, Grove passes `''` as the branch when it gives a lock reason, and leaves the branch out otherwise.

Response: `{ "success": true, "repo", "branch", "path", "locked": boolean, "lock_reason": string }`.

`grove unlock <repo>` with no branch is a different command: it clears stale git lock files in the repository.

### `grove info`

```bash
grove info <repo> <branch> --json
```

Response, grouped by topic: `repo`, `branch`, `path`, `url`, `bare_repo`, then the objects `database` (`name`, `exists`), `git` (`sha`, `sha_short`, `branch`, `tracking`, `ahead`, `behind`, `dirty`, `changes`, `last_message`, `last_author`, `last_date`), `uncommitted` (`total`, `staged`, `modified`, `untracked`), `disk` (`size_bytes`, `size_human`, `node_modules_bytes`, `vendor_bytes`), `framework` (`detected`, `version`, `php_version`, `node_deps`), `timestamps` (`accessed_at`, `last_commit_at`, Unix seconds) and `health` (`grade`, `score`, `issues`).

### `grove summary`

```bash
grove summary <repo> <branch> --json
```

Response: `repo`, `branch`, `path`, `base`, `ahead`, `behind`, `ahead_commits_total`, `behind_commits_total`, `uncommitted` (`total`, `staged`, `modified`, `untracked`), `diff` (`shortstat`, `summary`), and the arrays `ahead_commits` and `behind_commits` of `{ sha, subject }`.

### `grove recent`

```bash
grove recent [count] --json
```

Array of `{ repo, branch, path, url, accessed_at, accessed_ago, dirty }`. `accessed_at` is Unix seconds.

### `grove health`

```bash
grove health <repo> --json
```

Response: `repo`, `overall_grade`, `overall_score` (and `score`, the same number), `worktree_count`, `summary` (`healthy`, `warning`, `critical` counts), `issues` (array of `{ path, severity, worktree, message }`) and `worktrees` (array of `{ path, branch, grade, score, issues }`).

### `grove branches`

```bash
grove branches <repo> --json
```

Response: `{ "repo": string, "branches": [ { name, type, has_worktree, upstream_gone, worktree_path, sha, last_commit_at } ] }`. `type` is `local` or `remote`; `last_commit_at` is Unix seconds.

### `grove prune`

```bash
grove prune <repo> --json
```

Clears stale worktree references and lists local branches already merged into the base branch. It deletes those branches only with `-f`. Response: `{ "repo", "stale_refs_pruned": integer, "merged_branches": [ { name, deleted, reason } ], "summary": { branches_found, branches_deleted } }`. The desktop app uses `prune-plan` and `prune-execute` for its confirmed cleanup.

### Other commands

Grove also calls `pull`, `pull-all`, `sync`, `clone`, `register`, `repair`, `prune-plan`, `prune-execute` and `removal-check` with `--json`; `src-tauri/src/types.rs` holds the matching Rust types. `grove doctor` and `grove clean` print text only and do not produce JSON.

---

## Tauri integration

Grove runs the bundled CLI through `src-tauri/src/wt.rs`, which:

- spawns the sidecar with `--json` and the command's arguments;
- parses stdout as JSON;
- on a non-zero exit, parses the `{ "success": false, "error": { "code", "message" } }` object into a `WtError`;
- reports a clear error when the output is not valid JSON.

The TypeScript types for the responses are in `src/types/wt.ts`.

---

## Versioning

The CLI version is printed by `grove version`. There is no separate API version: changes are additive, and a field that changes type is a breaking change.
