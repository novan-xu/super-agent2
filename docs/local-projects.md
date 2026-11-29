# Local project structure

This document specifies the standard structure of a local folder project, version 1.
The structure was defined from first principles with the owner and folds in the [development standard](development-standard.md).
The schemas live in `packages/protocol/src/local-project-files.ts`, and the templates the scaffold writes come from the same module.

## Layout

```text
AGENTS.md                    short advice; names the check command; links to docs
docs/status.md               where the work stands, where to resume, open items
docs/decisions.md            decision records: date, title, chosen, why, other options; newest last
docs/method.md               how the work is done; ends with the closed list of enforced rules
inputs/<date>_<label>/       received material; append-only: new material arrives as new files
config/                      parameters and mappings the work reads; every JSON file has a schema
tools/                       project-specific scripts and their tests
runs/<yyyyMMdd-HHmm>_<name>/ one folder per run, with run.json (inputs, outputs, summary)
runs/_archive/<yyyy-MM>/     run folders moved by a consolidation, with a summary.md of one line per run
deliverables/                promoted results, copied only from runs whose checks passed
.superagent2/project.json    project identity, writable, read-only and append-only paths, protected files
.superagent2/check.json      the project check command and verification scripts
.gitattributes / .gitignore  LF for text; large binaries excluded
```

`inputs`, `config`, `runs` and `deliverables` start with an empty `.gitkeep` so that Git keeps them.

## Principles

- Files the owner edits (`AGENTS.md`, `config`, `docs/decisions.md`) are kept apart from generated files (`runs`).
- Inputs never change after they arrive, and every run is self-contained in its run folder.
- Content holds no machine names and no absolute machine-local paths.
- One project is one subject of work, and a project may read other projects' folders but never writes them.
- Rules that must hold live in `.superagent2/project.json` and are enforced by code, while `AGENTS.md` is advice only.
- Documents are one sentence per line, `tools` holds no comments, everything is in English, and line endings are LF.

## Project declaration

`.superagent2/project.json` is a JSON object with exactly these fields.

| Field | Meaning |
| --- | --- |
| `schema` | The structure version, `1` |
| `id` | The project identifier, `local:<slug>`, as registered in the hub |
| `name` | The display name |
| `writable` | Path patterns relative to the project root that a run may change |
| `readOnly` | Path patterns relative to the project root that a run never changes |
| `appendOnly` | Path patterns where a run may add files but never changes or deletes one that existed before; `inputs/**` when absent |
| `protected` | Paths, absolute or relative, inside or outside the folder, whose content must not change |
| `binaryPatterns` | File patterns kept out of Git and marked binary |
| `largeFileBytes` | The size above which a file is kept out of Git, 5 MiB by default |

Path patterns use forward slashes, never start with `/` or a drive letter, and never contain `..`.
The template makes `docs/status.md`, `tools`, `runs` and `deliverables` writable, `AGENTS.md`, `docs/decisions.md`, `docs/method.md`, `config` and `.superagent2` read-only, and `inputs` append-only.
A declaration written before `appendOnly` existed reads as `inputs/**`, and an append-only pattern takes precedence over a read-only one, so such a project still accepts new inputs.
The default binary patterns are `*.3dm`, `*.3dmbak`, `*.dwg`, `*.dxf`, `*.pdf`, `*.xlsx`, `*.docx`, `*.png`, `*.jpg` and `*.zip`.
The writable, read-only and protected rules are enforced by the run checks, and this structure only declares them.

## Check declaration

`.superagent2/check.json` holds one `command`, run from the project root, and an optional `platform` of `windows`, `macos` or `any`.
It may also list up to 20 `verify` scripts, each with a `name`, a `command` and an optional `platform`, which the run check runs after every run.
A verification script is deterministic, may read a live model through MCP tools without changing it, and fails the run by exiting non-zero.
The template declares `node tools/check.mjs`, which checks that the standard paths exist, that every JSON file in `.superagent2` and `config` parses, that every JSON file in `config` has a `<name>.schema.json` beside it, and that every run folder outside `runs/_archive` has a `run.json` that parses.

## Git

A local project folder is a Git repository on the `main` branch, with `.git` inside the project folder so that every machine that reaches a network share sees the same history.
`.gitattributes` sets `* text=auto eol=lf` and marks each binary pattern as binary, and `.gitignore` lists the binary patterns.
Binaries stay out of Git, and Git LFS is not used.

## Scaffold

