set -euo pipefail

script=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -L)/$(basename -- "${BASH_SOURCE[0]}")
root=${SUPERAGENT2_ROOT:-$(dirname -- "$script")}
instance=$(basename -- "$root")
old=/share/Container/superagent
repository=novan-xu/super-agent2
token_name=GITHUB_TOKEN_NOVAN_XU
docker_bin=${DOCKER:-/share/CACHEDEV1_DATA/.qpkg/container-station/bin/docker}
old_codex_volume=superagent-brain-codex-home
releases_kept=5
hub_tries=90
brain_tries=60
drain_default=300

say() {
  printf '%s %s deploy: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$instance" "$*" >&2
}

fail() {
  say "$*"
  exit 1
}

case "$instance" in
  superagent2 | superagent2-*) ;;
  *) fail "this script lives in $root, which is not a superagent2 folder" ;;
esac
case "$instance" in
  *[!a-z0-9-]*) fail "$instance is not a plain lower-case name" ;;
esac

project=$instance

setting() {
  local file="$root/instance.env"
  [ -r "$file" ] || return 0
  sed -n "s/^$1=//p" "$file" | tail -n 1
}

hub_port=$(setting HUB_PORT)
if [ -z "$hub_port" ]; then
  [ "$instance" = superagent2 ] || fail "$root/instance.env names no HUB_PORT"
  hub_port=18180
fi
[[ "$hub_port" =~ ^[0-9]+$ ]] || fail "HUB_PORT $hub_port is not a port"

drain_seconds=${SUPERAGENT2_DRAIN_SECONDS:-$(setting DRAIN_SECONDS)}
drain_seconds=${drain_seconds:-$drain_default}
[[ "$drain_seconds" =~ ^(0|[1-9][0-9]{0,4})$ ]] || fail "the drain wait $drain_seconds is not a number of seconds from 0 to 99999"

export SUPERAGENT2_LARK_INBOX=
if [ "$instance" = superagent2 ] && [ -d /share/Container/lark-notify/inbox ]; then
  export SUPERAGENT2_LARK_INBOX=/share/Container/lark-notify/inbox
fi
export SUPERAGENT2_PROJECT=$project SUPERAGENT2_ROOT=$root SUPERAGENT2_HUB_PORT=$hub_port
export SUPERAGENT2_SOURCE=$root/src SUPERAGENT2_TAG=current SUPERAGENT2_REVISION=

docker_cli() {
  if [ ! -x "$docker_bin" ]; then
    docker_bin=$(command -v docker || true)
    [ -n "$docker_bin" ] || fail "no docker client found"
  fi
  if [ -z "${DOCKER_CONFIG:-}" ]; then
    export DOCKER_CONFIG="$root/.docker"
    mkdir -p "$DOCKER_CONFIG"
    chmod 0700 "$DOCKER_CONFIG"
  fi
  "$docker_bin" "$@"
}

parameterised() {
  [ -f "$1" ] && grep -q 'SUPERAGENT2_PROJECT' "$1"
}

compose_with() {
  local file=$1
  shift
  docker_cli compose -p "$project" -f "$file" "$@"
}

compose() {
  [ -f "$root/compose.yaml" ] || fail "there is no $root/compose.yaml; put deploy/compose.yaml there first"
  compose_with "$root/compose.yaml" "$@"
}

ensure_volumes() {
  local existing name
  existing=$(docker_cli volume ls --format '{{.Name}}') || return 1
  for name in hub-data hub-backups hub-home brain-link brain-codex brain-claude brain-dsh brain-programs brain-workspace; do
    if ! grep -qxF -- "$project-$name" <<< "$existing"; then
      docker_cli volume create "$project-$name" > /dev/null || return 1
    fi
  done
}

