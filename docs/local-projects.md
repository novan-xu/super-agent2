# Local project structure

This document specifies the standard structure of a local folder project, version 2.
Version 1 described one subject of work per project; the owner replaced it with a structure drawn from real local work, where one project is one job that holds several workstreams.
The schemas live in `packages/protocol/src/local-project-files.ts` and `packages/protocol/src/local-workstreams.ts`, and the templates the scaffold writes come from the same modules.

## Layout

```text
AGENTS.md                                project background and advice; names the check command
docs/status.md                           where the whole job stands, kept by the owner
docs/decisions.md                        project-level decision records, kept by the owner
inputs/<date>_<label>/                   received material for the whole job; append-only; read by every workstream
inputs/_sources/<name>/<date>_<hash8>/   copies of registered external sources, written by the runner
shared/                                  definitions every workstream reads, such as grids, levels, layer mappings and seed files
.superagent2/project.json                project identity, workstreams, external sources, path rules, protected paths
.superagent2/check.json                  the project check command and verification scripts
.superagent2/check.mjs                   the standard check script the template declares
.gitattributes / .gitignore              LF for text; large binaries excluded
<workstream>/
  docs/status.md                         where the workstream stands and where to resume
  docs/decisions.md                      the workstream's decision records
  docs/method.md                         how the work is done, ending with the enforced rules
  docs/log.md                            dated work log, one entry appended per run, never cleaned
  inputs/<date>_<label>/                 material received for this workstream; append-only
  config/                                parameters the workstream reads; every JSON file has a schema
  tools/                                 the workstream's scripts and their tests
  runs/<yyyyMMdd-HHmm>_<name>/           one folder per run, with run.json
  deliverables/                          promoted results, copied only from runs whose checks passed
  archive/                               kept history: archived runs and adopted leftovers, cleaned periodically except logs
```

