import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { readDeploymentFile } from "@super-agent2/protocol";
import { bgeSmallZh } from "@super-agent2/routing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function repositoryPath(path: string): string {
  return fileURLToPath(new URL(`../../../${path}`, import.meta.url));
}

function repositoryFile(path: string): string {
  return readFileSync(repositoryPath(path), "utf8");
}

describe("Super Agent's own repository", () => {
  it("declares its deployment as a recipe for a worker on a machine that signs in to the NAS, releasing the commit of its checkout", () => {
    expect(existsSync(repositoryPath(".superagent2/deployment.json"))).toBe(true);
    const reading = readDeploymentFile(repositoryFile(".superagent2/deployment.json"));
    if (!reading.ok) {
      throw new Error(reading.reason);
    }
    expect(reading.file.target).toEqual(["mac-mini", "macbook-air", "pc"]);
    expect(reading.file.deploy).toContain("ssh novan-nas-maintenance");
    expect(reading.file.deploy).toContain("deploy.sh release {commit}");
    expect(reading.file.health.command).toContain("deploy.sh health");
    expect(reading.file.rollback).toContain("deploy.sh rollback");
  });
});

const volumeNames = ["hub-data", "hub-backups", "hub-home", "brain-link", "brain-codex", "brain-claude", "brain-dsh", "brain-programs", "brain-workspace"];

describe("the Compose file", () => {
  const compose = repositoryFile("deploy/compose.yaml");

  it("names nothing of one instance, so the live system and a rehearsal share it", () => {
    expect(compose).not.toMatch(/superagent2-(hub|brain|tunnel)\b/);
    expect(compose).not.toContain("/share/Container/superagent2/projects");
    expect(compose).not.toContain("18180");
    expect(compose).toContain("container_name: ${SUPERAGENT2_PROJECT}-hub");
  });

  it("keeps every instance volume under its original external name", () => {
    for (const name of volumeNames) {
      expect(compose).toContain(`  ${name}:\n    external: true\n    name: \${SUPERAGENT2_PROJECT}-${name}\n`);
    }
  });

  it("mounts the backup volume where the image gives the hub a folder of its own", () => {
    expect(compose).toContain("HUB_BACKUP_DIR: /var/lib/superagent2/backups");
    expect(compose).toContain("- hub-backups:/var/lib/superagent2/backups");
    expect(repositoryFile("deploy/Dockerfile")).toContain("mkdir -p /var/lib/superagent2/backups ");
  });

  it("gives the hub no way to sign in to the NAS host", () => {
    expect(compose).not.toMatch(/NAS_SSH|secrets\/ssh|host\.docker\.internal|host-gateway|SUPERAGENT2_INSTANCE/);
    expect(compose).not.toMatch(/docker\.sock/);
  });
});

describe("the image", () => {
  const dockerfile = repositoryFile("deploy/Dockerfile");

  it("allows both installs to use the same isolated store on the last build attempt", () => {
    expect(dockerfile).toContain("ARG PNPM_STORE_ID=superagent2-pnpm-store");
    expect(dockerfile.match(/id=\$\{PNPM_STORE_ID\},sharing=locked,target=\/pnpm-store/g)).toHaveLength(2);
  });

  it("bakes the routing model at the revision and checksums the hub expects and points the hub at it", () => {
    expect(dockerfile).toContain(`ARG ROUTING_MODEL=${bgeSmallZh.model}`);
    expect(dockerfile).toContain(`ARG ROUTING_MODEL_REVISION=${bgeSmallZh.revision}`);
    for (const file of bgeSmallZh.files) {
      expect(dockerfile).toContain(`"${file.path} ${file.sha256}"`);
    }
    expect(dockerfile).toContain("sha256sum --check --strict");
    expect(dockerfile).toContain("COPY --from=routing-model /models /opt/superagent2/models");
    expect(dockerfile).toMatch(/^ENV .*HUB_ROUTING_MODELS=\/opt\/superagent2\/models/m);
  });
});