own_path() {
  case "$1" in
    "$root"/*) ;;
    *) fail "refusing to act on $1, which is outside $root" ;;
  esac
  case "$1" in
    *..*) fail "refusing to act on $1, which climbs out of $root" ;;
  esac
}

own_name() {
  case "$1" in
    "$project" | "$project"-*) ;;
    *) fail "refusing to act on $1, which is not a $project name" ;;
  esac
}

remove_tree() {
  own_path "$1"
  rm -rf -- "$1"
}

valid_commit() {
  [[ "$1" =~ ^[0-9a-f]{40}$ ]] || fail "$1 is not a full commit id"
}

revision_of() {
  [ -f "$1/.revision" ] && head -n 1 "$1/.revision" || true
}

github_token() {
  if [ -n "${GH_TOKEN:-}" ]; then
    printf '%s' "$GH_TOKEN"
    return 0
  fi
  local line value
  line=$(grep -E "^(export[[:space:]]+)?${token_name}=" "$root/secrets/hub.env" 2> /dev/null | tail -n 1 || true)
  value=${line#*=}
  value=${value%\"}
  value=${value#\"}
  value=${value%\'}
  value=${value#\'}
  [ -n "$value" ] || return 1
  printf '%s' "$value"
}

check_target() {
  local previous=$1 commit=$2 force=$3 token
  if [ "$force" = --force ]; then
    say "forcing $commit without an ancestry check"
    return 0
  fi
  [ -d "$root/src" ] || return 0
  [[ "$previous" =~ ^[0-9a-f]{40}$ ]] || return 1
  [ "$previous" != "$commit" ] || return 0
  token=$(github_token) || return 1
  printf 'header = "Authorization: Bearer %s"\n' "$token" | curl --fail --silent --show-error --max-time 60 --config - \
    --header "User-Agent: superagent2-deploy" "https://api.github.com/repos/$repository/compare/$previous...$commit?per_page=1" |
    docker_cli run --rm -i --network none --entrypoint node "$project-hub:current" -e '
      const comparison = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      if (comparison.status !== "ahead") process.exit(1);
    '
}

fetch_source() {
  local commit=$1 target=$2
  own_path "$target"
  remove_tree "$target"
  mkdir -p "$target" "$root/incoming"
  local archive="$root/incoming/$commit.tar"
  if [ -f "$archive" ]; then
    say "unpacking the uploaded $archive"
    tar -xf "$archive" -C "$target" || return 1
  else
    local packed="$root/incoming/$commit.tar.gz" token
    token=$(github_token) || {
      say "there is no $token_name in $root/secrets/hub.env to fetch $repository with"
      return 1
    }
    say "fetching $repository at $commit from GitHub"
    printf 'header = "Authorization: Bearer %s"\n' "$token" | curl --fail --silent --show-error --location --max-time 900 --config - \
      --header "Accept: application/vnd.github+json" --header "User-Agent: superagent2-deploy" \
      --output "$packed.part" "https://api.github.com/repos/$repository/tarball/$commit" || {
      rm -f -- "$packed.part"
      return 1
    }
    token=
    mv "$packed.part" "$packed"
    tar -xzf "$packed" -C "$target" --strip-components=1 || return 1
    rm -f -- "$packed"
  fi
  [ -f "$target/deploy/Dockerfile" ] || {
    say "the source of $commit holds no deploy/Dockerfile"
    return 1
  }
  printf '%s\n' "$commit" > "$target/.revision"
}

build_images() {
  local source=$1 commit=$2 dir=$3 file attempt
  file="$source/deploy/compose.yaml"
  if ! parameterised "$file"; then
    say "the compose file of $commit is from before this script; building with $root/compose.yaml"
    file="$root/compose.yaml"
  fi
  say "building $project-hub:$commit and $project-brain:$commit from $source while the running version goes on"
  set -- build
  for attempt in 1 2 3; do
    if [ "$attempt" = 3 ]; then
      say "using a fresh pnpm store for the final build"
      set -- build --build-arg "PNPM_STORE_ID=$project-pnpm-store-${dir##*/}"
    fi
    say "build attempt $attempt of 3"
    if SUPERAGENT2_SOURCE=$source SUPERAGENT2_TAG=$commit SUPERAGENT2_REVISION=$commit compose_with "$file" "$@" hub brain >> "$dir/build.log" 2>&1; then
      return 0
    fi
    say "build attempt $attempt failed"
  done
  return 1
}

database_level() {
  local image=$1 dir=$2 mode=$3
  own_name "$image"
  docker_cli run --rm --name "$project-database" --network none \
    --volume "$project-hub-data:/data" --volume "$dir:/backup" \
    --entrypoint node "$image" -e '
      const fs = require("node:fs");
      const { DatabaseSync } = require("node:sqlite");
      const mode = process.argv[1];
      if (!fs.existsSync("/data/hub.sqlite")) {
        process.stdout.write("none");
        process.exit(0);
      }
      const database = new DatabaseSync("/data/hub.sqlite");
      database.exec("PRAGMA busy_timeout = 30000");
      const row = database.prepare("SELECT COALESCE(MAX(version), 0) AS level FROM migrations").get();
      if (mode === "backup") {
        database.exec("VACUUM INTO \x27/backup/hub.sqlite\x27");
      }
      database.close();
      process.stdout.write(String(row.level));
    ' "$mode" 2> /dev/null
}

highest_migration() {
  local image=$1
  own_name "$image"
  docker_cli run --rm --name "$project-database" --network none --entrypoint node "$image" -e '
    import("/app/packages/hub/dist/migrations.js").then(({ migrations }) => {
      process.stdout.write(String(Math.max(...migrations.map((migration) => migration.version))));
    });
  ' 2> /dev/null
}

adds_no_migration() {
  local image=$1 target=$2 dir=$3 applied highest
  applied=$(database_level "$image" "$dir" read) || applied=
  [ "$applied" != none ] || return 1
  highest=$(highest_migration "$target") || highest=
  if ! [[ "$applied" =~ ^[0-9]+$ && "$highest" =~ ^[0-9]+$ ]]; then
    say "cannot compare the migrations of the database and of the release, so the release is treated as adding one"
    return 1
  fi
  say "the database is at migration $applied and the release goes up to $highest"
  [ "$highest" -le "$applied" ]
}

restore_database() {
  local image=$1 dir=$2
  own_name "$image"
  docker_cli run --rm --name "$project-database" --network none \
    --volume "$project-hub-data:/data" --volume "$dir:/backup" \
    --entrypoint sh "$image" -c '
      set -e
      [ -s /backup/hub.sqlite ]
      cp /backup/hub.sqlite /data/hub.sqlite.restoring
      mkdir -p /backup/replaced
      for name in hub.sqlite hub.sqlite-wal hub.sqlite-shm; do
        if [ -e "/data/$name" ]; then
          cp -p "/data/$name" "/backup/replaced/$name"
        fi
      done
      rm -f /data/hub.sqlite-wal /data/hub.sqlite-shm
      mv /data/hub.sqlite.restoring /data/hub.sqlite
    '
}

