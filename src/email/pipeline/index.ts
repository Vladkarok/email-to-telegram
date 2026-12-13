/**
 * Inbound email pipeline — public surface.
 *
 * Re-exports all types and stage functions so that consumers can import
 * from "./pipeline/index.js" (or the pipeline.ts shim) without knowing
 * the internal file layout.
 */
export type {
  Db,
  PipelineInput,
  PipelineResult,
  QueueRejection,
  QueuedInboundEmail,
  QueueInboundResult,
} from "./types.js";
export { queueInboundEmail } from "../inboundAdmission/queue.js";
export { deliverQueuedEmail } from "./deliver.js";
export type { DeliverySettings } from "../deliverySettings.js";
