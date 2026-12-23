/**
 * Scenario: mail that was stored but not queued yet belongs to the alias and
 * owner it was accepted for. It is delivered to them only, it goes with the
 * account when that is erased, and recovery leaves it alone while the request
 * that stored it is still running.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema.js";
import { hasTestDatabase, waitForAdvisoryLockWaiters } from "../helpers/pgTestDb.js";
import {
  deleteHostedUser,
  getDb,
  getPlanDefinition,
  markBotHealthy,
  softDeleteAliasWithCas,
} from "./entrypoints.js";
import {
  ALIAS_ADDRESS,
  ALIAS_CHAT,
  ALLOWED_DOMAIN,
  ALLOWED_SENDER,
  HOSTED_DOMAIN,
  LOCAL_PART,
  OWNER,
  SCENARIO_TEST_TIMEOUT_MS,
  envelopeFor,
  useScenarioHarness,
} from "./harness.js";
import { buildMail } from "./mail.js";

const OTHER_OWNER = 7_002n;

type Metadata = Record<string, unknown>;

describe.skipIf(!hasTestDatabase)(
  "scenario: pending mail",
  { timeout: SCENARIO_TEST_TIMEOUT_MS },
  () => {
    const h = useScenarioHarness();
    const envelope = envelopeFor(ALLOWED_SENDER);

    async function send(localPart = LOCAL_PART): Promise<number> {
      const mail = await buildMail({
        from: ALLOWED_SENDER,
        to: ALIAS_ADDRESS,
        subject: "Kept for later",
        text: "This mail waits for a free slot.",
        signAs: ALLOWED_DOMAIN,
      });
      return (await h.raw(mail, { ...envelope, localPart })).statusCode;
    }

    /** Sends a mail over the alias's hourly cap; returns its .eml, relative to the raw directory. */
    async function defer(aliasId: string, localPart = LOCAL_PART): Promise<string> {
      const before = await h.rawFiles();
      await h.seedRecentDeliveries(aliasId, getPlanDefinition("free").limits.aliasEmailsPerHour);
      expect(await send(localPart)).toBe(202);
      await h.query("delete from delivery_logs");
      const added = (await h.rawFiles()).filter((file) => !before.includes(file));
      expect(added).toHaveLength(2);
      return added[0];
    }

    async function editMetadata(eml: string, edit: (meta: Metadata) => Metadata): Promise<void> {
      const path = join(h.rawEmailDir, `${eml}.pending.json`);
      const meta = JSON.parse(await readFile(path, "utf8")) as Metadata;
      await writeFile(path, JSON.stringify(edit(meta)));
    }

    const minutesAgo = (minutes: number): string =>
      new Date(Date.now() - minutes * 60_000).toISOString();
    const aged = (meta: Metadata): Metadata => ({ ...meta, createdAt: minutesAgo(3) });
    /** As v1.19.0 wrote it. */
    const unbound = (meta: Metadata): Metadata => ({
      ...meta,
      aliasId: undefined,
      ownerId: undefined,
    });

    async function recover(): Promise<void> {
      markBotHealthy();
      await h.runRetryWorker();
      await h.waitForSettledDeliveries();
    }

    /** Another user's alias, with the allow rule the first one has. */
    async function seedOtherAlias(localPart = LOCAL_PART): Promise<string> {
      await h.query("insert into users (id, is_allowed, locale) values ($1, true, 'en')", [
        OTHER_OWNER.toString(),
      ]);
      const [alias] = await h.query<{ id: string }>(
        `insert into email_addresses (local_part, full_address, domain_id, chat_id, created_by, status)
         select $1, $2, id, $3, $3, 'active' from inbound_domains returning id`,
        [localPart, `${localPart}@${HOSTED_DOMAIN}`, OTHER_OWNER.toString()],
      );
      await h.query(
        "insert into allow_rules (email_address_id, match_type, match_value) values ($1, 'domain', $2)",
        [alias.id, ALLOWED_DOMAIN],
      );
      return alias.id;
    }

    async function expectNothingDelivered(): Promise<void> {
      expect(await h.deliveryLogs()).toEqual([]);
      expect(await h.query("select * from user_usage_months")).toEqual([]);
      expect(await h.query("select * from user_quota_notifications")).toEqual([]);
      expect(h.telegram.calls).toEqual([]);
    }

    it("is discarded, not delivered to the address's next owner", async () => {
      const eml = await defer((await h.seedAlias()).id);
      await editMetadata(eml, aged);
      // Another directory: the erasure leaves the files to recovery.
      await deleteHostedUser(getDb(), OWNER, join(h.rawEmailDir, "elsewhere"));
      await seedOtherAlias();

      await recover();

      await expectNothingDelivered();
      expect(await h.rawFiles()).toEqual([]);
    });

    it("counts as a first mail when it came in while the alias waited for one", async () => {
      const aliasId = (await h.seedAlias({ allow: [] })).id;
      await h.query(
        "insert into alias_activation (alias_id, accept_first_until) values ($1, now() + interval '1 minute')",
        [aliasId],
      );
      await editMetadata(await defer(aliasId), aged);
      await h.query("update alias_activation set accept_first_until = now() - interval '1 minute'");

      await recover();

      expect(await h.deliveryLogs()).toMatchObject([{ final_status: "delivered" }]);
      expect(await h.query("select first_mail_sender from delivery_logs")).toEqual([
        { first_mail_sender: ALLOWED_DOMAIN },
      ]);
    });

    it("is erased with its owner's account, and only then", async () => {
      const aliasId = (await h.seedAlias()).id;
      await defer(aliasId);
      await editMetadata(await defer(aliasId), unbound);
      const otherEml = await defer(await seedOtherAlias("other"), "other");

      expect(await deleteHostedUser(getDb(), OWNER, h.rawEmailDir)).toEqual({
        deleted: true,
        rawEmailFiles: 2,
        attachmentFiles: 0,
        failedFileDeletes: [],
      });

      expect(await h.rawFiles()).toEqual([otherEml, `${otherEml}.pending.json`]);
    });

    it("without a stored alias is erased when the alias's domain is not active", async () => {
      await editMetadata(await defer((await h.seedAlias()).id), unbound);
      await h.query("update inbound_domains set status = 'disabled'");

      expect(await deleteHostedUser(getDb(), OWNER, h.rawEmailDir)).toMatchObject({
        rawEmailFiles: 1,
        failedFileDeletes: [],
      });
      expect(await h.rawFiles()).toEqual([]);
    });

    it("without a stored alias is erased with whoever had the address when it came", async () => {
      const aliasId = (await h.seedAlias()).id;
      await editMetadata(await defer(aliasId, "InBox"), unbound);
      await softDeleteAliasWithCas(getDb(), { aliasId, expectedVersion: 0 });
      const otherEml = await defer(await seedOtherAlias());
      await editMetadata(otherEml, unbound);
      // A chat migration touches soft-deleted aliases too.
      await h.query("update email_addresses set updated_at = now() where id = $1", [aliasId]);

      expect(await deleteHostedUser(getDb(), OWNER, h.rawEmailDir)).toMatchObject({
        rawEmailFiles: 1,
        failedFileDeletes: [],
      });
      expect(await h.rawFiles()).toEqual([otherEml, `${otherEml}.pending.json`]);
    });

    it("is reported and kept by an erasure that cannot tell whose it is", async () => {
      await defer((await h.seedAlias()).id);
      const dir = join(h.rawEmailDir, "2026-01-01");
      await mkdir(dir, { recursive: true });
      const metadata = (name: string, edit: Metadata): string =>
        JSON.stringify({
          rawEmailPath: join(dir, `${name}.eml`),
          localPart: LOCAL_PART,
          recipientDomain: HOSTED_DOMAIN,
          createdAt: minutesAgo(3),
          ...edit,
        });
      const owner = OWNER.toString();
      const contents = {
        "bad-time.eml.pending.json": metadata("bad-time", { createdAt: "not a date" }),
        "bad-day.eml.pending.json": metadata("bad-day", {
          createdAt: `${new Date().getUTCFullYear() + 1}-02-30T12:00:00.000Z`,
        }),
        "blank-alias.eml.pending.json": metadata("blank-alias", { aliasId: "", ownerId: owner }),
        "broken.eml.pending.json": "{not json",
        "empty.eml.pending.json": "null",
        "no-alias.eml.pending.json": metadata("no-alias", { ownerId: owner }),
        "no-domain.eml.pending.json": metadata("no-domain", { recipientDomain: null }),
        "no-owner.eml.pending.json": metadata("no-owner", { aliasId: "a" }),
        "no-time.eml.pending.json": metadata("no-time", { createdAt: undefined }),
        "numeric-owner.eml.pending.json": metadata("numeric-owner", {
          aliasId: "a",
          ownerId: Number(OWNER),
        }),
        "unsearchable.eml.pending.json": metadata("unsearchable", { localPart: "in\0box" }),
      };
      for (const [name, text] of Object.entries(contents)) await writeFile(join(dir, name), text);

      const result = await deleteHostedUser(getDb(), OWNER, h.rawEmailDir);

      expect(result).toMatchObject({ deleted: true, rawEmailFiles: 1 });
      const names = Object.keys(contents).sort();
      expect(result.failedFileDeletes.sort()).toEqual(names.map((name) => join(dir, name)));
      expect(await h.rawFiles()).toEqual(names.map((name) => join("2026-01-01", name)));
      expect(await h.query("select id from users")).toEqual([]);
    });

    it.each([
      ["with", (meta: Metadata) => meta],
      ["without", unbound],
    ])("%s a stored alias is kept when other metadata names its file", async (_, edit) => {
      const ownEml = await defer((await h.seedAlias()).id);
      const otherEml = await defer(await seedOtherAlias("other"), "other");
      await editMetadata(ownEml, (meta) => ({
        ...edit(meta),
        rawEmailPath: join(h.rawEmailDir, otherEml),
      }));

      const result = await deleteHostedUser(getDb(), OWNER, h.rawEmailDir);

      expect(result).toMatchObject({
        deleted: true,
        rawEmailFiles: 0,
        failedFileDeletes: [join(h.rawEmailDir, `${ownEml}.pending.json`)],
      });
      expect(await h.rawFiles()).toEqual(
        [ownEml, otherEml].flatMap((eml) => [eml, `${eml}.pending.json`]).sort(),
      );
    });

    it("is erased from where its metadata lies, however the path is written", async () => {
      const eml = await defer((await h.seedAlias()).id);
      await editMetadata(eml, (meta) => ({
        ...meta,
        rawEmailPath: `${h.rawEmailDir}/missing/../${eml}`,
      }));

      expect(await deleteHostedUser(getDb(), OWNER, h.rawEmailDir)).toMatchObject({
        rawEmailFiles: 1,
        failedFileDeletes: [],
      });
      expect(await h.rawFiles()).toEqual([]);
    });

    it("is discarded when the account is erased while its request is running", async () => {
      await h.seedAlias();
      const holder = await h.pg.client();
      try {
        // A session lock, which the erasure on the same connection passes and
        // the live request waits for.
        await holder.query("select pg_advisory_lock($1)", [OWNER.toString()]);
        const status = send();
        await waitForAdvisoryLockWaiters(holder, 1);
        await deleteHostedUser(drizzle(holder, { schema }), OWNER, h.rawEmailDir);
        await seedOtherAlias();
        await holder.query("select pg_advisory_unlock($1)", [OWNER.toString()]);
        expect(await status).toBe(202);
      } finally {
        await holder.end();
      }

      await expectNothingDelivered();
      expect(await h.rawFiles()).toEqual([]);
    });

    it("is left alone by recovery while its request is running", async () => {
      await h.seedAlias();
      const holder = await h.pg.client();
      try {
        await holder.query("select pg_advisory_lock($1)", [OWNER.toString()]);
        const status = send();
        await waitForAdvisoryLockWaiters(holder, 1);
        const files = await h.rawFiles();
        expect(files).toHaveLength(2);
        await editMetadata(files[0], aged);

        await recover();
        expect(await h.rawFiles()).toEqual(files);
        expect(await h.deliveryLogs()).toEqual([]);

        await holder.query("select pg_advisory_unlock($1)", [OWNER.toString()]);
        expect(await status).toBe(202);
        await h.waitForSettledDeliveries();
        expect(await h.rawFiles()).toEqual([files[0]]);
        expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(1);
      } finally {
        await holder.end();
      }
    });

    it("without a stored alias is delivered to an alias older than itself", async () => {
      const { id } = await h.seedAlias();
      await h.query("update email_addresses set created_at = now() - interval '1 hour'");
      await editMetadata(await defer(id), (meta) => aged(unbound(meta)));

      await recover();

      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(1);
      expect((await h.usage()).delivered).toBe(1);
    });

    it("without a stored alias is discarded for an alias younger than itself", async () => {
      await editMetadata(await defer((await h.seedAlias()).id), (meta) => aged(unbound(meta)));

      await recover();

      await expectNothingDelivered();
      expect(await h.rawFiles()).toEqual([]);
    });
  },
);