hub_answers() {
  local expected=$1 body
  body=$(curl --silent --max-time 5 "http://127.0.0.1:$hub_port/health" 2> /dev/null || true)
  case "$body" in
    *'"status":"ok"'*) ;;
    *) return 1 ;;
  esac
  case "$body" in
    *'"version":'*) [ -z "$expected" ] || [[ "$body" == *"\"version\":\"$expected\""* ]] ;;
    *) return 0 ;;
  esac
}

wait_for_hub() {
  local expected=$1 tries=0
  until hub_answers "$expected"; do
    tries=$((tries + 1))
    [ "$tries" -lt "$hub_tries" ] || return 1
    sleep 2
  done
}

brain_linked() {
  local started last
  started=$(docker_cli inspect -f '{{.State.StartedAt}}' "$project-brain" 2> /dev/null || true)
  last=$(docker_cli logs --since "${started:-1970-01-01T00:00:00Z}" "$project-brain" 2>&1 | grep -E 'Linked to the hub|link to the hub' | tail -n 1 || true)
  [ "$last" = "Linked to the hub" ]
}

wait_for_brain() {
  local tries=0
  until brain_linked; do
    tries=$((tries + 1))
    [ "$tries" -lt "$brain_tries" ] || return 1
    sleep 2
  done
}

healthy() {
  local expected=$1
  if ! wait_for_hub "$expected"; then
    say "the hub on 127.0.0.1:$hub_port did not answer its health check${expected:+ as $expected}"
    return 1
  fi
  say "the hub answers its health check${expected:+ as $expected}"
  if ! wait_for_brain; then
    say "the brain did not link to the hub"
    return 1
  fi
  say "the brain is linked to the hub"
}

drain_brain() {
  local dir=${1:-} answer outcome turns remaining
  if [ "$drain_seconds" -eq 0 ]; then
    outcome="the wait is set to 0, so running brain turns were not waited for"
  elif ! hub_answers ""; then
    outcome="the hub does not answer, so running brain turns could not report and were not waited for"
  else
    draining=yes
    say "drain: the brain starts no new turn; waiting up to ${drain_seconds}s for the running ones to end"
    if answer=$(docker_cli exec "$project-brain" node dist/drain-cli.js "$drain_seconds" 2>&1) &&
      [[ "$answer" =~ turns=([0-9]+)\ remaining=([0-9]+) ]]; then
      turns=${BASH_REMATCH[1]} remaining=${BASH_REMATCH[2]}
      if [ "$remaining" -eq 0 ]; then
        outcome="waited for $turns running brain turn(s), and none is still running"
      else
        outcome="waited ${drain_seconds}s for $turns running brain turn(s); the wait ran out with $remaining still running"
      fi
    else
      outcome="the brain could not be asked to wait for its running turns: $(tail -n 1 <<< "$answer")"
    fi
  fi
  say "drain: $outcome"
  [ -z "$dir" ] || record_set "$dir" drain "$outcome"
}

resume_brain() {
  docker_cli exec "$project-brain" node dist/drain-cli.js resume > /dev/null 2>&1 || true
}

stop_services() {
  drain_brain "${1:-}"
  services_stopped=yes
  stopped_since=${stopped_since:-$SECONDS}
  stopped_until=
  if ! compose stop brain hub; then
    resume_brain
    return 1
  fi
}

start_services() {
  local expected=$1 services service running attempt missing
  ensure_volumes || return 1
  services=$(compose config --services) || return 1
  for service in $services; do
    case "$service" in hub | brain) continue ;; esac
    compose up -d --no-deps "$service" || return 1
  done
  compose up -d --no-deps hub || return 1
  if ! wait_for_hub "$expected"; then
    say "the hub on 127.0.0.1:$hub_port did not answer its health check${expected:+ as $expected}"
    return 1
  fi
  say "the hub answers its health check${expected:+ as $expected}"
  compose up -d --no-deps brain || return 1
  if ! wait_for_brain; then
    say "the brain did not link to the hub"
    return 1
  fi
  say "the brain is linked to the hub"
  for attempt in 1 2 3; do
    missing=
    if running=$(compose ps --services --status running); then
      for service in $services; do
        if ! grep -qxF -- "$service" <<< "$running"; then
          missing="the service $service is not running"
          break
        fi
      done
      [ -n "$missing" ] || return 0
    else
      missing="Compose could not list the running services"
    fi
    say "service check $attempt of 3: $missing"
    [ "$attempt" = 3 ] || sleep 2
  done
  return 1
}

start_installed_services() {
  local expected=$1
  if grep -qE '^[[:space:]]*start-services\)' "$root/deploy.sh"; then
    bash "$root/deploy.sh" start-services "$expected" || return 1
  else
    say "the installed deploy.sh has no start-services entry point; using this script to start it"
    start_services "$expected" || return 1
  fi
  stopped_until=$SECONDS
}

record_set() {
  local file="$1/state" key=$2 value=$3 line
  {
    while IFS= read -r line; do
      [[ "$line" = "$key="* ]] || printf '%s\n' "$line"
    done < "$file"
    printf '%s=%s\n' "$key" "${value//[$'\n\r\t']/ }"
  } > "$file.next"
  mv "$file.next" "$file"
}

