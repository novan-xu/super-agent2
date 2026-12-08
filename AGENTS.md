# Working in Super Agent

- Run `pnpm browser:install` after installing dependencies or updating Playwright.
- Before opening a pull request, run the checks that the change can affect instead of the full `pnpm check`:
  - `pnpm typecheck`;
  - the test files of the code you touched and their direct neighbours, with `pnpm vitest run <paths>`;
  - `pnpm comments`, `pnpm markup` and `pnpm sentences` when the change can break them, after `pnpm build` where they read build output;
  - `pnpm build` and `pnpm layout` only when the change touches a UI path declared in `.superagent2/ui.json`.
- The hub's verification runs the full `pnpm check` once on the pull request head and merges only when it passes; a failure there comes back to the worker.
  A change with very wide reach, such as shared protocol types, may run more locally.
- Capture named views with `pnpm screenshot --view <name> --width phone|desktop --out <dir>` as described in the [development standard](docs/development-standard.md).
- See the [design](docs/design.md) and [decisions](docs/decisions.md) for the enforced rules and their rationale.
