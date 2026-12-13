import {
  MANUAL_SUBSCRIPTION_STATUSES,
  parseManualPlanCode,
  parseManualSubscriptionStatus,
  parsePaidThroughDate,
  type ManualSubscriptionStatus,
} from "./billing/manual.js";
import { PLAN_CODES, type PlanCode } from "./billing/plans.js";

export interface StartupOptions {
  migrateOnly: boolean;
  rewrapStorageKeys: boolean;
  backfillStorageEncryption: boolean;
  hostedExportUserId: string | null;
  hostedExportOutputPath: string | null;
  hostedDeleteUserId: string | null;
  hostedSetUserPlanTelegramUserId: string | null;
  manualPlanCode: PlanCode | null;
  manualSubscriptionStatus: ManualSubscriptionStatus | null;
  manualPaidThroughAt: Date | null;
  manualPaymentReference: string | null;
  manualNote: string | null;
  warnings: string[];
}

const PAID_THROUGH_BACKFILL_DAYS = 7;

const booleanOperationFlags = new Set([
  "--migrate-only",
  "--rewrap-storage-keys",
  "--backfill-storage-encryption",
]);

const valuedOperationFlags = new Set([
  "--hosted-export-user",
  "--hosted-delete-user",
  "--hosted-set-user-plan",
]);

const valuedAuxFlags = new Set([
  "--hosted-export-output",
  "--plan",
  "--status",
  "--paid-through",
  "--manual-payment-reference",
  "--note",
]);

function defaultOptions(): StartupOptions {
  return {
    migrateOnly: false,
    rewrapStorageKeys: false,
    backfillStorageEncryption: false,
    hostedExportUserId: null,
    hostedExportOutputPath: null,
    hostedDeleteUserId: null,
    hostedSetUserPlanTelegramUserId: null,
    manualPlanCode: null,
    manualSubscriptionStatus: null,
    manualPaidThroughAt: null,
    manualPaymentReference: null,
    manualNote: null,
    warnings: [],
  };
}

function ensureNumericUserId(value: string, flag: string): void {
  if (!/^-?\d+$/.test(value)) {
    throw new Error(`${flag} must be a numeric Telegram user id`);
  }
}