record_get() {
  local line
  [ -f "$1/state" ] || return 0
  while IFS= read -r line; do
    if [[ "$line" = "$2="* ]]; then
      printf '%s\n' "${line#*=}"
      return 0
    fi
  done < "$1/state"
}

lock="$root/.deploy.lock"

unlock_deployment() {
  rmdir "$lock"
}

lock_deployment() {
  mkdir "$lock" 2> /dev/null || fail "another release or rollback holds $lock"
  trap unlock_deployment EXIT
}

release_result() {
  local state=$1
  case "$state" in
    succeeded) return 0 ;;
    unchanged) return 10 ;;
    rolled-back) return 11 ;;
    unrecovered) return 12 ;;
    *) fail "unknown release state $state" ;;
  esac
}

report_stopped_time() {
  local dir=$1 seconds
  [ -n "${stopped_since:-}" ] || return 0
  if [ -n "${stopped_until:-}" ]; then
    seconds=$((stopped_until - stopped_since))
    record_set "$dir" stopped_seconds "$seconds"
    say "the hub and brain were stopped for $seconds s"
  else
    say "the hub and brain were told to stop $((SECONDS - stopped_since)) s ago and have not passed their checks since"
  fi
}

finish() {
  local dir=$1 result=$2 reason=$3
  report_stopped_time "$dir"
  record_set "$dir" reason "$reason"
  record_set "$dir" ended "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  record_set "$dir" step done
  record_set "$dir" state "$result"
  say "release $(basename -- "$dir") ended $result: $reason"
}

prune() {
  local keep=0 dir name current previous state pinned=
  current=$(revision_of "$root/src")
  previous=$(revision_of "$root/src.previous")
  if [ -d "$root/releases" ]; then
    for name in $(ls -1t "$root/releases"); do
      dir="$root/releases/$name"
      [ -d "$dir" ] || continue
      state=$(record_get "$dir" state)
      [ "$state" != running ] || continue
      if [ -z "$pinned" ] && { [ "$state" = succeeded ] || [ "$state" = unrecovered ]; } &&
        [ "$(record_get "$dir" commit)" = "$current" ] && [ -s "$dir/hub.sqlite" ]; then
        pinned=$dir
      fi
      keep=$((keep + 1))
      [ "$dir" != "$pinned" ] || continue
      [ "$keep" -gt "$releases_kept" ] || continue
      remove_tree "$dir"
    done
  fi
  local image tag
  for image in "$project-hub" "$project-brain"; do
    own_name "$image"
    for tag in $(docker_cli image ls --format '{{.Tag}}' "$image" 2> /dev/null || true); do
      [[ "$tag" =~ ^[0-9a-f]{40}$ ]] || continue
      [ "$tag" = "$current" ] || [ "$tag" = "$previous" ] || docker_cli rmi "$image:$tag" > /dev/null 2>&1 || true
    done
  done
}

start_running() {
  if start_services ""; then
    stopped_until=$SECONDS
  fi
}

install_deploy_files() {
  local source=$1
  if parameterised "$source/deploy/compose.yaml" && [ -f "$source/deploy/deploy.sh" ]; then
    remove_tree "$root/deploy.previous"
    mkdir -p "$root/deploy.previous"
    [ ! -f "$root/compose.yaml" ] || cp -p "$root/compose.yaml" "$root/deploy.previous/compose.yaml"
    [ ! -f "$root/deploy.sh" ] || cp -p "$root/deploy.sh" "$root/deploy.previous/deploy.sh"
    install -m 0644 "$source/deploy/compose.yaml" "$root/compose.yaml.next"
    mv "$root/compose.yaml.next" "$root/compose.yaml"
    install -m 0700 "$source/deploy/deploy.sh" "$root/deploy.sh.next"
    mv "$root/deploy.sh.next" "$root/deploy.sh"
    say "installed deploy.sh and compose.yaml of $(revision_of "$source") in $root"
  else
    say "the source of $(revision_of "$source") has no deploy files this script can use; $root/deploy.sh and $root/compose.yaml stay"
  fi
}

restore_deploy_files() {
  if parameterised "$root/deploy.previous/compose.yaml" && [ -f "$root/deploy.previous/deploy.sh" ]; then
    install -m 0644 "$root/deploy.previous/compose.yaml" "$root/compose.yaml.next"
    mv "$root/compose.yaml.next" "$root/compose.yaml"
    install -m 0700 "$root/deploy.previous/deploy.sh" "$root/deploy.sh.next"
    mv "$root/deploy.sh.next" "$root/deploy.sh"
    say "put back the deploy.sh and compose.yaml of the previous version"
  fi
}

restore_needed() {
  local before=$1 after=$2 kind=$3 mode=$4
  [ -n "$before" ] && [ "$before" != none ] || return 1
  if [ -z "$after" ]; then
    [ "$kind" != live ] || [ "$mode" = confirmed ]
    return
  fi
  [ "$after" = none ] || [ "$after" -gt "$before" ]
}

