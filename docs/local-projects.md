# Local projects, structure 3

A local project is one job on a shared volume.
Egnyte provides file history.
The runner ignores an existing `.git` directory, never invokes Git for a local project and keeps no backup of files changed or deleted by ordinary runs.
The protocol defines the [declaration and templates](../packages/protocol/src/local-project-files.ts) and the [run record](../packages/protocol/src/local-project-runs.ts).

## Layout

```text
AGENTS.md
.superagent2/
  project.json
  check.json
  check.mjs
  locks/<workstream-id>.lock
  manifests/<run-id>.json
_archive/
  <workstream>/runs/<yyyy-MM>/
  _project/
  _sources/
  _migration/
<workstream>/
  00_rules/
    status.md
    method.md
    log.md
    config/
    tools/
    checks/
      checks.json
  01_inputs/YYYY-MM-DD_<topic>/
  02_outputs/
    runs/<yyyyMMdd-HHmm>_<slug>/
      input/
      output/
      run.json
```

Read `AGENTS.md` for project background, sources, tools and standing advice, then read the workstream's status, method and log.
Keep standing rules in the present tense in `method.md` without overrides or time limits.
Its sections cover purpose, inputs, tools, what to check, what to consider and delivery checks.
Put definitions shared by several workstreams in one owning workstream's `00_rules/config`.
Keep current deliverables at the top of `02_outputs` without versioned copies.
Use dated input folders and never edit material already received.
The runner creates run and archive subdirectories on demand.

## Declaration

The strict JSON object in `.superagent2/project.json` has the following fields.

| Field | Meaning |
| --- | --- |
| `schema` | The number `3` |
| `id`, `name` | Hub identifier `local:<slug>` and display name |
| `workstreams` | Up to 50 entries with unique slug `id`, display `name` and first-level folder `path` |
| `sources` | Up to 100 entries with unique `name`, relative `path`, `kind` of `file` or `folder` and optional `include` glob |
| `writable` | Paths a run can edit or remove |
| `appendOnly` | Paths where a run can add files and must preserve existing files |
| `readOnly` | Paths a worker cannot add, change or remove |
| `protected` | Relative or absolute paths observed for the run record |

Only sources and protected paths may leave the project.
A source can use a relative path such as `../MET - Wireframe.3dm`.
Patterns use project-relative paths with forward slashes, support `*`, `**` and `?`, and expand `{workstream}` to the active folder.
The template applies the following rules.

| Access | Paths |
| --- | --- |
| Writable | `{workstream}/00_rules/status.md`, `{workstream}/00_rules/log.md`, `{workstream}/00_rules/config/**`, `{workstream}/00_rules/tools/**`, `{workstream}/02_outputs/**` |
| Append-only | `{workstream}/01_inputs/**` |
| Read-only | `AGENTS.md`, `.superagent2/**`, `{workstream}/00_rules/method.md`, `{workstream}/00_rules/checks/**`, `_archive/**` |

A run may also add files elsewhere inside its workstream outside read-only paths.
An existing file requires a writable path, and the log check separately requires an append.
Workers leave other workstreams and protected originals alone.

## Scaffold and upgrade

Use `POST /api/local-projects` with `scaffold: true` or `POST /api/local-projects/<id>/scaffold` for a registered project.
A reachable runner writes the template in an empty folder or creates the folder under an existing parent.
It accepts an existing declaration of the same project and refuses other nonempty folders.
Use `POST /api/local-projects/<id>/workstreams` to add a workstream and `PUT /api/local-projects/<id>/sources` to replace the source list.
The brain can use `add_local_workstream` and `set_local_sources` in `hub_settings`.
The hub reports the declaration read by an online runner under `declared` in `GET /api/local-projects/<id>`.

When each declared workstream already has a `00_rules` directory, reading a version 2 declaration upgrades it in place.
The runner preserves the project identity, workstreams, sources and protected paths, resets path patterns, removes obsolete fields and replaces `.superagent2/check.mjs`.
It leaves project material where it is.
To request the upgrade directly, run `node packages/runner/dist/main.js project upgrade <path>`.
A version 2 project without that layout needs adoption.

### Implicit workstreams

