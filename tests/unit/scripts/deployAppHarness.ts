import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, expect } from "vitest";

// Runs .github/scripts/deploy-app.sh against stub `docker` and `curl` on PATH.
// The stubs keep their state in files under STUB_DIR: which app container
// compose would report ("old", "new", "prev" or none), what /readyz answers,
// every docker call, and the first line of each compose file an app `up` got. Stage bounds and the poll interval are shortened
// through the script's ETG_DEPLOY_* overrides so a run takes a few seconds.

const SCRIPT_SOURCE = resolve(process.cwd(), ".github/scripts/deploy-app.sh");
export const REPO = "ghcr.io/vladkarok/email-to-telegram";
export const OLD_IMAGE = "sha256:0ld0000000000000000000000000000000000000000000000000000000000000";
export const NEW_IMAGE = "sha256:1e10000000000000000000000000000000000000000000000000000000000000";
export const RUN_TIMEOUT_MS = 30_000;
export const TEST_TIMEOUT_MS = 40_000;

const DOCKER_STUB = String.raw`#!/usr/bin/env bash
set -u
d=$STUB_DIR
printf 'IMAGE_TAG=%s docker %s\n' "${"$"}{IMAGE_TAG:-}" "$*" >>"$d/calls.log"

cid_of() {
  case $1 in
    old) printf 'aaaaaaaaaaaa%052d\n' 0 ;;
    new) printf 'bbbbbbbbbbbb%052d\n' 0 ;;
    prev) printf 'cccccccccccc%052d\n' 0 ;;
  esac
}
name_of() {
  case $1 in
    aaaaaaaaaaaa*) echo old ;;
    bbbbbbbbbbbb*) echo new ;;
    cccccccccccc*) echo prev ;;
  esac
}
# What the app prints: configuration from .env, a raw fatal error, JSON errors.
app_output() {
  echo '{"level":30,"msg":"plan limits","PLAN_LIMIT_OVERRIDES":"plan-secret-value"}'
  echo 'Fatal error during startup: TELEGRAM_BOT_TOKEN=raw-secret-value'
  echo '{"level":50,"time":1,"msg":"'"$1"'","err":{"type":"Error","message":"pw=err-secret-value","code":"42P01"}}'
}
current=$(cat "$d/current" 2>/dev/null)
# What /readyz answers. The probe's curl reads this file while the script runs
# docker, so replace it whole: a truncate-and-write can be read empty.
set_http() {
  echo "$1" >"$d/http.$$"
  mv -f "$d/http.$$" "$d/http"
}

if [[ $1 == compose ]]; then
  shift
  files=""
  while [[ $1 == --env-file || $1 == -f ]]; do
    [[ $1 != -f ]] || files+=" $2"
    shift 2
  done
  sub=$1
  shift
  # Compose names the text after a $ in an .env value as an unset variable.
  [[ -z ${"$"}{STUB_WARN:-} ]] || echo "WARN[0000] The \"$STUB_WARN\" variable is not set. Defaulting to a blank string." >&2
  case $sub in
    config)
      if [[ -n ${"$"}{STUB_CONFIG_FAIL:-} && " $files " == *" $STUB_CONFIG_FAIL "* ]]; then
        echo "failed to read .env: line 2: TELEGRAM_BOT_TOKEN=123456:do-not-print-me" >&2
        exit 15
      fi
      # The images of the release; a Postgres image here turns on the major-upgrade guard.
      if [[ " $* " == *" --images "* ]]; then
        for ref in ${"$"}{STUB_IMAGES:-}; do echo "$ref"; done
      elif [[ " $* " != *" -q "* ]]; then
        # The database mounts STUB_PGKEY; a decoy pgdata volume sorts first.
        key=${"$"}{STUB_PGKEY:-pgdata18}
        printf 'name: etgproj\nservices:\n  postgres:\n    image: postgres\n    volumes:\n'
        printf '      - type: bind\n        source: /etc/x\n        target: /x\n'
        printf '      - type: volume\n        source: %s\n        target: /var/lib/postgresql\n' "$key"
        # A value from .env, inlined as the resolved config does.
        printf '    environment:\n      ETG_CONFIG_CANARY: config-canary-value\n'
        printf 'volumes:\n  attachments:\n    name: etgproj_attachments\n'
        [[ $key == pgdata ]] || printf '  pgdata:\n    name: decoy_pgdata\n'
        [[ -z ${"$"}{STUB_PGVOL:-} ]] || printf '  %s:\n    name: %s\n' "$key" "$STUB_PGVOL"
      fi
      exit 0
      ;;
    ps)
      [[ -z ${"$"}{STUB_PS_WARN:-} ]] || echo 'WARN[0000] The "FOO" variable is not set. Defaulting to a blank string.' >&2
      case ${"$"}{STUB_PS_HANG:-} in
        all) exec sleep 30 ;;
        after-up) [[ $current != new ]] || exec sleep 30 ;;
      esac
      if [[ ${"$"}{!#} == postgres ]]; then
        [[ -z ${"$"}{STUB_PG_MAJOR:-} ]] || printf 'dddddddddddd%052d\n' 0
        exit 0
      fi
      if [[ " $* " != *" -a "* && $current == new && -n ${"$"}{STUB_PS_EMPTY:-} ]]; then exit 0; fi
      [[ -z $current ]] || cid_of "$current"
      exit 0
      ;;
    pull)
      [[ ${"$"}{STUB_PULL:-ok} == ok ]] || { echo "pull failed" >&2; exit 1; }
      exit 0
      ;;
    run)
      [[ -z ${"$"}{STUB_MIGRATE_SLEEP:-} ]] || sleep "$STUB_MIGRATE_SLEEP"
      case ${"$"}{STUB_MIGRATE:-ok} in
        fail) app_output "migration failed"; exit 3 ;;
        hang) exec sleep 30 ;;
      esac
      echo '{"level":30,"msg":"plan limits","PLAN_LIMIT_OVERRIDES":"plan-secret-value"}'
      echo '{"level":30,"msg":"Migrations complete."}'
      exit 0
      ;;
    up)
      if [[ ${"$"}{!#} == postgres ]]; then
        n=$(($(cat "$d/db-ups" 2>/dev/null || echo 0) + 1))
        echo "$n" >"$d/db-ups"
        case ${"$"}{STUB_DB_UP:-ok} in
          fail) echo "dependency failed to start" >&2; exit 1 ;;
          fail-second) ((n < 2)) || { echo "dependency failed to start" >&2; exit 1; } ;;
          hang) exec sleep 30 ;;
        esac
        exit 0
      fi
      echo "${"$"}{HOST_BIND_IP:-}" >"$d/up-bind-ip"
      for f in $files; do printf '%s %s: %s\n' "$IMAGE_TAG" "$f" "$(head -n 1 "$f")"; done >>"$d/up-files"
      if [[ $IMAGE_TAG == deploy-previous ]]; then
        mode=${"$"}{STUB_ROLLBACK_UP:-ok}; target=prev
      else
        mode=${"$"}{STUB_UP:-ok}; target=new
      fi
      # Nothing changed: compose keeps the running container.
      [[ -z ${"$"}{STUB_UP_KEEP:-} ]] || exit 0
      # The old container stops first: /readyz is down from here.
      set_http 000
      [[ $mode != hang ]] || exec sleep 30
      sleep "${"$"}{STUB_UP_SLEEP:-0}"
      if [[ $mode == fail ]]; then
        : >"$d/current"
        echo "compose up failed" >&2
        exit 1
      fi
      echo "$target" >"$d/current"
      exit 0
      ;;
  esac
  echo "unexpected compose call: $sub" >&2
  exit 99
fi

case $1 in
  inspect)
    fmt=$3
    if [[ $4 == dddddddddddd* ]]; then
      [[ $fmt == *PG_MAJOR* ]] && echo "$STUB_PG_MAJOR"
      exit 0
    fi
    if [[ $fmt == *StartedAt* ]]; then
      echo "${"$"}{STUB_OLD_STARTED:-2026-12-06T10:00:00.123456789Z}"
      exit 0
    fi
    name=$(name_of "$4")
    if [[ $fmt == *Config.Image* ]]; then
      echo "$REPO:v1.0.0 $STUB_OLD_IMAGE ${"$"}{STUB_OLD_STATE:-running} ${"$"}{STUB_OLD_RESTARTS:-0}"
      exit 0
    fi
    case $name in
      new)
        seq=${"$"}{STUB_NEW_HEALTH:-starting:running:0,healthy:running:0}; probe=${"$"}{STUB_NEW_PROBE:-up}
        image=${"$"}{STUB_NEW_CONTAINER_IMAGE:-${"$"}{STUB_TARGET_IMAGE:-$NEW_IMAGE}}
        ;;
      prev)
        seq=${"$"}{STUB_PREV_HEALTH:-healthy:running:0}; probe=up
        image=${"$"}{STUB_PREV_CONTAINER_IMAGE:-$STUB_OLD_IMAGE}
        ;;
      old)
        seq=healthy:${"$"}{STUB_OLD_STATE:-running}:${"$"}{STUB_OLD_RESTARTS:-0}; probe=up
        image=$STUB_OLD_IMAGE
        ;;
      *) echo "Error: No such object: $4" >&2; exit 1 ;;
    esac
    n=$(cat "$d/inspect-$name" 2>/dev/null || echo 0)
    echo $((n + 1)) >"$d/inspect-$name"
    IFS=, read -r -a tokens <<<"$seq"
    ((n < ${"$"}{#tokens[@]})) || n=$((${"$"}{#tokens[@]} - 1))
    token=${"$"}{tokens[$n]}
    if [[ $token == error ]]; then echo "Error: No such object: $4" >&2; exit 1; fi
    [[ $token != hang ]] || exec sleep 30
    # health:state:restarts[@seconds to wait before answering]
    delay=""
    if [[ $token == *@* ]]; then delay=${"$"}{token#*@}; token=${"$"}{token%@*}; fi
    IFS=: read -r health state restarts <<<"$token"
    if [[ $health == healthy && $probe == up ]]; then set_http 200; fi
    [[ -z $delay ]] || sleep "$delay"
    echo "$health $state $restarts $image"
    ;;
  image)
    if [[ $5 == *:deploy-previous ]]; then echo "$STUB_OLD_IMAGE"; exit 0; fi
    n=$(cat "$d/image-inspect" 2>/dev/null || echo 0)
    echo $((n + 1)) >"$d/image-inspect"
    # STUB_TAG_MOVES: another pull moved the tag after the deploy's own.
    if [[ -n ${"$"}{STUB_TAG_MOVES:-} ]] && ((n >= 1)); then echo "$STUB_TAG_MOVES"; exit 0; fi
    echo "${"$"}{STUB_TARGET_IMAGE:-$NEW_IMAGE}"
    ;;
  container)
    if [[ -n ${"$"}{STUB_MIGRATE_LEFTOVER:-} ]]; then echo "[{}]"; exit 0; fi
    echo "Error: No such container: $3" >&2
    exit 1
    ;;
  volume)
    if [[ $2 == ls ]]; then
      for v in ${"$"}{STUB_VOLUMES:-}; do echo "$v"; done
      exit 0
    fi
    [[ $2 == inspect && " ${"$"}{STUB_VOLUME:-} " == *" $3 "* ]] && { echo "[{}]"; exit 0; }
    echo "Error: No such volume: $3" >&2
    exit 1
    ;;
  # Reads pg-major-upgrade.sh's marks in the new volume: complete, partial or none.
  run)
    echo "${"$"}{STUB_MARK:-none}"
    exit 0
    ;;
  tag) ;;
  rm) [[ ${"$"}{STUB_RM:-ok} != hang ]] || exec sleep 30 ;;
  logs)
    [[ ${"$"}{STUB_LOGS:-ok} != hang ]] || exec sleep 30
    app_output "app error from $(name_of "$4")"
    ;;
  *) echo "unexpected docker call: $1" >&2; exit 99 ;;
esac
`;

