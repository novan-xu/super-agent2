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
The writable, read-only, protected and size rules are enforced by later work on runs in the folder, and this structure only declares them.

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
