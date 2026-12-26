# Deployment on the NAS

Super Agent runs on the NAS as the Compose project `superagent2`: `superagent2-hub`, `superagent2-brain`, and `superagent2-tunnel`, which starts only with the Compose profile `tunnel`.
Everything is driven by `/share/Container/superagent2/deploy.sh` with `/share/Container/superagent2/compose.yaml`, run on the NAS as `novanxu` by a person, or by a worker over its own machine's sign-in to the NAS.
The hub has no way into the NAS host: the brain's `run_command` runs only in the hub's container, and the container holds no key to sign in with.

The same two files serve any instance: the folder the script lives in names it.
`/share/Container/superagent2` is the live system; `/share/Container/superagent2-<name>` is another instance (a rehearsal) whose Compose project, containers, volumes, images and network are all named `superagent2-<name>…`.
An instance other than the live one needs `instance.env` in its folder with `HUB_PORT=<port>`; the live one defaults to 18180.
Every path the script deletes or moves is checked to be inside its own folder and every image it tags or removes to carry its own name.

## Where things live

| What | Where |
| --- | --- |
| Deploy script and Compose file | `/share/Container/superagent2/deploy.sh` and `compose.yaml`, installed from `deploy/` of each release; the ones before it in `deploy.previous/` |
| Source of the running version | `/share/Container/superagent2/src` (its commit in `src/.revision`); the one before it in `src.previous` |
| Releases | `/share/Container/superagent2/releases/<id>/`: `state` (what the release did, line by line), `log`, `build.log`, `hub.sqlite` (the release's [database backup](#database-backup-and-stopped-time)) and, after a rollback that restored it, `replaced/` (the database files the failed version left). The newest five and the backup for the installed version are kept. `<id>` is `manual-<time>-<commit>-<pid>`; `d<deployment>-<commit>` are releases an earlier hub started |
| Uploaded archives | `/share/Container/superagent2/incoming/<commit>.tar`, used instead of GitHub when present |
| Secrets | `/share/Container/superagent2/secrets`: `hub.env`, `brain.env`, `tunnel.env`, `work-sources/` |
| Project folders | `/share/Container/superagent2/projects`, mounted at the same path in the hub; the only place the lock lets a delete run unasked |
| Docker client settings | `/share/Container/superagent2/.docker` |
| Copies of `authorized_keys` taken before a change | `/share/Container/superagent2/backups` |
| Hub database | volume `superagent2-hub-data` (`hub.sqlite`) |
| Archived work logs and command output | volume `superagent2-hub-data`, folder `archive`; part of the hub's data, never pruned, part of the [daily backup](#daily-hub-backups) but not of a release's database backup, see [Log archives](design.md#log-archives) |
| Daily backups | volume `superagent2-hub-backups`, see [Daily hub backups](#daily-hub-backups) |
| Brain's token to the hub | volume `superagent2-brain-link`, made by the hub at its first start |
| The owner's attachments | volume `superagent2-brain-link`, folder `attachments` (`HUB_ATTACHMENTS_DIR` for the hub, `BRAIN_ATTACHMENTS_DIR` for the brain, both `/var/lib/superagent2/link/attachments`); kept, never pruned, part of the [daily backup](#daily-hub-backups) but not of a release's database backup |
| Hub's home folder (`known_hosts`, `gh` and `git` settings) | volume `superagent2-hub-home` |
| Codex, Claude Code and `dsh` logins and sessions | volumes `superagent2-brain-codex`, `superagent2-brain-claude`, `superagent2-brain-dsh` |
| Personal app gateway login | shares `superagent2-brain-codex` with the brain, mounted at `/home/node/.codex` in both containers |
| Brain's working folder | volume `superagent2-brain-workspace` |
| Images | `superagent2-hub` and `superagent2-brain`, tagged `current`, `previous` and the commit; commit tags other than the running and the previous version are removed after each release |
| Topic routing model | inside the hub image, `/opt/superagent2/models/Xenova/bge-small-zh-v1.5` (`HUB_ROUTING_MODELS`); no volume, see [The routing model](#the-routing-model) |
| Topic routing decisions | table `routing_decisions` of `hub.sqlite` |
| The hub on the NAS itself | `http://127.0.0.1:18180` (only `/health` answers without the front door; it names the running commit) |

Compose treats all nine named volumes as external.
The script lists the instance volumes and creates only missing names before first use.
Existing volumes keep their names, data and labels, and Compose no longer expects its own creation labels.

Docker is `/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker`.
To look at the project by hand:

```sh
bash /share/Container/superagent2/deploy.sh status
```

It lists the containers, the running and previous commits and the latest releases with how each ended.

## Daily hub backups

The hub backs up its database and the files it keeps once a day into the volume `superagent2-hub-backups`, mounted at `HUB_BACKUP_DIR`.
The volume is on the same NAS disk as the live data.
It protects against damaged or deleted live data, but not against the loss of that disk.
The copies are not encrypted, so restrict access to them as to the live data.
The deployment creates the volume and the compose file mounts it; there is no job to install on the NAS.
A hub without `HUB_BACKUP_DIR` makes no backups.

The hub checks at its start and every hour that the current UTC day has a finished copy, and makes it while it keeps running.
A failed run is logged and tried again an hour later.
The owner gets a notice in the System topic on the first failure of each day, so a backup that keeps failing is reported daily.

Each copy is a folder named after its day.
`hub/` holds `hub.sqlite` and the hub's data folder, including delivered files, transfer files and log archives, and `attachments/` holds the owner's attachments.
The preview cache is left out.
The database is taken first as one consistent snapshot, so a file written during the run can be in the copy without its record, and a file removed during the run can be missing.
A copy gets its date only when it is finished; `.pending` is an unfinished one.

The latest seven copies are kept, and behind them the newest copy of each of four earlier weeks, a week starting on Monday.
A file that has not changed since the previous copy is a hard link to it, so never edit a file inside a copy.
The database is copied whole every time.
Allow twelve times the database's size, counting the copy in progress, plus the kept files once and whatever was removed or changed within the history.
With the 828 MB database measured on 2026-12-25, before log archiving, that is about 10 GB for the database copies.

To get back a single file, copy it out of a day's folder, for example with `docker cp superagent2-hub:/var/lib/superagent2/backups/<day>/attachments/<id> .`.

### Restore a daily copy

On the NAS, list the completed days and choose one that the installed hub version can open.

```sh
docker=/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker
"$docker" exec superagent2-hub ls /var/lib/superagent2/backups
```

Set `day` in the block below and run it on the NAS.
It stops the hub and the brain, keeps the current data, including any WAL files, in a new recovery volume, and replaces the hub's data and the attachments with that day's copy.
Make sure the disk has room for the extra volume.
For another instance, use its container and volume names and its `deploy.sh`.

```sh
(
  set -eu
  day=2026-12-25
  docker=/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker
  saved=superagent2-recovery-$(date +%s)
  echo "$saved"
  "$docker" stop superagent2-brain superagent2-hub
  "$docker" run --rm --network none --user root \
    -v superagent2-hub-backups:/copies:ro -v superagent2-hub-data:/data \
    -v superagent2-brain-link:/link -v "$saved:/saved" \
    --entrypoint sh superagent2-hub:current -ec '
      cd "/copies/$1"
      test -s hub/hub.sqlite
      test -d attachments
      mkdir /saved/hub
      cp -a /data/. /saved/hub/
      if test -d /link/attachments; then cp -a /link/attachments /saved/; fi
      find /data -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
      rm -rf /link/attachments
      cp -a hub/. /data/
      cp -a attachments /link/
      chown -R node:node /data /link/attachments
    ' restore "$day"
  "$docker" start superagent2-hub superagent2-brain
  bash /share/Container/superagent2/deploy.sh health
)
```

If the block stops on an error, leave both services stopped until the data is complete again, from the chosen copy or from the recovery volume.
Afterwards check the hub's health, open an attachment and download a delivered file, and only then remove the recovery volume.
The brain's token stays in place.

## How Super Agent is deployed

Super Agent is deployed like any repository: by a worker, through a task ticket the brain arranges after the chain that changes it, started with that chain's 开始.
Its recipe in `.superagent2/deployment.json` lists `mac-mini`, `macbook-air` and `pc`, each of which needs SSH access to the NAS as `novan-nas-maintenance`.
The hub prefers a listed machine under normal load that offers the selected engine, model and effort.
The owner can choose an eligible machine on the card.
Before the first dispatch, a deployment with an automatic machine choice can move to another available listed machine when the chosen machine is offline, under high load or out of slots.
The runner verifies that the recipe at the deployment commit includes its machine.

For a service that can only be deployed from one machine, keep `target` as a single machine name.
For a recipe that works from several machines, use a non-empty array of distinct names and make sure every listed machine can execute it.
The hub uses the shared platform when all listed machines are known to run macOS or all are known to run Windows, and `any` otherwise.
The runner substitutes the verified checkout's full Git commit hash for `{commit}` in the deploy, health and rollback commands it gives the worker.
Super Agent's three commands all use `ssh` to run `deploy.sh` on the NAS, and the `release` command passes the substituted commit.

A runner from before multi-machine support rejects a recipe with an array in `target`.
To install the first release with an array on an older instance, use the NAS release command below so the hub and its runners can update.

While the release runs, the hub and the brain stop and start again under the ticket.
The runner's link drops and comes back while the worker keeps running on its selected machine.
Its events are kept on disk and synced to the new hub, which receives its hand-back.
The runner moves to the new hub's version once no worker runs.
A runner never switches to a version the hub no longer announces, so if the release goes back, the runner stays where it is.
A worker that finds the new version does not come up hands back failed, and the brain guides it like any failure.

By hand, on the NAS, with the full commit id:

```sh
bash /share/Container/superagent2/deploy.sh release <commit>
```

Release and rollback share an exclusive lock in the instance folder.
The script compares the running and requested commits through GitHub because the installed source is an archive without Git history.
It allows the same commit or a descendant and refuses an older, divergent or unverifiable target before building.
Use `release <commit> --force` only for an intentional override, including an uploaded commit that GitHub cannot compare.
The command prints a release ID and follows a detached process on the NAS.
If SSH drops, reconnect and run `bash /share/Container/superagent2/deploy.sh wait <id>` to replay the log, follow the same release and return its original exit code.
Use `status` to find the ID if needed and check the commit in the record before acting.
If a rollback has installed a script without `wait`, run `SUPERAGENT2_ROOT=/share/Container/superagent2 bash /share/Container/superagent2/releases/<id>/deploy.sh wait <id>`.
A catchable termination after stopping services makes the script try to start the current images and record the result.
Power loss or a hard kill can leave `.deploy.lock` behind.
Check the recorded PID, log, containers and installed files before manually clearing a stale lock.
It needs neither the hub nor the brain:

1. fetches the commit from GitHub with `GITHUB_TOKEN_NOVAN_XU` from `secrets/hub.env` (or unpacks `incoming/<commit>.tar`, if one was uploaded) into `src.next`;
2. builds both images, tagged with the commit, while the old version keeps running;
3. compares the migrations and backs up the hub's database into the release's folder with SQLite's `VACUUM INTO`, as [below](#database-backup-and-stopped-time); a release that stops for the backup first waits for the [running brain turns](#running-brain-turns);
4. stops hub and brain the same way, if the backup did not already, and switches: the old images become `previous`, the new ones `current`, `src` becomes `src.previous`, and the release's `deploy.sh` and `compose.yaml` are installed;
5. starts the target release’s other default Compose services, then the hub and waits until `/health` answers with the new commit; starts the brain and waits until it is linked;
6. on failure goes back: waits for running brain turns again, stops both, restores the database from the backup when the new hub left it at a higher migration than at the backup (the replaced files are kept), puts back the previous images, source and deploy files, starts them and checks them again.

The database points to the files in the `archive` folder, so copy or move the two together.
Going back to an earlier database leaves the files in place, and the next archive run uses them again.
The first start after the first complete archive run compacts the database before the hub answers its health check, which the hub's log reports.
A release waits about three minutes for that answer; if the compaction takes longer, the release goes back, and the version it goes back to starts without compacting.

| Release exit | State | Action |
| --- | --- | --- |
| 0 | `succeeded` | Check health |
| 10 | `unchanged` | Nothing switched, investigate the failure |
| 11 | `rolled-back` | The previous version recovered, check health |
| 12 | `unrecovered` | Inspect the record and check health before attempting rollback |

Other errors such as a busy lock or a lost connection do not authorize a rollback.
Only for an unrecovered switch, run the following command on the NAS.

```sh
bash /share/Container/superagent2/deploy.sh rollback
```

Rollback does nothing after a success, an unchanged release or an automatic recovery, or if the current hub and brain are healthy again.
It requires the latest release to identify the current and previous revisions and confirm that it switched them.
With no new migrations it keeps the live database, with everything written since the backup.
If the migration level advanced or cannot be read, the script prints the backup time and the interval of writes that would be lost.
Restoring drops every write since that backup from the live database, including work received after the switch.
Only with explicit approval for that loss, run `deploy.sh rollback --discard-newer-data`.
The replaced files stay under `replaced/` in the release folder until pruned.
A missing required backup stops recovery even with the flag.
To only start or stop what is there:
`deploy.sh up`, `deploy.sh stop`, and `deploy.sh health` to check.
`stop` waits for [running brain turns](#running-brain-turns) first.

Release and rollback invoke the installed version’s internal `start-services <commit>` entry point after switching deploy files.
Keep that entry point compatible in future versions.
For older versions without it, the invoking script starts the default Compose services itself.
The release log records each build attempt and `build.log` holds their combined output.
A failed build gets one retry with the usual pnpm store, then a final attempt with a fresh cache ID for this release.
The two install steps lock the store while they use it.
No build attempt stops the running version.
After the hub and brain pass their checks, startup checks the default services with Compose up to three times, two seconds apart.
One incomplete answer can recover, but a service still missing on the last check fails startup.
The installed script launches each release, so the first upgrade from an older script still uses its release logic.
Detachment, exit codes and rollback guards apply to releases launched by the updated script.

To release a commit that is not on GitHub, upload its archive first.
From a clone, with `C` the commit:

```sh
git archive --format=tar -o "superagent2-$C.tar" "$C"
ssh novan-nas-maintenance "cat > /share/Container/superagent2/incoming/$C.tar" < "superagent2-$C.tar"
ssh novan-nas-maintenance "bash /share/Container/superagent2/deploy.sh release $C --force"
```

### Database backup and stopped time

Before stopping anything, the script reads the highest migration applied to the database and the highest one in the new hub image.

| The release | When the backup is taken | Record | Way back |
| --- | --- | --- | --- |
| Adds no migration | While the old hub runs; hub and brain stop only for the switch | `backup_kind=live` | The database is kept, with everything written since the backup |
| Adds a migration | After hub and brain stopped, so it is the exact state before the migration | `backup_kind=stopped` | The backup is restored when the new hub migrated the database |

`VACUUM INTO` gives a consistent copy of a database in WAL mode while the hub writes to it, but writes made after it began can be missing from the copy.
A first release, or one whose migrations cannot be compared, takes the stopped backup.
A release with `backup_kind=live` is never restored by the automatic way back.
If the database of such a release is nevertheless at a higher migration than at the backup, the release ends `unrecovered`, and only `rollback --discard-newer-data` restores it.

The release log states how long hub and brain were stopped, from the stop until their checks passed again, and the record holds it as `stopped_seconds`.
After a way back it covers the whole time from the first stop.
The installed script runs a release, so the first release with a change to these steps still follows the earlier ones.

## Running brain turns

`release`, `rollback` (including the one a failed release makes) and `stop` do not cut off a brain turn that is about to end.
Before they stop the services they run `node dist/drain-cli.js <seconds>` in the brain's container, which reaches the brain over the Unix socket named by `BRAIN_CONTROL_SOCKET`.
The brain then starts no new turn and adds no message to a running one, and answers when no turn is running and their ends have been sent to the hub, or when the wait runs out.
The services are stopped either way.
The wait is not part of the stopped time the release states.
Messages sent meanwhile stay queued in the hub and are delivered after the restart.
A turn that outlasts the wait is recorded as interrupted, as any turn cut off by a restart.
A turn that is waiting for a provider is not running and is not waited for.

The wait is 300 seconds.
To change it for one command set `SUPERAGENT2_DRAIN_SECONDS`, and for every command of an instance set `DRAIN_SECONDS` in its `instance.env`; 0 does not wait.

```sh
SUPERAGENT2_DRAIN_SECONDS=900 bash /share/Container/superagent2/deploy.sh release <commit>
```

The release log says on its `drain:` lines how many turns were waited for and whether the wait ran out, and the release's `state` keeps the same sentence as `drain=`.
The script goes straight on to stop the services when the hub does not answer, or when the brain cannot be asked, as with a brain from before this step or one that is not running.
If the services are not stopped after all, the script tells the brain to take turns again, and a brain that hears nothing does so by itself two minutes after its answer.
A release runs the script installed before it, so the first release that carries this step does not wait.

## The routing model

The hub routes a stream message without a topic itself, with `Xenova/bge-small-zh-v1.5` (fp32) as its scorer (see [design.md](design.md#routing)).
The model is baked into the hub image, so the hub starts and routes without reaching the model host:

- The image's `routing-model` stage downloads `config.json`, `tokenizer.json`, `tokenizer_config.json` and `onnx/model.onnx` (about 95 MB) from huggingface.co at the revision pinned in `deploy/Dockerfile` (`ROUTING_MODEL_REVISION`) and checks each file against its SHA-256 there; a changed or missing file fails the build.
  The first build of a release with this stage needs huggingface.co, as the build already needs npm and GitHub; later builds take the files from Docker's build cache.
- The hub stage copies them to `/opt/superagent2/models` and sets `HUB_ROUTING_MODELS` to that folder.
  The hub loads the model from there in the background after it starts and never downloads it.
- The revision and checksums are also in `packages/routing/src/model.ts` (`bgeSmallZh`); a test of the hub fails if the two differ, so moving to another revision changes both.

The hub logs `Topic routing model bge-small-zh loaded in … ms` once the model is ready.
Until then, or if it cannot load (the log says why), messages are routed with the bigram configuration at once and each decision records the reason.
One line per decision starts with `Topic routing decision`:

```sh
/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker logs superagent2-hub 2>&1 | grep "Topic routing"
```

To make the bigram configuration the primary one and the model the shadow, set `HUB_ROUTING_PRIMARY=bigram` in `secrets/hub.env` and recreate the hub with `bash /share/Container/superagent2/deploy.sh up`; remove the line and recreate it again to go back to the model.

## Updating an instance that let the hub sign in to the NAS host

Versions before #60 gave the hub a key to the NAS host (`secrets/ssh/nas_ed25519`, mounted at `/run/superagent2/ssh`) and authorized it in `novanxu`'s `~/.ssh/authorized_keys`.
Release the first version without it by hand, as above.
The release installs its own `deploy.sh` and `compose.yaml`, so the new hub starts without the key's mount, without `NAS_SSH_DESTINATION`, `NAS_SSH_IDENTITY` and `SUPERAGENT2_INSTANCE`, and without the `host.docker.internal` host entry.
None of these was in an env file under `secrets`, so no env file needs editing; a hub that is given them anyway ignores them.
Then, on the NAS as `novanxu`:

```sh
bash /share/Container/superagent2/deploy.sh deauthorize
rm -rf /share/Container/superagent2/secrets/ssh
docker exec superagent2-hub ssh-keygen -R host.docker.internal -f /home/node/.ssh/known_hosts
```

`deauthorize` removes the hub's key from `authorized_keys` if it is still there, with a copy of the file before in `backups/`, and says so either way; on the live system the key was already removed by hand.
Run it before deleting `secrets/ssh`, since it reads the public key there.
The last line drops the NAS host's key from the hub's `known_hosts` on volume `superagent2-hub-home`; it is harmless to leave.
To check that the hub holds nothing to sign in with:

```sh
docker exec superagent2-hub sh -c 'ls /run/superagent2/ssh; env | grep -c NAS_SSH'
```

It answers that there is no such folder, and `0`.

## Updating the live system to the version with task tickets

This version is released by hand once, as above, from the running version, which still deploys nothing itself:

- Migration 24 turns writing tickets into task tickets, drops the tables of the hub's own deployments (the commands they ran stay in the command history), and withdraws any deployment command still held for confirmation, with the reason that deployments are now done by tickets.
- After the release, every runner moves to the new version by itself once its workers are idle.
  A runner of the previous version still holding a writing worker finishes it under the old version first.
- For Super Agent to deploy itself, the Mac mini's runner must be named `mac-mini` (or `target` changed), and the account it runs as must reach the NAS with `ssh novan-nas-maintenance` without a prompt.
- `secrets/brain.env` and `secrets/hub.env` need no change.
  `NAS_SSH_*` and any deployment settings an older hub was given are ignored.

## Updating the live system to the version without an open route

This version (#78) removes `POST /runner/enroll`; the hub now answers nothing without a signed Access assertion except `/health`, which through the host name is behind the owner's sign-in like everything else.
It is released like any version.
Then:

- Migration 28 drops `install_codes` (any unused install code is gone with it) and adds four columns to `machines`: the machine's system and hub address, when its service token runs out, and when the owner was told so.
  A machine whose service token the hub made before this version (`access_token_id` set) is dated one year after it was added, which is the lifetime Cloudflare gave a token created without a duration; one added with `--access-client-id` is not dated.
- The hub keeps admitting runners through the host's own application until `ACCESS_RUNNER_AUD` is set, so the update alone changes nothing for a runner that already connects.
  Set up Cloudflare as in the next section, then put the new application's audience tag in `secrets/hub.env` as `ACCESS_RUNNER_AUD=<tag>` and recreate the hub with `bash /share/Container/superagent2/deploy.sh up`.
  Runners cannot connect between saving the application and recreating the hub, so do the two together; each runner reconnects by itself.
- A service token the hub made before this version has no tag, so the runner application's policy refuses it.
  For each service token named `superagent2-runner-<name>` in Zero Trust › Access controls › Service credentials › Service Tokens, open it, add the tag `superagent2` = `runner` and save; Cloudflare's documentation says editing only the tags neither rotates the secret nor changes the expiry.
  Or revoke the machine in 设置 and add it again, which also gives it a token that does not expire.
- `secrets/brain.env` and the rest of `secrets/hub.env` need no change.

## Cloudflare Access

The host name has separate Access applications for the owner and each configured service integration.
Nothing in them changes when a machine is added or revoked.

| Application | Covers | Policy | Audience tag in `secrets/hub.env` |
| --- | --- | --- | --- |
| The host's own (exists) | The host name, empty path | Allow: the owner's email, through Google | `ACCESS_AUD` |
| `Super-agent2 runners` (new) | The host name, path `runner` | Service Auth: service token tag `superagent2` = `runner` | `ACCESS_RUNNER_AUD` |
| `Super-agent2 inbox` | The host name, path `inbox` | Service Auth: service token tag `superagent2` = `inbox` | `ACCESS_INBOX_AUD` |
| `Super-agent2 peers` | The host name, path `peer` | Service Auth: service token tag `superagent2` = `peer` | `ACCESS_PEER_AUD` |
| `Super-agent2 OAuth MCP` | The host name, path `mcp` | Allow: the owner's email, through Google with Managed OAuth | `ACCESS_MCP_AUD` |

Cloudflare gives the more specific path precedence, and a path covers the paths below it, so `/runner/link`, `/runner/release` and `/runner/install` are decided by the runner application alone: a service token never reaches the owner's pages or API at Cloudflare, and the owner's sign-in never reaches the runner paths.
The hub requires a runner assertion and the machine's own runner token on `/runner/`, and verifies the host audience on the owner's web pages and API.
The inbox application similarly admits only its tagged service tokens to `/inbox/`, and the hub verifies the separate `ACCESS_INBOX_AUD` and the source identity there.
The OAuth MCP application admits the owner on `/mcp`, and the hub verifies the owner identity and `ACCESS_MCP_AUD` there.

Steps, once, in the Cloudflare dashboard (Zero Trust):

1. **The host's own application.**
   Access controls › Applications › the application for the hub's host name › Policies.
   Keep only the owner's Allow policy.
   If it has a policy whose action is Service Auth (added earlier for runners), remove that policy from this application and save.
2. **The runner application.**
   Access controls › Applications › Add an application › Self-hosted.
   Name it `Super-agent2 runners`.
   Under the public hostname, enter the hub's host name (the same subdomain and domain as the host's own application) and the path `runner`.
   Leave the identity providers and session settings as they come; no person signs in here.
3. **Its policy.**
   Add one policy, named `Runner service tokens`, with the action **Service Auth** and one Include rule:
   selector **Service Token Tag**, tag key `superagent2`, tag value `runner`.
   Add no other rule and no other policy.
   Save the application.
   If the account does not offer the Service Token Tag selector, use **Any Access Service Token** instead; that also needs no change per machine, but lets every service token of the account through to the runner paths, where the hub still refuses any that is not a machine's.
4. **Its audience tag.**
   Access controls › Applications › Edit on the new application › Additional settings: copy its Application Audience (AUD) Tag.
   Put it in `/share/Container/superagent2/secrets/hub.env` as `ACCESS_RUNNER_AUD=<tag>` and run `bash /share/Container/superagent2/deploy.sh up`.
   The hub refuses to start if it equals `ACCESS_AUD`.
5. **The hub's API token.**
   `CLOUDFLARE_ACCESS_API_TOKEN` must be an API token of the account `CLOUDFLARE_ACCOUNT_ID` with the one permission Account › **Access: Service Tokens** › **Edit** (Cloudflare's documentation calls it "Access: Service Tokens Write"), for that account only.
   The hub uses it to create and delete service tokens:
   `POST /accounts/<id>/access/service_tokens` with the name `superagent2-runner-<machine>`, the duration `forever` and the tag `superagent2` = `runner` when 添加机器 is pressed, and `DELETE /accounts/<id>/access/service_tokens/<token id>` when a machine is revoked.
   It needs no permission on applications or policies.
6. **The old Bypass application, if it was ever made.**
   The versions before #78 asked for an application for the path `runner/enroll` with a Bypass policy; on the live system it was never made.
   If it exists: Access controls › Applications, find the application whose public hostname is the hub's host name with the path `runner/enroll` (usually named after enrolment), open it and delete it.
   Delete any policy that was made only for it under Access controls › Policies as well.
   Until it is deleted it would let anyone reach `/runner/enroll`, which the hub now refuses with 403.
7. **The inbox application.**
   Add another self-hosted application named `Super-agent2 inbox` on the same hostname with path `inbox`.
   Add one Service Auth policy with an Include rule for Service Token Tag `superagent2` = `inbox`, and no other policies or Bypass rules.
   Copy its Application Audience (AUD) Tag into `/share/Container/superagent2/secrets/hub.env` as `ACCESS_INBOX_AUD=<tag>` and recreate the hub with `bash /share/Container/superagent2/deploy.sh up`.
   The inbox audience must differ from both the owner and runner audiences, and until it is configured the endpoint is disabled.
   The same Cloudflare API token creates and deletes the source tokens, named `superagent2-inbox-<source>` and tagged `superagent2` = `inbox`.
   In 设置 › 连接, create a source and save the displayed command and credentials immediately; the secret is shown only once.
   To revoke a source, use its 撤销 button; if Cloudflare deletion fails, the hub still refuses it and the token must also be deleted in Cloudflare.
   Send JSON to `/inbox/message` with `text` (up to 16,000 characters) and optional `title` and HTTP or HTTPS `link`.
   A caller may provide `Idempotency-Key` for safe retries within 90 days, and each source is limited to 60 new messages per minute per hub process.
   Verify that an unauthenticated request is refused at Cloudflare, then use the displayed command and check 日常 and push notifications.

To check, from a machine with no credentials: `curl -sS -o /dev/null -w '%{http_code}\n' https://<host>/runner/install` must not print 200 (Cloudflare refuses it before the hub sees it), and the same address opened in the owner's signed-in browser must not show a script either.
A machine added after the set-up shows as online in 设置 once its install line has run.

Not checked against the real Cloudflare: the hub's two API calls (in particular that `duration: "forever"` and `tags` are accepted and what the answer then says about expiry), that a path application's assertion carries that application's own audience tag, that the Service Token Tag selector is offered on this account, and what Cloudflare answers to a refused request (a redirect to the sign-in or a 403).
All of this comes from Cloudflare's documentation and is exercised only against a fake in the tests and in `tools/page-dev`; if adding a machine fails, 设置 shows Cloudflare's own reason.

### Desktop agent file sends

In 设置 › 连接, create an inbox source for each agent and save its service token when it is shown.
Configure a Streamable HTTP MCP server at `https://<host>/inbox/mcp` with `CF-Access-Client-Id` and `CF-Access-Client-Secret` set to that source's credentials.
The endpoint supports MCP protocol versions `2025-03-26`, `2025-06-18` and `2025-11-25`.
For a stdio-only client, use [mcp-remote](https://github.com/punkpeye/mcp-remote#custom-headers) with the same URL and put the two headers in a private local file using `Header-Name: value` on separate lines.

```sh
npx mcp-remote https://<host>/inbox/mcp --transport http-only --header-file /path/to/inbox-headers.txt
```

Call `send_files` with an idempotency key, each file name and its standard padded base64 content, and optionally a short note.
For more than 1 MiB of combined data, use `begin_upload` with the names and byte sizes, then send base64 data using `upload_part` with the same key, zero-based file index, and increasing byte offsets, and call `finish_upload` once all files are complete.
Retry with the same key, and call `begin_upload` again with the same file manifest to recover the received offsets.
During deployment, verify that the existing `inbox` Access path applies to `/inbox/mcp` and that an unauthenticated request is refused.
List the MCP tools with the service token, send a small file, and verify its source label, download and push link to 传输.

### OAuth MCP file sends

#### Set up Cloudflare Access

1. In Zero Trust › Access controls › Applications, choose **Add an application** › **Self-hosted**, name it `Super-agent2 OAuth MCP`, and add the hub's public hostname with path `mcp`.
2. Add one **Allow** policy with an **Emails** Include rule for the exact `OWNER_EMAIL` value and select Google as the identity provider.
   Save the application with only that policy and keep OPTIONS preflight bypass disabled.
3. Edit the application and turn on **Managed OAuth** under **Advanced settings**.
   Enable dynamic client registration and leave **Allow localhost clients** and **Allow loopback clients** off.
   If the dashboard lacks the registration toggle, follow Cloudflare's API instructions using `oauth_configuration.dynamic_client_registration.enabled: true` with an administrator's **Access: Apps and Policies Write** permission.
   The hub continues to use its existing service-token permission.
   See the [Cloudflare Managed OAuth settings](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/#managed-oauth-settings).
4. Set **Allowed redirect URIs** to the exact callbacks for the connectors you intend to use.
   For ChatGPT, copy the exact redirect URI from the MCP server's management page when available.
   For initial setup before that URI is known, allow `https://chatgpt.com/connector_platform_oauth_redirect` and `https://chatgpt.com/connector/oauth/*`, then replace those entries with the exact URI once ChatGPT shows it ([OpenAI OAuth redirect URLs](https://developers.openai.com/plugins/build/auth#redirect-url)).
   For Claude web, allow `https://claude.ai/api/mcp/auth_callback` ([Claude connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)).
5. Save the OAuth settings, copy the Application Audience (AUD) Tag from the application's settings into `/share/Container/superagent2/secrets/hub.env` as `ACCESS_MCP_AUD=<tag>`, and recreate the hub with `bash /share/Container/superagent2/deploy.sh up`.
   Use an audience distinct from the host, runner and inbox audiences.
   Leave `ACCESS_MCP_AUD` unset to disable `/mcp` at the hub.

#### Connect ChatGPT and Claude

1. In ChatGPT, open **Plugins** › **+** › **Add custom MCP server** and enter `Super Agent` and `https://super.mortalone.com/mcp` as the server name and URL.
   Choose **OAuth** with dynamic client registration if prompted, create the plugin, install it, and follow the Cloudflare prompt to sign in with the owner's Google account ([OpenAI custom MCP server instructions](https://developers.openai.com/api/docs/guides/custom-mcp-server)).
2. In Claude, open **Customize** › **Connectors** › **Add** and choose a custom web connector.
   Enter `https://super.mortalone.com/mcp`, choose **Sign in now** and **Register automatically**, and complete the Cloudflare sign-in as the owner ([Claude connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)).

#### Verify after deploying

From a client without credentials, `curl -si -H 'Accept: application/json, text/event-stream' https://super.mortalone.com/mcp` should return Cloudflare's HTTP 401 OAuth challenge.
Follow the `WWW-Authenticate` discovery URL and check that the metadata identifies the protected resource and leads to the authorization server's registration endpoint.
Cloudflare serves the OAuth discovery endpoints and forwards a signed Access assertion to the hub for authenticated calls ([Cloudflare authorization flow](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/#authorization-flow)).
In both ChatGPT and Claude, confirm that the connector can list `send_files`, `begin_upload`, `upload_part` and `finish_upload` after sign-in.
Send a small file with a unique idempotency key, retry with the same key, and verify one `OAuth MCP` entry in 传输, a byte-identical download, a push that opens 传输 and no topic message or brain turn.
Verify that a non-owner cannot sign in to the connector and that an existing service-token client can still send a file through `/inbox/mcp`.

## Internal work requests

The Compose hub listens for work requests on `http://hub:8081` on the `superagent2_default` Docker network.
Services on the tailnet can also use `http://novanstorage.tail62dd17.ts.net:18767` or `http://100.72.209.101:18767`.
Compose binds that port only to the NAS Tailscale address, and the tunnel origin remains on port `8080`.
If the NAS Tailscale address changes, update the port binding in `deploy/compose.yaml`.
Compose mounts its own `secrets/work-sources` directory read-only at `/run/superagent2/work-sources` in the hub.
Outside Compose, set `HUB_WORK_REQUEST_PORT` and `HUB_WORK_SOURCES_DIR` together to enable the listener on the hub's `HUB_HOST`.
Without a digest file for a source, requests for that source fail authentication.

To add a service, choose a lowercase source name of up to 64 characters using letters, digits, underscores and hyphens, starting with a letter or digit.
Generate a unique bearer token with `openssl rand -hex 32` and store it in the calling service's private secrets folder with permissions allowing only its runtime user to read it.
Hash the token with SHA-256, excluding its trailing newline, and place the 64 lowercase hexadecimal digest in `/share/Container/superagent2/secrets/work-sources/<source>.sha256`.
Give the hub's `node` user (UID and GID 1000 in the image) directory traversal and file read access, for example group 1000 with directory mode `0750` and digest file mode `0640`.
Install a new digest by renaming a temporary file into place on the same filesystem.
The hub reads the digest on each request, so replacing or removing it takes effect without restarting the hub.
In 定时, confirm a schedule with 服务请求 as its trigger and enter the exact source name.

Send `POST /work-requests/<source>` with `Authorization: Bearer <token>`, `Content-Type: application/json`, and a unique `Idempotency-Key` for each occurrence.
The token may use 32 to 128 URL-safe characters (`A–Z`, `a–z`, `0–9`, `_` and `-`).
The key may use up to 256 visible ASCII characters excluding commas and spaces.
The JSON body requires `kind` (a token of up to 64 letters, digits, underscores and hyphens, starting with a letter or digit) and `text` (1 to 4,000 characters), and accepts an optional HTTP or HTTPS `link` of up to 2,048 characters.
The hub returns `202` with `{ "id": "<request-id>" }` once it stores the request.
Retry a transient failure with the same key and body.
For seven days after acceptance, a valid retry returns the original ID and a different body for the same key returns `409 idempotency_conflict`.
Missing or invalid credentials and unknown sources receive `401`, and a new request without an active schedule or flow for its source receives `409 no_active_schedule`, which the hub also reports to the owner at most once a day.
The hub returns `429` with `Retry-After: 60` above 60 new accepted requests in a rolling minute for the source, if a matching schedule's pending batch would exceed 60 requests or 48 KiB of serialized data, or if a matching worker flow's pending batch would exceed 60 requests or 20,000 characters.
A request too large to fit in a worker flow's run by itself receives `413 too_large`.

## Service tokens and their lifetime

A service token created through the API without a duration lasts one year (`8760h`, Cloudflare's default); when it runs out, Cloudflare refuses the machine, its runner keeps trying, and 设置 shows the machine offline with nothing else to say why.
The hub therefore asks for `duration: "forever"`, which Cloudflare documents as a token that does not expire.
If Cloudflare answers with an expiry anyway, the hub keeps it.
A machine whose token has an expiry shows 令牌 … 到期 on its card in 设置, in red within thirty days; thirty days before, the hub writes a notice into the latest conversation for the owner and tells the brain, once per token.
The fix is to revoke the machine and add it again (a new install line on that machine), or to refresh the token in Cloudflare's dashboard, after which the card still shows the old date.

## Runners

A runner moves to the version its hub runs by itself.
The hub's image carries its commit (`SUPERAGENT2_REVISION`, set by the release's build), and the hub announces it in its welcome to every runner.
A runner at another version fetches the hub's release from `GET /runner/release` (the hub streams GitHub's tarball of its own commit; the runner passes the front door as for its link), unpacks it into `~/.superagent2/versions/<commit>`, runs `pnpm install --frozen-lockfile` and builds the runner there, and checks that the new runner reports the version asked for.
Meanwhile it keeps working.
It switches only when no worker runs on it, and only to the version the hub announces at that moment: it writes `~/.superagent2/version.json` and exits with code 75, and its supervisor (Windows) or launch agent (macOS) starts `~/.superagent2/start.mjs`, which starts the version named there.
The new runner reconnects, the hub resumes whatever it holds, and its first welcome confirms it; a version that stops three times before reaching the hub is replaced by the previous one again and never retried.
An update that fails leaves the running runner as it is and is tried again after an hour.
Only a runner started by its supervisor or launch agent updates itself; one started by hand with `run` says that an update is available.

### Storage folders

Edit each machine's projects and artifacts paths in Settings → Machines.
The initial paths for the owner's machines are:

| Machine | Projects folder | Artifacts folder |
| --- | --- | --- |
| `pc` | `C:\01_Projects` | `M:\Zdir\Super-agent` |
| `mac-mini` | `/Users/novan/Novan/Code Projects` | `/Volumes/NAS/Zdir/Super-agent` |

Paths are local to the runner.
The projects folder must already exist.
The shared artifacts folder must be mounted and writable by the account that runs the runner.
A Windows drive mapping must be available to that account.
The machine card displays the folders in use as placeholders and reports path and mount problems beneath the affected field.
Changes saved while a runner is offline are sent on reconnect.
The hub does not need the share mounted.

To use `PROJECTS_DIR` or `ARTIFACTS_DIR` from `~/.superagent2/runner.env`, clear the respective setting on the machine card.
Windows paths must include a drive and root or a UNC server and share.
Without a projects folder, the runner uses its state directory for clones, worktrees, and scratch folders.
Already allocated worktrees and scratch folders stay in place when settings change.
Workers that start afterwards get the newly selected artifacts path.

When a share fails or times out at session start, the ticket records the local path under `~/.superagent2/artifacts`.
Files written there stay local.
Once the share returns, subsequent sessions can write to the NAS.
Ending a ticket leaves its artifacts in place.

### Remote control peers

1. In Zero Trust, add a self-hosted Access application named `Super-agent2 peers` on the existing host with path `peer`.
2. Add a single Service Auth policy with **Include › Service Token Tag**, key `superagent2` and value `peer`.
   Keep `/remote` and `/remote/*` on the existing owner application and use no Bypass policy.
3. Copy the peer application's Audience Tag to `ACCESS_PEER_AUD` in `/share/Container/superagent2/secrets/hub.env`.
   Use a distinct audience and recreate the hub with `bash /share/Container/superagent2/deploy.sh up`.
4. Enable WebSockets for the host and set a Cloudflare Cache Rule to **Bypass cache** for this host and paths beginning with `/remote/`.
   Keep request and response payload logging disabled on the tunnel and any proxy in front of the hub.
5. Register and, when necessary, revoke a peer inside the hub container on the NAS.

See Cloudflare's instructions for [service token tags](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/#authorize-service-tokens-by-tag) and [cache bypass rules](https://developers.cloudflare.com/cache/troubleshooting/dynamic-content-and-login-issues/).

```sh
docker=/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker
$docker exec superagent2-hub node dist/peer-cli.js add work-laptop --hub 'https://<host>'
$docker exec superagent2-hub node dist/peer-cli.js revoke work-laptop
```

The command requires the same Cloudflare account and service-token API credentials used for runners.
It prints the Access credentials and peer token once on the terminal for copying to the local edition's `local.env`.
Revocation refuses new remote requests and closes the existing link within five seconds.
If deleting the Cloudflare service token fails, remove it in Zero Trust after the hub reports that it revoked the peer.
A signed-out browser must be refused at `/remote/work-laptop/` and a peer service token must be refused on the owner and runner paths.
Use the signed-in browser to verify that the peer appears online in 远程控制 and that its page updates after opening it.

### Adding or revoking a machine by hand on the NAS

添加机器 in 设置 needs the owner's sign-in.
The same thing can be done on the NAS, as `novanxu`, by the hub's own command line inside its container; it is a local command and no route of the hub reaches it.
It uses the hub's environment (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ACCESS_API_TOKEN`, `SUPERAGENT2_REVISION`, `HUB_SOURCE_REPOSITORY`, `HUB_DATA_DIR`) and does exactly what the button does: it creates the machine's Access service token through the same Cloudflare call (named `superagent2-runner-<name>`, not expiring, tagged `superagent2` = `runner`), makes its runner token, registers the machine and prints, once, the install line for the system given.
With `<host>` the hub's host name:

```sh
docker=/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker
$docker exec superagent2-hub node dist/machines-cli.js add pc --system windows --hub https://<host>
$docker exec superagent2-hub node dist/machines-cli.js add mac-mini --system macos --hub https://<host>
```

The line reaches the hub through Cloudflare, so it works only once Cloudflare lets the new token through to `/runner/`:
through the runner application of [Cloudflare Access](#cloudflare-access), or, before that exists and while `ACCESS_RUNNER_AUD` is unset, through a Service Auth policy on the host's own application that admits the new token (for example Any Access Service Token).
Run the printed line once on that machine: in Windows PowerShell for `windows`, in the terminal for `macos`.
The line holds the machine's credentials; it is printed only this once and is not kept anywhere, so copy it straight to the machine.
The running hub admits the machine at once, and it appears in 设置 as not yet connected until the line has run.
When the hub's Cloudflare settings or its version are missing, or Cloudflare refuses, the command says so, exits non-zero and adds nothing, for the same reasons the page gives.
To list and to revoke:

```sh
$docker exec superagent2-hub node dist/machines-cli.js list
$docker exec superagent2-hub node dist/machines-cli.js revoke pc
```

`revoke` refuses the machine from then on, has the running hub close its connection within a few seconds, and deletes the service token at Cloudflare, as 撤销 does; it says so if the token could not be deleted.
`add <name> --access-client-id <id> --hub https://<host>` still adds a machine with an existing service token and prints the setup line of #9 instead.

A runner installed before this scheme starts `main.js` of its checkout directly; run `install` once from a checkout that contains #18 to move it to `start.mjs`.

On Windows two things start the runner: the `Run` value `SuperAgent2Runner` at login, and the scheduled task `SuperAgent2Runner`, which every 5 minutes starts the supervisor if it is not running.
Both go through the task, so the supervisor belongs to the Task Scheduler service and not to the terminal or program that ran `install` or `launch`; closing or updating that program does not end the runner.
`node ~/.superagent2/start.mjs status` prints an `Autostart:` line that says which of the two exist.
A runner installed before the task existed registers it by itself after it has updated and reached the hub; `install` run again does the same at once.
`uninstall` removes both.

## Take over the host name

```sh
ssh novan-nas-maintenance "bash /share/Container/superagent2/deploy.sh takeover"
```

It starts hub and brain and checks them, then runs

```sh
docker stop superagent-tunnel superagent-brain superagent-hub
docker compose -p superagent2 -f /share/Container/superagent2/compose.yaml --profile tunnel up -d tunnel
```

The old containers are stopped, not removed, and their volumes are untouched; their restart policy is `unless-stopped`, so they stay stopped across a restart of the NAS.
The tunnel's configuration at Cloudflare routes the host name to `http://hub:8080`, which on the `superagent2_default` network is the new hub.
`superagent-converter` and `superagent-nas-access` are left running.
Only the live folder takes over or gives back.

## Go back to the first Super-agent

```sh
ssh novan-nas-maintenance "bash /share/Container/superagent2/deploy.sh giveback"
```

It stops `superagent2-tunnel`, `superagent2-brain` and `superagent2-hub` and starts `superagent-hub`, `superagent-brain` and `superagent-tunnel` again.

Both brains use the same ChatGPT login.
If the new brain refreshed it while it ran, the old brain's copy may be signed out after going back, and `codex login` has to be run again in `superagent-brain`.

## Setting up an instance from nothing

```sh
bash /share/Container/superagent2/deploy.sh secrets
bash /share/Container/superagent2/deploy.sh codex-login
bash /share/Container/superagent2/deploy.sh release <commit>
```

with `deploy.sh` and `compose.yaml` put in the folder first.

- `secrets` copies, by name and file to file, `ACCESS_TEAM`, `ACCESS_AUD`, `OWNER_EMAIL`, `GITHUB_TOKEN_NOVAN_XU`, `GITHUB_TOKEN_NUOFAN_ISLAND`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ACCESS_API_TOKEN`, `CLOUDFLARE_API_TOKEN`, `WOODPECKER_SERVER`, `WOODPECKER_TOKEN`, `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` into `hub.env`, `BRAIN_CLAUDE_OAUTH_TOKEN` into `brain.env` and `TUNNEL_TOKEN` into `tunnel.env`, from `/share/Container/superagent/secrets`.
  A file that already exists is kept; delete it to copy it again.
- `codex-login` copies only `auth.json` from the first Super-agent's volume `superagent-brain-codex-home`, mounted read-only, and keeps an `auth.json` already in the instance's codex volume.

Nothing is authorized for the hub on the NAS host: it gets no key and needs none.

## What the owner does once by hand

- **DeepSeek for `dsh`.**
  The brain uses Claude, GPT and DeepSeek in that order by default, and `dsh` needs the DeepSeek account login made once in the brain container.
  `BRAIN_PROVIDERS` can list DeepSeek anywhere, and the owner's brain order in 设置 → 模型 takes precedence.
  On the NAS, open `dsh` in the container with `docker exec -it -w /home/node/workspace superagent2-brain dsh tui` and sign in to the DeepSeek account from its account settings.
  The login is kept on the volume `superagent2-brain-dsh`.
- **Codex, if its login is refused.**
  `docker exec -it superagent2-brain codex login --device-auth`, then follow the link on any device.
  The brain and the hub's app gateway use the same `auth.json` in the shared volume.
- **Claude, if its token stops working.**
  Make a new one with `claude setup-token` on a computer, put it as `BRAIN_CLAUDE_OAUTH_TOKEN=<token>` in `/share/Container/superagent2/secrets/brain.env` (mode 600), and recreate the brain with `bash /share/Container/superagent2/deploy.sh up`.
- **Notifications on the phone.**
  Open the host name on the phone and sign in.
  On an iPhone, add the page to the home screen (Share, then Add to Home Screen) and open it from there, since iPhone allows push only for a page on the home screen.
  Then turn on 通知 next to 等你 in 工作台 and allow notifications.

## Personal app gateway

Compose sets `HUB_APP_GATEWAY=1` so the hub starts its own Codex app server and uses the owner's ChatGPT connections.
The hub image installs the same pinned Codex CLI version as the brain image.
No separate app token or connection setup is needed in the hub.
Link or repair Outlook, Gmail, Microsoft Teams and TickTick in the owner's ChatGPT account.
The hub reads the connector inventory at startup and every five minutes.
After deployment, check 设置 → 连接 for the discovered accounts, then ask the brain to list recent Outlook and Gmail mail and read a message from a recent Teams chat.
Gateway logs report failure categories and HTTP status when available without connector error text.
Mail intake starts with the app gateway and shows each mailbox's reading status in 设置 → 连接.
Set `HUB_MAIL_INTAKE=0` in `hub.env` to pause polling and background mail review while preserving on-demand app tools.

## Woodpecker from the hub

`WOODPECKER_SERVER` is `https://novanstorage.tail62dd17.ts.net:9443`, the NAS's own Tailscale name.
On the NAS host that name resolves through Tailscale's resolver to the NAS's Tailscale address, `100.72.209.101`, where port 9443 is served.
Inside a container the name is resolved by public DNS instead, which answers with Tailscale's public relay addresses, and a request to those times out.
`deploy/compose.yaml` therefore gives the hub an extra host entry, `novanstorage.tail62dd17.ts.net:100.72.209.101`: the container keeps the name, so TLS still checks the right certificate, and reaches the address through the host.
If the NAS's Tailscale address ever changes, change the entry.

To check it, on the NAS:

```sh
docker exec superagent2-hub sh -c 'curl -sS -m 10 "$WOODPECKER_SERVER/version"'
```

## CI

Woodpecker checks this repository with `.woodpecker/check-macos.yaml` and `.woodpecker/check-windows.yaml`, on the Mac mini's and the PC's agents.
Both run `pnpm check` on every pull request's head, on every push to `main`, and by hand.
Each downloads the Node version in `.node-version` from nodejs.org, checks it against the release's `SHASUMS256.txt`, installs the pnpm version in `package.json`'s `packageManager` with that Node's npm, all inside the workflow's own folder, and changes nothing on the agent.
GitHub shows their statuses as `ci/woodpecker/pr/check-macos` and `ci/woodpecker/pr/check-windows` on a pull request, and as `ci/woodpecker/push/...` on `main`.

The repository is activated on the server under the owner's account; activation made the GitHub webhook.
Its settings are the server's defaults: pull requests allowed, approval only for forks, a 60-minute limit, and a running pipeline cancelled by a newer push or pull request commit.

The hub uses `gotenberg/gotenberg:9.8.0-libreoffice` for Office previews.
The converter has no published port or volumes and is attached only to the internal `converter` network shared with the hub.
Preview PDFs are cached under the hub data volume in `previews/`.
Release and rollback start the converter before the hub.

## Additional MCP servers

The hub can offer additional HTTP MCP servers by setting `HUB_EXTRA_MCP_SERVERS` in `secrets/hub.env` to a JSON array.
For example, use `[{"name":"Agent_wring","url":"http://<mac-mini-host>:<port>/mcp","secret":"AGENT_WRING_TOKEN","brain":true,"workers":true}]` and put `AGENT_WRING_TOKEN` in the same secret file.
Replace the host and port with the actual Tailscale endpoint, and restart the hub and brain through the normal deployment procedure.
Names must be unique and cannot be `hub`; URLs must use HTTP or HTTPS and cannot contain credentials, a query, or a fragment.
The hub rejects invalid definitions and missing secrets at startup.
Claude Code, Codex, dsh and Antigravity receive worker-enabled servers.
The brain and hub containers must reach the endpoint directly through the NAS network and Tailscale.
For saved article delivery, configure a worker-enabled server named `Agent_wring` (case-insensitive) with an MCP URL ending in `/mcp`.
The hub replaces that suffix with `/products/<product_id>/article.html` and uses the same bearer token.
The Agent_wring service must support HTML input in `save_article` and expose the authenticated article endpoint from novan-xu/Agent_wring#28.
The hub can deliver each saved HTML page up to 100 MiB, including embedded images.
Pages up to 64 MiB open in the HTML viewer, and larger delivered pages are available for download.
The browser source view remains available for pages up to 5 MiB.

## Historical mail filter dry run

On a work machine, install the repository dependencies with `pnpm install`, build with `pnpm --filter "@super-agent2/hub..." build`, and sign in to Codex with the linked mail apps available.
Run `pnpm --filter hub mail-filter-dry-run --days 30 --memory-file /path/to/memory.txt --out /path/to/results.json`.
For a fixed window, replace `--days 30` with `--since 2026-11-01T00:00:00Z --until 2026-11-16T00:00:00Z`; the start is inclusive and the end is exclusive.
Each result includes its kind for kept mail and its `merged_into` representative when applicable; `mergedInto` remains available for existing consumers.
The memory file and output path are optional; without an output path the JSON is written to standard output.
The totals include mailbox IDs, which can be passed as `--mailbox <id>` to restrict a later run.
The results contain private mail metadata and should be stored accordingly.
Inside the brain container, run `node /app/packages/hub/dist/mail-filter-dry-run.js --days 30 --out /path/to/results.json` from the brain shell using its Codex login.
The command reads mail only and does not require a running hub or its database.

## Flow reports in Lark

Deploy the NAS-management Lark bot first so it creates `/share/Container/lark-notify/inbox` with mode 0700 for UID 1000.
The production deploy script mounts that directory into the hub when present and sets `HUB_LARK_INBOX`.
Other instances and installations without the directory leave intake disabled.
Set `HUB_PUBLIC_URL` in the hub environment to the public HTTPS origin to include a link to the run ticket.
Only an explicit `{"type":"lark"}` output sends its single required text input, with an optional `title` overriding the flow title.
Deploy a channel-aware bot before enabling named channels or mail intake.
Inbox JSON contains `source`, `id`, `title`, `text`, optional `link` and optional `channel` (`mail`, `briefing`, `articles` or `automation`).
Enable `articles` only after the bot routes it to the 文章 group.
Omitting the channel preserves private delivery.
The bot deduplicates by ID and handles delivery after handoff.
A missing or unwritable inbox or a JSON envelope over 4 MiB fails that node while other outputs continue.
