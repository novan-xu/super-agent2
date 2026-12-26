# Development standard

## Repository rules

These rules apply to everyone working in the repository.

### Principles

1. A rule that must hold is enforced by code, not by a document.
2. Verification is static and deterministic, and no LLM reviews the work of another LLM.
3. Documents are written one sentence per line.
4. Code holds no comments.
5. A new enforced rule is added only when the same failure has happened twice, or when the owner explicitly requires it.

### AGENTS.md

- Keep it short.
- Link to the documents that hold the details instead of repeating them.
- Write it as advice, in words such as "prefer", "suggested" and "one reasonable way".
- Do not rely on it for anything that must hold; every such rule is a check in the repository.
- Name the one command that checks the repository, and link to the design and decision records.

### The check command

- Every repository has one command that runs every check, for example `pnpm check`, `make check` or `just check`.
- It runs the type or static checks, the tests, the build, the zero-comment check, the sentence-per-line check, and any other static check the project needs.
- The same command runs locally and in CI.
- It runs every step whose prerequisites passed and ends with a summary, so that one run shows all problems.
- Run it before opening a pull request.
- It exits with a non-zero code when anything fails, and names the file and line where it can.

### Pre-push hooks

In a repository with a full pre-push check, a successful full check on a clean working tree records the tree hash of the checked HEAD inside the Git directory of that clone.
Quick runs, failures and runs with uncommitted changes write no record.
The check command activates the repository's hook for the clone when `core.hooksPath` is unset.
It preserves an existing hook path that points elsewhere.
On push, skip the full check only when every commit being pushed has the recorded tree hash.
Otherwise run the full check.
Run fast content and secret guards on every push.

### CI

- Workflows run on pull requests, on pushes to the default branch, and on manual start.
- One workflow runs per platform the code must run on.
- Tool chain versions are pinned in the repository, downloaded in the workflow, and checked against their published checksums.
- Dependencies are installed from the lock file only, for example with `--frozen-lockfile`.
- A PowerShell step checks `$LASTEXITCODE` after every program it calls, since PowerShell does not stop on a failing program by itself.

### Tests

- No test fails because something took longer than expected.
- No test asserts how long something took.
- No test has a time limit of its own; only the pipeline's overall limit ends a run that hangs.
- Logic that depends on time is tested with a clock the test controls.
- A test waits for an event, never for a duration.

### Code

- No comments, in any file the repository tracks, including configuration, scripts and Markdown.
- The zero-comment check enforces it across the whole repository.
- Types are strict where the language offers it.
- Data from outside the program is checked against its declared shape before it is used.
- Line endings are LF, set in `.gitattributes`.

### Documents

- Prose is written one sentence per line, and a sentence is never wrapped across lines.
- This keeps edits to different sentences on different lines, so they do not conflict at merge.
- A check in the check command enforces it.
- Everything written in the repository is in English.
- Design decisions are recorded in `docs/decisions.md`, newest last.
- Each record gives the date and a title, then what was chosen, why, and what the other options were.
- The enforced rules are listed in one place in the design document, as a closed list.

## Super Agent rules

These rules apply when a Super Agent worker handles the ticket.
Contributor-mode repositories follow their project owner's rules alone.

### Worker and verification checks

Declare the full command in `.superagent2/check.json` or configure Woodpecker to run the full check on the pull request head.
The hub checks the default branch for a declaration or an active Woodpecker workflow before offering quick mode for a code ticket.
The runner sets `SUPERAGENT2_HUB_VERIFIES=1` in that worker session and its child processes.
It also sets it for every batch lane, because the batch's closing worker runs the full check once for all lanes, and names the integration branch's tracking ref in `SUPERAGENT2_CHECK_BASE` for the quick subset to compare against.
A lane session also carries `SUPERAGENT2_BATCH_LANE=1`, under which this repository's check command refuses `--full`.
The repository's check command then runs a quick subset covering the change unless the caller explicitly requests a full check.
A pre-push hook seeing the signal skips its full check and still runs every fast content or secret guard.
Without the signal the check command runs its usual full suite.
The hub verifies the exact pull request head before merging and runs a declared command without the worker signal.
When a promised workflow becomes unavailable, verification requires a passing declared check on that head.
Declare any post-merge deployment recipe in `.superagent2/deployment.json` for a separate deployment ticket.

### UI changes

Declare the repository-relative UI path patterns in `.superagent2/ui.json` under `paths`.
Provide a headless screenshot command for named views at 390 × 844 and 1440 × 900, and run the browser layout check at both sizes in the check command.
Check that the page has no horizontal overflow and that key elements stay in the viewport.
For a matching pull request, hand in light-theme PNG or JPEG screenshots in the ticket's screenshot folder with a view name, a width of `phone` or `desktop`, and a phase of `before` or `after`.
Use the default branch for the before captures and the pushed pull request head for the after captures.
Include an after image at each width and pair each after image with its before image if that view already existed.
List new views in `newViews` in the hand-in.
Hand in at most 16 images of up to 2 MiB each.

