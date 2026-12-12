import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONFIG,
  DB_UP,
  DEPLOY_UP,
  MIGRATE_RUN,
  NEW_IMAGE,
  OLD_IMAGE,
  REPO,
  ROLLBACK_UP,
  TEST_TIMEOUT_MS,
  deploy,
  deployState,
  downLines,
  expectNoSecrets,
  expectStatus,
  hostLogs,
  lastLine,
  runLog,
  setState,
  setupDeployAppHooks,
  upCalls,
} from "./deployAppHarness.js";

describe.skipIf(process.platform !== "linux")(".github/scripts/deploy-app.sh (core)", () => {
  setupDeployAppHooks();

  it(
    "deploys: migrates first, replaces, waits for healthy and ready, reports",
    () => {
      const run = deploy();

      expectStatus(run, 0);
      expect(run.out).toContain("tooling commit abc1234, target " + `${REPO}:v1.1.0`);
      expect(run.out).toContain(`image ${OLD_IMAGE}, state running, restarts 0`);
      const migrate = run.calls.findIndex((call) => call.endsWith(MIGRATE_RUN));
      const db = run.calls.indexOf(DB_UP);
      const up = run.calls.indexOf(DEPLOY_UP);
      expect(db).toBeGreaterThan(-1);
      expect(migrate).toBeGreaterThan(db);
      expect(up).toBeGreaterThan(migrate);
      expect(run.calls).toContain(CONFIG);
      expect(run.calls).not.toContain(ROLLBACK_UP);
      expect(readFileSync(join(deployState.stubDir, "curl-url"), "utf-8").trim()).toBe(
        "http://10.0.88.2:3000/readyz",
      );
      expect(run.out).toMatch(/migration exited 0 after \d+\.\d s/);
      expect(run.out).toMatch(/migration: done in \d+\.\d s/);
      expect(run.out).toMatch(/time to healthy: \d+\.\d s after replacement started/);
      expect(downLines(run)).toHaveLength(1);
      expect(run.out).toMatch(/total down: \d+\.\d s in 1 interval/);
      expect(run.out).not.toContain("not recovered");
      expect(lastLine(run)).toBe(`deployed ${REPO}:v1.1.0 (${NEW_IMAGE})`);
      // Nothing from .env but HOST_BIND_IP, no app output, and the work
      // directory is gone.
      expectNoSecrets(run.out);
      expect(run.out).not.toContain("Migrations complete.");
      expect(
        readdirSync(deployState.root).filter((name) => name.startsWith("etg-deploy.")),
      ).toEqual([]);
      // The host keeps the same output.
      expect(runLog()).toContain(`deployed ${REPO}:v1.1.0 (${NEW_IMAGE})`);
      expect(run.out).toContain(
        `full log on the host: ${join(deployState.appDir, "deploy-logs")}/`,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "replaces nothing when the migration fails",
    () => {
      const run = deploy({ STUB_MIGRATE: "fail" });

      expectStatus(run, 1);
      expect(upCalls(run)).toEqual([]);
      expect(run.out).toContain("migration: failed (exit 3)");
      expect(run.out).toContain("replacement: not started");
      expect(run.out).toContain("---- availability report");
      expect(lastLine(run)).toBe(
        "migration failed (exit 3). Nothing was replaced; the running app keeps serving.",
      );
      // Only the error line's msg and code reach the job log; the full
      // output stays on the host.
      expect(run.out).toContain("level 50: migration failed (code 42P01)");
      expectNoSecrets(run.out);
      expectNoSecrets(runLog());
      const kept = Object.entries(hostLogs()).find(([name]) => name.endsWith(".migrate.log"));
      expect(kept?.[1]).toContain("raw-secret-value");
      expect(run.out).toContain(
        `full output on the host: ${join(deployState.appDir, "deploy-logs", kept?.[0] ?? "")}`,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "replaces nothing and says the outcome is unknown when the migration times out",
    () => {
      const run = deploy({ STUB_MIGRATE: "hang" });

      expectStatus(run, 1);
      expect(upCalls(run)).toEqual([]);
      expect(run.calls).toContain("IMAGE_TAG=v1.1.0 docker rm -f etg-migrate");
      expect(run.out).toMatch(/migration: timed out after \d+\.\d s/);
      expect(run.out).toContain("migration outcome unknown: it may have committed");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "changes nothing when the pull fails",
    () => {
      const run = deploy({ STUB_PULL: "fail" });

      expectStatus(run, 1);
      expect(run.out).toContain("ERROR: pull failed or timed out; nothing changed");
      expect(
        run.calls.some((call) =>
          / docker (tag|compose (-f \S+ )*--env-file \.env (run|up)) /.test(call),
        ),
      ).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "stops before migrating when a migrate container is left from an earlier run",
    () => {
      const run = deploy({ STUB_MIGRATE_LEFTOVER: "1" });

      expectStatus(run, 1);
      expect(run.calls.some((call) => call.endsWith(MIGRATE_RUN))).toBe(false);
      expect(upCalls(run)).toEqual([]);
      expect(run.out).toContain("a container named etg-migrate is left from an earlier run");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "prints the time to healthy of a release that turned healthy but never ready",
    () => {
      const run = deploy({ STUB_NEW_PROBE: "down" });

      expect(run.out).toMatch(/time to healthy: \d+\.\d s after replacement started/);
      expect(run.out).toMatch(/time to healthy \(rollback\): \d+\.\d s after the rollback started/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "does not roll back when there is no previous image",
    () => {
      setState({ oldApp: false });
      const run = deploy({ STUB_UP: "fail" });

      expectStatus(run, 1);
      expect(run.out).toContain("running app container: none");
      expect(run.calls.some((call) => call.includes(" docker tag "))).toBe(false);
      expect(upCalls(run)).toHaveLength(1);
      expect(run.out).toContain("No previous image (first deploy): not rolled back");
      expect(run.out).toContain("not recovered");
      expect(run.out).toContain("time to healthy: never healthy");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "does not roll back to the same image",
    () => {
      const run = deploy({ STUB_TARGET_IMAGE: OLD_IMAGE, STUB_UP: "fail" });

      expectStatus(run, 1);
      expect(upCalls(run)).toHaveLength(1);
      expect(run.out).toContain(
        `The previous image is the same image (${OLD_IMAGE}): not rolled back`,
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "exits with rollback failed when the rollback fails too",
    () => {
      const run = deploy({ STUB_UP: "fail", STUB_ROLLBACK_UP: "fail" });

      expectStatus(run, 1);
      expect(run.calls).toContain(ROLLBACK_UP);
      expect(run.out).toContain("not recovered");
      expect(lastLine(run)).toBe(
        "rollback failed: compose up failed (exit 1). The deploy failed first: compose up failed (exit 1). The host is left as is.",
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "exits with rollback failed when the previous image does not get healthy either",
    () => {
      const run = deploy({ STUB_UP: "fail", STUB_PREV_HEALTH: "starting:restarting:2" });

      expectStatus(run, 1);
      expect(run.out).toContain("rollback failed: the app container is restarting");
      expect(run.out).toContain("not recovered");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "reports two separate down intervals",
    () => {
      // One failed probe while the migration runs, then the replacement gap.
      writeFileSync(join(deployState.stubDir, "curl-seq"), "000\n");
      const run = deploy({ STUB_MIGRATE_SLEEP: "0.6" });

      expectStatus(run, 0);
      const down = downLines(run);
      expect(down).toHaveLength(2);
      for (const line of down) {
        expect(line).toMatch(/^down \d\d:\d\d:\d\d -> \d\d:\d\d:\d\d \(\d+\.\d s\)$/);
      }
      expect(run.out).toMatch(/total down: \d+\.\d s in 2 interval\(s\)/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "marks the report unreliable when /readyz answers 429",
    () => {
      writeFileSync(join(deployState.stubDir, "curl-seq"), "429\n");
      const run = deploy({ STUB_MIGRATE_SLEEP: "0.3" });

      expectStatus(run, 0);
      expect(run.out).toContain("unreliable: /readyz answered 429");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "warns about a restarting app container before changing anything",
    () => {
      const run = deploy({ STUB_OLD_STATE: "restarting", STUB_OLD_RESTARTS: "7" });

      expect(run.out).toContain("state restarting, restarts 7");
      expect(run.out).toContain("WARNING: the app container is restarting or has restarted.");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "does not count restarts from before the deploy when compose keeps the container",
    () => {
      const run = deploy({
        STUB_TARGET_IMAGE: OLD_IMAGE,
        STUB_UP_KEEP: "1",
        STUB_OLD_RESTARTS: "2",
      });

      expectStatus(run, 0);
      expect(run.out).toContain("never down");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "refuses to start without HOST_BIND_IP in .env",
    () => {
      writeFileSync(join(deployState.appDir, ".env"), "HOST_BIND_IP=\nOTHER=1\n");
      const run = deploy();

      expectStatus(run, 1);
      expect(run.out).toContain("ERROR: HOST_BIND_IP in .env is missing or not an IP address");
      expect(run.calls).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});