const CURL_STUB = String.raw`#!/usr/bin/env bash
# A real curl has no children. With a TERM trap, bash finishes the command in
# flight before it exits, so the probe's kill leaves none of the stub's behind.
trap 'exit 143' TERM
d=$STUB_DIR
for arg in "$@"; do last=$arg; done
echo "$last" >"$d/curl-url"
code=""
if [[ -s $d/curl-seq ]]; then
  code=$(head -n 1 "$d/curl-seq")
  tail -n +2 "$d/curl-seq" >"$d/curl-seq.next"
  mv "$d/curl-seq.next" "$d/curl-seq"
fi
[[ -n $code ]] || code=$(cat "$d/http" 2>/dev/null || echo 000)
printf '%s' "$code"
[[ $code != 000 ]] || exit 7
`;

export interface Run {
  status: number | null;
  signal: NodeJS.Signals | null;
  out: string;
  stdout: string;
  calls: string[];
  // What spawnSync reported beyond the exit: its error (ENOBUFS when output
  // passed maxBuffer, ETIMEDOUT at the bound) and the bytes each pipe carried.
  error?: { code?: string; message: string };
  stdoutBytes?: number;
  stderrBytes?: number;
}

export const deployState = {
  root: "",
  appDir: "",
  stubDir: "",
  binDir: "",
  runId: "",
};