go_back() {
  local dir=$1 previous=$2 why=$3 mode=$4 image
  record_set "$dir" step rollback
  say "going back to ${previous:-the previous version}: $why"
  for image in "$project-hub" "$project-brain"; do
    docker_cli image inspect "$image:previous" > /dev/null 2>&1 || {
      finish "$dir" unrecovered "$why There are no previous images to go back to, so nothing was rolled back."
      return 0
    }
  done
  if ! stop_services "$dir"; then
    finish "$dir" unrecovered "$why Could not stop both services safely."
    return 0
  fi
  local before after database kind taken="just before the switch"
  before=$(record_get "$dir" backup_level)
  kind=$(record_get "$dir" backup_kind)
  [ "$kind" != live ] || taken="while the old hub ran"
  after=$(database_level "$project-hub:previous" "$dir" read || true)
  if restore_needed "$before" "$after" "$kind" "$mode"; then
    if [ "$mode" = manual ] || [ ! -s "$dir/hub.sqlite" ] || { [ "$kind" = live ] && [ "$mode" != confirmed ]; }; then
      start_running
      finish "$dir" unrecovered "$why Cannot restore without a backup and permission to discard newer data."
      return 0
    fi
    if restore_database "$project-hub:previous" "$dir"; then
      database="The database was restored from the backup taken $taken (migration $before), because the new hub had left it at ${after:-an unreadable state}; the replaced files are kept in $dir/replaced."
    else
      start_running
      finish "$dir" unrecovered "$why The database could not be restored from $dir/hub.sqlite."
      return 0
    fi
  else
    database="The database was kept as it was, since the release added no migration to it."
  fi
  say "$database"
  for image in "$project-hub" "$project-brain"; do
    docker_cli tag "$image:previous" "$image:current"
  done
  if [ -d "$root/src.previous" ]; then
    remove_tree "$root/src.failed"
    mv "$root/src" "$root/src.failed"
    mv "$root/src.previous" "$root/src"
    remove_tree "$root/src.failed"
  fi
  restore_deploy_files
  if start_installed_services "$previous"; then
    finish "$dir" rolled-back "$why The previous version ${previous:+($previous) }was started again and answers its health check, and the brain is linked. $database"
  else
    finish "$dir" unrecovered "$why Going back did not help: the previous version ${previous:+($previous) }does not answer its health check with its brain linked. $database"
  fi
}

release() {
  local dir=$1 commit=$2 previous level image kind=stopped how="with the hub stopped"
  previous=$(revision_of "$root/src")
  record_set "$dir" previous "$previous"
  record_set "$dir" step compare
  if ! check_target "$previous" "$commit" "$(record_get "$dir" force)"; then
    finish "$dir" unchanged "Cannot verify that $commit descends from $previous. Refusing the release without --force."
    return 0
  fi
  record_set "$dir" step fetch
  if ! fetch_source "$commit" "$root/src.next"; then
    remove_tree "$root/src.next"
    finish "$dir" unchanged "The source of $commit could not be fetched; the running version was not touched."
    return 0
  fi
  record_set "$dir" step build
  if ! build_images "$root/src.next" "$commit" "$dir"; then
    tail -n 30 "$dir/build.log" >&2 || true
    remove_tree "$root/src.next"
    finish "$dir" unchanged "The images of $commit could not be built (see $dir/build.log); the running version was not touched."
    return 0
  fi
  say "built the images of $commit"
  if ! ensure_volumes; then
    finish "$dir" unchanged "Could not prepare the instance volumes before stopping services."
    return 0
  fi
  record_set "$dir" step backup
  if docker_cli image inspect "$project-hub:current" > /dev/null 2>&1; then
    image="$project-hub:current"
  else
    image="$project-hub:$commit"
  fi
  if adds_no_migration "$image" "$project-hub:$commit" "$dir"; then
    kind=live
    how="while the hub ran"
    say "the release adds no migration; backing up the hub's database while it runs"
  else
    say "stopping $project-hub and $project-brain to back up the hub's database"
    if ! stop_services "$dir"; then
      start_running
      finish "$dir" unchanged "Could not stop both services for backup. Nothing was switched."
      return 0
    fi
  fi
  record_set "$dir" backup_kind "$kind"
  record_set "$dir" backup_time "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if ! level=$(database_level "$image" "$dir" backup); then
    remove_tree "$root/src.next"
    if [ "$kind" = live ]; then
      finish "$dir" unchanged "The hub's database could not be backed up, so nothing was switched; the running version was not touched."
    else
      say "the database could not be backed up; starting the running version again"
      start_running
      finish "$dir" unchanged "The hub's database could not be backed up, so nothing was switched; the running version was started again."
    fi
    return 0
  fi
  [ ! -f "$dir/hub.sqlite" ] || chmod 0600 "$dir/hub.sqlite"
  record_set "$dir" backup_level "$level"
  say "backed up the hub's database at migration $level to $dir/hub.sqlite"
  if [ "$kind" = live ]; then
    say "stopping $project-hub and $project-brain to switch"
    if ! stop_services "$dir"; then
      start_running
      finish "$dir" unchanged "Could not stop both services for the switch. Nothing was switched."
      return 0
    fi
  fi
  record_set "$dir" step switch
  for image in "$project-hub" "$project-brain"; do
    own_name "$image"
    if docker_cli image inspect "$image:current" > /dev/null 2>&1; then
      docker_cli tag "$image:current" "$image:previous"
    fi
    docker_cli tag "$image:$commit" "$image:current"
  done
  if [ -d "$root/src" ]; then
    remove_tree "$root/src.previous"
    mv "$root/src" "$root/src.previous"
  fi
  mv "$root/src.next" "$root/src"
  record_set "$dir" switched yes
  install_deploy_files "$root/src"
  say "starting $project-hub and $project-brain at $commit"
  record_set "$dir" step health
  if start_installed_services "$commit"; then
    finish "$dir" succeeded "The hub at $commit answers its health check on 127.0.0.1:$hub_port and the brain is linked to it. The hub's database was backed up at migration $level $how, before the switch."
    return 0
  fi
  go_back "$dir" "$previous" "The new version $commit did not come up with all its services running and its hub and brain healthy." automatic
}