Every valid undeclared first-level folder is an implicit workstream except `AGENTS.md`, `_archive`, `node_modules` and names beginning with a dot, including `.superagent2`.
Reserved names are case-insensitive.
The runner reports up to 50 implicit workstreams, deriving identifiers from sorted folder names and suffixing duplicate slugs.
For example, `04_door location` becomes `door-location`.
The first run locks the workstream, adds it to the declaration and creates missing standard files and directories without moving or overwriting existing material.
A conflicting file at a required directory stops the operation.

## Adoption

Creating a local project with `adopt: true` on `POST /api/local-projects`, the 接管已有文件夹 choice of the new-project dialog in 代码 and 流程, or `adopt` in the brain's `hub_settings` action `create_local_project`, adopts an existing non-empty folder in four steps: inventory, plan, approval and verified execution.
Mapping an arbitrary layout to the structure needs judgement, so a worker does the mapping, while code guarantees that nothing is lost.
The hub answers 202 with the adoption's identifier and ticket, refuses a folder that another open adoption or a registered project already holds, and refuses `adopt` together with `scaffold`.
It opens one light task ticket in the brain's topic when that topic allows it, and otherwise in a new topic of the project, with the reserved identifier as the ticket's project, and the project is registered only when the adoption succeeds.
While the ticket is open, the hub sends runners the folder like a registered project, so they report whether they reach it and the ticket runs on one that does.

### Inventory

Before the worker starts, the runner records every file of the folder except `.git` with its relative path, size, modification time and SHA-256 hash, changing nothing.
Files above 64 MiB are hashed later, right before the approved plan is carried out, and so before verification.
The runner refuses a folder that is empty, holds links or special files, already declares a local project, holds the staging folder `.superagent2-adoption` of an earlier adoption, or holds more than 50,000 files.
The worker receives the inventory in its material folder.

### Plan

The worker reads the folder and writes a migration plan as JSON in its output folder, then ends its turn without a hand-back.
The plan holds a summary in English and Chinese, the workstreams to declare, a table of every kept file's old and new path, the text documents it rewrites and the paths that replace each, the files to delete each with a reason, the new documents it writes, the external sources to register and the absolute machine-local paths it found in documents with their relative replacements.
The runner checks the plan against the inventory before anyone sees it.
Every inventoried file appears exactly once in the moves, the rewritten documents or the deletions.
Each destination belongs in a declared workstream, in `_archive` or at `AGENTS.md`.
No two files share a new path, no path is both a file and a folder, and only a text file up to 2 MiB can be rewritten.
A plan that fails goes back to the worker with the problems, as a hand-back problem does.
The worker maps historical files to `_archive` and moves explanations from script comments into `00_rules/method.md`.

### Approval

A valid plan reaches the hub as an `adoption.plan` event, and the topic gets a notice naming the ticket.
The ticket page shows it as an approval card with the counts of moved, kept, rewritten and deleted files, the workstreams and sources, the deletions with their reasons and the full table of every file.
等你 shows a shorter card with the summary, the counts and the workstreams, where the owner can also decide.
Nothing in the folder changes before approval.
`POST /api/tickets/<ticket>/adoption/<plan>` with `{ approved, comment? }`, or the `ticket_action` action `decide_adoption_plan`, decides the latest plan once.
A rejection goes back to the worker with the comment, and it writes a new plan in the same way.
Stopping the ticket abandons the adoption, which leaves the folder unchanged and the project unregistered.

### Execution and verification

On approval the runner first checks that the folder still matches the inventory and refuses to carry out the plan otherwise.
It then keeps a copy of every inventoried file in `.superagent2-adoption/keep` inside the folder, a hard link for a file above 5 MiB when the volume allows it and a real copy otherwise, so that a small document changed in place can still be restored.
It deletes the listed files, moves the others to their new paths through a staging folder while appending each rename to a move log in its own task folder, writes the standard files of the structure where none exists, and writes `.superagent2/project.json` from the plan.
The worker then writes the documents of the plan, with write access to the folder, and hands back.
Files may be deleted only when they are listed individually in the approved plan, which is the owner's requirement.
After the hand-back the runner verifies every inventoried file against the plan.
A kept file must exist at its new path with the same SHA-256 hash, the replacements of each rewritten document and every planned document must exist, and the staging folder must be empty.
It then runs the project check.
A failed verification ends the attempt, while a failed project check goes back to the worker to fix, as a run check does.
After both pass, the runner removes staging and reports `adoption.adopted` so the hub can register the project.
If the attempt ends another way after approval, the runner reverses the logged renames, restores missing or changed files from staging and removes the files and folders it added.
It reports anything it could not restore.
A later attempt of the same ticket that finds a move log restores the folder first and takes a new inventory.

