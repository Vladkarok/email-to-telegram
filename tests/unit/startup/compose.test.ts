import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../../..");
const STANDALONE = "docs/examples/docker-compose.standalone.yml";

/** The `app:` service block of a compose file, up to the next service. */
function appService(file: string): string {
  const text = readFileSync(join(ROOT, file), "utf8");
  const match = /\n {2}app:\n([\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|\n[a-z]|$)/.exec(text);
  if (!match) throw new Error(`no app service in ${file}`);
  return match[1];
}

describe.each(["docker-compose.yml", STANDALONE])("%s app service", (file) => {
  it("runs behind Docker's init, so a stop signal during startup ends the app at once", () => {
    expect(appService(file)).toMatch(/^ {4}init: true$/m);
  });

  it("gives the 25-s shutdown deadline a 30-s grace period", () => {
    expect(appService(file)).toMatch(/^ {4}stop_grace_period: 30s$/m);
  });
});

/** Every `docker compose ... -f <standalone file> ...` command in a document. */
function standaloneCommands(file: string): string[] {
  return readFileSync(join(ROOT, file), "utf8")
    .replace(/\\\n#?\s*/g, " ")
    .split("\n")
    .flatMap((line) => line.match(/docker compose [^`]*/g) ?? [])
    .filter((command) => command.includes(STANDALONE));
}

describe("the standalone compose file and .env", () => {
  const readmes = readdirSync(ROOT).filter((name) => /^README.*\.md$/.test(name));

  it("requires POSTGRES_PASSWORD instead of passing an empty one to Postgres", () => {
    expect(readFileSync(join(ROOT, STANDALONE), "utf8")).toMatch(
      /^ {6}POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD:\?[^}]+\}$/m,
    );
  });

  // Compose looks for .env next to the compose file, not in the repository root.
  it.each([...readmes, STANDALONE])("%s passes --env-file .env in every command", (file) => {
    for (const command of standaloneCommands(file)) {
      expect(command).toContain(`docker compose --env-file .env -f ${STANDALONE} `);
    }
  });

  it("finds the documented commands", () => {
    expect(standaloneCommands("README.md").length).toBeGreaterThan(0);
    expect(standaloneCommands(STANDALONE).length).toBeGreaterThan(0);
  });
});

const hasCompose = spawnSync("docker", ["compose", "version"], { timeout: 10_000 }).status === 0;

describe.skipIf(!hasCompose)("docker compose config on the standalone file", () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "etg-standalone-"));
    mkdirSync(join(dir, dirname(STANDALONE)), { recursive: true });
    copyFileSync(join(ROOT, STANDALONE), join(dir, STANDALONE));
    writeFileSync(join(dir, ".env"), "POSTGRES_PASSWORD=from-env-file\n");
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function config(options: string[], extraEnv: Record<string, string> = {}) {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^(POSTGRES_|PGDATA_|COMPOSE_)/.test(name)),
    );
    return spawnSync("docker", ["compose", ...options, "config"], {
      cwd: dir,
      env: { ...env, ...extraEnv },
      encoding: "utf8",
      timeout: 20_000,
    });
  }

  it("reads the password from the repository root's .env with --env-file", () => {
    const run = config(["--env-file", ".env", "-f", STANDALONE]);
    expect(run.status, run.stderr).toBe(0);
    // In both the app (env_file) and the postgres service.
    expect(run.stdout.match(/POSTGRES_PASSWORD: from-env-file$/gm)).toHaveLength(2);
  }, 30_000);

  // How the documented scripts/pg-major-upgrade.sh command selects the file.
  it("reads that .env without --env-file when COMPOSE_FILE names the file", () => {
    const run = config([], { COMPOSE_FILE: STANDALONE });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.match(/POSTGRES_PASSWORD: from-env-file$/gm)).toHaveLength(2);
  }, 30_000);

  it("fails without --env-file, naming the variable", () => {
    const run = config(["-f", STANDALONE]);
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("POSTGRES_PASSWORD must be set");
  }, 30_000);
});