export function scriptEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return {
    PATH: [deployState.binDir, process.env.PATH ?? ""].join(delimiter),
    HOME: deployState.root,
    TMPDIR: deployState.root,
    STUB_DIR: deployState.stubDir,
    STUB_OLD_IMAGE: OLD_IMAGE,
    REPO,
    NEW_IMAGE,
    ETG_TEST_RUN: deployState.runId,
    IMAGE_TAG: "v1.1.0",
    DEPLOY_TOOLING_COMMIT: "abc1234",
    ETG_DEPLOY_POLL_INTERVAL: "0.1",
    ETG_DEPLOY_MIGRATE_TIMEOUT: "1",
    ETG_DEPLOY_REPLACE_TIMEOUT: "5",
    ETG_DEPLOY_HEALTH_TIMEOUT: "2",
    // Each replacement keeps /readyz down for a few probe intervals.
    STUB_UP_SLEEP: "0.3",
    ...extra,
  };
}

// An old app container that is running and answering, unless the case says
// there is none.
export function setState({ oldApp = true }: { oldApp?: boolean } = {}): void {
  writeFileSync(join(deployState.stubDir, "current"), oldApp ? "old\n" : "");
  writeFileSync(join(deployState.stubDir, "http"), oldApp ? "200\n" : "000\n");
}

