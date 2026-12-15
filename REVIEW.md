# Reviewing worktree changes

Trace a reachable action from the UI through the Rust command and the Grove
CLI. For a race across a confirmation dialogue, check what the CLI validates
again at execution time. Identify the missing check and the state change
that would defeat it before reporting a risk.

Compare `validate_branch_name` and `validate_start_point` in
`src-tauri/src/wt.rs` with `validate_name` in Grove CLI’s
`lib/02-validation.sh`. The desktop app deliberately restricts the same
inputs. Parentheses are outside the accepted branch alphabet. The UI uses
`(detached)` to represent a detached worktree.
