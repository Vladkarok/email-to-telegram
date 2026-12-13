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

export async function processInboundEmail(
  db: Db,
  api: Api | null,
  input: PipelineInput,
  settings: DeliverySettings,
): Promise<PipelineResult> {
  const queued = await queueInboundEmail(db, input);
  if (!queued.queued) {
    return queued.result;
  }
  return deliverQueuedEmail(db, api, queued.job, settings);
}