export function parseStartupOptions(argv: readonly string[]): StartupOptions {
  const options = defaultOptions();
  const operationFlags: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (booleanOperationFlags.has(arg)) {
      operationFlags.push(arg);
      switch (arg) {
        case "--migrate-only":
          options.migrateOnly = true;
          break;
        case "--rewrap-storage-keys":
          options.rewrapStorageKeys = true;
          break;
        case "--backfill-storage-encryption":
          options.backfillStorageEncryption = true;
          break;
      }
      continue;
    }

    if (valuedOperationFlags.has(arg) || valuedAuxFlags.has(arg)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Missing value for CLI argument: ${arg}`);
      }
      index += 1;

      switch (arg) {
        case "--hosted-export-user":
          if (options.hostedExportUserId) {
            throw new Error("CLI argument cannot be repeated: --hosted-export-user");
          }
          ensureNumericUserId(value, "--hosted-export-user");
          options.hostedExportUserId = value;
          operationFlags.push(arg);
          break;
        case "--hosted-export-output":
          if (options.hostedExportOutputPath) {
            throw new Error("CLI argument cannot be repeated: --hosted-export-output");
          }
          options.hostedExportOutputPath = value;
          break;
        case "--hosted-delete-user":
          if (options.hostedDeleteUserId) {
            throw new Error("CLI argument cannot be repeated: --hosted-delete-user");
          }
          ensureNumericUserId(value, "--hosted-delete-user");
          options.hostedDeleteUserId = value;
          operationFlags.push(arg);
          break;
        case "--hosted-set-user-plan":
          if (options.hostedSetUserPlanTelegramUserId) {
            throw new Error("CLI argument cannot be repeated: --hosted-set-user-plan");
          }
          ensureNumericUserId(value, "--hosted-set-user-plan");
          options.hostedSetUserPlanTelegramUserId = value;
          operationFlags.push(arg);
          break;
        case "--plan": {
          if (options.manualPlanCode) {
            throw new Error("CLI argument cannot be repeated: --plan");
          }
          const planCode = parseManualPlanCode(value);
          if (!planCode) {
            throw new Error(
              `Invalid value for --plan: ${value}. Valid plans: ${PLAN_CODES.join(", ")}`,
            );
          }
          options.manualPlanCode = planCode;
          break;
        }
        case "--status": {
          if (options.manualSubscriptionStatus) {
            throw new Error("CLI argument cannot be repeated: --status");
          }
          const status: ManualSubscriptionStatus | null = parseManualSubscriptionStatus(value);
          if (!status) {
            throw new Error(
              `Invalid value for --status: ${value}. Valid statuses: ${MANUAL_SUBSCRIPTION_STATUSES.join(", ")}`,
            );
          }
          options.manualSubscriptionStatus = status;
          break;
        }
        case "--paid-through":
          if (options.manualPaidThroughAt) {
            throw new Error("CLI argument cannot be repeated: --paid-through");
          }
          options.manualPaidThroughAt = parsePaidThrough(value);
          break;
        case "--manual-payment-reference":
          if (options.manualPaymentReference) {
            throw new Error("CLI argument cannot be repeated: --manual-payment-reference");
          }
          options.manualPaymentReference = value;
          break;
        case "--note":
          if (options.manualNote) {
            throw new Error("CLI argument cannot be repeated: --note");
          }
          options.manualNote = value;
          break;
      }
      continue;
    }

    throw new Error(`Unknown CLI arguments: ${arg}`);
  }

  if (operationFlags.length > 1) {
    throw new Error(
      `Choose only one startup operation flag, received: ${operationFlags.join(", ")}`,
    );
  }

  if (options.hostedExportUserId && !options.hostedExportOutputPath) {
    throw new Error("CLI argument --hosted-export-output is required with --hosted-export-user");
  }
  if (!options.hostedExportUserId && options.hostedExportOutputPath) {
    throw new Error("CLI argument --hosted-export-output requires --hosted-export-user");
  }

  const isManualPlanOperation = options.hostedSetUserPlanTelegramUserId !== null;
  const hasManualAuxFlag =
    options.manualPlanCode !== null ||
    options.manualSubscriptionStatus !== null ||
    options.manualPaidThroughAt !== null ||
    options.manualPaymentReference !== null ||
    options.manualNote !== null;

  if (hasManualAuxFlag && !isManualPlanOperation) {
    throw new Error("Manual billing arguments require --hosted-set-user-plan");
  }

  // Plan/status/paid-through/reference/note rules live in grantManualUserPlan;
  // this parser only turns flags into typed values and applies CLI-only policy
  // (status default, backfill window).
  if (isManualPlanOperation) {
    if (!options.manualPlanCode) {
      throw new Error("--plan is required for manual plan operations");
    }

    if (!options.manualSubscriptionStatus) {
      options.manualSubscriptionStatus = options.manualPlanCode === "free" ? "free" : "active";
    }

    if (options.manualPaidThroughAt) {
      const now = Date.now();
      const target = options.manualPaidThroughAt.getTime();
      if (target < now) {
        const ageMs = now - target;
        const cutoff = PAID_THROUGH_BACKFILL_DAYS * 24 * 60 * 60 * 1000;
        if (ageMs > cutoff) {
          throw new Error(
            `--paid-through must be at most ${PAID_THROUGH_BACKFILL_DAYS} days in the past`,
          );
        }
        options.warnings.push(
          `--paid-through is in the past (backfill window): ${options.manualPaidThroughAt.toISOString()}`,
        );
      }
    }
  }

  return options;
}

function parsePaidThrough(value: string): Date {
  const result = parsePaidThroughDate(value);
  if (result.ok) return result.paidThroughAt;
  if (result.reason === "invalid_calendar_date") {
    throw new Error(`--paid-through is not a valid calendar date: ${value}`);
  }
  throw new Error(
    `--paid-through could not be parsed as a date: ${value}. Use YYYY-MM-DD or ISO 8601.`,
  );
}
