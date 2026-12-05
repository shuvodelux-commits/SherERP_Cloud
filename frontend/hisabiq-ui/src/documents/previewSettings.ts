import {
  currentBusinessId,
  parseSettings,
  settingsKey,
  type TenantSettings,
} from "../settings/model.ts";
import { invoiceDesignDefaults, type InvoiceDesign } from "./profile.ts";
import type { ReceiptBranding, ReceiptPreviewProps } from "../components/brand/ReceiptPreview";
import {
  getHydratedSherErpSettings,
  isSherErpLiveModeActive,
  type SherErpHydratedSettings,
} from "../integration/shererp-live-store.ts";

export type PrintPaperSize = "A4" | "80 mm" | "58 mm";

const SAFE_LOGO_DATA_URI_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

/** Allows only safe raster image base64 data URIs; blocks SVG, JS, and external URLs. */
export function sanitizePrintLogoUri(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2_000_000) return "";
  return SAFE_LOGO_DATA_URI_RE.test(trimmed) ? trimmed : "";
}

function normalizeTemplate(raw?: string): InvoiceDesign["template"] {
  const lower = (raw || "").trim().toLowerCase();
  if (lower === "classic") return "Classic";
  if (lower === "compact") return "Compact";
  if (lower === "modern") return "Modern";
  if (lower === "elegant") return "Elegant";
  if (lower === "bold") return "Bold";
  return "Standard";
}

function normalizePaper(raw?: string): InvoiceDesign["paper"] {
  const lower = (raw || "").trim().toLowerCase();
  if (lower === "58 mm" || lower === "58mm") return "58 mm";
  if (lower === "80 mm" || lower === "80mm") return "80 mm";
  if (lower === "business pad" || lower === "pad") return "Business Pad";
  return "A4";
}

export function buildBrandingFromHydratedSettings(
  live: SherErpHydratedSettings,
  paperOverride?: PrintPaperSize,
): ReceiptBranding {
  const defaults = invoiceDesignDefaults();
  const safeLogo = sanitizePrintLogoUri(live.invoiceLogo);
  const v2 = live.invoiceStudioDesign;
  const paper = paperOverride ?? normalizePaper(v2?.paper ?? live.invoicePaper);
  const language: InvoiceDesign["language"] =
    v2?.lang === "bn" || live.invoiceLanguage === "Bangla"
      ? "Bangla"
      : v2?.lang === "en" || live.invoiceLanguage === "English"
        ? "English"
        : live.showBangla
          ? "English + Bangla"
          : "English";
  const footer = (v2?.footer ?? live.invoiceFooter) || defaults.footer;
  const c = v2?.content;
  return {
    name: live.shopName || "My Business",
    nameBn: live.shopNameBn || "",
    address: live.address || "",
    phone: live.phone || "",
    logo: safeLogo,
    showLogo: c ? Boolean(c.logo) : Boolean(safeLogo),
    footer,
    design: {
      ...defaults,
      template: normalizeTemplate(v2?.design ?? live.invoiceTemplate),
      accent: v2?.accent || "#0d7c74",
      topOffset: typeof v2?.padOffset === "number" ? v2.padOffset : defaults.topOffset,
      language,
      paper,
      showLogo: c ? Boolean(c.logo) : Boolean(safeLogo),
      ...(c ? {
        showBusiness: Boolean(c.businessInfo),
        showCustomer: Boolean(c.customer),
        showPhone: Boolean(c.phone),
        showAddress: Boolean(c.address),
        showSku: Boolean(c.sku),
        showDiscount: Boolean(c.discount),
        showPayments: Boolean(c.payments),
        showDue: Boolean(c.due),
        showWords: Boolean(c.amountWords),
        showSignatures: Boolean(c.signatures),
        showSerial: Boolean(c.serial),
        showWarranty: Boolean(c.warranty),
        showServedBy: Boolean(c.servedBy),
        showTerms: Boolean(c.terms),
      } : {}),
      footer,
    },
  };
}

let current: TenantSettings | undefined;