export function calls(): string[] {
  const file = join(deployState.stubDir, "calls.log");
  return existsSync(file) ? readFileSync(file, "utf-8").trim().split("\n") : [];
}

// umask: run the script from a shell with this umask instead of the test's.
// timeoutMs: the run's bound, RUN_TIMEOUT_MS unless the case says otherwise.
export function deploy(
  extra: Record<string, string> = {},
  { umask, timeoutMs = RUN_TIMEOUT_MS }: { umask?: string; timeoutMs?: number } = {},
): Run {
  const script = join(deployState.appDir, "deploy-app.sh");
  const args = umask ? ["-c", `umask ${umask} && exec bash "$0"`, script] : [script];
  const result = spawnSync("bash", args, {
    env: scriptEnv(extra),
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
    // spawnSync sends this once at the bound and then waits for the process
    // to exit, with the worker blocked, so no test or hook timeout can fire.
    // The script traps SIGTERM and ignores it from on_exit on: a run stuck
    // there would hold the whole test run. SIGKILL always ends it; whatever
    // it leaves behind, afterEach reports and kills.
    killSignal: "SIGKILL",
  });
  const error = result.error;
  const code = error && "code" in error && typeof error.code === "string" ? error.code : undefined;
  return {
    status: result.status,
    signal: result.signal,
    out: `${result.stdout}${result.stderr}`,
    stdout: result.stdout,
    calls: calls(),
    error: error && { code, message: error.message },
    stdoutBytes: Buffer.byteLength(result.stdout ?? ""),
    stderrBytes: Buffer.byteLength(result.stderr ?? ""),
  };
}

