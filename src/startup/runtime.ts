import { cacheStartupConfig, loadConfig, type AppConfig } from "../config.js";
import { applyPlanLimitOverrides } from "../billing/plans.js";
import { deliverySettingsFromConfig, type DeliverySettings } from "../email/deliverySettings.js";

/**
 * Loads config and makes PLAN_LIMITS effective in the same step, so nothing
 * that runs after startup (operator commands included) can see the code
 * defaults instead of the operator's overrides. The result is cached for
 * `getConfig()`, so runtime handlers never re-parse the environment.
 */
export function loadStartupConfig(): AppConfig {
  const config = loadConfig();
  applyPlanLimitOverrides(config.planLimitOverrides);
  cacheStartupConfig(config);
  return config;
}

export function buildRetryWorkerOptions(
  config: Pick<AppConfig, keyof DeliverySettings | "rawEmailDir">,
): { settings: DeliverySettings; rawEmailDir: string } {
  return { settings: deliverySettingsFromConfig(config), rawEmailDir: config.rawEmailDir };
}
