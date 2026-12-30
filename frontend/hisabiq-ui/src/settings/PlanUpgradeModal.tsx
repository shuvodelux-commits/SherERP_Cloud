import { Lock, Sparkles, X } from "lucide-react";
import { Link } from "react-router-dom";
import {
  buildLockedFeatureUpgradeCard,
  type LockedFeatureUpgradeCard,
} from "./transactionSettings";

export interface PlanUpgradeModalProps {
  open: boolean;
  featureKey: string | null;
  currentPlan?: string;
  recommendedPlan?: "PRO" | "PLUS";
  language?: "en" | "bn" | "both";
  onClose: () => void;
}

export function PlanUpgradeModal({
  open,
  featureKey,
  currentPlan = "COUNTER",
  recommendedPlan,
  language = "both",
  onClose,
}: PlanUpgradeModalProps) {
  if (!open || !featureKey) return null;
  const card: LockedFeatureUpgradeCard = buildLockedFeatureUpgradeCard({
    featureKey,
    currentPlan,
    recommendedPlan,
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={card.titleEn}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-border bg-white p-5 shadow-lg dark:bg-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300">
              <Lock className="h-4 w-4" />
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-0.5 text-xs font-semibold text-teal-800 dark:bg-teal-950/60 dark:text-teal-200">
              <Sparkles className="h-3 w-3" />
              {card.badge}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted"
            aria-label="Close upgrade dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 space-y-2">
          <h3 className="text-base font-semibold text-ink">
            {language === "en" ? card.titleEn : card.titleBn}
          </h3>
          {language === "both" && (
            <p className="text-xs text-muted-foreground">{card.titleEn}</p>
          )}
          <p className="text-sm leading-relaxed text-ink/90">
            {language === "en" ? card.descriptionEn : card.descriptionBn}
          </p>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-ink hover:bg-muted"
          >
            {language === "en" ? "Later" : "পরে দেখব"}
          </button>
          <Link
            to="/app/settings/billing"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-teal-800"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {language === "en" ? card.ctaLabelEn : card.ctaLabelBn}
          </Link>
        </div>
      </div>
    </div>
  );
}