/** The Settings provider publishes its canonical state, including memory-only saves. */
export function publishPreviewSettings(state: TenantSettings | undefined) {
  current = state;
}

/** UI-preview adapter; in shererp live mode prefers hydrated D1 settings when provider hasn't published yet. */
export function readPreviewSettings(): TenantSettings | undefined {
  if (current) return structuredClone(current);
  if (typeof window === "undefined") return undefined;
  try {
    return parseSettings(
      window.localStorage.getItem(settingsKey(currentBusinessId)),
      currentBusinessId,
    ).state;
  } catch {
    return undefined;
  }
}

export function resolveLivePrintBranding(
  existing?: ReceiptBranding,
  paperOverride?: PrintPaperSize,
): ReceiptBranding | undefined {
  const liveMode = isSherErpLiveModeActive();
  if (existing) {
    const safeLogo = sanitizePrintLogoUri(existing.logo);
    const design = existing.design
      ? {
          ...structuredClone(existing.design),
          ...(paperOverride ? { paper: paperOverride } : {}),
          showLogo: Boolean(existing.design.showLogo && safeLogo),
        }
      : paperOverride
        ? {
            ...invoiceDesignDefaults(),
            paper: paperOverride,
            showLogo: Boolean(existing.showLogo && safeLogo),
            footer: existing.footer || invoiceDesignDefaults().footer,
          }
        : undefined;
    return {
      ...existing,
      logo: safeLogo,
      showLogo: Boolean(existing.showLogo && safeLogo),
      ...(design ? { design } : {}),
    };
  }
  const settings = readPreviewSettings();
  if (settings) {
    const inv = settings.sections.invoices;
    const safeLogo = sanitizePrintLogoUri(settings.sections.business.logo);
    const design: InvoiceDesign = {
      ...invoiceDesignDefaults(),
      ...structuredClone(inv.design),
      ...(paperOverride ? { paper: paperOverride } : {}),
      showLogo: Boolean(inv.showLogo && safeLogo),
    };
    return {
      name: settings.sections.business.name,
      nameBn: settings.sections.business.nameBn,
      address: settings.sections.business.address,
      phone: settings.sections.business.phone,
      logo: safeLogo,
      showLogo: Boolean(inv.showLogo && safeLogo),
      footer: inv.footer || design.footer,
      design,
    };
  }
  if (liveMode) {
    const live = getHydratedSherErpSettings();
    if (live) return buildBrandingFromHydratedSettings(live, paperOverride);
  }
  return undefined;
}

export function reconstructInvoiceCopy(
  props: ReceiptPreviewProps,
  state: TenantSettings,
  options: { paperOverride?: PrintPaperSize; liveMode?: boolean } = {},
): ReceiptPreviewProps {
  const live = options.liveMode ?? isSherErpLiveModeActive();
  if (props.branding?.design) {
    const safeLogo = sanitizePrintLogoUri(props.branding.logo);
    return {
      ...props,
      reconstructed: live ? false : props.reconstructed,
      branding: {
        ...props.branding,
        logo: safeLogo,
        showLogo: Boolean(props.branding.showLogo && safeLogo),
        design: {
          ...structuredClone(props.branding.design),
          ...(options.paperOverride ? { paper: options.paperOverride } : {}),
          showLogo: Boolean(props.branding.design.showLogo && safeLogo),
        },
      },
    };
  }
  const invoice = state.sections.invoices;
  const safeLogo = sanitizePrintLogoUri(state.sections.business.logo);
  const design: InvoiceDesign = {
    ...invoiceDesignDefaults(),
    ...structuredClone(invoice.design),
    ...(options.paperOverride ? { paper: options.paperOverride } : {}),
    showLogo: Boolean(invoice.showLogo && safeLogo),
  };
  return {
    ...props,
    reconstructed: !live,
    branding: {
      ...state.sections.business,
      logo: safeLogo,
      showLogo: Boolean(invoice.showLogo && safeLogo),
      footer: invoice.footer || design.footer,
      design,
    },
  };
}
