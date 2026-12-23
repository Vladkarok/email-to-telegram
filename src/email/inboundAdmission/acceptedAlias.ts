import type { EmailAddress } from "../../db/schema.js";
import type { PendingRawEmailMeta } from "../../storage/disk.js";

/** Which alias a stored mail was accepted for, as its pending metadata says. */
export type AcceptedFor = Partial<Pick<PendingRawEmailMeta, "aliasId" | "ownerId" | "createdAt">>;

/**
 * Whether `alias`, which the mail's address resolves to now, is the one the
 * mail was accepted for. An address can be given to another owner while its
 * mail waits. Metadata written up to v1.19.0 names no alias; the alias then
 * has to be older than the metadata, and without a readable date it is not.
 */
export function isAcceptedAlias(
  alias: Pick<EmailAddress, "id" | "createdBy" | "createdAt">,
  { aliasId, ownerId, createdAt }: AcceptedFor,
): boolean {
  if (aliasId == null && ownerId == null) {
    return alias.createdAt.getTime() < Date.parse(createdAt ?? "");
  }
  return alias.id === aliasId && alias.createdBy.toString() === ownerId;
}