A workstream is one kind of work in the job, such as elevation and plan drawings, stone surface checks or an embed take-off, and the workstreams of a project run at the same time.
A workstream folder is a first-level folder of the project and may have any name, such as `02_STN surfaces`, while its identifier is a short slug used everywhere else.
Every ordinary first-level folder is a workstream, whether or not `.superagent2/project.json` declares it yet, as described under [Implicit workstreams](#implicit-workstreams).
The project-level `inputs` and `shared` folders, and each workstream's `inputs`, `config`, `tools`, `runs`, `deliverables` and `archive`, start with an empty `.gitkeep` so that Git keeps them.

## Principles

- Material and definitions that several workstreams read belong to the project level, and everything one workstream does stays in its folder.
- All work happens in workstreams: the project level is shared material that every workstream reads and only the owner, or the hub's own operations, changes.
- Files the owner edits (`AGENTS.md`, `shared`, `config`, decision records) are kept apart from generated files (`runs`).
- Inputs never change after they arrive, and every run is self-contained in its run folder.
- External material that the team works on elsewhere, such as the wireframe model or the project drawings, is registered as a source and read in place; a run works on a copy.
- Content holds no machine names and no absolute machine-local paths.
- Rules that must hold live in `.superagent2/project.json` and are enforced by code, while `AGENTS.md` is advice only.
- Documents are one sentence per line, `tools` holds no comments, everything is in English, and line endings are LF; these rules apply to project-level and workstream documents and tools alike.
- The logs, `docs/log.md`, every `run.json` and the archive summaries, are never cleaned, so that the work can be traced.

## Project declaration

`.superagent2/project.json` is a JSON object with exactly these fields.

| Field | Meaning |
| --- | --- |
| `schema` | The structure version, `2` |
| `id` | The project identifier, `local:<slug>`, as registered in the hub |
| `name` | The display name |
| `workstreams` | The workstreams as `{ id, name, path }`, where `path` is a first-level folder of the project and `id` a slug unique in the project |
| `sources` | The registered external sources as `{ name, path, kind }`, where `kind` is `file` or `folder` |
| `writable` | Path patterns that a run may change |
| `readOnly` | Path patterns that a run never changes |
| `appendOnly` | Path patterns where a run may add files but never changes or deletes one that existed before |
| `protected` | Paths, absolute or relative, inside or outside the folder, that the runner snapshots for the run record |
| `binaryPatterns` | File patterns kept out of Git and marked binary |
| `largeFileBytes` | The size above which a file is kept out of Git, 5 MiB by default |

Path patterns are relative to the project root, use forward slashes, never start with `/` or a drive letter, and never contain `..`.
A pattern may contain the placeholder `{workstream}`, which stands for the folder of the workstream a run works in, so one declaration covers every workstream and a new workstream needs no new patterns.
The template makes each workstream's `docs/status.md`, `docs/log.md`, `tools`, `runs`, `deliverables` and `archive` writable, the project root's `AGENTS.md`, `docs`, `shared` and `.superagent2` and each workstream's `docs/decisions.md`, `docs/method.md` and `config` read-only, and `inputs/**` and `{workstream}/inputs/**` append-only.
Folders of other workstreams, declared or implicit, are never changed by a run, whatever the patterns say.
A run may also add a new file anywhere in its own workstream folder, including the folder's root, unless a read-only pattern covers it, while changing or deleting a file that was there before the run still needs a writable pattern.
This rule is enforced in code rather than declared, so existing projects get it without editing their declaration.
An append-only pattern takes precedence over a read-only one.
The default binary patterns are `*.3dm`, `*.3dmbak`, `*.dwg`, `*.dxf`, `*.pdf`, `*.xlsx`, `*.docx`, `*.png`, `*.jpg` and `*.zip`.
The run checks enforce the writable, read-only and append-only rules for project files.
Workers leave protected originals alone during offline work, and the owner can save them during a run.

A source path is relative to the project root and may leave the project folder with `..`, such as `../MET - Wireframe.3dm` or `../../../04-Shop-DWGs`, but is never absolute.
Sources and protected paths are the only paths that may leave the project folder.
Workstream folders cannot use the project-level names `AGENTS.md`, `docs`, `inputs`, `shared`, `.superagent2`, `.git`, `.gitattributes`, `.gitignore` or `node_modules`, start or end with a space or a dot, or contain a path separator.

A declaration with another `schema` is not a valid structure 2 project.
No local project existed on the owner's installations when version 2 replaced version 1, so version 1 is not read and has no migration.

## Check declaration

`.superagent2/check.json` holds one `command`, run from the project root, and an optional `platform` of `windows`, `macos` or `any`.
It may also list up to 20 `verify` scripts, each with a `name`, a `command` and an optional `platform`, which the run check runs after every run.
A verification script is deterministic, may read a live model through MCP tools without changing it, and fails the run by exiting non-zero.
The template declares `node .superagent2/check.mjs`, which checks that the standard paths of the project and of every declared workstream exist, that every JSON file in `.superagent2`, `shared` and each workstream's `config` parses, and that every JSON file in `shared` and `config` has a `<name>.schema.json` beside it.
It checks that every run folder in a workstream's `runs` has a `run.json` that parses.
A run folder can lack `run.json` while that exact run holds its workstream's lock, so another workstream can start or finish while the run is still in progress.
Before a run starts, the project check covers all declared workstreams.
After hand-back, the standard command checks shared project files and the current workstream, including its run records and its own manifest and backups.
The script lives in `.superagent2` rather than in a workstream's `tools`, so that it belongs to the project level and no workstream run can change it.
When a runner opens or finishes a run in an existing project such as MET, it refreshes the previous standard script if it matches the shipped template and has no pending Git changes, and commits that update on its own.
Custom commands receive the same run and workstream environment variables as verification scripts during the run check and can use them to select their inputs.

## Git

A local project folder is a Git repository on the `main` branch, with `.git` inside the project folder so that every machine that reaches a network share sees the same history.
`.gitattributes` sets `* text=auto eol=lf` and marks each binary pattern as binary, and `.gitignore` lists the binary patterns.
Binaries stay out of Git, and Git LFS is not used.

## Scaffold

Creating a local project with `scaffold: true` on `POST /api/local-projects`, or calling `POST /api/local-projects/<id>/scaffold` for a registered one, asks a runner to create the structure.
The creation may name `workstreams` as a list of `{ name, id?, path? }`; the folder defaults to the name and the identifier to a slug of the name without a leading number, such as `stn-surfaces` for `02_STN surfaces`.
The hub asks online machines that are allowed for the project and support scaffolding, starting with those that report the path reachable, and moves on when a machine cannot reach the path.
The runner creates the folder when its parent exists, writes the project level and the named workstreams from the templates, runs `git init`, and makes one commit as `Super Agent <superagent2@local.invalid>`.
Git runs with an empty profile, so the machine's own Git configuration, hooks and signing do not apply to that commit.
A non-empty folder is refused and left unchanged unless it already has a valid `.superagent2/project.json` with the same identifier, which counts as already scaffolded; a folder that already holds work is adopted instead, as described below.
A failure after writing removes what the scaffold wrote, and the project is registered only after a successful scaffold.

### Workstreams and sources

`POST /api/local-projects/<id>/workstreams` with `{ name, id?, path? }` adds a workstream to a scaffolded project, and the brain's `hub_settings` action `add_local_workstream` does the same.
A machine that reaches the folder writes the workstream from the template, adds it to `.superagent2/project.json`, and commits only those paths as `Add the workstream <name>`, leaving any other uncommitted work of the owner as it is.
It refuses an identifier or a folder the project already declares, and a folder that already exists and is not empty, which is already an implicit workstream that its first run declares.
`PUT /api/local-projects/<id>/sources` with `{ sources }`, or the action `set_local_sources`, replaces the registered sources in the same way and commits `.superagent2/project.json` alone.
The owner may also edit the declaration by hand, and the next run commits that edit as the owner's changes.

The runner reads the declaration of every reachable project with a time limit and reports its workstreams, its implicit workstreams and its source names with the project's reach.
`GET /api/local-projects/<id>` adds that report as `declared` when an online machine has one, with the implicit workstreams in `implicit`, so the folder stays the source of truth and the hub stores no copy.

### Implicit workstreams

A first-level folder of the project that the declaration does not name is an implicit workstream, so the owner starts new work by creating a folder and putting material in it, with no registration step.
Reserved names are never workstreams: `AGENTS.md`, `docs`, `inputs`, `shared`, `.superagent2`, `.git`, `.gitattributes`, `.gitignore`, `node_modules` and anything starting with a dot, compared without case, and loose files at the project root stay at the project level.
A folder whose name is not a valid workstream folder, such as one that ends with a space or a dot, is left out as well.
Its identifier is a slug of the folder name, made the same way as the scaffold's, such as `door-location` for `04_door location`, with a numeric suffix when the slug is already taken by a declared workstream or by an implicit one whose folder name sorts earlier; the folder itself is never renamed.
The runner reports at most 50 implicit workstreams per project.
The brain's tools and flows accept an implicit workstream wherever they accept a declared one, and their refusals list both.
Runners read the project folders every 30 seconds, so a folder created moments ago may be refused until the next reading, which the refusal says.

The first run in an implicit workstream declares it.
Under the run's lock and before the owner-changes commit, the runner adds the folder to `.superagent2/project.json` with the folder name as its name, writes the standard workstream files that are missing, such as `docs/status.md`, `docs/log.md` and `docs/method.md`, and a `.gitkeep` only in a standard folder that does not exist yet.
It never moves, renames or overwrites a file, and it refuses the run without changing anything when a file sits where the structure needs a folder, such as a file named `docs`.
The declaration and the new files are committed with the owner's changes before the run, and from then on the folder is an ordinary declared workstream, so the project check keeps passing.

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
An existing `.git` is kept, and adoption commits on top of its history, but a repository with uncommitted changes to tracked files is refused, so that the owner's changes do not enter the adoption commit; untracked files are adopted like any other.
The worker receives the inventory in its material folder.

### Plan

The worker reads the folder and writes a migration plan as JSON in its output folder, then ends its turn without a hand-back.
The plan holds a summary in English and Chinese, the workstreams to declare, a table of every kept file's old and new path, the text documents it rewrites and the paths that replace each, the files to delete each with a reason, the new documents it writes, the external sources to register and the absolute machine-local paths it found in documents with their relative replacements.
The runner checks the plan against the inventory before anyone sees it.
Every inventoried file appears exactly once in the moves, the rewritten documents or the deletions.
New paths lie inside a declared workstream folder or at a project-level place (`AGENTS.md`, `docs`, `inputs`, `shared`, `.gitattributes`, `.gitignore`), never in `.git` or `.superagent2`.
No two files share a new path, no path is both a file and a folder, and only a text file up to 2 MiB can be rewritten.
A plan that fails goes back to the worker with the problems, as a hand-back problem does.
The worker is told to put content that does not fit the structure, such as old logs, historical outputs and backups, in the matching workstream's `archive`, never under `runs`, and to move explanations from script comments into `docs/method.md`, since `tools` hold no comments.

### Approval

A valid plan reaches the hub as an `adoption.plan` event, and the topic gets a notice naming the ticket.
The ticket page shows it as an approval card with the counts of moved, kept, rewritten and deleted files, the workstreams and sources, the deletions with their reasons and the full table of every file.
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
Only when both pass does it add the binary patterns to `.gitattributes` and `.gitignore`, run `git init` on `main` when the folder had no repository, and make one commit as `Super Agent <superagent2@local.invalid>`, with the binary rules keeping binaries out of Git.
It then removes the staging folder and reports the commit in an `adoption.adopted` event, on which the hub registers the project.
When the attempt ends any other way after approval, by a failed verification, a failed commit, the worker giving up, the owner stopping it or the program failing, the runner restores the folder.
It reverses the renames of the move log, restores missing or changed files from the kept copies, removes the files and folders the adoption added and a repository it created, and reports what it could not restore.
A later attempt of the same ticket that finds a move log restores the folder first and takes a new inventory.

## Runs

A light task or task ticket whose project is a local project runs on a machine that reaches the folder, with the project folder as the worker's working folder.
Each run works in exactly one workstream of the project, declared or implicit, and there are no project-level runs.
The brain names it in `workstream` on `start_light_task`, `open_task_ticket` and `run_scheduled_light_task`, and the ticket keeps it.
The hub checks the name against the declared and implicit workstreams the runners report from the folder, takes the only workstream when the project has exactly one and the brain names none, and refuses with the list of workstreams otherwise.
It refuses `project`, which named the project level before, with the same list.
When no machine reports the declaration, the runner applies the same rule when the run starts.
The hub sends the project's identifier, its registered path and the workstream with the task, and refuses to start it when the project is not registered or not active.

Tickets and flows stored before the project level was removed may still name `project`.
The hub sends such a ticket without a workstream, so the runner takes the project's only workstream when it has exactly one and otherwise fails the attempt with the list of workstreams, which goes to the brain like any failure.
A flow that names `project` fails validation, listing the workstreams, until its workstream is changed.

### Workstreams in parallel

Different workstreams of one project always run at the same time, and one workstream runs one task at a time.
On the hub, a task waits in the queue while another started ticket of the same project works in the same workstream, with a queue reason that names that ticket and where it works.
A ticket of a local project whose workstream the hub does not know, because no machine reported the folder when it was opened, may land in any workstream, so it waits for every other started ticket of the project, and the others wait for it.
The wait ends when the holder is delivered or stopped.

On the runner, a lock file per workstream, `.superagent2/locks/<workstream>.lock`, names the ticket that holds it, its run, its start and its machine.
A lock is created exclusively, and a run is refused while another ticket holds its workstream's lock.
After creating its lock, the runner checks the lock again, so two runners that start at the same moment cannot both pass.
There is no project-wide lock; a `.superagent2/run.lock` left by an older version is only released, never waited for.
The lock stays across the attempts of its ticket, so a retried or resumed ticket continues the same run.
The runner releases it after recording the run, or when the hub removes the ticket's work.

The Git operations of runs that share a repository, the owner-changes commit, the staging and the run commit, run one at a time per repository on a machine, and a Git command that finds the index locked by another machine retries for up to ten seconds.

### Before the worker starts

The runner refuses a folder that is not a Git repository with a commit, and changes nothing in it; the owner scaffolds the project or runs `git init` and commits first.
It also refuses a folder whose `.superagent2/project.json` is missing, invalid, names another project or has no workstream, declared or implicit, for the run.
It then takes the lock, declares an implicit workstream as described above, chooses the run folder `<workstream>/runs/<yyyyMMdd-HHmm>_<slug>/` from the machine's local time and the ticket title, unique across the project, and commits the uncommitted changes in the workstream's folder and in `inputs` as `Owner changes before <run>`.
The runner records pre-existing edits to tracked files outside the workstream so it can recognise them at hand-back.
The baseline in `.superagent2/manifests/<run>.json` records the size and modification time of files outside Git.
For files in scope up to 64 MiB it also records a SHA-256 hash.
For neighbouring workstreams the manifest records file sizes and modification times without hashing their contents.
The material of the task goes in the run folder's `input` and the files the worker hands back in its `output`.

### External source copies

Before the worker starts, the runner copies each registered source into `inputs/_sources/<name>/<yyyy-mm-dd>_<hash8>/` when its content changed since the latest copy, and otherwise reuses the latest copy.
It compares the size and modification time of each file with the latest copy's record first and computes the SHA-256 hash only for a file that differs, so an unchanged 100 MB model is neither hashed nor copied again.
A folder source is copied file by file with the same rule, limited to the files that match its optional `include` pattern, and a new copy links or copies the unchanged files of the latest copy instead of reading the share again.
Each copy holds `source.json` with the original path, the copy time, a hash over the files and each file's path, size, modification time and hash, and a copy is never changed afterwards.
The hash in the copy's name is the first eight characters of that hash, so the same content on the same day always lands in the same folder.
A task copies every registered source.
A source that cannot be reached is noted for the worker and does not refuse the run.
The worker is told the copy of each source and works on the copies.
The runner includes files from every registered source in its protected snapshots, including sources a flow leaves uncopied.
`run.json` records in `sources` the name, path, kind, hash, size and modification time of a file source, the number of files, and the copy the run used, so a deliverable can be traced to the exact model version.
Copies are added under the append-only `inputs`, kept out of Git by the binary rules like other inputs, and committed with the run that made them.

### Writing changes back to a source

For a flow that updates a registered original, write replacement files in the run folder and connect them through an approval node to an output with destination `{"type":"source-write-back","name":"stone-worksession"}`.
Each such output takes one required file or folder directly from an approval output of the same kind.
A file replaces the single file of a file source, regardless of its artifact name.
A folder can contain any subset of the copied files under their original relative names, including nested folders.
The copy manifest limits the targets to existing files that matched the source registration at the start of the run.
Omitted files stay in place and new names are refused.

The approval card lists the absolute target and replacement size in bytes for each changed file.
The runner binds the decision to those bytes and requests a fresh decision when resuming in a new run.
After all flow steps have succeeded, the runner preflights the originals across the approved outputs against the copy hashes and stages the replacement bytes before replacing any files.
It keeps verified originals under `.superagent2/backup/<run>/source-backups/<approval>/<source>/`.
A conflict identifies the affected path and stops the batch.
A replacement error rolls back earlier replacements if they still contain the approved bytes and reports any backup that needs manual recovery.
The `writeBacks` list in `run.json` records the source, target, replacement size, before and after SHA-256 hashes and project-relative backup path.
Immediately after replacing each original, the runner verifies that its content matches the approved after-hash.
The final run check verifies the write-back backup, and a later owner save is recorded as a difference between the observed snapshots.

### After the worker hands back

The runner also stages approved write-back targets at the project level or in its own workstream that Git tracks or admits.
The runner stages the changes in the workstream's folder, in `inputs` and in the run's manifest and backups, leaving newly added files above `largeFileBytes` out of Git.
It compares workstream files against the starting commit and manifest, and checks tracked project-level files against the latest commit to account for other completed runs.
Changes observed in another declared or implicit workstream appear in the optional `excludedPaths` history in `run.json`.
The neighbouring files stay in place with their existing Git staging, and the result delivered to the owner contains only the run's attributed changes.
If a successful file tool reports a write in another workstream and that path differs from the baseline, the writable-paths check fails.
The lock retains those write targets across retries, so the worker can restore the file and hand back again.
The sandbox and write guards enforce their configured boundaries during execution.
A tool or subprocess that supplies no file-level write evidence leaves the author of a neighbouring change unknown.
It writes `run.json` in the run folder and runs the run check described below.
Only when the run check passes does it record the results in `run.json`, commit the staged files of its scope as `Run <run>: <title>` and release the lock.
The commit names its files explicitly, so another workstream's uncommitted work never enters it.
New material that two open runs add under the project's `inputs` is committed by the run that finishes first, so runs that add inputs should add them in new dated folders.
`run.json`, with `schema` 2, holds the project, the workstream, the run, the ticket and its reference, the title, the start and end, the outcome, the owner-changes commit and the commit the run started from, and both change lists.
Its optional `protectedChanges` list records each observed difference in a watched file's state or content with the path and the before and after snapshots.
Each snapshot records the state and, for a file, the SHA-256 hash when available plus the size and modification time.
For files above the hash limit or whose contents could not be read, the runner compares size and modification time.
It also lists in `failures` every check that failed in any attempt of the run, with the check's name, its first problem line and a failure key made of the two, normalised for numbers, run names, hashes, slashes, case and spacing, so that a consolidation can tell when the same failure happened in two runs.
The run commit is the commit that adds `run.json`, because a file cannot name the commit that contains it.
The result in the topic lists the workstream, the run folder and the checks result.
A ticket that runs again after handing back keeps its run folder and starts from the last commit.

Every Git command of a run uses an empty profile, the author `Super Agent <superagent2@local.invalid>`, no hooks and no signing, as the scaffold does.
The hub's removal of a finished ticket releases the lock and leaves the project folder and its run folders in place.

### Boundary rules told to the worker

The worker is told the project folder, its workstream, the run folder and the copies of the registered sources, and to read `AGENTS.md`, the project's `docs/status.md` and the workstream's `docs/status.md`, `docs/method.md` and `docs/log.md` first.
It may save new result files anywhere in its workstream folder, including the folder's root.
At the end it updates the workstream's `docs/status.md` and appends one entry for the run at the end of its `docs/log.md`, and it leaves the project's `docs/status.md` to the owner.
The project level, `shared`, the other workstreams and the registered sources are for reading only, and a run check that finds a change at the project level tells the worker to restore it and describe the needed change in its report, so that the owner can make it.
Offline changes happen only inside the project folder.
Files outside may be read, and copied into the folder and changed there, but are never changed offline in place.
A document the owner has open, such as a Rhino model reached through live MCP tools, may be changed live even when its file is outside the folder.
The worker does not commit or rewrite the project's history itself.

### Accepted consolidation proposals

A light task that applies a consolidation proposal the owner accepted carries its edits: replacing a file, appending to one, adding a verification script to `.superagent2/check.json`, or deleting a file listed in an accepted deletion proposal.
It runs in the workstream of the consolidation run that made the proposal.
Deletions are applied before the owner-changes commit, which records the removal of the listed files in Git, and nothing else is deleted.
The runner refuses to delete `docs/log.md`, any `run.json`, archive summaries and index, decision records and Markdown files in an archive, so the run does not start when a deletion names one.
Each `run.json` keeps the hash of every source copy the run used, so traceability survives the deletion of an old copy.
The runner applies edits to paths a run may not change, judged by `.superagent2/project.json` for the run's workstream, before the owner-changes commit, so they are committed as the owner's changes, and the other edits right after the run starts, where the run check sees them.
An append that is already in the file and a verification script that is already declared are not applied twice.

### Archived runs

The consolidation flow works on the workstream of its run, which the runner gives the flow's commands in `SUPERAGENT2_WORKSTREAM` and `SUPERAGENT2_WORKSTREAM_ROOT`.
It reads the workstream's runs and documents, and the paths in its proposals are relative to the workstream folder.
It moves the folders of runs that ended more than 30 days ago, by the end time in their `run.json`, from `<workstream>/runs/` to `<workstream>/archive/runs/<yyyy-MM>/`, never the run that holds the lock.
It appends one line per run to `<workstream>/archive/runs/<yyyy-MM>/summary.md` with the title, the outcome and the failure keys, and records each archived folder with the time it was archived in `<workstream>/archive/archived.json`.

### Archive cleanup

Each workstream keeps its `archive` for the record, and the consolidation flow proposes cleaning it periodically; nothing is deleted until the owner accepts the proposal.
A file in the workstream's `archive` is proposed for deletion when it was archived longer ago than `deleteDays`, 90 by default, judged by `archived.json` and otherwise by the file's modification time.
A copy in `inputs/_sources/<name>/` is proposed for deletion when it is older than `deleteDays`, no run of any workstream that ended within that time used it, and it is not the latest copy of its source.
`docs/log.md`, every `run.json`, archive summaries, `archived.json`, decision records and Markdown files in an archive are never proposed.
The proposal lists up to 2,000 files with their sizes and reasons, grouped by folder with the total size, and declining it changes nothing.

### Write boundary

The runner enforces the offline part of these rules before the worker writes where the engine allows it, and checks attributed file changes again at hand-back.
The allowed write roots of a run are the workstream's folder, the project's `inputs`, the run's backup folder `.superagent2/backup/<run>/`, the runner's task folder of the ticket, the ticket's artifacts folder and the machine's temporary folder.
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

Local projects have no pull requests, so the repository flow's check command and CI have a local equivalent in two layers.
Both are static and deterministic, and no model reviews another model's work.

### Project check

The project check is the local equivalent of `pnpm check`.
Its generic part ships with the runner, so projects do not copy it, and its project part is the command in `.superagent2/check.json`.
`node packages/runner/dist/main.js project check <path>` runs it, prints each check with the file and line of each problem, and exits non-zero when one fails.
The runner also runs it before preparing each new run and reports the problems when the check refuses the start.

### Run check

The run check is the local equivalent of CI on a pull request, and the runner performs it after every hand-back of a local project run.
It reads the changes from Git against the commit the run started from and from the manifest of the files outside Git.
Differences in protected and registered source snapshots are audit records and do not fail the run check.
Project files remain subject to their writable, read-only, append-only, workstream and backup rules.
`node packages/runner/dist/main.js project run-check <path> <run>` runs it by hand for a run in progress or the latest run.

A failing run check goes back to the worker like failed CI.
The runner reports the attempt as failed with the kind `run-check` and the check output as the reason, the run stays uncommitted and the project stays locked, and the hub feeds the failure into the failure loop, where the brain guides the worker to fix the work.
The worker fixes the work and never weakens or skips a check.
The final run commit, and any later copy into `deliverables`, happen only after the run check passes, and `run.json` holds the results of every check.

A run declares expected outputs in `expected.json` in its run folder as `{"outputs": [{"path": "output/<file>", "schema": "<path in the project>"}]}`, with paths of outputs relative to the run folder and an optional JSON Schema.
Flows write this file in a later phase, and a run without it has no expected outputs.

A worker backs up a binary file outside Git before it changes or deletes it, by copying it unchanged to `.superagent2/backup/<run>/` under the same relative path.
The runner's own files, the run's `run.json`, `.superagent2/manifests/<run>.json`, the locks and the run's backups, are exempt from the path rules.

JSON Schemas are validated with Ajv, using draft 2020-12 or 2019-09 when the schema's `$schema` names it and draft-07 otherwise.

### Built-in checks

This list is closed; anything else a project needs goes in its check command or its verification scripts.

1. `writable-paths`: no change attributed to the worker is in another workstream's folder, declared or implicit, and every changed path matches an `appendOnly` pattern and was added, or matches no `readOnly` pattern and either was added in the run's workstream folder or matches a `writable` pattern, with `{workstream}` standing for the run's workstream folder.
2. `binary-backups`: every changed or deleted file outside Git that existed before the run and matches a binary pattern or exceeds `largeFileBytes` has a byte-identical copy under `.superagent2/backup/<run>/`, or, when it was deleted from a run folder, at the same place in that run's archived folder.
   Each approved write-back backup also matches the original's recorded before-hash.
3. `run-record`: the run's `run.json` exists and is a complete record of this run and its workstream.
4. `status-updated`: the workstream's `docs/status.md` changed in the run; the project's `docs/status.md` is not required.
5. `log-updated`: the workstream's `docs/log.md` changed in the run, and its content before the run is still its beginning, so entries are only appended.
6. `expected-outputs`: every output the run declares exists and validates against its schema.
7. `verify:<name>`: every verification script in `.superagent2/check.json` exits with zero; it receives `SUPERAGENT2_RUN`, `SUPERAGENT2_RUN_FOLDER`, `SUPERAGENT2_WORKSTREAM` and `SUPERAGENT2_WORKSTREAM_ROOT`.
8. `structure`: the standard paths of the project and of every declared workstream exist, `.superagent2/project.json` and `.superagent2/check.json` are valid, and every registered source is a file or folder of its declared kind; a source that cannot be found on the machine, such as one on an unreachable share, is a warning in the check's note rather than a failure.
9. `sentences`: Markdown documents in `AGENTS.md`, `docs` and `shared`, and in each workstream's `docs`, `tools` and `config`, are one sentence per line.
10. `tool-comments`: files in each workstream's `tools` have no comments.
11. `config-schemas`: every JSON file in `shared` and in each workstream's `config` validates against the `<name>.schema.json` beside it.
12. `decisions`: every record in the project's and each workstream's `docs/decisions.md` is headed `## <yyyy-mm-dd> — <title>` and holds one or more choices as `- **Chosen:**`, `- **Why:**` and `- **Other options:**` bullets in that order.
13. `project-command`: the command in `.superagent2/check.json` exits with zero, unless its platform differs from the machine's.

The project check runs checks 8 to 13 across the project.
The run check runs all checks with workstream-specific inputs limited to its own workstream.
Every problem names its file relative to the project root, so a problem in a workstream starts with that workstream's folder, followed by the line where it has one.