## Runs

Each task or flow runs in one workstream on a machine that reaches the project.
The hub accepts an implicit or declared identifier and infers it when there is only one workstream.
Different workstreams can run concurrently.
A second task for a busy workstream waits until the first releases its lock.

The runner checks the project, takes the workstream lock and records a baseline in `.superagent2/manifests/<run-id>.json`.
The run identifier uses local time, the ticket title and a numeric suffix on collision.
For the selected workstream and project-level files the manifest records size, modification time and SHA-256 up to 64 MiB.
For larger files and neighbouring workstreams it uses size and modification time.
The runner compares files against the baseline at hand-back.
Neighbour changes appear in `excludedPaths` unless the worker's tool events attribute them to the worker, in which case they fail the path check.
The runner recognises its own declaration and archive writes by fingerprint so a later worker edit remains subject to the path rules.

Each `run.json` records schema 3, project, workstream, ticket, title, run identifier, start and end times, outcome, sources, checks and failure history.
Its `changes` array lists each attributed path with `before` and `after` snapshots of size, modification time and hash.
An absent file has a null snapshot and an unhashed file has a null hash.
Runner locks, manifests and the record itself are excluded.
The hub receives a bounded list of added, changed and deleted paths and the count omitted.
Protected paths and registered originals have separate before and after observations in `protectedChanges` so an owner save can be traced without failing a run.

### Sources and write-back

A task copies registered sources into its own `01_inputs/YYYY-MM-DD_<source>/`.
A flow copies only the sources referenced by its inputs, triggers or write-back outputs.
The runner compares size and modification time before hashing changed files and reuses the latest copy when the content digest matches.
Each copy contains a `source.json` with its file list, hashes and time.
A collision adds an eight-character digest suffix, then a number if needed.
An unreachable source produces a note.

A `source-write-back` output takes replacement contents directly from an approval node.
The runner checks registration, original locations, the selected file list and every original hash before replacing any file.
It verifies the staged bytes and installed bytes against the hashes approved by the owner.
Temporary rollback copies stay beside the targets during replacement and are removed after success.
An error rolls back installed replacements when they still match the approved bytes and reports any unresolved recovery.
The run's `writeBacks` record source, target, size and before and after hashes.

### Write boundary

The runner enforces the offline part of these rules before the worker writes where the engine allows it, and checks attributed file changes again at hand-back.
The allowed write roots of a run are the workstream's folder, the runner's task folder of the ticket, the ticket's artifacts folder and the machine's temporary folder.
The worker, every process it starts and the MCP servers it starts receive them in `SUPERAGENT2_WRITE_ROOTS`, separated by the platform's path separator, with the project folder in `SUPERAGENT2_PROJECT_ROOT` and the workstream's folder in `SUPERAGENT2_WORKSTREAM_ROOT`.
Codex passes only chosen variables to the stdio MCP servers of the user's configuration, so the runner adds these variables to the environment of each of them.
HTTP MCP servers are not started by the runner and do not receive them.
Live MCP tools that change a document the owner has open are not restricted, as the owner allows.

| Engine | Level | How |
| --- | --- | --- |
| Codex | `sandbox` | The thread and every turn run in Codex's `workspace-write` sandbox with the write roots as writable roots and network access on. |
| Claude Code | `hook` | A `PreToolUse` hook refuses `Write`, `Edit`, `MultiEdit` and `NotebookEdit` targets outside the roots, and `Bash` and `PowerShell` commands whose obvious write targets resolve outside them. |
| dsh and Antigravity | `check` | Neither offers a write restriction the runner can set, so the run check is the only enforcement. |