Creating a local project with `scaffold: true` on `POST /api/local-projects`, or calling `POST /api/local-projects/<id>/scaffold` for a registered one, asks a runner to create the structure.
The hub asks online machines that are allowed for the project and support scaffolding, starting with those that report the path reachable, and moves on when a machine cannot reach the path.
The runner creates the folder when its parent exists, writes the folders and templates, runs `git init`, and makes one commit as `Super Agent <superagent2@local.invalid>`.
Git runs with an empty profile, so the machine's own Git configuration, hooks and signing do not apply to that commit.
A non-empty folder is refused and left unchanged unless it already has a valid `.superagent2/project.json` with the same identifier, which counts as already scaffolded.
A failure after writing removes what the scaffold wrote, and the project is registered only after a successful scaffold.
Adopting an existing non-empty folder is not supported.

## Runs

A light task or task ticket whose project is a local project runs on a machine that reaches the folder, with the project folder as the worker's working folder.
The hub sends the project's identifier and registered path with the task, and refuses to start it when the project is not registered or not active.

### One task at a time

Only one task runs in a local project at a time.
On the hub, a task of a local project waits in the queue while another open ticket of the same project has started, with a queue reason that names that ticket.
The wait ends when that ticket is delivered or stopped.
On the runner, a lock file `.superagent2/run.lock` names the ticket that holds the project, its run, its start and its machine.
The lock is created exclusively, so a second runner cannot take it, and a task for another ticket is refused while it exists.
The lock stays across the attempts of its ticket, so a retried or resumed ticket continues the same run.
The runner releases it after recording the run, or when the hub removes the ticket's work.

### Before the worker starts

The runner refuses a folder that is not a Git repository with a commit, and changes nothing in it; the owner scaffolds the project or runs `git init` and commits first.
It also refuses a folder whose `.superagent2/project.json` is invalid or names another project.
It then takes the lock, chooses the run folder `runs/<yyyyMMdd-HHmm>_<slug>/` from the machine's local time and the ticket title, and commits any uncommitted changes as `Owner changes before <run>`.
It records a manifest of every file that Git does not track, with its size, modification time and SHA-256 hash, in `.superagent2/manifests/<run>.json`.
Files above 64 MiB are recorded without a hash.
The material of the task goes in `runs/<run>/input` and the files the worker hands back in `runs/<run>/output`.

### After the worker hands back

The runner stages every change, leaving newly added files above `largeFileBytes` out of Git, and lists the added, changed and deleted files in Git against the working tree and the commit the run started from.
It compares a new scan of the files outside Git with the manifest, reusing a recorded hash when the size and modification time are unchanged, and lists the added, changed and deleted ones.
It writes `runs/<run>/run.json` and runs the run check described below.
Only when the run check passes does it record the results in `run.json`, commit everything as `Run <run>: <title>` and release the lock.
`run.json` holds the project, the run, the ticket and its reference, the title, the start and end, the outcome, the owner-changes commit and the commit the run started from, and both change lists.
It also lists in `failures` every check that failed in any attempt of the run, with the check's name, its first problem line and a failure key made of the two, normalised for numbers, run names, hashes, slashes, case and spacing, so that a consolidation can tell when the same failure happened in two runs.
The run commit is the commit that adds `run.json`, because a file cannot name the commit that contains it.
The result in the topic lists the run folder, the commit range and the changed files.
A ticket that runs again after handing back keeps its run folder and starts from the last commit.

Every Git command of a run uses an empty profile, the author `Super Agent <superagent2@local.invalid>`, no hooks and no signing, as the scaffold does.
The hub's removal of a finished ticket releases the lock and leaves the project folder and its run folders in place.

### Boundary rules told to the worker

The worker is told the project folder and the run folder, and to read `AGENTS.md`, `docs/status.md` and `docs/method.md` first and update `docs/status.md` at the end.
Offline changes happen only inside the project folder.
Files outside may be read, and copied into the folder and changed there, but are never changed offline in place.
A document the owner has open, such as a Rhino model reached through live MCP tools, may be changed live even when its file is outside the folder.
The worker does not commit or rewrite the project's history itself.

### Accepted consolidation proposals

A light task that applies a consolidation proposal the owner accepted carries its edits: replacing a file, appending to one, or adding a verification script to `.superagent2/check.json`.
The runner applies edits to paths a run may not change, judged by `.superagent2/project.json`, before the owner-changes commit, so they are committed as the owner's changes, and the other edits right after the run starts, where the run check sees them.
An append that is already in the file and a verification script that is already declared are not applied twice.

### Archived runs

