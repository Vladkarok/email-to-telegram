import { describe, expect, it } from "vitest";
import {
  TEST_TIMEOUT_MS,
  deploy,
  expectNoSecrets,
  expectRolledBack,
  setupDeployAppHooks,
} from "./deployAppHarness.js";

describe.skipIf(process.platform !== "linux")(".github/scripts/deploy-app.sh (rollback)", () => {
  setupDeployAppHooks();

  it.each([
    ["a compose-up error", { STUB_UP: "fail" }, "compose up failed (exit 1)"],
    [
      "a compose-up timeout",
      { STUB_UP: "hang", ETG_DEPLOY_REPLACE_TIMEOUT: "1" },
      "compose up timed out",
    ],
    ["a missing container ID", { STUB_PS_EMPTY: "1" }, "no app container ID after compose up"],
    ["an inspect error", { STUB_NEW_HEALTH: "starting:running:0,error" }, "docker inspect failed"],
    [
      "a restarting container",
      { STUB_NEW_HEALTH: "starting:restarting:1" },
      "the app container is restarting",
    ],
    [
      "an exited container",
      { STUB_NEW_HEALTH: "starting:exited:0" },
      "the app container is exited",
    ],
    [
      "a restart count above zero",
      { STUB_NEW_HEALTH: "starting:running:1" },
      "the app container restarted (1)",
    ],
    [
      "an unhealthy container",
      { STUB_NEW_HEALTH: "unhealthy:running:0" },
      "Docker reports the app container unhealthy",
    ],
    [
      "a container never healthy",
      { STUB_NEW_HEALTH: "starting:running:0" },
      "not healthy and ready within 2s",
    ],
    [
      "healthy but the probe down",
      { STUB_NEW_PROBE: "down" },
      "not healthy and ready within 2s (Docker: healthy, probe: 000)",
    ],
  ] as const)(
    "rolls back to the previous image after %s",
    (_name, extra, reason) => {
      const run = deploy(extra);

      expectRolledBack(run);
      expect(run.out).toContain(`deploy failed: ${reason}`);
      // The stub's failed compose up leaves no container to read logs from.
      if (!("STUB_UP" in extra)) {
        expect(run.out).toContain("---- app container bbbbbbbbbbbb");
        expect(run.out).toContain("level 50: app error from new (code 42P01)");
        expectNoSecrets(run.out);
      }
      expect(run.out).not.toContain("not recovered");
    },
    TEST_TIMEOUT_MS,
  );
});