const OUTPUT_TAIL_CHARS = 2_000;

// Everything known about how a run ended, for a failed exit assertion: a
// status of null alone does not say which signal or spawn error ended it.
export function describeRun(run: Run): string {
  const error = run.error ? `${run.error.code ?? "no code"}: ${run.error.message}` : "none";
  const left = survivors();
  return [
    `status ${run.status}, signal ${run.signal}, spawn error ${error}`,
    `stdout ${run.stdoutBytes ?? "?"} bytes, stderr ${run.stderrBytes ?? "?"} bytes`,
    `left running: ${left.length > 0 ? left.join(", ") : "none"}`,
    `output tail (last ${OUTPUT_TAIL_CHARS} chars):`,
    run.out.slice(-OUTPUT_TAIL_CHARS),
  ].join("\n");
}

// The exit-status check for every run, with describeRun's detail on failure.
// The detail is built only then: survivors() reads /proc.
export function expectStatus(run: Run, status: number): void {
  if (run.status === status) return;
  expect(run.status, describeRun(run)).toBe(status);
}

// Processes that carry this test's marker in their environment: the script,
// its probe, the stubs and anything they started, as "PID: command line".
export function survivors(): string[] {
  return markedProcesses().map(({ pid, cmdline }) => `${pid}: ${cmdline}`);
}

function markedProcesses(): { pid: number; cmdline: string }[] {
  const found: { pid: number; cmdline: string }[] = [];
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      if (
        readFileSync(`/proc/${pid}/environ`, "utf-8").includes(`ETG_TEST_RUN=${deployState.runId}`)
      ) {
        const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf-8").split("\0").join(" ");
        found.push({ pid: Number(pid), cmdline: cmdline.trim() });
      }
    } catch {
      // Gone, or not ours.
    }
  }
  return found;
}

// SIGKILL every process that carries this test's marker, so one case's
// leftovers cannot run on into the next ones or outlive the test run. Again
// for anything started between a scan and its kills, a few times at most.
export function killSurvivors(): void {
  for (let round = 0; round < 5; round++) {
    const found = markedProcesses();
    if (found.length === 0) return;
    for (const { pid } of found) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone already.
      }
    }
  }
}

// IMAGE_TAG, file and first line of each compose file the app `up` calls got.
export function upFiles(): string[] {
  const file = join(deployState.stubDir, "up-files");
  return existsSync(file) ? readFileSync(file, "utf-8").trim().split("\n") : [];
}

// App replacements and rollbacks: compose up calls other than the database's.
export function upCalls(run: Run): string[] {
  return run.calls.filter(
    (call) =>
      / docker compose (-f \S+ )*--env-file \.env up /.test(call) && !call.endsWith(" postgres"),
  );
}