describe("the deploy script", () => {
  const script = repositoryFile("deploy/deploy.sh");

  it("has no step that lets the hub sign in to the NAS host or that only the hub called", () => {
    expect(script).not.toMatch(/ssh-keygen|step_authorize|step_begin|step_outcome|step_settle/);
    expect(script).not.toMatch(/^\s+(authorize|begin|outcome|settle)\)/m);
    expect(script).toMatch(/^\s+deauthorize\) step_deauthorize ;;$/m);
    expect(script).toMatch(/^\s+release\) step_release "\$@" ;;$/m);
  });
});

const bash = process.platform === "win32"
  ? join(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../..", "bin", "bash.exe")
  : "bash";

function shellArgs(instance: string) {
  return ["-c", `
    export HOME="$PWD" SUPERAGENT2_ROOT="$PWD/${instance}" TEST_LOG="$PWD/docker.log"
    export PATH="$PWD/bin:/usr/bin:$PATH" DOCKER="$PWD/bin/docker"
    exec bash "$SUPERAGENT2_ROOT/deploy.sh" "$@"
  `, "deploy"];
}

describe("deauthorize, run by bash", () => {
  const hubKey = "AAAAC3NzaC1lZDI1NTE5AAAAIHubKeyOfAnEarlierVersion0000000000000000";
  const otherKey = "AAAAC3NzaC1lZDI1NTE5AAAAIOwnersOwnLaptopKey00000000000000000000000";
  let home: string;
  let root: string;
  let keys: string;

  function run(step: string): { readonly code: number | null; readonly output: string } {
    const result = spawnSync(bash, [...shellArgs("superagent2-rehearsal"), step], {
      cwd: home,
      encoding: "utf8",
    });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "deploy-home-"));
    root = join(home, "superagent2-rehearsal");
    mkdirSync(join(root, "secrets", "ssh"), { recursive: true });
    copyFileSync(repositoryPath("deploy/deploy.sh"), join(root, "deploy.sh"));
    writeFileSync(join(root, "instance.env"), "HUB_PORT=18999\n");
    mkdirSync(join(home, ".ssh"));
    keys = join(home, ".ssh", "authorized_keys");
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it("removes the hub's key and keeps every other line, with a copy of the file before", () => {
    writeFileSync(join(root, "secrets", "ssh", "nas_ed25519.pub"), `ssh-ed25519 ${hubKey} superagent2-rehearsal-hub\n`);
    const before = `ssh-ed25519 ${otherKey} owner@laptop\nfrom="10.0.0.0/8,172.16.0.0/12",no-agent-forwarding,no-X11-forwarding ssh-ed25519 ${hubKey} superagent2-rehearsal-hub\n`;
    writeFileSync(keys, before);
    const result = run("deauthorize");
    expect(result.code).toBe(0);
    expect(readFileSync(keys, "utf8")).toBe(`ssh-ed25519 ${otherKey} owner@laptop\n`);
    const copies = readdirSync(join(root, "backups"));
    expect(copies).toHaveLength(1);
    expect(readFileSync(join(root, "backups", copies[0] ?? ""), "utf8")).toBe(before);
    expect(run("deauthorize")).toMatchObject({ code: 0, output: expect.stringContaining("the hub's key is not authorized") });
  });

  it("changes nothing when the public key file holds no key", () => {
    writeFileSync(join(root, "secrets", "ssh", "nas_ed25519.pub"), "\n");
    const before = `ssh-ed25519 ${otherKey} owner@laptop\n`;
    writeFileSync(keys, before);
    expect(run("deauthorize").code).not.toBe(0);
    expect(readFileSync(keys, "utf8")).toBe(before);
  });

  it.each(["authorize", "begin", "outcome", "settle"])("does not know the step %s", (step) => {
    expect(run(step).code).toBe(2);
  });
});

