import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONFIG,
  DEPLOY_UP,
  MAIN,
  MIGRATE_RUN,
  NEW_IMAGE,
  OLD_IMAGE,
  REPO,
  ROLLBACK_UP,
  TEST_TIMEOUT_MS,
  calls,
  deploy,
  deployState,
  expectNoSecrets,
  expectRolledBack,
  expectStatus,
  hostLogs,
  lastLine,
  mode,
  runLog,
  scriptEnv,
  setupDeployAppHooks,
  upCalls,
} from "./deployAppHarness.js";

describe.skipIf(process.platform !== "linux")(".github/scripts/deploy-app.sh (signals)", () => {
  setupDeployAppHooks();

  describe("unexpected exit and a lost session", () => {
    it(
      "rolls back after an unexpected exit during the replace stage",
      () => {
        // The first health-loop sleep of the replace stage exits the script.
        const hook = join(deployState.root, "bash-env");
        writeFileSync(
          hook,
          'sleep() { if [[ ${phase:-} == replace ]]; then exit 7; fi; command sleep "$@"; }\n',
        );
        const run = deploy({ BASH_ENV: hook });

        expectRolledBack(run);
        expect(run.out).toContain(
          "deploy failed: unexpected exit (status 7) during the replace stage",
        );
        expect(run.out).toMatch(/time to healthy \(rollback\): \d+\.\d s/);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "deploys and keeps the report on the host when the job's stdout is closed",
      async () => {
        const child = spawn("bash", [join(deployState.appDir, "deploy-app.sh")], {
          env: scriptEnv({}),
          stdio: ["ignore", "pipe", "pipe"],
        });
        child.stdout.destroy();
        let err = "";
        child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (err += chunk));
        const code = await new Promise<number | null>((resolveExit) => {
          child.on("close", (status) => resolveExit(status));
        });

        expect(code).toBe(0);
        expect(err).toBe("");
        const log = runLog();
        expect(log).toContain("---- availability report");
        expect(log.trim().split("\n").at(-1)).toBe(`deployed ${REPO}:v1.1.0 (${NEW_IMAGE})`);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "keeps only the newest host logs",
      () => {
        const dir = join(deployState.appDir, "deploy-logs");
        mkdirSync(dir);
        for (let i = 0; i < 40; i++) {
          writeFileSync(join(dir, `20200101T0000${String(i).padStart(2, "0")}Z-1.log`), "old\n");
        }
        const run = deploy();

        expectStatus(run, 0);
        const names = Object.keys(hostLogs()).sort();
        expect(names).toHaveLength(30);
        expect(names.at(-1)).toMatch(/^\d{8}T\d{6}Z-\d+\.log$/);
        // This run's log and Compose log are two of them.
        expect(names[0]).toBe("20200101T000012Z-1.log");
      },
      TEST_TIMEOUT_MS,
    );
  });

  describe("the image that runs", () => {
    it(
      "never lets compose run or up pull",
      () => {
        const run = deploy();

        expect(run.calls.some((call) => call.endsWith(MIGRATE_RUN))).toBe(true);
        expect(run.calls).toContain(DEPLOY_UP);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "replaces nothing when the tag moved after the pull",
      () => {
        const moved = "sha256:c0ffee0000000000000000000000000000000000000000000000000000000000";
        const run = deploy({ STUB_TAG_MOVES: moved });

        expectStatus(run, 1);
        expect(run.calls.some((call) => call.endsWith(MIGRATE_RUN))).toBe(false);
        expect(upCalls(run)).toEqual([]);
        expect(lastLine(run)).toBe(
          `ERROR: ${REPO}:v1.1.0 now names ${moved}, not the pulled ${NEW_IMAGE}; nothing was replaced`,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "rolls back when the new container runs another image than the one pulled",
      () => {
        const other = "sha256:0e1e000000000000000000000000000000000000000000000000000000000000";
        const run = deploy({ STUB_NEW_CONTAINER_IMAGE: other });

        expectRolledBack(run);
        expect(run.out).toContain(
          `deploy failed: the app container runs image ${other}, not ${NEW_IMAGE}`,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "fails the rollback when the rolled-back container runs another image",
      () => {
        const other = "sha256:0e1e000000000000000000000000000000000000000000000000000000000000";
        const run = deploy({ STUB_UP: "fail", STUB_PREV_CONTAINER_IMAGE: other });

        expectStatus(run, 1);
        expect(run.out).toContain(
          `rollback failed: the app container runs image ${other}, not ${OLD_IMAGE}`,
        );
      },
      TEST_TIMEOUT_MS,
    );
  });

  describe("HOST_BIND_IP", () => {
    it(
      "refuses a shell value that differs from .env",
      () => {
        const run = deploy({ HOST_BIND_IP: "10.0.99.9" });

        expectStatus(run, 1);
        expect(lastLine(run)).toBe(
          "ERROR: HOST_BIND_IP in the environment differs from the one in .env; unset it or make them agree",
        );
        expect(run.calls).toEqual([]);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "gives Compose the value the probe uses",
      () => {
        const run = deploy({ HOST_BIND_IP: "10.0.88.2" });

        expectStatus(run, 0);
        expect(readFileSync(join(deployState.stubDir, "up-bind-ip"), "utf-8").trim()).toBe(
          "10.0.88.2",
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "exports the .env value when the shell has none",
      () => {
        const run = deploy();

        expectStatus(run, 0);
        expect(readFileSync(join(deployState.stubDir, "up-bind-ip"), "utf-8").trim()).toBe(
          "10.0.88.2",
        );
      },
      TEST_TIMEOUT_MS,
    );
  });

  it(
    "hides compose output when it cannot read .env, before any other compose call",
    () => {
      const run = deploy({ STUB_CONFIG_FAIL: MAIN });

      expectStatus(run, 1);
      expect(run.calls).toEqual([CONFIG]);
      expect(lastLine(run)).toContain(
        "ERROR: docker compose cannot read docker-compose.yml with .env",
      );
      expectNoSecrets(run.out);
      expectNoSecrets(runLog());
      // The private Compose log has it.
      const [name, text] =
        Object.entries(hostLogs()).find(([file]) => file.endsWith(".compose.log")) ?? [];
      expect(text).toContain("do-not-print-me");
      expect(mode(join(deployState.appDir, "deploy-logs", name ?? ""))).toBe(0o600);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "ignores a Compose warning in the ps output",
    () => {
      const run = deploy({ STUB_PS_WARN: "1" });

      expectStatus(run, 0);
      expect(run.out).toContain("running app container aaaaaaaaaaaa");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "prints the report after a Ctrl-C that reaches the whole process group",
    async () => {
      const child = spawn("bash", [join(deployState.appDir, "deploy-app.sh")], {
        env: scriptEnv({ STUB_NEW_HEALTH: "starting:running:0", ETG_DEPLOY_HEALTH_TIMEOUT: "20" }),
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      const pid = child.pid ?? 0;
      let out = "";
      child.stdout.setEncoding("utf-8").on("data", (chunk: string) => (out += chunk));
      child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (out += chunk));
      const exit = new Promise<number | null>((resolveExit) => {
        child.on("close", (code) => resolveExit(code));
      });
      try {
        const deadline = Date.now() + 10_000;
        while (!calls().some((call) => call.includes("docker inspect --format {{if"))) {
          if (Date.now() > deadline) throw new Error(`the health wait never started: ${out}`);
          await new Promise((resolveSleep) => setTimeout(resolveSleep, 20));
        }
        process.kill(-pid, "SIGINT");
        expect(await exit).toBe(130);
        expect(out).toContain("---- availability report");
        expect(out).toContain("interrupted by SIGINT during the replace stage");
        expect(runLog()).toContain("interrupted by SIGINT during the replace stage");
      } finally {
        if (child.exitCode === null) {
          process.kill(-pid, "SIGKILL");
          await exit;
        }
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "says the migration outcome is unknown after a signal during the migration",
    async () => {
      const child = spawn("bash", [join(deployState.appDir, "deploy-app.sh")], {
        env: scriptEnv({ STUB_MIGRATE_SLEEP: "1", ETG_DEPLOY_MIGRATE_TIMEOUT: "10" }),
        stdio: ["ignore", "pipe", "pipe"],
        // Its own process group: the cleanup below reaches the deploy too, not
        // only the supervising process the signal goes to.
        detached: true,
      });
      const pid = child.pid ?? 0;
      let out = "";
      child.stdout.setEncoding("utf-8").on("data", (chunk: string) => (out += chunk));
      child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (out += chunk));
      const exit = new Promise<number | null>((resolveExit) => {
        child.on("close", (code) => resolveExit(code));
      });
      try {
        const deadline = Date.now() + 10_000;
        while (!calls().some((call) => call.endsWith(MIGRATE_RUN))) {
          if (Date.now() > deadline) throw new Error(`the migration never started: ${out}`);
          await new Promise((resolveSleep) => setTimeout(resolveSleep, 20));
        }
        child.kill("SIGTERM");
        expect(await exit).toBe(143);
        expect(upCalls({ status: null, signal: null, out, stdout: out, calls: calls() })).toEqual(
          [],
        );
        expect(out).toContain("migration: interrupted; outcome unknown");
        expect(calls()).toContain("IMAGE_TAG=v1.1.0 docker rm -f etg-migrate");
        expect(out).toContain(
          "interrupted by SIGTERM during the migration: nothing was replaced; no migrate container is left; the migration outcome is unknown (it may have committed).",
        );
      } finally {
        if (child.exitCode === null) {
          process.kill(-pid, "SIGKILL");
          await exit;
        }
      }
    },
    TEST_TIMEOUT_MS,
  );

  // Sent to the whole process group, SIGTERM and SIGHUP reach the deploy
  // twice: directly and passed on by the supervising process.
  it.each([
    ["SIGTERM", 143, "the script's PID", false],
    ["SIGINT", 130, "the script's PID", false],
    ["SIGHUP", 129, "the script's PID", false],
    ["SIGTERM", 143, "the whole process group", true],
    ["SIGHUP", 129, "the whole process group", true],
  ] as const)(
    "stops the probe and does not roll back on %s to %s",
    async (signal, exitCode, _target, group) => {
      const child = spawn("bash", [join(deployState.appDir, "deploy-app.sh")], {
        env: scriptEnv({ STUB_NEW_HEALTH: "starting:running:0", ETG_DEPLOY_HEALTH_TIMEOUT: "20" }),
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      const pid = child.pid ?? 0;
      let out = "";
      child.stdout.setEncoding("utf-8").on("data", (chunk: string) => (out += chunk));
      child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (out += chunk));
      const exit = new Promise<number | null>((resolveExit) => {
        child.on("close", (code) => resolveExit(code));
      });
      try {
        const deadline = Date.now() + 10_000;
        while (!calls().some((call) => call.includes("docker inspect --format {{if"))) {
          if (Date.now() > deadline) throw new Error(`the health wait never started: ${out}`);
          await new Promise((resolveSleep) => setTimeout(resolveSleep, 20));
        }
        process.kill(group ? -pid : pid, signal);
        expect(await exit).toBe(exitCode);
        expect(calls()).not.toContain(ROLLBACK_UP);
        expect(out).toContain(
          `interrupted by ${signal} during the replace stage: no automatic rollback`,
        );
        expect(out.split("---- availability report")).toHaveLength(2);
        expect(out.split("interrupted by SIG")).toHaveLength(2);
      } finally {
        if (child.exitCode === null) {
          process.kill(-pid, "SIGKILL");
          await exit;
        }
      }
    },
    TEST_TIMEOUT_MS,
  );

  // Bash drops a trapped SIGINT that arrives after a command substitution's
  // output has ended but before bash has reaped its process, when that
  // process exits normally. Under CPU load any $(...) can leave that window
  // open long enough; here the first health-wait inspect keeps it open: its
  // $(dk ...) closes its output, then waits on a timeout(1), which has its
  // own process group, so not even a Ctrl-C to the whole group ends it.
  it.each([
    ["to the script's PID", false],
    ["to the whole process group", true],
  ] as const)(
    "acts on a SIGINT %s that arrives while a command substitution is being reaped",
    async (_target, group) => {
      const hook = join(deployState.root, "bash-env");
      writeFileSync(
        hook,
        [
          "timeout() {",
          '  if [[ ${phase:-} == replace && " $* " == *" inspect --format {{if"* && ! -e $STUB_DIR/lingering ]]; then',
          '    command timeout "$@"',
          "    local rc=$?",
          "    exec >&-",
          '    : >"$STUB_DIR/lingering"',
          "    command timeout 5 sleep 1 </dev/null",
          "    return $rc",
          "  fi",
          '  command timeout "$@"',
          "}",
          "",
        ].join("\n"),
      );
      const child = spawn("bash", [join(deployState.appDir, "deploy-app.sh")], {
        env: scriptEnv({
          BASH_ENV: hook,
          STUB_NEW_HEALTH: "starting:running:0",
          ETG_DEPLOY_HEALTH_TIMEOUT: "20",
        }),
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      const pid = child.pid ?? 0;
      let out = "";
      child.stdout.setEncoding("utf-8").on("data", (chunk: string) => (out += chunk));
      child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (out += chunk));
      const exit = new Promise<number | null>((resolveExit) => {
        child.on("close", (code) => resolveExit(code));
      });
      try {
        const deadline = Date.now() + 10_000;
        while (!existsSync(join(deployState.stubDir, "lingering"))) {
          if (Date.now() > deadline) throw new Error(`the health wait never started: ${out}`);
          await new Promise((resolveSleep) => setTimeout(resolveSleep, 20));
        }
        process.kill(group ? -pid : pid, "SIGINT");
        expect(await exit).toBe(130);
        expect(calls()).not.toContain(ROLLBACK_UP);
        expect(out).toContain(
          "interrupted by SIGINT during the replace stage: no automatic rollback",
        );
        expect(out).toContain("---- availability report");
      } finally {
        if (child.exitCode === null) {
          process.kill(-pid, "SIGKILL");
          await exit;
        }
      }
    },
    TEST_TIMEOUT_MS,
  );
});
