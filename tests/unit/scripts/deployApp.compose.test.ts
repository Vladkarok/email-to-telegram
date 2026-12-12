import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CANDIDATE,
  MAIN,
  MIGRATE_RUN,
  NEW_IMAGE,
  OLD_IMAGE,
  REPO,
  RUNNING_COMPOSE,
  TEST_TIMEOUT_MS,
  deploy,
  deployState,
  expectNoSecrets,
  expectRolledBack,
  expectStatus,
  filesUnder,
  lastLine,
  mode,
  setState,
  setupDeployAppHooks,
  upCalls,
  upFiles,
} from "./deployAppHarness.js";

describe.skipIf(process.platform !== "linux")(".github/scripts/deploy-app.sh (compose)", () => {
  setupDeployAppHooks();

  describe("the candidate compose file", () => {
    const candidatePath = (): string => join(deployState.appDir, CANDIDATE);
    const mainText = (): string => readFileSync(join(deployState.appDir, MAIN), "utf-8");

    it(
      "deploys with the candidate and renames it to docker-compose.yml once verified",
      () => {
        writeFileSync(candidatePath(), "services: {} # next\n");
        const run = deploy();

        expectStatus(run, 0);
        expect(run.calls).toContain(
          `IMAGE_TAG=v1.1.0 docker compose -f ${CANDIDATE} --env-file .env pull app`,
        );
        expect(
          run.calls.some((call) =>
            call.endsWith(MIGRATE_RUN.replace(`-f ${MAIN}`, `-f ${CANDIDATE}`)),
          ),
        ).toBe(true);
        expect(upFiles()).toEqual([`v1.1.0 ${CANDIDATE}: services: {} # next`]);
        expect(mainText()).toBe("services: {} # next\n");
        expect(existsSync(candidatePath())).toBe(false);
        expect(lastLine(run)).toBe(`deployed ${REPO}:v1.1.0 (${NEW_IMAGE})`);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "keeps docker-compose.yml for the rollback after a failure before and one after the replacement",
      () => {
        // The first deploy fails at the migration: nothing replaced.
        writeFileSync(candidatePath(), "services: {} # release A\n");
        const first = deploy({ STUB_MIGRATE: "fail" });

        expectStatus(first, 1);
        expect(upCalls(first)).toEqual([]);
        expect(mainText()).toBe(RUNNING_COMPOSE);
        expect(existsSync(candidatePath())).toBe(false);
        expect(first.out).toContain(`deleted ${CANDIDATE}; docker-compose.yml is unchanged`);

        // The second one replaces, fails and rolls back with the running
        // release's file, not release A's or its own.
        writeFileSync(candidatePath(), "services: {} # release B\n");
        const second = deploy({ STUB_UP: "fail" });

        expectRolledBack(second);
        expect(upFiles()).toEqual([
          `v1.1.0 ${CANDIDATE}: services: {} # release B`,
          `deploy-previous ${MAIN}: services: {} # the running release`,
        ]);
        expect(second.out).toContain(`rollback: image ${OLD_IMAGE} with ${MAIN}`);
        expect(mainText()).toBe(RUNNING_COMPOSE);
        expect(existsSync(candidatePath())).toBe(false);
      },
      TEST_TIMEOUT_MS,
    );

    it.each([
      [CANDIDATE, "ERROR: docker compose cannot read docker-compose.next.yml with .env"],
      [MAIN, "ERROR: docker compose cannot read docker-compose.yml, which a rollback would use"],
    ])(
      "changes nothing when %s does not parse",
      (file, message) => {
        writeFileSync(candidatePath(), "services: {} # next\n");
        const run = deploy({ STUB_CONFIG_FAIL: file });

        expectStatus(run, 1);
        expect(lastLine(run)).toContain(message);
        expect(run.calls.every((call) => call.endsWith(" config -q"))).toBe(true);
        expect(mainText()).toBe(RUNNING_COMPOSE);
        expect(existsSync(candidatePath())).toBe(false);
        expectNoSecrets(run.out);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "deploys the candidate on a host without docker-compose.yml",
      () => {
        setState({ oldApp: false });
        rmSync(join(deployState.appDir, MAIN));
        writeFileSync(candidatePath(), "services: {} # first\n");
        const run = deploy();

        expectStatus(run, 0);
        expect(mainText()).toBe("services: {} # first\n");
      },
      TEST_TIMEOUT_MS,
    );
  });

  describe("the compose file list", () => {
    it(
      "adds the override file Compose would pick to every Compose call, the rollback's included",
      () => {
        // Compose prefers compose.override.yaml to docker-compose.override.yml.
        writeFileSync(join(deployState.appDir, "compose.override.yaml"), "services: {}\n");
        writeFileSync(join(deployState.appDir, "docker-compose.override.yml"), "services: {}\n");
        const run = deploy({ STUB_UP: "fail" });

        expect(lastLine(run)).toContain(`Rolled back to ${OLD_IMAGE}.`);
        const composeCalls = run.calls.filter((call) => call.includes(" docker compose "));
        expect(composeCalls.length).toBeGreaterThan(5);
        for (const call of composeCalls) {
          expect(call).toContain(
            `docker compose -f ${MAIN} -f compose.override.yaml --env-file .env `,
          );
        }
        expect(upFiles()).toEqual([
          `v1.1.0 ${MAIN}: services: {} # the running release`,
          "v1.1.0 compose.override.yaml: services: {}",
          `deploy-previous ${MAIN}: services: {} # the running release`,
          "deploy-previous compose.override.yaml: services: {}",
        ]);
      },
      TEST_TIMEOUT_MS,
    );

    it.each([
      [
        "COMPOSE_FILE in .env",
        () =>
          writeFileSync(
            join(deployState.appDir, ".env"),
            "HOST_BIND_IP=10.0.88.2\nCOMPOSE_FILE=a.yml\n",
          ),
        {},
        "ERROR: COMPOSE_FILE is set in the environment or .env",
      ],
      [
        "COMPOSE_FILE in the environment",
        () => undefined,
        { COMPOSE_FILE: "a.yml" },
        "ERROR: COMPOSE_FILE is set in the environment or .env",
      ],
      [
        "a compose.yaml",
        () => writeFileSync(join(deployState.appDir, "compose.yaml"), "services: {}\n"),
        {},
        "ERROR: compose.yaml is next to docker-compose.yml",
      ],
    ] as const)(
      "refuses %s, which a plain docker compose would read",
      (_name, prepare, extra, message) => {
        prepare();
        const run = deploy(extra);

        expectStatus(run, 1);
        expect(lastLine(run)).toContain(message);
        expect(run.calls).toEqual([]);
      },
      TEST_TIMEOUT_MS,
    );
  });

  describe("private output", () => {
    it(
      "keeps a Compose warning that quotes .env out of the job log and readable files",
      () => {
        const fragment = "privSuffix9f3";
        writeFileSync(
          join(deployState.appDir, ".env"),
          `HOST_BIND_IP=10.0.88.2\nPOSTGRES_PASSWORD=prefix$${fragment}\n`,
        );
        chmodSync(join(deployState.appDir, ".env"), 0o600);
        writeFileSync(join(deployState.appDir, CANDIDATE), "services: {} # next\n");
        // Every Compose call warns: the preflight, which passes, then pull,
        // the database, the migration, ps, and the deploy's and the
        // rollback's up.
        const run = deploy({ STUB_WARN: fragment, STUB_UP: "fail" }, { umask: "022" });

        expectRolledBack(run);
        expect(run.out).not.toContain(fragment);
        const holding = filesUnder(deployState.root).filter((file) =>
          readFileSync(file, "utf-8").includes(fragment),
        );
        expect(holding.some((file) => file.endsWith(".compose.log"))).toBe(true);
        expect(holding.filter((file) => mode(file) & 0o077)).toEqual([]);
        expect(mode(join(deployState.appDir, "deploy-logs"))).toBe(0o700);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "makes deploy-logs private, an older directory and its files included",
      () => {
        const dir = join(deployState.appDir, "deploy-logs");
        mkdirSync(dir, { mode: 0o755 });
        chmodSync(dir, 0o755);
        const old = join(dir, "20200101T000000Z-1.log");
        writeFileSync(old, "old\n", { mode: 0o644 });
        chmodSync(old, 0o644);
        const run = deploy({ STUB_MIGRATE: "fail" }, { umask: "022" });

        expectStatus(run, 1);
        expect(mode(dir)).toBe(0o700);
        const files = filesUnder(dir);
        // The old file, this run's log and the kept migration output at least.
        expect(files.length).toBeGreaterThanOrEqual(3);
        for (const file of files) expect([file, mode(file)]).toEqual([file, 0o600]);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "stops before any output is redirected when env has no --ignore-signal",
      () => {
        writeFileSync(
          join(deployState.binDir, "env"),
          [
            "#!/bin/bash",
            'for a; do [[ $a != --ignore-signal* ]] || { echo "env: unrecognized option $a" >&2; exit 125; }; done',
            'exec /usr/bin/env "$@"',
            "",
          ].join("\n"),
        );
        chmodSync(join(deployState.binDir, "env"), 0o755);
        const run = deploy();

        expectStatus(run, 1);
        expect(lastLine(run)).toBe(
          "ERROR: GNU coreutils 8.31 or later is required (env --ignore-signal). Nothing changed.",
        );
        expect(run.calls).toEqual([]);
        expect(existsSync(join(deployState.appDir, "deploy-logs"))).toBe(false);
      },
      TEST_TIMEOUT_MS,
    );
  });
});