run_release() {
  local dir=$1
  own_path "$dir"
  [ "$dir" = "$root/releases/$(cat "$root/latest-release")" ] && [ -d "$lock" ] &&
    [ "$(record_get "$dir" state)" = running ] && mkdir "$dir/started" || fail "not a pending release"
  release_dir=$dir
  trap stopped_release EXIT
  trap 'exit 143' TERM
  record_set "$dir" pid "$$"
  release "$dir" "$(record_get "$dir" commit)"
  prune || true
}

stopped_release() {
  trap '' TERM
  set +e
  local dir=$release_dir step result reason
  if [ "$(record_get "$dir" state)" = running ]; then
    step=$(record_get "$dir" step)
    reason="The release script stopped unexpectedly at step $step."
    case "$step" in
      start | compare | fetch | build | backup) result=unchanged ;;
      *) result=unrecovered ;;
    esac
    [ "${draining:-}" != yes ] || resume_brain
    if [ "${services_stopped:-}" = yes ]; then
      say "attempting to restart the current images after interruption"
      if start_services ""; then
        stopped_until=$SECONDS
        reason="$reason Restarted the current images and verified health."
      else
        reason="$reason Tried to restart the current images but could not verify health."
      fi
    fi
    finish "$dir" "$result" "$reason See $dir/log."
  fi
  if [ -s "$dir/result" ]; then
    unlock_deployment
    return
  fi
  record_get "$dir" state > "$dir/result.next"
  unlock_deployment
  mv "$dir/result.next" "$dir/result"
}

step_wait() {
  [ "$#" -eq 1 ] && [[ "$1" =~ ^manual-[0-9]+-[a-f0-9]+-[0-9]+$ ]] || fail "wait takes a release id"
  local dir="$root/releases/$1" line pid
  [ -f "$dir/log" ] && [ -f "$dir/state" ] || fail "no release $1"
  exec 3< "$dir/log"
  while [ ! -s "$dir/result" ]; do
    while IFS= read -r line <&3; do printf '%s\n' "$line" >&2; done
    pid=$(record_get "$dir" pid)
    pid=${pid:-${launcher_pid:-}}
    if [ -n "$pid" ] && ! kill -0 "$pid" 2> /dev/null && [ ! -s "$dir/result" ]; then
      fail "release $1 stopped without a result; inspect $dir"
    fi
    sleep 1
  done
  while IFS= read -r line <&3; do printf '%s\n' "$line" >&2; done
  exec 3<&-
  release_result "$(cat "$dir/result")"
}

new_record() {
  local dir=$1 id=$2 commit=$3
  mkdir -p "$root/releases"
  own_path "$dir"
  mkdir "$dir"
  chmod 0700 "$dir"
  : > "$dir/state"
  record_set "$dir" id "$id"
  record_set "$dir" commit "$commit"
  record_set "$dir" started "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  record_set "$dir" step start
  record_set "$dir" state running
  printf '%s\n' "$id" > "$root/latest-release.next"
  mv "$root/latest-release.next" "$root/latest-release"
}

step_release() {
  [ "$#" -eq 1 ] || { [ "$#" -eq 2 ] && [ "$2" = --force ]; } || fail "release takes <commit> [--force]"
  valid_commit "$1"
  lock_deployment
  local id dir launcher_pid
  id="manual-$(date -u +%Y%m%d%H%M%S)-${1:0:12}-$$"
  dir="$root/releases/$id"
  new_record "$dir" "$id" "$1"
  record_set "$dir" force "${2:-}"
  install -m 0700 "$script" "$dir/deploy.sh"
  : > "$dir/log"
  trap '' HUP
  trap - EXIT
  (
    if command -v setsid > /dev/null; then
      exec setsid bash "$dir/deploy.sh" run-release "$dir"
    fi
    exec bash "$dir/deploy.sh" run-release "$dir"
  ) < /dev/null >> "$dir/log" 2>&1 &
  launcher_pid=$!
  trap - HUP
  say "releasing $1 as $id; reconnect with deploy.sh wait $id"
  step_wait "$id"
}

