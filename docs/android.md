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
After restarting the phone on external power, check Settings for a new connection.
From Termux, run `node ~/.superagent2/start.mjs status` and inspect `~/.superagent2/runner.log` or `probe.log` to investigate an offline machine or a missing program.
The phone reports no load samples.
To remove the boot script and stop the runner, run `node ~/.superagent2/start.mjs uninstall`.
Run `termux-wake-unlock` when other Termux jobs have also finished using the wake lock.

## External power and battery operation

The charging monitor sends the current power source to the runner at startup and on every change.
The runner defaults to external power until the first update and keeps the last acknowledged value in `phone/state.db` across process restarts and reboots.
If the socket is unavailable during boot, the monitor must send the current state again when the runner is ready.
The runner does not poll Android for charging state.

Use the private socket described below, with the monitor's helper running as the Termux app user.
For example, a root monitor can save this helper under the Termux home directory as `.superagent2/power.cjs` and invoke it through its Termux user shell with `node "$HOME/.superagent2/power.cjs" false` on unplug or `node "$HOME/.superagent2/power.cjs" true` on plug-in.
Use the Termux user's home and Node binary, and leave the socket permissions unchanged.

```js
const { createConnection } = require("node:net");
const value = process.argv[2];
if (value !== "true" && value !== "false") throw new Error("Expected true or false");
const external = value === "true";
const socket = createConnection(process.env.HOME + "/.superagent2/phone/rpc");
socket.setTimeout(5000, () => socket.destroy(new Error("Power update timed out")));
socket.on("connect", () => socket.write(JSON.stringify({ op: "power", external }) + "\n"));
let data = "";
socket.setEncoding("utf8");
socket.on("data", (part) => { data += part; });
socket.on("end", () => {
  const reply = JSON.parse(data);
  if (!reply.ok || reply.external !== external) throw new Error("Power update failed");
});
```

On battery the runner refuses new remote assignments immediately and lets accepted jobs finish.
The hub collects their files before closing the connection and keeps new phone assignments queued with a battery message.
Settings shows the intentional disconnect and the hub suppresses the offline alert until the phone returns.
If the link was already down when power changed, the hub cannot learn the reason while the phone stays offline.
Local reservations still work, including waiting for a finishing job, but `stopRemote` is refused on battery.
Restoring external power reconnects immediately and checks programs once, preserving travel mode and any local reservation.

While plugged in, an idle runner answers hub heartbeats and has no periodic sampling, storage refresh, program checks, updates or allowance reads.
It probes programs at powered startup, on power restoration and on explicit `recheck_machines` requests.
An owner request to update programs is answered at once with every CLI marked not updatable, because updating in Termux has not been verified.
Codex and Claude Code have separate sign-in checks.
The current dsh and Antigravity checks require a balance or quota query, so the phone reports their sign-in as unverified and leaves them unavailable for remote selection.
A failed check is reported without scheduling a retry.
The local reservation timer runs only while a lease or its cleanup is outstanding.

## Local admission for the on-device bridge

Connect as the Termux user to the Unix socket at `$HOME/.superagent2/phone/rpc` (or `phone/rpc` under the configured runner home).
The Android build of Node must provide the built-in `node:sqlite` module for the private admission database.
The directory has mode 0700 and the socket has mode 0600.
Send one UTF-8 JSON object followed by a newline per connection, up to 4096 bytes including the newline.
Read one newline-terminated JSON reply and close the connection.
Open the app with `{"op":"status"}` and enable Send only after a successful reply with `version: 1`.
A status query does not reserve the phone.

A status reply for a phone running a remote task looks like this:

```json
{"ok":true,"version":1,"travel":false,"external":true,"jobs":[{"id":"42:1","title":"Capture the requested post"}],"updating":false,"lease":null}
```

| Request | Result |
| --- | --- |
| `{"op":"power","external":false}` | Records battery power and begins going offline. |
| `{"op":"power","external":true}` | Records external power and resumes hub access. |
| `{"op":"acquire","holder":"chat","pgid":1234}` | Reserves all slots for a new generation if local admission is available, including during travel mode. |
| `{"op":"wait","holder":"chat","pgid":1234}` | Reserves the next opportunity even while accepted jobs or a program update finish. |
| `{"op":"renew","generation":"<uuid>"}` | Extends the current generation's heartbeat by 30 seconds and returns its current state. |
| `{"op":"release","generation":"<uuid>"}` | Fences this generation and begins cleanup of its entire process group. |
| `{"op":"stopRemote","generation":"<uuid>","jobId":"42:1"}` | After reserving with wait, stops the identified remote attempt and records the owner's reason as a failed run. |
| `{"op":"travel","on":true}` | Persists the switch immediately, including across phone reboots, and lets already accepted work finish. |
| `{"op":"travel","on":false}` | Resumes remote admission on external power as soon as all local reservations and cleanup finish. |

A valid operation returns the status fields above and `ok`, plus an `error` string on refusal.
An invalid request or storage error can return just `ok: false` and `error`.
Treat a failed handshake, an unreadable response or a stale generation as loss of permission to start local work.
A non-null lease contains `holder`, a UUID `generation`, the heartbeat deadline `expires` in Unix milliseconds and a `state` of `waiting`, `active` or `draining`.
Use the generation returned by the bridge's own successful acquire or wait for all later operations.
If an acquire or wait reply is lost, keep the holder parked and terminate its group when abandoning the request.
An unacknowledged grant expires without renewal.

Generate a fresh UUID per group and set `SUPERAGENT2_PHONE_GROUP` to it in the session leader's launch environment.
Pass that marker to its descendants so the runner can recognize surviving members even after the leader exits.
Before acquire or wait, start a dedicated, idle session leader as the Termux user using `setsid` and pass its PID as `pgid`.
Keep the bridge and its heartbeat outside that group and the leader alive throughout the reservation.
Start providers and their screen-operating children inside that session's original process group only after acquire or renew confirms the bridge's own active generation.
All such processes must stay in the group and support cleanup by the holder, including helpers invoked through root.
An acquire returning `busy` includes the accepted jobs' IDs and titles.
Keep the prompt pending, offer wait or stop, and send wait to hold the next opportunity for either choice.
For stop, pass the exact job ID selected by the owner, then continue renewing until the lease becomes active.
The stop acknowledgement means cancellation started and the worker remains listed through cleanup.

Renew at least every 10 seconds while waiting, executing, awaiting approval, cleaning up children and during the chat idle window.
The bridge times the idle window from the last completed reply, defaults it to ten minutes and releases explicitly when it ends.
On loss of admission, stop launching work and clean up children immediately.
The runner fences the generation on release, heartbeat loss, loss of its session leader or runner restart.
It reaps the recorded group and holds every slot until the group is gone, or its recorded boot or process identity proves it no longer exists.
If cleanup encounters a permission error, the runner keeps the reservation and reports the problem in its log.
The bridge can finish privileged cleanup and poll status until the draining lease clears.
The hub queues phone assignments during a reservation or travel mode and shows the reason on assigned tickets.
