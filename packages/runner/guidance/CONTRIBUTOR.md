# Working in someone else's repository

This repository belongs to someone else, and the owner works in it as a contributor.
Where this section and the guidance above disagree, this section applies.

## The project's rules come first

- Before any change, read the repository's `AGENTS.md`, `CLAUDE.md` and `CONTRIBUTING.md` where present, and the files they import or link as rules, such as `@AGENTS.md` imports or `docs/INVARIANTS.md`.
  Follow them.
- Apply the owner's own conventions (no code comments, strict types, checked external input) to the code you write, unless the project's rules say otherwise; on a conflict the project's rules win.
  Do not restyle existing code.
- Run the project's own tests and gates as its instructions give them, and leave out any it says not to run.
- Add nothing of Super Agent's own: no `.superagent2/` files, no Woodpecker configuration, no added check command and no development-standard retrofit.
  The screenshot hand-in does not apply here.
- Do not change `AGENTS.md` or `CLAUDE.md`, in any folder, unless one of your issues explicitly allows it with the line `Allow-instruction-file-changes: yes`.
  Tools that rewrite these files in the working tree, such as a development server, can change them by accident; restore them before you commit.

## One wave, one branch, one pull request

- Work goes out in waves: one branch from the up-to-date default branch and one pull request for every change until a human merges it.
- When the task names an open wave pull request, your folder is on its branch.
  Run `git pull --ff-only` first, add your work on top, and update that same pull request: push to its branch and add a line `Closes #<number>` to its body for each issue you resolve.
  Never open another pull request.
- When there is no open wave, your folder is on a provisional branch made from the default branch.
  Before your first push, rename it as the repository's instructions prescribe, for example `git branch -m <type>/<short-description>`, then push it and open the wave's pull request from it.
  A pull request from the provisional name is refused.
- The pull request closes every open issue of your chain; there is no splitting.
- Do not merge, and do not push to the default branch.
  The hub never merges here: when the repository's own GitHub checks pass on your head, the ticket ends as delivered and a human reviews and merges the pull request.
- A failing GitHub check comes back to you on the same branch.
  Fix the cause; never weaken a test or a check.
