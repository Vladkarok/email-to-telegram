import type { AppConfig } from "../config.js";

/**
 * The operator settings a delivery reads: link base and lifetimes, where
 * attachments are stored, and the rich-message switch. The first attempt
 * (pipeline/deliver.ts), the retry worker and raw recovery (retry.ts) all
 * take this one bundle.
 */
export interface DeliverySettings {
  /** Public base URL for download and view links, e.g. https://mail.example.com */
  publicBaseUrl: string;
  /** Directory where attachment files are stored. */
  attachmentDir: string;
  /** Attachment download link TTL in hours. */
  attachmentTtlHours: number;
  /** Raw email retention window in hours; privacy-mode links must not outlive it. */
  rawEmailTtlHours: number;
  /** Runtime switch for Telegram Rich Messages. */
  telegramRichMessagesEnabled: boolean;
}

export function deliverySettingsFromConfig(
  config: Pick<AppConfig, keyof DeliverySettings>,
): DeliverySettings {
  return {
    publicBaseUrl: config.publicBaseUrl,
    attachmentDir: config.attachmentDir,
    attachmentTtlHours: config.attachmentTtlHours,
    rawEmailTtlHours: config.rawEmailTtlHours,
    telegramRichMessagesEnabled: config.telegramRichMessagesEnabled,
  };
}
