import { describe, expect, it } from "vitest";
import {
  MIGRATE_RUN,
  REPO,
  TEST_TIMEOUT_MS,
  deploy,
  expectStatus,
  lastLine,
  setState,
  setupDeployAppHooks,
  upCalls,
  type Run,
} from "./deployAppHarness.js";

describe.skipIf(process.platform !== "linux")(".github/scripts/deploy-app.sh (postgres)", () => {
  setupDeployAppHooks();

  describe("a Postgres major change", () => {
    const VOLUME = "email-to-telegram-pgdata18";
    const UPGRADE = {
      STUB_IMAGES: `${REPO}:v1.1.0 postgres:18-alpine`,
      STUB_PG_MAJOR: "16",
      STUB_PGVOL: VOLUME,
      STUB_OLD_STATE: "exited",
    };
    // The copy is in place and marked; the app stopped before it was taken.
    const MOVED = {
      ...UPGRADE,
      STUB_VOLUME: VOLUME,
      STUB_MARK: "complete 2026-12-06T12:00:00.000000001Z etgproj",
    };
    // Back to 16: the older release's Compose-managed volume.
    const DOWN = {
      STUB_IMAGES: `${REPO}:v1.1.0 postgres:16-alpine`,
      STUB_PG_MAJOR: "18",
      STUB_PGKEY: "pgdata",
      STUB_PGVOL: "etgproj_pgdata",
      STUB_VOLUME: "etgproj_pgdata",
      STUB_OLD_STATE: "exited",
    };
    const pulled = (run: Run): boolean => run.calls.some((call) => / pull app$/.test(call));
    const dbUp = (run: Run): string[] =>
      run.calls.filter((call) => / up -d --wait --(no|force)-recreate postgres$/.test(call));
    const ranContainer = (run: Run): boolean => run.calls.some((call) => / docker run /.test(call));
    const refused = (run: Run, message: string): void => {
      expectStatus(run, 1);
      expect(run.out).toContain(message);
      expect(dbUp(run)).toEqual([]);
      expect(upCalls(run)).toEqual([]);
    };
    const refusedBeforePull = (run: Run, message: string): void => {
      refused(run, message);
      expect(pulled(run)).toBe(false);
      // A docker run -v would have created a missing volume.
      expect(ranContainer(run)).toBe(false);
    };

    it(
      "changes nothing when the new major's volume does not exist",
      () => {
        refusedBeforePull(
          deploy(UPGRADE),
          `this release moves Postgres from 16 to 18 and volume ${VOLUME} does not exist.`,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "changes nothing while the app runs on the old database",
      () => {
        refusedBeforePull(
          deploy({ ...MOVED, STUB_OLD_STATE: "running" }),
          "the app is running on the Postgres 16 database",
        );
      },
      TEST_TIMEOUT_MS,
    );

    it.each([
      ["no completed copy", "none", `volume ${VOLUME} holds no copy marked complete`],
      ["a partial copy", "partial", `volume ${VOLUME} holds a partial copy`],
      [
        "another project's copy",
        "complete 2026-12-06T12:00:00Z otherproj",
        `volume ${VOLUME} holds a copy of compose project otherproj, not etgproj`,
      ],
      [
        "an unreadable copy time",
        "complete garbage etgproj",
        "cannot read the copy time 'garbage'",
      ],
    ])(
      "replaces nothing when the volume holds %s",
      (_name, mark, message) => {
        refused(deploy({ ...MOVED, STUB_MARK: mark }), message);
      },
      TEST_TIMEOUT_MS,
    );

    it.each([
      ["after the copy", "2026-12-06T13:00:00.5Z"],
      ["in the nanosecond of the copy", "2026-12-06T12:00:00.000000001Z"],
    ])(
      "replaces nothing when the app started on the old database %s",
      (_name, started) => {
        refused(
          deploy({ ...MOVED, STUB_OLD_STARTED: started }),
          `the app ran on the older database after the copy in ${VOLUME}`,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "recreates the database on the copy before migrating",
      () => {
        const run = deploy(MOVED);

        expectStatus(run, 0);
        expect(run.out).toContain(
          `Postgres 16 -> 18: ${VOLUME} holds the copy taken at 2026-12-06T12:00:00.000000001Z`,
        );
        expect(dbUp(run)).toEqual([
          expect.stringMatching(/ up -d --wait --force-recreate postgres$/),
        ]);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "says the database went back when the new release is rolled back after the move",
      () => {
        const run = deploy({ ...MOVED, STUB_UP: "fail" });

        expect(lastLine(run)).toContain(
          `Postgres is back on the 16 database; ${VOLUME} keeps what the new release wrote while it ran`,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "goes back to the older major's own volume",
      () => {
        const run = deploy(DOWN);

        expectStatus(run, 0);
        expect(run.out).toContain(
          "Postgres 18 -> 16: back to the older release's database etgproj_pgdata",
        );
        expect(dbUp(run)).toEqual([
          expect.stringMatching(/ up -d --wait --force-recreate postgres$/),
        ]);
        expect(ranContainer(run)).toBe(false);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "does not go back when the older volume is gone",
      () => {
        refusedBeforePull(
          deploy({ ...DOWN, STUB_VOLUME: "" }),
          "this release goes back to Postgres 16 and its volume etgproj_pgdata does not exist",
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "does not go back under a running app",
      () => {
        refusedBeforePull(
          deploy({ ...DOWN, STUB_OLD_STATE: "running" }),
          "this release goes back to Postgres 16 and the app is running on the Postgres 18 database",
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "keeps the running database when the major stays the same",
      () => {
        const run = deploy({ ...MOVED, STUB_PG_MAJOR: "18" });

        expectStatus(run, 0);
        expect(dbUp(run)).toEqual([expect.stringMatching(/ up -d --wait --no-recreate postgres$/)]);
        expect(ranContainer(run)).toBe(false);
      },
      TEST_TIMEOUT_MS,
    );

    it.each([
      ["absent", { ...UPGRADE, STUB_PG_MAJOR: "" }],
      ["complete", { ...MOVED, STUB_PG_MAJOR: "" }],
    ])(
      "leaves a missing database to Compose when its volume is %s",
      (_name, env) => {
        const run = deploy(env);
        expectStatus(run, 0);
        expect(dbUp(run)).toEqual([expect.stringMatching(/ --no-recreate postgres$/)]);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "refuses a partial copy even with no database container",
      () => {
        refused(
          deploy({ ...MOVED, STUB_PG_MAJOR: "", STUB_MARK: "partial" }),
          `volume ${VOLUME} holds a partial copy`,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "accepts the copy when the app container was created but never started",
      () => {
        const run = deploy({
          ...MOVED,
          STUB_OLD_STATE: "created",
          STUB_OLD_STARTED: "0001-01-01T00:00:00Z",
        });

        expectStatus(run, 0);
        expect(dbUp(run)).toEqual([
          expect.stringMatching(/ up -d --wait --force-recreate postgres$/),
        ]);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "refuses a volume made by hand while the older release's database exists",
      () => {
        refused(
          deploy({
            ...MOVED,
            STUB_PG_MAJOR: "",
            STUB_MARK: "none",
            STUB_VOLUME: `${VOLUME} etgproj_pgdata`,
          }),
          `volume ${VOLUME} holds no copy from pg-major-upgrade.sh while the older release's database is in etgproj_pgdata`,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "keeps the resolved config and the database's environment out of the trace",
      () => {
        // Bash turns on xtrace from SHELLOPTS in its environment.
        const run = deploy({ ...MOVED, STUB_UP: "fail", SHELLOPTS: "xtrace" });

        expect(run.out).toContain("+ read -r project_name pg_volume");
        expect(run.out).not.toContain("config-canary-value");
        expect(run.calls.join("\n")).not.toMatch(/inspect --format '\{\{range \.Config\.Env\}\} /);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "puts the older database back when the migration fails after the move",
      () => {
        const run = deploy({ ...MOVED, STUB_MIGRATE: "fail" });

        expectStatus(run, 1);
        expect(dbUp(run)).toEqual([
          expect.stringMatching(/ up -d --wait --force-recreate postgres$/),
          expect.stringMatching(/ up -d --wait --force-recreate postgres$/),
        ]);
        expect(lastLine(run)).toContain(
          `the app stays stopped for the Postgres 16 -> 18 move: once the cause is fixed deploy again, or go back with docker compose --env-file .env start app (and remove ${VOLUME} before copying again); the database is back on the previous release's volume`,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "says how to put the older database back when that fails too",
      () => {
        const run = deploy({ ...MOVED, STUB_MIGRATE: "fail", STUB_DB_UP: "fail-second" });

        expectStatus(run, 1);
        expect(lastLine(run)).toContain(
          "the database was recreated for the Postgres 16 -> 18 move: to run the previous release's database again, docker compose --env-file .env up -d --force-recreate postgres",
        );
        expect(lastLine(run)).not.toContain("start app");
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "marks the copy deployed once the database runs on it",
      () => {
        const run = deploy(MOVED);

        expectStatus(run, 0);
        expect(run.calls.join("\n")).toMatch(
          / docker run .* -v email-to-telegram-pgdata18:\/v .*touch \/v\/etg-upgrade-deployed/,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "says the app stays stopped when the move-up deploy fails before the swap",
      () => {
        const run = deploy({ ...MOVED, STUB_PULL: "fail" });

        expectStatus(run, 1);
        expect(lastLine(run)).toContain(
          `pull failed or timed out; nothing changed Note: the app stays stopped for the Postgres 16 -> 18 move`,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it.each([
      [
        "a never-deployed copy and no app container",
        { STUB_MARK: "complete 2026-12-06T12:00:00Z etgproj", absent: true },
        "holds a copy that was never deployed",
      ],
      [
        "a never-deployed copy and an app started after it",
        {
          STUB_MARK: "complete 2026-12-06T12:00:00Z etgproj",
          STUB_OLD_STARTED: "2026-12-06T13:00:00Z",
          absent: false,
        },
        "the app ran on the older database after the copy",
      ],
    ])(
      "with no database container and the older volume present, refuses %s",
      (_name, { absent, ...env }, message) => {
        if (absent) setState({ oldApp: false });
        refused(
          deploy({ ...MOVED, STUB_PG_MAJOR: "", STUB_VOLUME: `${VOLUME} etgproj_pgdata`, ...env }),
          message,
        );
      },
      TEST_TIMEOUT_MS,
    );

    it.each([
      ["a deployed copy", { STUB_MARK: "deployed 2026-12-06T12:00:00Z etgproj", absent: true }],
      [
        "a copy the stopped app predates",
        { STUB_MARK: "complete 2026-12-06T12:00:00Z etgproj", absent: false },
      ],
    ])(
      "with no database container and the older volume present, accepts %s",
      (_name, { absent, ...env }) => {
        if (absent) setState({ oldApp: false });
        const run = deploy({
          ...MOVED,
          STUB_PG_MAJOR: "",
          STUB_VOLUME: `${VOLUME} etgproj_pgdata`,
          ...env,
        });

        expectStatus(run, 0);
        expect(dbUp(run)).toEqual([expect.stringMatching(/ --no-recreate postgres$/)]);
      },
      TEST_TIMEOUT_MS,
    );
  });

  describe("the database before the migration", () => {
    it(
      "replaces nothing when the database does not start",
      () => {
        const run = deploy({ STUB_DB_UP: "fail" });

        expectStatus(run, 1);
        expect(run.calls.some((call) => call.endsWith(MIGRATE_RUN))).toBe(false);
        expect(upCalls(run)).toEqual([]);
        expect(run.out).toContain("migration: not run: the database did not start");
        expect(lastLine(run)).toBe(
          "the database did not start (exit 1). Nothing was replaced; the running app keeps serving.",
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "counts the database wait in the migrate bound",
      () => {
        const run = deploy({ STUB_DB_UP: "hang" });

        expectStatus(run, 1);
        expect(run.calls.some((call) => call.endsWith(MIGRATE_RUN))).toBe(false);
        expect(lastLine(run)).toBe(
          "the database was not healthy within 1s. Nothing was replaced; the running app keeps serving.",
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "does not claim a running app when there is none",
      () => {
        setState({ oldApp: false });
        const run = deploy({ STUB_MIGRATE: "fail" });

        expect(lastLine(run)).toBe(
          "migration failed (exit 3). Nothing was replaced; no app was running before this deploy.",
        );
      },
      TEST_TIMEOUT_MS,
    );
  });
});