export const MAIN = "docker-compose.yml";
export const CANDIDATE = "docker-compose.next.yml";
export const RUNNING_COMPOSE = "services: {} # the running release\n";
export const DEPLOY_UP = `IMAGE_TAG=v1.1.0 docker compose -f ${MAIN} --env-file .env up -d --remove-orphans --no-build --pull never`;
export const ROLLBACK_UP = `IMAGE_TAG=deploy-previous docker compose -f ${MAIN} --env-file .env up -d --no-build --pull never`;
export const DB_UP = `IMAGE_TAG=v1.1.0 docker compose -f ${MAIN} --env-file .env up -d --wait --no-recreate postgres`;
export const MIGRATE_RUN = `docker compose -f ${MAIN} --env-file .env run --rm --no-deps --pull never -T --name etg-migrate app node dist/index.js --migrate-only`;
export const CONFIG = `IMAGE_TAG=v1.1.0 docker compose -f ${MAIN} --env-file .env config -q`;
const SECRETS = [
  "do-not-print-me",
  "also-secret",
  "plan-secret-value",
  "raw-secret-value",
  "err-secret-value",
];

export function expectNoSecrets(text: string): void {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
}

// Every file under DIR, recursively.
export function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return entry.isFile() ? [path] : [];
  });
}

export function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

// The host-local copies in deploy-logs/: the run log and kept outputs.
export function hostLogs(): Record<string, string> {
  const dir = join(deployState.appDir, "deploy-logs");
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf-8")]),
  );
}

export function runLog(): string {
  const entries = Object.entries(hostLogs()).filter(([name]) =>
    /^\d{8}T\d{6}Z-\d+\.log$/.test(name),
  );
  expect(entries).toHaveLength(1);
  return entries[0][1];
}

export function expectRolledBack(run: Run): void {
  expectStatus(run, 1);
  expect(run.calls).toContain(`IMAGE_TAG=v1.1.0 docker tag ${OLD_IMAGE} ${REPO}:deploy-previous`);
  expect(run.calls).toContain(ROLLBACK_UP);
  expect(run.out).toContain(`Rolled back to ${OLD_IMAGE}.`);
  expect(run.out).toContain("time to healthy (rollback): ");
  expect(run.out).not.toContain("rollback failed");
}

export function lastLine(run: Run): string | undefined {
  return run.stdout.trim().split("\n").at(-1);
}

export function downLines(run: Run): string[] {
  return run.out.split("\n").filter((line) => line.startsWith("down "));
}

export function setupDeployAppHooks(): void {
  beforeEach(() => {
    deployState.root = mkdtempSync(join(tmpdir(), "email-to-telegram-deploy-app-"));
    deployState.appDir = join(deployState.root, "email-to-telegram");
    deployState.stubDir = join(deployState.root, "stub");
    deployState.binDir = join(deployState.root, "bin");
    for (const dir of [deployState.appDir, deployState.stubDir, deployState.binDir]) mkdirSync(dir);
    copyFileSync(SCRIPT_SOURCE, join(deployState.appDir, "deploy-app.sh"));
    writeFileSync(join(deployState.appDir, MAIN), RUNNING_COMPOSE);
    writeFileSync(
      join(deployState.appDir, ".env"),
      [
        "# a comment",
        "TELEGRAM_BOT_TOKEN=123456:do-not-print-me",
        'HOST_BIND_IP="10.0.88.2" # private interface',
        "POSTGRES_PASSWORD='also-secret'",
        "",
      ].join("\r\n"),
    );
    writeFileSync(join(deployState.binDir, "docker"), DOCKER_STUB);
    writeFileSync(join(deployState.binDir, "curl"), CURL_STUB);
    chmodSync(join(deployState.binDir, "docker"), 0o755);
    chmodSync(join(deployState.binDir, "curl"), 0o755);
    deployState.runId = randomUUID();
    setState();
  });

  afterEach(() => {
    const left = survivors();
    killSurvivors();
    rmSync(deployState.root, { recursive: true, force: true });
    expect(left).toEqual([]);
  });
}
