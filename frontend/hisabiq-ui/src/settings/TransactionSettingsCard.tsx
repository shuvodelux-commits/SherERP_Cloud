import { useState } from "react";
import { Lock } from "lucide-react";
import {
  CANONICAL_PAYMENT_METHODS,
  COMPACT_SETTINGS_LAYOUT,
  normalizeEnabledPaymentMethods,
  type CanonicalPaymentMethod,
} from "./transactionSettings";
import { PlanUpgradeModal } from "./PlanUpgradeModal";

export interface TransactionSettingsCardProps {
  currentPlan?: string;
  unlockedFeatures?: readonly string[];
  enabledPaymentMethods?: readonly CanonicalPaymentMethod[];
  requireCustomerForDue?: boolean;
  defaultMfsFeePercent?: number;
  backdateDays?: number;
  disabled?: boolean;
  language?: "en" | "bn" | "both";
  onChange?: (patch: {
    enabledPaymentMethods?: CanonicalPaymentMethod[];
    requireCustomerForDue?: boolean;
    defaultMfsFeePercent?: number;
    backdateDays?: number;
  }) => void;
}

export function TransactionSettingsCard({
  currentPlan = "COUNTER",
  unlockedFeatures,
  enabledPaymentMethods,
  requireCustomerForDue = false,
  defaultMfsFeePercent = 1.85,
  backdateDays = 7,
  disabled = false,
  language = "both",
  onChange,
}: TransactionSettingsCardProps) {
  const [upgradeTarget, setUpgradeTarget] = useState<{
    featureKey: string;
    tier: "PRO" | "PLUS";
  } | null>(null);

  const activeMethods = normalizeEnabledPaymentMethods(enabledPaymentMethods);
  const unlockedSet = new Set(unlockedFeatures ?? []);
  const isFeatureUnlocked = (featureKey: string | null): boolean => {
    if (!featureKey) return true;
    if (!unlockedFeatures) return true;
    return unlockedSet.has(featureKey);
  };

  const toggleMethod = (method: CanonicalPaymentMethod) => {
    if (disabled || method === "Cash") return;
    const next = activeMethods.includes(method)
      ? activeMethods.filter((m) => m !== method)
      : [...activeMethods, method];
    onChange?.({ enabledPaymentMethods: normalizeEnabledPaymentMethods(next) });
  };

  return (
    <div className="min-w-0 space-y-4" data-wave1-transaction-settings>
      {/* Daily Essentials Card (all tiers — 2-click reach) */}
      <section className="min-w-0 rounded-xl border border-border bg-card p-3.5 sm:p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-ink">
            Daily Essentials
            {language !== "en" && (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                দৈনন্দিন জরুরি সেটিংস
              </span>
            )}
          </h3>
          <p className="text-xs text-muted-foreground">
            Active payment methods & daily counter safeguards (available on all plans).
          </p>
        </div>

        <div className="space-y-3">
          <div>
            <div className="mb-1.5 text-xs font-medium text-ink">
              Enabled Payment Methods (Cash is always enabled)
            </div>
            <div className="flex flex-wrap gap-2">
              {CANONICAL_PAYMENT_METHODS.map((method) => {
                const checked = activeMethods.includes(method);
                const lockedCash = method === "Cash";
                return (
                  <label
                    key={method}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                      checked
                        ? "border-teal-600 bg-teal-50 text-teal-900"
                        : "border-border bg-background text-muted-foreground"
                    } ${disabled || lockedCash ? "cursor-not-allowed opacity-85" : "cursor-pointer"}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled || lockedCash}
                      onChange={() => toggleMethod(method)}
                      className="h-3.5 w-3.5 accent-teal-700"
                    />
                    <span>{method}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <label className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-2 text-xs">
            <span className="min-w-0 flex-1">
              <span className="font-medium text-ink">Require Customer for Due Sales</span>
              {language !== "en" && (
                <span className="block text-[11px] text-muted-foreground">
                  বাকি বিক্রিতে কাস্টমার নির্বাচন বাধ্যতামূলক করুন
                </span>
              )}
            </span>
            <input
              type="checkbox"
              checked={requireCustomerForDue}
              disabled={disabled}
              onChange={(e) => onChange?.({ requireCustomerForDue: e.target.checked })}
              className="h-4 w-4 shrink-0 accent-teal-700"
            />
          </label>
        </div>
      </section>

      {/* Advanced Controls Section (Pro / Plus badges + Lock modal) */}
      <section className="min-w-0 rounded-xl border border-border bg-card p-3.5 sm:p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-ink">
            Advanced Controls
            {language !== "en" && (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                উন্নত নিয়ন্ত্রণ
              </span>
            )}
          </h3>
          <p className="text-xs text-muted-foreground">
            Transfer fee defaults, staff backdate limits, lock date, and cash overdraft guardrails.
          </p>
        </div>

        <div className="grid min-w-0 gap-2.5 sm:grid-cols-2">
          {COMPACT_SETTINGS_LAYOUT.advancedControls.map((item) => {
            const unlocked = isFeatureUnlocked(item.featureKey);
            const tier: "PRO" | "PLUS" = item.tierBadge === "Plus" ? "PLUS" : "PRO";
            return (
              <div
                key={item.key}
                className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/80 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-medium leading-snug text-ink">
                    <span className="break-words">{item.labelEn}</span>
                    {item.tierBadge && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        {!unlocked && <Lock className="h-2.5 w-2.5" />}
                        {item.tierBadge}
                      </span>
                    )}
                  </div>
                  {language !== "en" && (
                    <div className="break-words text-[11px] leading-snug text-muted-foreground">
                      {item.labelBn}
                    </div>
                  )}
                </div>

                {!unlocked && item.featureKey ? (
                  <button
                    type="button"
                    onClick={() =>
                      setUpgradeTarget({ featureKey: item.featureKey!, tier })
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-warning/40 bg-warning-bg px-2 py-1 text-[11px] font-medium text-warning hover:opacity-90"
                  >
                    <Lock className="h-3 w-3" />
                    {language === "en" ? "Unlock" : "আপগ্রেড"}
                  </button>
                ) : item.key === "defaultMfsFeePercent" ? (
                  <input
                    type="number"
                    min={0}
                    max={25}
                    step={0.05}
                    value={defaultMfsFeePercent}
                    disabled={disabled}
                    onChange={(e) =>
                      onChange?.({ defaultMfsFeePercent: Number(e.target.value) })
                    }
                    className="w-16 shrink-0 rounded border border-input bg-background px-2 py-1 text-right text-xs text-ink sm:w-20"
                    aria-label="Default MFS Transfer Fee Percent"
                  />
                ) : item.key === "backdateDays" ? (
                  <input
                    type="number"
                    min={0}
                    max={3650}
                    step={1}
                    value={backdateDays}
                    disabled={disabled}
                    onChange={(e) =>
                      onChange?.({ backdateDays: Math.max(0, Math.trunc(Number(e.target.value))) })
                    }
                    className="w-16 shrink-0 rounded border border-input bg-background px-2 py-1 text-right text-xs text-ink sm:w-20"
                    aria-label="Staff Backdate Limit Days"
                  />
                ) : (
                  <span className="shrink-0 text-[11px] font-medium text-teal-700">
                    {language === "en" ? "Active" : "চালু"}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <PlanUpgradeModal
        open={upgradeTarget !== null}
        featureKey={upgradeTarget?.featureKey ?? null}
        currentPlan={currentPlan}
        recommendedPlan={upgradeTarget?.tier}
        language={language}
        onClose={() => setUpgradeTarget(null)}
      />
    </div>
  );
}