describe("release and rollback, run by bash", () => {
  let home: string;
  let root: string;
  let log: string;
  const commit = "a".repeat(40);
  const previous = "b".repeat(40);
  const next = "c".repeat(40);

  function archive() {
    const tar = spawnSync("tar", ["-cf", join(root, "incoming", `${commit}.tar`), "-C", join(home, "target"), "."]);
    expect(tar.status, tar.stderr?.toString()).toBe(0);
  }

  function targetMigrations(level: number) {
    const dist = join(home, "target", "packages", "hub", "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "package.json"), `{ "type": "module" }\n`);
    const versions = Array.from({ length: level }, (_, index) => `{ version: ${index + 1} }`);
    writeFileSync(join(dist, "migrations.js"), `export const migrations = [${versions.join(", ")}];\n`);
    archive();
  }

  function database(folder = join(root, "data")) {
    return new DatabaseSync(join(folder, "hub.sqlite"));
  }

  function latest() {
    return join(root, "releases", readFileSync(join(root, "latest-release"), "utf8").trim());
  }

  function readData(folder?: string) {
    const db = database(folder);
    try {
      return db.prepare("SELECT version FROM migrations ORDER BY version").all().map(row => row["version"]);
    } finally {
      db.close();
    }
  }

  function writes(folder?: string) {
    const db = database(folder);
    try {
      return db.prepare("SELECT source FROM writes ORDER BY rowid").all().map(row => row["source"]);
    } finally {
      db.close();
    }
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "deploy release-"));
    root = join(home, "superagent2-test");
    log = join(home, "docker.log");
    for (const dir of [join(root, "src"), join(root, "incoming"), join(root, "data"), join(home, "bin"), join(home, "target", "deploy")]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(root, "volumes"), volumeNames.map(name => `superagent2-test-${name}\n`).join(""));
    const db = database();
    db.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY); INSERT INTO migrations VALUES (102); CREATE TABLE writes (source TEXT NOT NULL)");
    db.close();
    writeFileSync(join(root, "instance.env"), "HUB_PORT=18999\n");
    writeFileSync(join(root, "src", ".revision"), `${previous}\n`);
    writeFileSync(join(root, "deploy.sh"), repositoryFile("deploy/deploy.sh"));
    writeFileSync(join(root, "compose.yaml"), "SUPERAGENT2_PROJECT old\n");
    writeFileSync(join(home, "target", "deploy", "Dockerfile"), "fixture\n");
    writeFileSync(join(home, "target", "deploy", "compose.yaml"), "SUPERAGENT2_PROJECT new\n");
    const targetScript = repositoryFile("deploy/deploy.sh").replace(
      "start_services() {",
      'start_services() {\n  printf "target startup\\n" >> "$TEST_LOG"',
    );
    writeFileSync(join(home, "target", "deploy", "deploy.sh"), targetScript);
    targetMigrations(103);
    writeFileSync(join(home, "bin", "docker"), `#!/bin/bash
set -eu
cd "$SUPERAGENT2_ROOT"
printf '%s\\n' "$*" >> "$TEST_LOG"
written() {
  [ -z "\${WRITES:-}" ] || node -e 'new (require("node:sqlite").DatabaseSync)("data/hub.sqlite").prepare("INSERT INTO writes VALUES (?)").run(process.argv[1])' "$1"
}
case " $* " in
  *' exec '*'drain-cli.js resume '*) ;;
  *' exec '*'drain-cli.js '*)
    if [ -n "\${NO_DRAIN:-}" ]; then echo 'Cannot find module drain-cli.js' >&2; exit 1; fi
    echo "\${DRAIN_REPORT:-turns=2 remaining=0}" ;;
  *' config --services '*) printf 'hub\\nbrain\\n'; if grep -q new compose.yaml; then printf 'converter\\n'; fi ;;
  *' volume ls '*) cat volumes ;;
  *' volume create '*) echo "$3" >> volumes ;;
  *' ps --services --status running '*)
    echo hub
    if [ "\${MISSING_SERVICE:-}" != once ] || [ -f checked ]; then echo brain; fi
    touch checked
    if grep -q new compose.yaml && [ "\${MISSING_SERVICE:-}" != yes ]; then echo converter; fi ;;
  *' build '*'hub brain '*)
    echo attempt >> builds
    if [ "$(wc -l < builds)" -le "\${FAIL_ATTEMPTS:-0}" ]; then exit 1; fi
    if [ -n "\${CHECK_LOCK:-}" ]; then
      if bash deploy.sh rollback > lock-result 2>&1; then exit 1; fi
    fi
    if [ -n "\${FAIL_BUILD:-}" ]; then exit 1; fi ;;
  *' stop brain hub '*)
    written 'old hub until its stop'
    if [ -n "\${STOP_FAILS:-}" ]; then exit 1; fi
    if [ -n "\${INTERRUPT:-}" ]; then
      kill -TERM "$(sed -n 's/^pid=//p' "releases/$(cat latest-release)/state")"
    fi
    if [ -n "\${PAUSE:-}" ]; then
      echo 'services stopped' >&2
      until [ -f resume ]; do sleep 0.1; done
    fi ;;
  *' image inspect '*':previous '*) if [ -n "\${NO_PREVIOUS:-}" ]; then exit 1; fi ;;
  *' up -d --no-deps hub '*)
    if grep -q new compose.yaml; then written 'new hub'; fi
    if [ -n "\${MIGRATE:-}" ] && grep -q new compose.yaml; then
      node -e 'new (require("node:sqlite").DatabaseSync)("data/hub.sqlite").exec("INSERT OR IGNORE INTO migrations VALUES (103)")'
    fi ;;
  *' inspect -f '*) echo started ;;
  *' logs --since '*) if [ -n "\${UNLINKED_ONCE:-}" ] && [ ! -f unlinked ]; then touch unlinked; else echo 'Linked to the hub'; fi ;;
  *' run --rm '*)
    if [ -n "\${FAIL_BACKUP:-}" ] && [ "\${!#}" = backup ]; then exit 1; fi
    if [ -n "\${FAIL_LATE_READ:-}" ] && [ "\${!#}" = read ] && grep -q new compose.yaml; then exit 1; fi
    while [ "$1" != --entrypoint ]; do
      if [ "$1" = --volume ]; then backup=\${2%:/backup}; fi
      shift
    done
    if [ -z "\${backup:-}" ]; then MSYS2_ARG_CONV_EXCL='*' exec "$2" "$4" "$(printf '%s' "$5" | sed "s|/app/|./src.next/|g")"; fi
    folder=\${backup#"$SUPERAGENT2_ROOT"/}
    code=$(printf '%s' "$5" | sed "s|/data|./data|g; s|/backup|./$folder|g")
    MSYS2_ARG_CONV_EXCL='*' "$2" "$4" "$code" "\${@:6}" ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(home, "bin", "curl"), `#!/bin/bash
case "$*" in
  *compare/*) cat > /dev/null; printf '{"status":"%s"}' "\${COMPARISON:-ahead}" ;;
  *) if [ -z "\${UNHEALTHY:-}" ] || grep -q old "$SUPERAGENT2_ROOT/compose.yaml"; then printf '{"status":"ok","version":"%s"}' "$(cat "$SUPERAGENT2_ROOT/src/.revision")"; fi ;;
esac
`, { mode: 0o755 });
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  function command(args: string[], env: Record<string, string> = {}) {
    return spawnSync(bash, [...shellArgs("superagent2-test"), ...args], {
      cwd: home, env: { ...process.env, GH_TOKEN: "fixture", ...env }, encoding: "utf8",
    });
  }

  function release(env: Record<string, string> = {}) {
    return command(["release", commit], env);
  }

  it("runs the target script and starts a service added by its Compose file", () => {
    const result = release();
    expect(result.status, result.stderr).toBe(0);
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("target startup");
    expect(calls).toContain("up -d --no-deps converter");
    expect(calls.indexOf("up -d --no-deps converter")).toBeLessThan(calls.indexOf("up -d --no-deps hub"));
    expect(command(["rollback"]).stderr).toContain("nothing needs rolling back");
  });

  it("reuses existing volumes and creates only missing volumes on first use", () => {
    writeFileSync(join(root, "volumes"), "superagent2-test-hub-data\n");
    expect(command(["up"]).status).toBe(0);
    expect(command(["up"]).status).toBe(0);
    const calls = readFileSync(log, "utf8").split("\n").filter(call => call.startsWith("volume create"));
    expect(calls).toEqual(volumeNames.slice(1).map(name => `volume create superagent2-test-${name}`));
    expect(readData()).toEqual([102]);
  });

  it("rechecks a missing brain line before deciding whether to roll back", () => {
    const result = release({ MISSING_SERVICE: "once" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("service check 1 of 3: the service brain is not running");
    expect(readFileSync(log, "utf8").match(/ps --services --status running/g)).toHaveLength(2);
    expect(result.stderr).not.toContain("going back");
  });

  it.each([1, 2])("recovers from %i failed builds and uses a fresh store only for attempt three", (failures) => {
    const result = release({ FAIL_ATTEMPTS: String(failures) });
    expect(result.status, result.stderr).toBe(0);
    const calls = readFileSync(log, "utf8");
    expect(calls.match(/ build .*hub brain/g)).toHaveLength(failures + 1);
    expect(calls.includes(`--build-arg PNPM_STORE_ID=superagent2-test-pnpm-store-${basename(latest())}`)).toBe(failures === 2);
    expect(readFileSync(join(latest(), "log"), "utf8")).toContain(`build attempt ${failures + 1} of 3`);
    expect(calls.lastIndexOf("hub brain")).toBeLessThan(calls.indexOf("stop brain hub"));
  });

  it("uses the generic startup when the target predates the internal entry point", () => {
    const path = join(home, "target", "deploy", "deploy.sh");
    writeFileSync(path, readFileSync(path, "utf8").replace(/^    start-services\).*\n/m, ""));
    archive();
    const result = release();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("has no start-services entry point");
    expect(readFileSync(log, "utf8")).toContain("up -d --no-deps converter");
  });

  it("rolls back a missing default service, restores the database and leaves the recovered release alone", () => {
    const result = release({ MISSING_SERVICE: "yes", MIGRATE: "yes" });
    expect(result.status, result.stderr).toBe(11);
    expect(result.stderr).toContain("service check 3 of 3: the service converter is not running");
    expect(result.stderr).toContain("ended rolled-back");
    expect(readFileSync(join(root, "src", ".revision"), "utf8").trim()).toBe(previous);
    expect(readFileSync(log, "utf8").match(/target startup/g)).toHaveLength(1);
    expect(readData()).toEqual([102]);
    expect(readData(join(latest(), "replaced"))).toEqual([102, 103]);
    expect(command(["rollback"]).status).toBe(0);
  });

  it("never reverts a successful switch after a later failed build and retains its backup through pruning", () => {
    const result = release({ MIGRATE: "yes" });
    expect(result.status, result.stderr).toBe(0);
    const backup = latest();
    copyFileSync(join(root, "incoming", `${commit}.tar`), join(root, "incoming", `${next}.tar`));
    for (let i = 0; i < 5; i++) {
      const failed = command(["release", next], { FAIL_BUILD: "yes" });
      expect(failed.status, failed.stderr).toBe(10);
    }
    const calls = readFileSync(log, "utf8");
    expect(command(["rollback"]).status).toBe(0);
    expect(readFileSync(log, "utf8")).toBe(calls);
    expect(readFileSync(join(root, "src", ".revision"), "utf8").trim()).toBe(commit);
    expect(readData()).toEqual([102, 103]);
    expect(readData(backup)).toEqual([102]);
  });

  function failedSwitch() {
    const result = release({ MISSING_SERVICE: "yes", MIGRATE: "yes", NO_PREVIOUS: "yes" });
    expect(result.status, result.stderr).toBe(12);
    return latest();
  }

  it("warns about the loss window and requires explicit permission before restoring an unrecovered switch", () => {
    const dir = failedSwitch();
    const time = readFileSync(join(dir, "state"), "utf8").match(/^backup_time=(.*)$/m)?.[1];
    expect(command(["rollback", "--discard-newer-data"]).stderr).toContain("running version is healthy");
    const refused = command(["rollback"], { UNHEALTHY: "yes" });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(`discard all writes from ${time} through`);
    expect(refused.stderr).toContain("--discard-newer-data");
    expect(readData()).toEqual([102, 103]);
    const restored = command(["rollback", "--discard-newer-data"], { UNHEALTHY: "yes" });
    expect(restored.status, restored.stderr).toBe(0);
    expect(readData()).toEqual([102]);
    expect(readData(join(dir, "replaced"))).toEqual([102, 103]);
    expect(command(["wait", basename(dir)]).status).toBe(12);
  });

  it("refuses to start the previous hub on a higher migration without a backup", () => {
    rmSync(join(failedSwitch(), "hub.sqlite"));
    const result = command(["rollback", "--discard-newer-data"], { UNHEALTHY: "yes" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("no backup");
    expect(readData()).toEqual([102, 103]);
  });

  it("excludes rollback while a release holds the lock", () => {
    const result = release({ CHECK_LOCK: "yes" });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, "lock-result"), "utf8")).toContain("another release or rollback");
  });

  it("finishes after losing the foreground output and lets another session follow the same release", async () => {
    const launch = (args: string[]) => spawn(bash, [...shellArgs("superagent2-test"), ...args], {
      cwd: home, env: { ...process.env, GH_TOKEN: "fixture", PAUSE: "yes" },
    });
    const first = launch(["release", commit]);
    const closed = once(first, "close");
    let output = "";
    for await (const chunk of first.stderr) {
      output += String(chunk);
      if (output.includes("services stopped")) break;
    }
    expect(output).toContain("services stopped");
    const id = basename(latest());
    const second = launch(["wait", id]);
    const result = once(second, "close");
    let replay = "";
    for await (const chunk of second.stderr) {
      replay += String(chunk);
      if (replay.includes("services stopped")) writeFileSync(join(root, "resume"), "");
    }
    expect((await result)[0], replay).toBe(0);
    await closed;
    expect(replay).toContain("ended succeeded");
    expect(readFileSync(log, "utf8")).toContain("up -d --no-deps brain");
    expect(readFileSync(join(latest(), "state"), "utf8")).toContain("state=succeeded");
  });

  it("starts the current images on termination after stop and replays the exit code", () => {
    const result = release({ INTERRUPT: "yes" });
    expect(result.status, result.stderr).toBe(10);
    expect(readFileSync(join(latest(), "state"), "utf8")).toContain("Restarted the current images and verified health");
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("up -d --no-deps hub");
    expect(calls).toContain("up -d --no-deps brain");
    expect(command(["wait", basename(latest())]).status).toBe(10);
    expect(command(["wait", "../src"]).status).not.toBe(0);
  });

  const drainCall = "exec superagent2-test-brain node dist/drain-cli.js";

  function calls() {
    return readFileSync(log, "utf8").split("\n");
  }

  it("has the brain finish its running turns before release stops the services, and records the wait", () => {
    const result = release();
    expect(result.status, result.stderr).toBe(0);
    const made = calls();
    const drained = made.indexOf(`${drainCall} 300`);
    expect(drained).toBeGreaterThan(made.findIndex((call) => call.includes("build hub brain")));
    expect(drained).toBeLessThan(made.findIndex((call) => call.endsWith("stop brain hub")));
    const outcome = "waited for 2 running brain turn(s), and none is still running";
    expect(readFileSync(join(latest(), "log"), "utf8")).toContain(`drain: ${outcome}`);
    expect(readFileSync(join(latest(), "state"), "utf8")).toContain(`drain=${outcome}\n`);
  });

  it("stops the services anyway when the wait runs out, after the wait the release was given", () => {
    const result = release({ SUPERAGENT2_DRAIN_SECONDS: "42", DRAIN_REPORT: "turns=3 remaining=1" });
    expect(result.status, result.stderr).toBe(0);
    expect(calls()).toContain(`${drainCall} 42`);
    expect(result.stderr).toContain("waited 42s for 3 running brain turn(s); the wait ran out with 1 still running");
    expect(calls().some((call) => call.endsWith("stop brain hub"))).toBe(true);
  });

  it("takes the wait from instance.env, and refuses one that is not a number", () => {
    writeFileSync(join(root, "instance.env"), "HUB_PORT=18999\nDRAIN_SECONDS=90\n");
    expect(command(["stop"]).status).toBe(0);
    expect(calls()).toContain(`${drainCall} 90`);
    const refused = release({ SUPERAGENT2_DRAIN_SECONDS: "5m" });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("is not a number of seconds");
  });

  it("releases over a brain that cannot be asked to wait", () => {
    const result = release({ NO_DRAIN: "yes" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("could not be asked to wait for its running turns: Cannot find module drain-cli.js");
  });

  it("drains before the manual stop and lets the brain take turns again when the stop fails", () => {
    expect(command(["stop"]).status).toBe(0);
    const made = calls();
    expect(made.indexOf(`${drainCall} 300`)).toBeLessThan(made.findIndex((call) => call.endsWith("stop brain hub")));
    expect(made).not.toContain(`${drainCall} resume`);
    expect(command(["stop"], { STOP_FAILS: "yes" }).status).not.toBe(0);
    expect(calls()).toContain(`${drainCall} resume`);
  });

  it("lets the brain take turns again when a release cannot stop the services", () => {
    const result = release({ STOP_FAILS: "yes" });
    expect(result.status, result.stderr).toBe(10);
    expect(calls()).toContain(`${drainCall} resume`);
  });

  it("drains again before going back to the previous version", () => {
    const result = release({ MISSING_SERVICE: "yes" });
    expect(result.status, result.stderr).toBe(11);
    expect(calls().filter((call) => call === `${drainCall} 300`)).toHaveLength(2);
  });

  it("drains before a manual rollback when the hub still answers", () => {
    failedSwitch();
    const before = calls().filter((call) => call === `${drainCall} 300`).length;
    const restored = command(["rollback", "--discard-newer-data"], { UNLINKED_ONCE: "yes" });
    const made = calls();
    expect(made.filter((call) => call === `${drainCall} 300`)).toHaveLength(before + 1);
    expect(made.lastIndexOf(`${drainCall} 300`)).toBeLessThan(made.findLastIndex((call) => call.endsWith("stop brain hub")));
    expect(restored.stderr).toContain("waited for 2 running brain turn(s)");
  });

  it("does not wait when the hub cannot take what the turns report", () => {
    failedSwitch();
    const before = calls().filter((call) => call === `${drainCall} 300`).length;
    const restored = command(["rollback", "--discard-newer-data"], { UNHEALTHY: "yes" });
    expect(restored.status, restored.stderr).toBe(0);
    expect(restored.stderr).toContain("the hub does not answer");
    expect(calls().filter((call) => call === `${drainCall} 300`)).toHaveLength(before);
  });

  describe("a release that adds no migration", () => {
    beforeEach(() => targetMigrations(102));

    it("backs up the database while the hub still runs and states the stopped time", () => {
      const result = release({ WRITES: "yes" });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain("adds no migration");
      expect(result.stderr).toMatch(/the hub and brain were stopped for \d+ s\n/);
      expect(result.stderr.indexOf("backed up the hub's database")).toBeLessThan(result.stderr.indexOf("to switch"));
      expect(writes(latest())).toEqual([]);
      expect(writes()).toEqual(["old hub until its stop", "new hub"]);
      const state = readFileSync(join(latest(), "state"), "utf8");
      expect(state).toContain("backup_kind=live");
      expect(state).toContain("backup_level=102");
      expect(state).toMatch(/^stopped_seconds=\d+$/m);
    });

    it("waits for the running brain turns after the backup, right before the stop", () => {
      const result = release();
      expect(result.status, result.stderr).toBe(0);
      const made = readFileSync(log, "utf8").split("\n");
      const drained = made.indexOf("exec superagent2-test-brain node dist/drain-cli.js 300");
      expect(drained).toBeGreaterThan(made.findIndex((call) => call.endsWith(" backup")));
      expect(drained).toBeLessThan(made.findIndex((call) => call.endsWith("stop brain hub")));
    });

    it.each([
      ["its level can be read", {}],
      ["its level cannot be read", { FAIL_LATE_READ: "yes" }],
    ])("rolls back by itself keeping the data written since the backup when %s", (_, env) => {
      const result = release({ WRITES: "yes", MISSING_SERVICE: "yes", ...env });
      expect(result.status, result.stderr).toBe(11);
      expect(result.stderr).toContain("The database was kept as it was");
      expect(result.stderr).toMatch(/the hub and brain were stopped for \d+ s\n/);
      expect(writes()).toEqual(["old hub until its stop", "new hub", "old hub until its stop"]);
      expect(existsSync(join(latest(), "replaced"))).toBe(false);
    });

    it("rolls back by hand keeping the data written since the backup, without asking to discard any", () => {
      expect(release({ WRITES: "yes", MISSING_SERVICE: "yes", NO_PREVIOUS: "yes" }).status).toBe(12);
      const result = command(["rollback"], { UNHEALTHY: "yes", WRITES: "yes" });
      expect(result.status, result.stderr).toBe(0);
      expect(writes()).toEqual(["old hub until its stop", "new hub", "old hub until its stop"]);
      expect(existsSync(join(latest(), "replaced"))).toBe(false);
    });

    it("leaves the running version alone when the database cannot be backed up", () => {
      const result = release({ FAIL_BACKUP: "yes" });
      expect(result.status, result.stderr).toBe(10);
      expect(readFileSync(log, "utf8")).not.toContain("stop brain hub");
      expect(result.stderr).not.toContain("were stopped for");
    });
  });

  it("stops the services before the backup of a release with a new migration and restores it on rollback", () => {
    const result = release({ WRITES: "yes", MIGRATE: "yes", MISSING_SERVICE: "yes" });
    expect(result.status, result.stderr).toBe(11);
    expect(result.stderr).toContain("to back up the hub's database");
    expect(result.stderr).toMatch(/the hub and brain were stopped for \d+ s\n/);
    expect(readFileSync(join(latest(), "state"), "utf8")).toContain("backup_kind=stopped");
    expect(writes(latest())).toEqual(["old hub until its stop"]);
    expect(writes()).toEqual(["old hub until its stop"]);
    expect(readData()).toEqual([102]);
  });

  it("keeps the stopped backup when the migrations of the release cannot be read", () => {
    rmSync(join(home, "target", "packages"), { recursive: true });
    archive();
    const result = release({ WRITES: "yes" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("cannot compare the migrations");
    expect(writes(latest())).toEqual(["old hub until its stop"]);
  });

  it("reads the migrations of a release where the hub image holds them", () => {
    expect(repositoryFile("deploy/deploy.sh")).toContain('import("/app/packages/hub/dist/migrations.js")');
    expect(existsSync(repositoryPath("packages/hub/src/migrations.ts"))).toBe(true);
  });

  it("refuses an ancestor before building unless explicitly forced", () => {
    const env = { COMPARISON: "behind" };
    const refused = release(env);
    expect(refused.status, refused.stderr).toBe(10);
    expect(refused.stderr).toContain("--force");
    expect(readFileSync(log, "utf8")).not.toContain("build hub brain");
    const forced = command(["release", commit, "--force"], env);
    expect(forced.status, forced.stderr).toBe(0);
  });
});
