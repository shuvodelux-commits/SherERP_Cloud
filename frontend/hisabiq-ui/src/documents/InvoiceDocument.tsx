import { bundleContentsForReceipt } from "../bundles/bundleDocuments";
import { currentReceiptDateTime, type ReceiptPreviewProps } from "../components/brand/ReceiptPreview";
import { invoiceDesignDefaults, type InvoiceDesign } from "./profile";
import { sanitizePrintLogoUri } from "./previewSettings";
import { formatPrintQuantity } from "../utils/printUnitQuantity";
import {
  InvoiceDocument as HisabiqSixDesignInvoice,
  type RichInvoiceData,
} from "../settings/magic/invoice/InvoiceDocument";
import type { InvoiceContentKey, InvoiceDesignId, PaperSize } from "../settings/magic/invoice/invoiceDesigns";
import type { DocLanguage } from "../settings/magic/invoice/bangla";

function mapTemplateToDesignId(template?: string): InvoiceDesignId {
  const lower = (template || "").trim().toLowerCase();
  if (lower === "classic") return "classic";
  if (lower === "compact") return "compact";
  if (lower === "modern") return "modern";
  if (lower === "elegant") return "elegant";
  if (lower === "bold") return "bold";
  return "standard";
}

function mapPaperToPaperSize(paper?: InvoiceDesign["paper"]): PaperSize {
  if (paper === "80 mm") return "80mm";
  if (paper === "58 mm") return "58mm";
  if (paper === "Business Pad") return "pad";
  return "a4";
}

function mapLanguageToDocLang(language?: InvoiceDesign["language"]): DocLanguage {
  if (language === "Bangla") return "bn";
  if (language === "English") return "en";
  return "mixed";
}

/**
 * Unified adapter connecting POS, Sales, Quotations, ReceiptPreview, and printReceipt
 * to the single 6-design `hisabiq_ui` InvoiceDocument renderer.
 */
export function InvoiceDocument(p: ReceiptPreviewProps) {
  const d = { ...invoiceDesignDefaults(), ...p.branding?.design };
  const design = mapTemplateToDesignId(d.template);
  const paper = mapPaperToPaperSize(d.paper);
  const lang = mapLanguageToDocLang(d.language);
  const accent = d.accent && /^#[0-9a-f]{6}$/i.test(d.accent) ? d.accent : "#0d7c74";
  const safeLogo = sanitizePrintLogoUri(p.branding?.logo);

  const content: Record<InvoiceContentKey, boolean> = {
    logo: Boolean(d.showLogo),
    businessInfo: Boolean(d.showBusiness),
    customer: Boolean(d.showCustomer),
    phone: Boolean(d.showPhone),
    address: Boolean(d.showAddress),
    sku: Boolean(d.showSku),
    discount: Boolean(d.showDiscount),
    payments: Boolean(d.showPayments),
    due: Boolean(d.showDue),
    amountWords: Boolean(d.showWords),
    signatures: Boolean(d.showSignatures),
    serial: Boolean(d.showSerial),
    warranty: Boolean(d.showWarranty),
    servedBy: Boolean(d.showServedBy ?? false),
    terms: Boolean(d.showTerms ?? Boolean(d.terms)),
  };

  const invoice: RichInvoiceData = {
    number: p.invoice,
    date: p.dateTime?.trim() || currentReceiptDateTime(),
    dateFormatted: true,
    logoUrl: safeLogo || undefined,
    documentTitle: p.documentTitle,
    partyLabel: p.partyLabel,
    hideDue: p.hideDue,
    guardianName: d.showGuardian ? p.guardianName : undefined,
    business: {
      name: p.branding?.name || "HisabIQ",
      nameBn: p.branding?.nameBn || p.branding?.name || "HisabIQ",
      phone: p.branding?.phone || "",
      address: p.branding?.address || "",
      addressBn: p.branding?.address || "",
    },
    customer: {
      name: p.customer || (lang === "bn" ? "নগদ ক্রেতা" : "Walk-in"),
      nameBn: p.customer || "নগদ ক্রেতা",
      phone: p.customerPhone || "",
      address: p.customerAddress || "",
      addressBn: p.customerAddress || "",
    },
    servedBy: "",
    servedByBn: "",
    payment: p.method || "Cash",
    payments: p.payments,
    discount: p.discount || 0,
    rounding: p.rounding || 0,
    deliveryCharge: Math.max(
      0,
      Math.round(((p.total || 0) - (p.lines.reduce((s, l) => s + (Number(l.total) || 0), 0) - (p.discount || 0) + (p.rounding || 0))) * 100) / 100,
    ),
    paid: p.paid || 0,
    change: p.change || 0,
    termsText: d.terms || "",
    noteText: d.note || "",
    messageText: d.message || "",
    deliveryNoteLines: p.deliveryNoteLines,
    lines: p.lines.map((l, idx) => {
      const warrantyText = l.warranty
        ? `${l.warranty.duration} ${l.warranty.durationUnit} · ${l.warranty.type}${l.warranty.terms ? ` · ${l.warranty.terms}` : ""}`
        : undefined;
      return {
        sku: l.sku || `ITEM-${idx + 1}`,
        name: l.name,
        nameBn: l.nameBn || l.name,
        qty: 1,
        qtyLabel: formatPrintQuantity(l.qty, d.language, l.unitNamesBn),
        unit: "",
        unitBn: "",
        rate: l.price,
        totalOverride: l.total,
        serials: l.serials,
        warranty: warrantyText,
        warrantyBn: warrantyText,
        bundleItems: bundleContentsForReceipt(l),
        tileSnapshot: l.tileSnapshot,
      };
    }),
  };

  return (
    <HisabiqSixDesignInvoice
      design={design}
      paper={paper}
      lang={lang}
      accent={accent}
      content={content}
      padOffset={d.topOffset}
      footer={d.footer || p.branding?.footer}
      invoice={invoice}
      printMode={p.printMode}
    />
  );
}