The runner probes Codex's sandbox once per program version and volume, by asking `codex app-server` to run a command that writes in a temporary folder under the project's `.superagent2` folder, as the writable root, and in a folder of the runner outside it, and keeps the result in `write-boundary.json` in its home folder.
The probe runs on the project's own volume because the Windows sandbox grants writes through access control entries, which a network share may refuse, and it removes both folders before the worker starts.
When the probe fails, Codex keeps full access and the level is `check`.
The hook is `packages/programs/src/write-guard.ts`, run by Node without a shell, and Claude Code blocks the tool call when the hook fails.
It resolves paths from the working folder, follows links and junctions, and compares case-insensitively on Windows and macOS.
Its shell parsing is best-effort: it finds redirections and the targets of `cp`, `mv`, `rm`, `del`, `copy`, `move`, `mkdir`, `touch`, `tee`, `Copy-Item`, `Move-Item`, `Remove-Item`, `Set-Content`, `Add-Content`, `Out-File`, `New-Item` and similar commands, also inside `cmd /c`, `powershell -Command` and `bash -c`, and lets through a target it cannot resolve, such as one built from a variable.
A program that writes files itself, such as a script, is not seen by the hook.
The `prepared` step of the ticket's timeline names the level that applied and the allowed roots.
Repository and scratch tickets keep full access and receive neither variable.

## Checks

Run `node packages/runner/dist/main.js project check <path>` to check all declared workstreams.
The runner does this before a new run and limits workstream-specific checks to the active workstream at hand-back.
Use `node packages/runner/dist/main.js project run-check <path> <run-id>` to repeat a run check against the saved baseline.

- `structure` validates the declaration, standard paths, source kinds and delivery declarations.
- `sentences` checks one sentence per line in `AGENTS.md` and Markdown under `00_rules`.
- `tool-comments` checks scripts in both `00_rules/tools` and `00_rules/checks`.
- `config-schemas` validates each configuration JSON against its sibling `<name>.schema.json` with Ajv.
- `project-command` runs the command declared by `.superagent2/check.json` from the project root.
  The default `node .superagent2/check.mjs` checks the layout, JSON, schemas and run records, allowing a missing record only for the exact run holding its lock.

At hand-back, `writable-paths` checks the attributed changes and `run-record` validates the record.
The worker updates `00_rules/status.md` and appends to `00_rules/log.md`.
The `status-updated` and `log-updated` checks require both changes and verify the original log prefix by hash.
The `expected-outputs` check reads optional `expected.json` in the run folder, for example `{"outputs":[{"path":"output/result.json","schema":"W/00_rules/config/result.schema.json"}]}`.
Project-wide `verify` entries in `.superagent2/check.json` run from the project root as `verify:<name>`.

### Delivery checks

List up to 20 uniquely named commands in `00_rules/checks/checks.json`.
A missing file, a blank file or an empty array declares no commands.

```json
[
  { "name": "layers", "command": "python 00_rules/checks/layers.py" },
  { "name": "export", "command": "pwsh -File 00_rules/checks/export.ps1", "platform": "windows" }
]
```

Use literal paths to the scripts so the structure check can report missing files.
The runner executes only the active workstream's commands from its folder after the built-in checks.
Commands may use any installed interpreter and may read live models through MCP without editing them.
Each command receives `SUPERAGENT2_PROJECT_ROOT`, `SUPERAGENT2_WORKSTREAM`, `SUPERAGENT2_WORKSTREAM_ROOT`, `SUPERAGENT2_RUN` and `SUPERAGENT2_RUN_FOLDER`.
The optional platform is `windows`, `macos` or `any` and a mismatch produces a skip note.
A run that alters the checks directory fails path validation and the runner refuses to execute the modified checks.

The runner records `deliver:<name>` results in `checks` and merges failure keys into `failures` across attempts.
A nonzero exit sends the work back through the hub's `run-check` failure loop with the output and keeps the lock and baseline for retry.
The worker fixes the work without weakening or skipping checks.
A passing run releases the lock.

## Consolidation

The consolidation flow proposes status changes, standing rules in `method.md`, scripts, flow edits and delivery checks for repeated failures.
Only the owner or an accepted proposal changes methods or delivery checks.
The runner applies accepted read-only edits before the baseline, replacing an existing check by name or adding a new one with its script.
It applies writable edits during the run.

The built-in archive step moves runs older than 30 days to `_archive/<workstream>/runs/<yyyy-MM>/`, appends to the monthly `summary.md` and records the move in `_archive/<workstream>/archived.json`.
It proposes deletion of archived files older than 90 days and source copies under that workstream's `01_inputs` older than 90 days that no recent run used.
It preserves the latest copy of each source, ordinary inputs, logs, run records, archive metadata and archived Markdown.
Deletion requires owner acceptance of the listed files.
