import { loadConfig, type AppConfig } from "../config.js";
import { applyPlanLimitOverrides } from "../billing/plans.js";
import { deliverySettingsFromConfig, type DeliverySettings } from "../email/deliverySettings.js";

/**
 * Loads config and makes PLAN_LIMITS effective in the same step, so nothing
 * that runs after startup (operator commands included) can see the code
 * defaults instead of the operator's overrides.
 */
export function loadStartupConfig(): AppConfig {
  const config = loadConfig();
  applyPlanLimitOverrides(config.planLimitOverrides);
  return config;
}

/**
 * Pending updates are never dropped, the first start included: updates sent
 * while no process was polling (a deploy, a restart) are handled after start,
 * within Telegram's 24-h retention.
 */
export function nextPollingStartOptions(_isInitialPollingStart: boolean): {
  dropPendingUpdates: boolean;
  nextIsInitialPollingStart: boolean;
} {
  return {
    dropPendingUpdates: false,
    nextIsInitialPollingStart: false,
  };
}

export function buildRetryWorkerOptions(
  config: Pick<AppConfig, keyof DeliverySettings | "rawEmailDir">,
): { settings: DeliverySettings; rawEmailDir: string } {
  return { settings: deliverySettingsFromConfig(config), rawEmailDir: config.rawEmailDir };
}