The consolidation flow moves the folders of runs that ended more than 30 days ago, by the end time in their `run.json`, from `runs/` to `runs/_archive/<yyyy-MM>/`, never the run that holds the lock.
It appends one line per run to `runs/_archive/<yyyy-MM>/summary.md` with the title, the outcome and the failure keys.
When the project still has the standard `tools/check.mjs` from before archives existed, it replaces it with the current one, which skips `runs/_archive`; a changed script stays as it is.

### Write boundary

The runner enforces the offline part of these rules in code before the worker writes, where the engine allows it, and the run check catches what slips through.
The allowed write roots of a run are the project folder, the runner's task folder of the ticket, the ticket's artifacts folder and the machine's temporary folder.
The worker, every process it starts and the MCP servers it starts receive them in `SUPERAGENT2_WRITE_ROOTS`, separated by the platform's path separator, with the project folder in `SUPERAGENT2_PROJECT_ROOT`.
Codex passes only chosen variables to the stdio MCP servers of the user's configuration, so the runner adds both variables to the environment of each of them.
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

Local projects have no pull requests, so the repository flow's check command and CI have a local equivalent in two layers.
Both are static and deterministic, and no model reviews another model's work.

### Project check

The project check is the local equivalent of `pnpm check`.
Its generic part ships with the runner, so projects do not copy it, and its project part is the command in `.superagent2/check.json`.
`node packages/runner/dist/main.js project check <path>` runs it, prints each check with the file and line of each problem, and exits non-zero when one fails.
The runner also runs it before every new run, and a project that fails its own check refuses the run before anything changes, with the problems in the failure.

### Run check

The run check is the local equivalent of CI on a pull request, and the runner performs it after every hand-back of a local project run.
It reads the changes from Git against the commit the run started from and from the manifest of the files outside Git.
`node packages/runner/dist/main.js project run-check <path> <run>` runs it by hand for a run in progress or the latest run.

A failing run check goes back to the worker like failed CI.
The runner reports the attempt as failed with the kind `run-check` and the check output as the reason, the run stays uncommitted and the project stays locked, and the hub feeds the failure into the failure loop, where the brain guides the worker to fix the work.
The worker fixes the work and never weakens or skips a check.
The final run commit, and any later copy into `deliverables`, happen only after the run check passes, and `run.json` holds the results of every check.

A run declares expected outputs in `runs/<run>/expected.json` as `{"outputs": [{"path": "output/<file>", "schema": "<path in the project>"}]}`, with paths of outputs relative to the run folder and an optional JSON Schema.
Flows write this file in a later phase, and a run without it has no expected outputs.

A worker backs up a binary file outside Git before it changes or deletes it, by copying it unchanged to `.superagent2/backup/<run>/` under the same relative path.
The runner's own files, `runs/<run>/run.json`, `.superagent2/manifests/<run>.json`, the lock and the run's backups, are exempt from the path rules.

JSON Schemas are validated with Ajv, using draft 2020-12 or 2019-09 when the schema's `$schema` names it and draft-07 otherwise.

### Built-in checks

This list is closed; anything else a project needs goes in its check command or its verification scripts.

1. `writable-paths`: every changed path matches an `appendOnly` pattern and was added, or matches no `readOnly` pattern and a `writable` pattern.
2. `protected`: every protected path has the same content hash, or without a hash the same size and modification time, as before the run.
3. `binary-backups`: every changed or deleted file outside Git that existed before the run and matches a binary pattern or exceeds `largeFileBytes` has a byte-identical copy under `.superagent2/backup/<run>/`, or, when it was deleted from a run folder, at the same place in that run's archived folder.
4. `run-record`: `runs/<run>/run.json` exists and is a complete record of this run.
5. `status-updated`: `docs/status.md` changed in the run.
6. `expected-outputs`: every output the run declares exists and validates against its schema.
7. `verify:<name>`: every verification script in `.superagent2/check.json` exits with zero.
8. `structure`: the standard paths exist and `.superagent2/project.json` and `.superagent2/check.json` are valid.
9. `sentences`: Markdown documents in `AGENTS.md`, `docs`, `tools` and `config` are one sentence per line.
10. `tool-comments`: files in `tools` have no comments.
11. `config-schemas`: every JSON file in `config` validates against the `<name>.schema.json` beside it.
12. `decisions`: every record in `docs/decisions.md` is headed `## <yyyy-mm-dd> — <title>` and holds one or more choices as `- **Chosen:**`, `- **Why:**` and `- **Other options:**` bullets in that order.
13. `project-command`: the command in `.superagent2/check.json` exits with zero, unless its platform differs from the machine's.

The project check is checks 8 to 13, and the run check is all of them.