step_rollback() {
  [ "$#" -eq 0 ] || { [ "$#" -eq 1 ] && [ "$1" = --discard-newer-data ]; } || fail "rollback takes [--discard-newer-data]"
  lock_deployment
  local id dir current previous before after backup_time mode=manual
  [ -s "$root/latest-release" ] || fail "no verified release record to roll back"
  read -r id < "$root/latest-release"
  dir="$root/releases/$id"
  own_path "$dir"
  case "$(record_get "$dir" state)" in
    unchanged | rolled-back | succeeded) say "nothing needs rolling back after $id"; return 0 ;;
    unrecovered) ;;
    *) fail "no unrecovered release to roll back" ;;
  esac
  current=$(revision_of "$root/src")
  previous=$(revision_of "$root/src.previous")
  [ "$(record_get "$dir" switched)" = yes ] && [ -n "$current" ] && [ "$current" = "$(record_get "$dir" commit)" ] &&
    [ -n "$previous" ] && [ "$previous" = "$(record_get "$dir" previous)" ] || fail "cannot verify the switch or the previous version"
  if hub_answers "$current" && brain_linked; then
    say "the running version is healthy; nothing needs rolling back"
    return 0
  fi
  before=$(record_get "$dir" backup_level)
  backup_time=$(record_get "$dir" backup_time)
  [[ "$before" =~ ^[0-9]+$ ]] && [ -n "$backup_time" ] || fail "cannot verify the pre-switch migration level and backup time"
  after=$(database_level "$project-hub:current" "$dir" read || true)
  if ! [[ "$after" =~ ^[0-9]+$ ]] || [ "$after" -gt "$before" ]; then
    [ -s "$dir/hub.sqlite" ] || fail "no backup for $id at migration $before; refusing rollback"
    say "restoring the backup taken at $backup_time will discard all writes from $backup_time through $(date -u +%Y-%m-%dT%H:%M:%SZ) and until services stop"
    [ "${1:-}" = --discard-newer-data ] || fail "rollback requires --discard-newer-data"
    mode=confirmed
  fi
  release_dir=$dir
  trap stopped_release EXIT
  trap 'exit 143' TERM
  record_set "$dir" state running
  go_back "$dir" "$previous" "Manual rollback from $current." "$mode"
  [ "$(record_get "$dir" state)" = rolled-back ]
}

