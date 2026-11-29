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
inputs/<date>_<label>/       received material; read-only once it arrives
config/                      parameters and mappings the work reads; every JSON file has a schema
tools/                       project-specific scripts and their tests
runs/<yyyyMMdd-HHmm>_<name>/ one folder per run, with run.json (inputs, outputs, summary)
deliverables/                promoted results, copied only from runs whose checks passed
.superagent2/project.json    project identity, writable paths, read-only paths, protected files
.superagent2/check.json      the project check command declaration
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
| `protected` | Paths, absolute or relative, inside or outside the folder, whose content must not change |
| `binaryPatterns` | File patterns kept out of Git and marked binary |
| `largeFileBytes` | The size above which a file is kept out of Git, 5 MiB by default |

Path patterns use forward slashes, never start with `/` or a drive letter, and never contain `..`.
The template makes `docs/status.md`, `tools`, `runs` and `deliverables` writable, and `AGENTS.md`, `docs/decisions.md`, `docs/method.md`, `inputs`, `config` and `.superagent2` read-only.
The default binary patterns are `*.3dm`, `*.3dmbak`, `*.dwg`, `*.dxf`, `*.pdf`, `*.xlsx`, `*.docx`, `*.png`, `*.jpg` and `*.zip`.
The writable, read-only and protected rules are enforced by the run checks, and this structure only declares them.

## Check declaration

`.superagent2/check.json` holds one `command`, run from the project root, and an optional `platform` of `windows`, `macos` or `any`.
The template declares `node tools/check.mjs`, which checks that the standard paths exist, that every JSON file in `.superagent2` and `config` parses, that every JSON file in `config` has a `<name>.schema.json` beside it, and that every run folder has a `run.json` that parses.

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

The runner stages every change, leaving newly added files above `largeFileBytes` out of Git, and lists the added, changed and deleted files in Git against the commit the run started from.
It compares a new scan of the files outside Git with the manifest, reusing a recorded hash when the size and modification time are unchanged, and lists the added, changed and deleted ones.
It writes `runs/<run>/run.json` and commits everything as `Run <run>: <title>`, then releases the lock.
`run.json` holds the project, the run, the ticket and its reference, the title, the start and end, the outcome, the owner-changes commit and the commit the run started from, and both change lists.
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
