/**
 * Queue + deliver in one call, for tests that drive the inbound pipeline end
 * to end. Production never runs the two stages back to back: the HTTP route
 * queues and acknowledges the Worker first, then delivers (see raw.ts).
 */
import type { Api } from "grammy";
import {
  deliverQueuedEmail,
  queueInboundEmail,
  type Db,
  type DeliverySettings,
  type PipelineInput,
  type PipelineResult,
} from "../../src/email/pipeline.js";

/** The alias the pipeline tests mock. */
export const ACCEPTED_FOR = { aliasId: "alias-uuid-1", ownerId: "1" };

export async function processInboundEmail(
  db: Db,
  api: Api | null,
  input: Omit<PipelineInput, "acceptedFor">,
  settings: DeliverySettings,
): Promise<PipelineResult> {
  const queued = await queueInboundEmail(db, { ...input, acceptedFor: ACCEPTED_FOR });
  if (!queued.queued) {
    return queued.result;
  }
  return deliverQueuedEmail(db, api, queued.job, settings);
}
