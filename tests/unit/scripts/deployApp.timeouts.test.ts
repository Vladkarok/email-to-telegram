import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NEW_IMAGE,
  REPO,
  RUN_TIMEOUT_MS,
  TEST_TIMEOUT_MS,
  deploy,
  deployState,
  describeRun,
  expectRolledBack,
  expectStatus,
  killSurvivors,
  lastLine,
  setupDeployAppHooks,
  survivors,
} from "./deployAppHarness.js";

describe.skipIf(process.platform !== "linux")(".github/scripts/deploy-app.sh (timeouts)", () => {
  setupDeployAppHooks();

  describe("bounded Docker calls", () => {
    it(
      "fails before changing anything when compose ps hangs",
      () => {
        const run = deploy({ STUB_PS_HANG: "all", ETG_DEPLOY_CALL_TIMEOUT: "1" });

        expectStatus(run, 1);
        expect(lastLine(run)).toBe("ERROR: docker compose ps failed or timed out; nothing changed");
        expect(
          run.calls.some((call) => / docker compose (-f \S+ )*--env-file \.env pull /.test(call)),
        ).toBe(false);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "rolls back when compose ps hangs after compose up",
      () => {
        const run = deploy({ STUB_PS_HANG: "after-up", ETG_DEPLOY_CALL_TIMEOUT: "1" });

        expectRolledBack(run);
        expect(run.out).toContain("deploy failed: compose ps timed out after 1s");
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "rolls back when docker inspect hangs, bounded by the health stage",
      () => {
        const run = deploy({ STUB_NEW_HEALTH: "starting:running:0,hang" });

        expectRolledBack(run);
        expect(run.out).toMatch(/deploy failed: docker inspect timed out after [12]s/);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "does not count a healthy answer that arrives after the health deadline",
      () => {
        const run = deploy({
          ETG_DEPLOY_HEALTH_TIMEOUT: "1",
          STUB_NEW_HEALTH: "starting:running:0@0.5,healthy:running:0@0.9",
        });

        expectStatus(run, 1);
        expect(run.out).toContain(
          "deploy failed: not healthy and ready within 1s (Docker: healthy",
        );
        expect(run.out).toContain("time to healthy: never healthy");
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "rolls back even when docker logs hangs",
      () => {
        const run = deploy({
          STUB_NEW_HEALTH: "unhealthy:running:0",
          STUB_LOGS: "hang",
          ETG_DEPLOY_CALL_TIMEOUT: "1",
        });

        expectRolledBack(run);
        expect(run.out).toContain("did not answer within 1s; skipped");
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "finishes when removing a timed-out migrate container hangs",
      () => {
        const run = deploy({
          STUB_MIGRATE: "hang",
          STUB_RM: "hang",
          ETG_DEPLOY_CALL_TIMEOUT: "1",
        });

        expectStatus(run, 1);
        expect(run.calls).toContain("IMAGE_TAG=v1.1.0 docker rm -f etg-migrate");
        expect(lastLine(run)).toBe(
          "migration outcome unknown: it may have committed. Nothing was replaced; the running app keeps serving.",
        );
      },
      TEST_TIMEOUT_MS,
    );
  });

  // The harness itself: a run that ignores SIGTERM, as the script does from
  // on_exit on, must still end at its bound. Otherwise spawnSync waits for it
  // with the worker blocked and the whole test run never finishes.
  it(
    "ends a run that ignores SIGTERM at the run bound",
    () => {
      const hook = join(deployState.root, "bash-env");
      writeFileSync(hook, "trap '' TERM\ncommand sleep 20\nexit 0\n");
      const started = Date.now();
      const run = deploy({ BASH_ENV: hook }, { timeoutMs: 1_000 });

      expect(Date.now() - started).toBeLessThan(10_000);
      expect(run.signal).toBe("SIGKILL");
      // Its sleep is still running; this case expects that.
      expect(survivors()).toEqual([expect.stringMatching(/^\d+: sleep 20$/)]);
      killSurvivors();
    },
    TEST_TIMEOUT_MS,
  );

  // on_exit ignores signals while it stops the probe, and the probe runs for
  // as long as the script does: a probe that missed its SIGTERM would hold
  // the run forever. A BASH_ENV hook replaces the probe's TERM trap.
  function probeTrapHook(replacement: string): Record<string, string> {
    const hook = join(deployState.root, "bash-env");
    writeFileSync(
      hook,
      [
        "trap() {",
        `  if [[ $# == 2 && $2 == TERM && $1 == *"jobs -p"* ]]; then ${replacement}; return 0; fi`,
        '  builtin trap "$@"',
        "}",
        "",
      ].join("\n"),
    );
    return { BASH_ENV: hook };
  }

  it(
    "stops a probe that missed its first SIGTERM with the next one",
    () => {
      // The first SIGTERM only sets the probe's own trap.
      const run = deploy(probeTrapHook(`builtin trap "builtin trap $(printf %q "$1") TERM" TERM`));

      expectStatus(run, 0);
      expect(run.out).not.toContain("WARNING: the availability probe");
      expect(run.out).toContain("---- availability report");
      expect(lastLine(run)).toBe(`deployed ${REPO}:v1.1.0 (${NEW_IMAGE})`);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "kills a probe that ignores SIGTERM, and its curl or sleep, and finishes the run",
    async () => {
      const started = Date.now();
      const run = deploy(probeTrapHook("builtin trap '' TERM"));

      // About 5 s more than a plain run, not the run bound.
      expect(Date.now() - started).toBeLessThan(RUN_TIMEOUT_MS / 2);
      expect(run.signal, describeRun(run)).toBeNull();
      expectStatus(run, 0);
      expect(run.out).toContain(
        "WARNING: the availability probe did not stop within 5 s of SIGTERM; killed it",
      );
      expect(run.out).toContain("---- availability report");
      expect(lastLine(run)).toBe(`deployed ${REPO}:v1.1.0 (${NEW_IMAGE})`);
      // Killed processes can take a moment to be reaped.
      const deadline = Date.now() + 2_000;
      while (survivors().length > 0) {
        if (Date.now() > deadline) throw new Error(`left running: ${survivors().join(", ")}`);
        await new Promise((resolveSleep) => setTimeout(resolveSleep, 50));
      }
    },
    TEST_TIMEOUT_MS,
  );
});