copy_value() {
  local name=$1 target=$2 required=$3
  shift 3
  local file line value
  for file in "$@"; do
    [ -r "$old/secrets/$file" ] || continue
    line=$(grep -E "^(export[[:space:]]+)?${name}=" "$old/secrets/$file" | tail -n 1 || true)
    [ -n "$line" ] || continue
    case "$line" in
      export[[:space:]]*)
        line=${line#export}
        line=${line#"${line%%[![:space:]]*}"}
        ;;
    esac
    value=${line#*=}
    value=${value%\"}
    value=${value#\"}
    value=${value%\'}
    value=${value#\'}
    if [ -z "$value" ]; then
      continue
    fi
    printf '%s\n' "$line" >> "$target"
    say "copied $name from $old/secrets/$file"
    return 0
  done
  if [ "$required" = required ]; then
    say "missing $name in $old/secrets ($*)"
    return 1
  fi
  say "no value for $name; it stays unset"
  return 0
}

write_env() {
  local target=$1
  shift
  own_path "$target"
  if [ -e "$target" ]; then
    say "$target exists and is kept; delete it by hand to copy it again"
    return 0
  fi
  local draft="$target.draft"
  remove_tree "$draft"
  : > "$draft"
  chmod 0600 "$draft"
  local missing=0 spec
  for spec in "$@"; do
    local name=${spec%%:*} rest=${spec#*:}
    local required=${rest%%:*} files=${rest#*:}
    local list
    IFS=, read -r -a list <<< "$files"
    copy_value "$name" "$draft" "$required" "${list[@]}" || missing=1
  done
  if [ "$missing" -ne 0 ]; then
    remove_tree "$draft"
    fail "$target was not written because a required value is missing"
  fi
  mv "$draft" "$target"
  say "wrote $target"
}

step_secrets() {
  say "about to prepare $root/secrets: values copied by name from $old/secrets"
  umask 077
  mkdir -p "$root/secrets"
  chmod 0700 "$root/secrets"
  write_env "$root/secrets/hub.env" \
    "ACCESS_TEAM:required:hub.env,access.env" \
    "ACCESS_AUD:required:hub.env,access.env" \
    "OWNER_EMAIL:required:hub.env,access.env" \
    "GITHUB_TOKEN_NOVAN_XU:required:github.env" \
    "GITHUB_TOKEN_NUOFAN_ISLAND:required:github.env" \
    "CLOUDFLARE_ACCOUNT_ID:optional:hub.env,cloudflare.env" \
    "CLOUDFLARE_ACCESS_API_TOKEN:optional:hub.env" \
    "CLOUDFLARE_API_TOKEN:optional:cloudflare.env" \
    "WOODPECKER_SERVER:optional:hub.env" \
    "WOODPECKER_TOKEN:optional:hub.env" \
    "VAPID_PUBLIC_KEY:optional:hub.env" \
    "VAPID_PRIVATE_KEY:optional:hub.env"
  write_env "$root/secrets/brain.env" \
    "BRAIN_CLAUDE_OAUTH_TOKEN:optional:brain.env"
  write_env "$root/secrets/tunnel.env" \
    "TUNNEL_TOKEN:required:tunnel.env"
  chmod 0600 "$root/secrets/hub.env" "$root/secrets/brain.env" "$root/secrets/tunnel.env"
  say "the brain's token to the hub is made by the hub at its first start, on volume $project-brain-link"
}

step_codex_login() {
  own_name "$project-brain-codex"
  say "about to copy the Codex login (auth.json only) from volume $old_codex_volume, mounted read-only, into volume $project-brain-codex"
  docker_cli volume inspect "$old_codex_volume" > /dev/null || fail "volume $old_codex_volume does not exist"
  ensure_volumes
  compose run --rm --no-deps --name "$project-codex-login-copy" \
    --volume "$old_codex_volume:/old:ro" \
    --entrypoint bash brain -c '
      set -eu
      if [ -e /home/node/.codex/auth.json ]; then
        echo "superagent2 deploy: the brain codex volume already holds auth.json; it is kept" >&2
        exit 0
      fi
      [ -s /old/auth.json ] || { echo "superagent2 deploy: the old volume holds no auth.json" >&2; exit 1; }
      cp /old/auth.json /home/node/.codex/auth.json.copy
      chmod 0600 /home/node/.codex/auth.json.copy
      mv /home/node/.codex/auth.json.copy /home/node/.codex/auth.json
      echo "superagent2 deploy: copied auth.json" >&2
    '
}

step_up() {
  say "about to start $project-hub and $project-brain, the hub on 127.0.0.1:$hub_port"
  mkdir -p "$root/projects"
  ensure_volumes
  compose up -d hub brain
}

step_health() {
  healthy "" || fail "not healthy"
}

step_deauthorize() {
  local key="$root/secrets/ssh/nas_ed25519.pub"
  local keys="$HOME/.ssh/authorized_keys"
  [ -r "$key" ] || fail "no public key at $key"
  say "about to remove the hub's key from $keys"
  local body
  body=$(awk '{print $2}' "$key")
  [ -n "$body" ] || fail "$key holds no key"
  if ! grep -qF "$body" "$keys" 2> /dev/null; then
    say "the hub's key is not authorized; $root/secrets/ssh is no longer used and can be deleted"
    return 0
  fi
  mkdir -p "$root/backups"
  cp -p "$keys" "$root/backups/authorized_keys.$(date +%Y%m%d%H%M%S)"
  grep -vF "$body" "$keys" > "$keys.superagent2" || true
  chmod 0600 "$keys.superagent2"
  mv "$keys.superagent2" "$keys"
  say "removed the hub's key; $root/secrets/ssh is no longer used and can be deleted"
}

step_stop() {
  say "about to stop $project-hub and $project-brain, keeping their containers, volumes and images"
  stop_services || fail "could not stop both services"
}

step_status() {
  compose --profile tunnel ps -a
  say "running: $(revision_of "$root/src") (before it: $(revision_of "$root/src.previous"))"
  local dir id
  for id in $(ls -1t "$root/releases" 2> /dev/null | head -n "$releases_kept" || true); do
    dir="$root/releases/$id"
    say "release $id: $(record_get "$dir" state) at step $(record_get "$dir" step): $(record_get "$dir" reason)"
  done
}

step_takeover() {
  [ "$instance" = superagent2 ] || fail "only the superagent2 folder takes over the host name"
  [ -s "$root/secrets/tunnel.env" ] || fail "$root/secrets/tunnel.env is missing"
  grep -q '^TUNNEL_TOKEN=.' "$root/secrets/tunnel.env" || fail "$root/secrets/tunnel.env holds no TUNNEL_TOKEN"
  step_up
  step_health
  say "about to stop the first Super-agent's superagent-tunnel, superagent-brain and superagent-hub (kept with their volumes, not removed), then start superagent2-tunnel"
  docker_cli stop superagent-tunnel superagent-brain superagent-hub
  compose --profile tunnel up -d tunnel
  say "superagent2-tunnel is started; the host name now reaches superagent2-hub"
}

step_giveback() {
  [ "$instance" = superagent2 ] || fail "only the superagent2 folder gives the host name back"
  say "about to stop superagent2-tunnel, superagent2-brain and superagent2-hub, then start the first Super-agent's superagent-hub, superagent-brain and superagent-tunnel again"
  compose --profile tunnel stop tunnel brain hub
  docker_cli start superagent-hub superagent-brain superagent-tunnel
  say "the first Super-agent is running again"
}

usage() {
  cat >&2 << 'USAGE'
usage: bash /share/Container/<instance>/deploy.sh <step> [arguments]
a release, run on the NAS by a person or by a worker over their own sign-in:
  release <commit> [--force]  fetch, build while the old version runs, back up the database, switch, check, and go back on failure
  wait <id>                follow the release log and return its original exit code
  rollback [--discard-newer-data]  recover an unrecovered switch
  status                   the containers, the running commit and the latest releases
release, rollback and stop first wait for running brain turns, up to 300 seconds;
set SUPERAGENT2_DRAIN_SECONDS, or DRAIN_SECONDS in instance.env, to change that (0 does not wait)
first deployment and upkeep:
  secrets, codex-login, up, health, stop, takeover, giveback
  deauthorize              remove the key an earlier version let the hub sign in to the NAS host with
internal:
  start-services <commit>  start and check the installed release (keep this entry point compatible)
USAGE
  exit 2
}

main() {
  local step=${1:-}
  [ "$#" -gt 0 ] && shift
  case "$step" in
    release) step_release "$@" ;;
    wait) step_wait "$@" ;;
    rollback) step_rollback "$@" ;;
    status) step_status ;;
    run-release) run_release "$@" ;;
    start-services) [ "$#" -eq 1 ] || fail "start-services takes an expected commit"; start_services "$1" ;;
    secrets) step_secrets ;;
    codex-login) step_codex_login ;;
    up) step_up ;;
    health) step_health ;;
    deauthorize) step_deauthorize ;;
    stop) step_stop ;;
    takeover) step_takeover ;;
    giveback) step_giveback ;;
    *) usage ;;
  esac
}

main "$@"