#### Super Agent browser commands

Run `pnpm install --frozen-lockfile` and `pnpm browser:install` to set up the browser checks locally.
The same install command runs on the macOS and Windows Woodpecker workers.
The lockfile verifies the Playwright packages, and the browser installer verifies the pinned Chrome Headless Shell archive with SHA-256 before extraction.
When updating Playwright, update the browser download version and checksums in `tools/page-dev/src/chromium.ts` to match the release.
Run `pnpm check --full` for all checks or run `pnpm layout` after `pnpm build` to rerun the browser checks alone.
A failed step does not stop the check, which ends with each step as passed, failed or not run and fails if any step did not pass.
The steps that use the build output are not run after a failed build, and a killed step stops the whole check.
The check opens the built page in the page development harness with sample data and checks key element bounds at 390 × 844 and 1440 × 900.
It also checks phone overflow at 320 and 390 px in light and dark.
Long code blocks, tables, repository tabs and the flow canvas may scroll inside their own bounded containers.

After `pnpm build`, use `pnpm screenshot --view transfer --width phone --out <dir>` to capture the transfer view with its HTML preview open.
Repeat `--view` to capture several named views with the same fixture, theme and viewport options.
The view names are `brain-pill`, `brain-effort`, `brain-effort-claude`, `brain-models`, `page-element`, `preview-region`, `image-annotation`, `annotation-tray`, `code`, `daily`, `machine-chat`, `tool-details`, `conversation-hold`, `repository-list`, `topics`, `pane-layout`, `linked-panes`, `workbench-canvas`, `workbench-batch`, `workbench-history`, `workbench-portrait`, `workbench-start`, `workbench-hold`, `workbench-approval`, `approval-image`, `workbench-stuck`, `workbench-question`, `withdrawn-question`, `flows`, `flows-empty`, `flows-conversation`, `flows-canvas`, `flows-approval`, `project-menu`, `project-add`, `new-repository`, `new-local`, `ticket`, `ticket-approval`, `ticket-reassign`, `adoption`, `code-preview`, `daily-preview`, `ticket-preview`, `transfer`, `composer-attachments`, `settings`, `more`, `appearance`, `machines`, `add-machine`, `machine-detail`, `machine-storage`, `machine-updates`, `machine-auto-updates`, `models`, `engine-table`, `repositories`, `repository-detail`, `memory`, `todos`, `todos-pane`, `todos-planned`, `todos-lists`, `todo-detail`, `notifications`, `connections`, `flows-triggers`, `flows-proposals`, `flows-modules`, `flows-folder-trigger`, `history`, `remote`, `remote-conversation` and `usage`.
Omit `--width` to capture both widths, or use `--width desktop` for the desktop width alone.
The command writes PNGs named `<view>-<width>.png` to `--out`, then falls back to `SUPERAGENT2_ARTIFACTS_DIR` if set, or the current directory.
Use `--desktop-width` and `--desktop-height` to capture a desktop view at a tablet viewport.
The desktop `workbench-portrait` capture uses a 900 × 1180 viewport and stacks the conversation below the canvas.
The desktop `todos-pane` capture shows 灵感 alongside the conversation.
Use `--page-dir <built page dir>` with `pnpm layout` or `pnpm screenshot` to use a compatible build from another revision with the same sample data and viewport.
Use `--desktop-width <pixels>` to capture an additional desktop comparison at a specified width.
Use `--remote-fixture` with `pnpm screenshot` to show the remote-control entry in other views.
Use `--phone-keyboard` with a conversation screenshot to show the phone composer against a simulated keyboard edge.
On a phone, turn on Keyboard diagnostics in Settings → Appearance, or open the page with `?debug=keyboard`, to capture viewport geometry, safe-area padding and the composer edge in a screenshot.
Use `--minimal-integrations` with `pnpm screenshot` to capture the sample views with optional integrations off and one signed-in worker provider.

### Verification and merge

- Whether a pull request merges is decided by its files and its CI results, not by an LLM reading it.
- A documentation-only pull request may merge directly when the worker received no full-check commitment.
- Text and documentation files are those ending in `.md`, `.markdown`, `.rst`, `.adoc` or `.txt`, and files named `README`, `LICENSE`, `CHANGELOG` and the like without an extension.
- Build inputs such as `requirements*.txt` and `CMakeLists.txt`, and files such as `.mdx` and `.svg`, count as code.
- With Woodpecker configured, a code pull request follows the Woodpecker workflow rule on its head commit.
- Without Woodpecker, a code pull request uses the check declared at `.superagent2/check.json` on its head.
  Removing the base declaration fails verification.
  A direct merge requires that neither branch declares a check and the hub made no full-check commitment.
- Green means the newest pipeline for the head commit, with every workflow successful.
- Pending, running, cancelled or skipped is not green, and neither is a result on an older commit.
- A pull request whose CI has not reported waits; it is not failed because of time.
- A failure is never fixed by weakening a test, skipping a check or removing a workflow.
- Squash merge is preferred, so that each piece of work is one commit on the default branch.
