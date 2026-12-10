# Android runner in Termux

## Register and start

1. Use the Termux app account that owns the signed-in Codex, Claude Code and dsh programs.
   Install a matching build of [Termux:Boot](https://github.com/termux/termux-boot) and open it once.
2. Install Node.js 24 or later, git, curl, tar, procps and esbuild in Termux.
   Get the native build tool with `pkg install esbuild`.
   Install the pnpm version named in the repository's `packageManager` field and verify that `node -p process.platform` prints `android`.
   Run each worker program once under this account to confirm its sign-in.
3. In hub Settings → Machines, add the phone with system **Android** and run the generated install line in Termux.
   The installer fetches the hub revision, installs the runner's production dependencies and uses Termux esbuild to emit JavaScript because the workspace TypeScript compiler has no Android binary.
   It saves credentials under the Termux home directory, takes a wake lock and starts the supervisor.
4. Open the machine in Settings to check its online status, programs and single slot.
   Start a phone-app operation with platform `android` and check which machine received it.

## Paths and restarts

The default runner home is `$HOME/.superagent2`, with checkouts under `repos`, task scratch folders under `work` and ticket output under `artifacts`.
The runner searches the inherited PATH, `$PREFIX/bin`, an npm prefix from `npm_config_prefix` or `NPM_CONFIG_PREFIX`, and the home-relative `.npm-global/bin` and `.local/bin` directories.
Add any other npm global bin directory to the launch environment.
Set `RUNNER_SLOTS` in `runner.env` to override the default of one.

Termux:Boot runs `~/.termux/boot/superagent2-runner` after boot.
The script takes a wake lock and launches the stable runner entry point.
After restarting the phone, check Settings for a new connection.
From Termux, run `node ~/.superagent2/start.mjs status` and inspect `~/.superagent2/runner.log` or `probe.log` to investigate an offline machine or a missing program.
Unavailable CPU, process or GPU counters appear without a reading.
To remove the boot script and stop the runner, run `node ~/.superagent2/start.mjs uninstall`.
Run `termux-wake-unlock` when other Termux jobs have also finished using the wake lock.
