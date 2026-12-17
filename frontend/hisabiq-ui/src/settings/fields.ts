import type { BusinessSection, SettingsSection } from "./model";
import { ALLOWED_PRODUCT_UNITS, BUSINESS_CATEGORIES } from "./businessProfiles";
export interface SettingField {
  key: string;
  label: string;
  bn: string;
  hint: string;
  hintBn?: string;
  kind:
    | "text"
    | "textarea"
    | "switch"
    | "select"
    | "number"
    | "date"
    | "time"
    | "logo";
  options?: string[];
  advanced?: boolean;
  min?: number;
  max?: number;
  live?: boolean;
}
const f = (
  key: string,
  label: string,
  bn: string,
  hint: string,
  kind: SettingField["kind"] = "text",
  extra: Partial<SettingField> = {},
): SettingField => ({ key, label, bn, hint, kind, ...extra });
export const sectionNames: Record<
  SettingsSection,
  { label: string; bn: string; description: string }
> = {
  interface:{label:"Interface & workflows",bn:"ভিউ ও কাজের ধারা",description:"Module columns and inherited business defaults. Essential identities, totals and warnings stay available."},
  financialTerminology:{label:"Names & Khata",bn:"হিসাবের নাম ও খাতা",description:"Financial labels, Bangla helpers and ledger column order. Display changes never change accounting."},
  business: {
    label: "Business profile",
    bn: "ব্যবসার পরিচিতি",
    description: "Your business details, contact information and branding.",
  },
  sales: {
    label: "Sales & POS",
    bn: "বিক্রি ও পিওএস",
    description:
      "Checkout defaults and sales policy. Compound units and multiple payments remain available.",
  },
  products: {
    label: "Products & stock",
    bn: "পণ্য ও স্টক",
    description:
      "Defaults for new products. Each product keeps its own units, conversions and tracking rules.",
  },
  purchases: {
    label: "Purchases",
    bn: "ক্রয়",
    description: "Supplier memo, attachment and purchase policy preferences.",
  },
  money: {
    label: "Money & accounts",
    bn: "টাকা ও হিসাব",
    description:
      "Payment account defaults, cash sessions and posting policies.",
  },
  invoices: {
    label: "Invoices & printing",
    bn: "বিল ও প্রিন্ট",
    description: "Preview your business branding and invoice layout.",
  },
  team: {
    label: "Employees & access",
    bn: "কর্মী ও অনুমতি",
    description:
      "Assign several roles to one employee and review their combined settings access.",
  },
  notifications: {
    label: "Notifications",
    bn: "বিজ্ঞপ্তি",
    description:
      "Review alert preferences and notification samples. This demo sends no messages.",
  },
  personal: {
    label: "My preferences",
    bn: "আমার পছন্দ",
    description:
      "Appearance and display preferences for this device, separate from business-wide settings.",
  },
  security: {
    label: "Account & security",
    bn: "অ্যাকাউন্ট ও নিরাপত্তা",
    description: "Login, recovery, PIN, trusted devices and auto-lock settings for your account.",
  },
  data: {
    label: "Data & activity",
    bn: "তথ্য ও কার্যক্রম",
    description:
      "Download a settings backup, preview imports and review saved changes.",
  },
};
export const settingsFields: Partial<Record<BusinessSection, SettingField[]>> =
  {
    business: [
      f(
        "name",
        "Business name",
        "ব্যবসার নাম",
        "Printed on invoices and receipts.",
        "text",
        { live: true, hintBn: "বিল ও রসিদের উপরে আপনার দোকানের এই নাম ছাপা হবে।" },
      ),
      f(
        "nameBn",
        "Bangla business name",
        "ব্যবসার বাংলা নাম",
        "Optional Bangla name for your invoice preview.",
        "text",
        { hintBn: "বিল বা মেমোতে বাংলায় দোকানের নাম দেখাতে চাইলে এখানে লিখুন।" },
      ),
      f(
        "businessCategory",
        "Business type",
        "ব্যবসার ধরন",
        "Sets relevant product examples and lets you apply industry defaults (units, expiry, warranty, tiles).",
        "select",
        {
          options: [...BUSINESS_CATEGORIES],
          live: true,
          hintBn: "আপনার দোকানের ধরন অনুযায়ী পণ্যের উদাহরণ ও ডিফল্ট সেটিংস (যেমন কাপড়ের দোকানে গিরা, ফার্মেসিতে মেয়াদ) ঠিক করে।",
        },
      ),
      f(
        "logo",
        "Business logo",
        "ব্যবসার লোগো",
        "PNG, JPEG or WebP, up to 250 KB.",
        "logo",
        { live: true, hintBn: "দোকানের লোগো আপলোড করুন (PNG, JPEG বা WebP, সর্বোচ্চ ২৫০ কেবি) — এটি বিলের উপরে দেখাবে।" },
      ),
      f(
        "phone",
        "Business mobile",
        "মোবাইল",
        "Shown to customers on invoices.",
        "text",
        { hintBn: "ক্রেতার বিলে যোগাযোগের জন্য দোকানের মোবাইল নম্বর দেখানো হবে।" },
      ),
      f("email", "Business email", "ব্যবসার ইমেইল", "Optional contact email.", "text", {
        hintBn: "ঐচ্ছিক — ব্যবসার ইমেইল ঠিকানা থাকলে এখানে লিখুন।",
      }),
      f(
        "address",
        "Business address",
        "ব্যবসার ঠিকানা",
        "Shown in the invoice header.",
        "textarea",
        { hintBn: "বিলের উপরের অংশে দোকানের পূর্ণ ঠিকানা ছাপা হবে।" },
      ),
      f(
        "website",
        "Website",
        "ওয়েবসাইট",
        "Use a full URL beginning with https://.",
        "text",
        { advanced: true, hintBn: "দোকানের ওয়েবসাইট বা ফেসবুক পেজের লিংক (https:// দিয়ে শুরু করুন)।" },
      ),
      f(
        "financialYear",
        "Financial year",
        "অর্থবছর",
        "Controls your financial-year reporting preference. Past records keep their original dates.",
        "select",
        { options: ["January–December", "July–June"], advanced: true, hintBn: "রিপোর্টের অর্থবছর নির্ধারণ করে (জানুয়ারি–ডিসেম্বর বা জুলাই–জুন)।" },
      ),
      f(
        "registration",
        "Registration details",
        "নিবন্ধনের তথ্য",
        "Optional business registration reference.",
        "text",
        { advanced: true, hintBn: "ট্রেড লাইসেন্স, ভ্যাট বা টিআইএন নম্বর থাকলে এখানে রাখতে পারেন।" },
      ),
    ],
    sales: [
      f(
        "barcode",
        "Barcode scanning",
        "বারকোড স্ক্যান",
        "Scanner preference for the POS setup preview.",
        "switch",
        { hintBn: "চালু রাখলে বারকোড স্ক্যান করার সাথে সাথে পণ্য কার্টে যোগ হবে।" },
      ),
      f(
        "customerPhone",
        "Customer phone field",
        "ক্রেতার ফোন",
        "Include the phone field in the POS setup preview.",
        "switch",
        { hintBn: "বিক্রির সময় ক্রেতার মোবাইল নম্বর লেখার ঘর দেখাবে।" },
      ),
      f(
        "guardian",
        "Guardian name field",
        "অভিভাবকের নাম",
        "Include guardian details in the setup preview.",
        "switch",
        { hintBn: "ক্রেতার পিতা বা অভিভাবকের নাম লেখার ঘর যুক্ত করবে।" },
      ),
      f(
        "address",
        "Customer address field",
        "ক্রেতার ঠিকানা",
        "Include an address field in the setup preview.",
        "switch",
        { hintBn: "বিক্রির সময় ক্রেতার ঠিকানা লেখার ঘর দেখাবে।" },
      ),
      f(
        "defaultPayment",
        "Default payment method",
        "পেমেন্টের ডিফল্ট মাধ্যম",
        "Starts the first payment row in a newly opened POS. You can still add other methods.",
        "select",
        { options: ["Cash", "Bank", "bKash", "Nagad"], live: true, hintBn: "নতুন বিক্রি খুললে প্রথমে যে মাধ্যমে টাকা নেওয়া হবে (নগদ, ব্যাংক, বিকাশ বা নগদ)।" },
      ),
      f(
        "rounding",
        "Invoice rounding",
        "বিলের রাউন্ডিং",
        "New bills round the final amount to the nearest ৳1; existing posted bills stay unchanged.",
        "select",
        { options: ["Nearest ৳1"], live: true, hintBn: "নতুন বিলের মোট টাকা কাছাকাছি পূর্ণ টাকায় (৳১) হিসাব হবে; আগের বিল বদলাবে না।" },
      ),
      f(
        "shortage",
        "Stock shortage choice",
        "স্টক ঘাটতির বিকল্প",
        "Policy preview. Negative Sale and Vendor remain explicit choices.",
        "select",
        { options: ["Ask every time", "Own stock"], advanced: true, hintBn: "স্টক কম থাকলে বিক্রির সময় প্রতিবার জিজ্ঞেস করবে নাকি শুধু নিজস্ব স্টক ব্যবহার করবে।" },
      ),
      f(
        "priceOverride",
        "Price override access",
        "দাম পরিবর্তনের অনুমতি",
        "Review who should be allowed to override a price.",
        "select",
        { options: ["Owner only", "Authorized employee"], advanced: true, hintBn: "বিক্রির সময় পণ্যের দাম কে বদলাতে পারবে — শুধু মালিক নাকি অনুমতিপ্রাপ্ত কর্মী।" },
      ),
      f(
        "discountLimit",
        "Maximum discount (%)",
        "সর্বোচ্চ ছাড়",
        "Sales policy preview, between 0 and 100 percent.",
        "number",
        { advanced: true, min: 0, max: 100, hintBn: "একটি বিলে সর্বোচ্চ কত শতাংশ (%) ছাড় দেওয়া যাবে তা নির্ধারণ করুন।" },
      ),
      f(
        "returnDays",
        "Return window (days)",
        "ফেরতের সময়সীমা",
        "Policy preview for new sales; existing return screens keep their current behavior.",
        "number",
        { advanced: true, min: 0, max: 3650, hintBn: "বিক্রির কত দিনের মধ্যে পণ্য ফেরত নেওয়া যাবে তার নিয়ম।" },
      ),
    ],
    products: [
      f(
        "lowStock",
        "Low-stock alerts",
        "কম স্টকের সতর্কতা",
        "Alert preference preview. Product minimum quantities remain product-specific.",
        "switch",
        { hintBn: "পণ্যের স্টক সর্বনিম্ন সীমার নিচে নামলে সতর্কবার্তা দেখাবে।" },
      ),
      f(
        "defaultUnit",
        "Default base unit",
        "ডিফল্ট মূল একক",
        "Prefills new product forms. Configure Box/Pcs or Gaj/Gira ratios on each product.",
        "select",
        {
          options: [...ALLOWED_PRODUCT_UNITS],
          live: true,
          hintBn: "নতুন পণ্য যোগ করার সময় এই এককটি আগে থেকেই নির্বাচিত থাকবে।",
        },
      ),
      f(
        "priceEntry",
        "Price entry unit",
        "দাম লেখার একক",
        "Selected unit keeps your existing unit-price conversion workflow.",
        "select",
        { options: ["Selected unit", "Base unit"], live: true, hintBn: "নির্বাচিত একক নাকি মূল একক অনুযায়ী পণ্যের দাম লিখবেন তা ঠিক করুন।" },
      ),
      f(
        "openingUnit",
        "Opening stock unit",
        "প্রারম্ভিক স্টকের একক",
        "Default for a new product; individual products can override it.",
        "select",
        { options: ["Stock view unit", "Base unit"], live: true, hintBn: "নতুন পণ্যের শুরুর স্টক কোন এককে লিখবেন তার ডিফল্ট নির্বাচন।" },
      ),
      f(
        "minimumUnit",
        "Minimum stock unit",
        "সর্বনিম্ন স্টকের একক",
        "Default for a new product.",
        "select",
        { options: ["Stock view unit", "Base unit"], live: true, hintBn: "কম স্টকের সতর্কতার সীমা কোন এককে হিসাব হবে।" },
      ),
      f(
        "allocation",
        "Default lot allocation",
        "লট নির্বাচনের নিয়ম",
        "FIFO: oldest received first. FEFO: earliest expiry first. Applies to new products.",
        "select",
        { options: ["FIFO", "FEFO"], advanced: true, live: true, hintBn: "FIFO: আগে কেনা মাল আগে বিক্রি হবে। FEFO: যার মেয়াদ আগে শেষ হবে তা আগে বিক্রি হবে।" },
      ),
      f(
        "serial",
        "Default serial tracking",
        "সিরিয়াল ট্র্যাকিং",
        "Required tracking still asks for one unique serial per whole base-unit item.",
        "select",
        {
          options: ["Off", "Optional", "Required"],
          advanced: true,
          live: true,
          hintBn: "নতুন পণ্যে প্রতিটি পিসের জন্য আলাদা সিরিয়াল নম্বর রাখবেন কিনা।",
        },
      ),
      f(
        "warranty",
        "Warranty by default",
        "ডিফল্ট ওয়ারেন্টি",
        "Enables warranty on new product forms.",
        "switch",
        { advanced: true, live: true, hintBn: "চালু রাখলে নতুন পণ্য যোগ করার সময় ওয়ারেন্টি অপশন স্বয়ংক্রিয়ভাবে চালু থাকবে।" },
      ),
      f(
        "warrantyMonths",
        "Default warranty (months)",
        "ওয়ারেন্টির মাস",
        "Existing sold items retain their warranty snapshots.",
        "number",
        { advanced: true, min: 1, max: 1200, live: true, hintBn: "নতুন পণ্যের জন্য সাধারণত কত মাসের ওয়ারেন্টি থাকবে।" },
      ),
      f(
        "expiry",
        "Expiry tracking by default",
        "মেয়াদ ট্র্যাকিং",
        "Prefills expiry tracking for new products.",
        "switch",
        { advanced: true, live: true, hintBn: "নতুন পণ্যের মেয়াদ উত্তীর্ণের তারিখ হিসাব রাখতে এটি চালু করুন।" },
      ),
      f(
        "expiryDays",
        "Expiry warning (days)",
        "মেয়াদের সতর্কতা",
        "Prefills the warning period for new products.",
        "number",
        { advanced: true, min: 0, max: 3650, live: true, hintBn: "পণ্যের মেয়াদ শেষ হওয়ার কত দিন আগে সতর্কবার্তা দেখাবে।" },
      ),
      f(
        "tileByDefault",
        "Tile / Sqft calculator by default",
        "ডিফল্ট টাইলস / স্কয়ার ফুট",
        "Enables tile dimension and box-to-sqft pricing on new product forms (best for Tiles & Ceramics shops).",
        "switch",
        { advanced: true, live: true, hintBn: "চালু রাখলে নতুন পণ্য যোগ করার সময় টাইলস / স্কয়ার ফুট অপশন স্বয়ংক্রিয়ভাবে চালু থাকবে।" },
      ),
    ],
    purchases: [
      f(
        "memo",
        "Supplier memo reference",
        "সরবরাহকারীর মেমো",
        "Review the preferred purchase form fields.",
        "switch",
        { hintBn: "ক্রয় এন্ট্রি করার সময় সরবরাহকারীর মেমো নম্বর লেখার ঘর দেখাবে।" },
      ),
      f(
        "attachments",
        "Receipt attachments",
        "রসিদের সংযুক্তি",
        "Allow supplier receipt attachments in the purchase setup preview.",
        "switch",
        { hintBn: "ক্রয়ের সাথে সরবরাহকারীর বিল বা চালানের ছবি যুক্ত করার সুযোগ রাখবে।" },
      ),
      f(
        "defaultAccount",
        "Default purchase account",
        "ক্রয়ের ডিফল্ট হিসাব",
        "Purchase setup preview.",
        "select",
        {
          options: [
            "Cash counter",
            "Dutch-Bangla Bank · 4582",
            "bKash Business · 01711•••412",
          ],
          hintBn: "পণ্য কেনার সময় সাধারণত কোন হিসাব থেকে টাকা পরিশোধ করা হবে।",
        },
      ),
      f(
        "approval",
        "Purchase approval",
        "ক্রয়ের অনুমোদন",
        "Policy preview: purchases do not enter an approval queue in this demo.",
        "switch",
        { advanced: true, hintBn: "বড় ক্রয় সংরক্ষণের আগে মালিকের অনুমোদন লাগবে কিনা।" },
      ),
      f(
        "backdateDays",
        "Backdate limit (days)",
        "পূর্বের তারিখের সীমা",
        "Review the intended purchase date policy.",
        "number",
        { advanced: true, min: 0, max: 3650, hintBn: "সর্বোচ্চ কত দিন আগের তারিখে ক্রয় এন্ট্রি করা যাবে।" },
      ),
      f(
        "costAllocation",
        "Additional cost allocation",
        "অতিরিক্ত খরচের বণ্টন",
        "Preview how transport and other costs should be distributed.",
        "select",
        { options: ["By value", "By quantity"], advanced: true, hintBn: "ভাড়া বা অন্যান্য খরচ পণ্যের দাম নাকি পরিমাণ অনুযায়ী ভাগ হবে।" },
      ),
    ],
    money: [
      f(
        "defaultCash",
        "Default cash account",
        "ডিফল্ট নগদ হিসাব",
        "Account preference preview.",
        "select",
        { options: ["Cash counter"], hintBn: "নগদ টাকা গ্রহণ বা প্রদানের জন্য মূল ক্যাশ হিসাব।" },
      ),
      f(
        "defaultBank",
        "Default bank account",
        "ডিফল্ট ব্যাংক হিসাব",
        "Account preference preview.",
        "select",
        { options: ["Dutch-Bangla Bank · 4582"], hintBn: "ব্যাংক লেনদেনের জন্য ডিফল্ট ব্যাংক অ্যাকাউন্ট।" },
      ),
      f(
        "defaultMobile",
        "Default mobile banking account",
        "ডিফল্ট মোবাইল ব্যাংকিং",
        "Account preference preview.",
        "select",
        {
          options: [
            "bKash Business · 01711•••412",
            "Nagad Merchant · 01819•••771",
          ],
          hintBn: "বিকাশ বা নগদ লেনদেনের জন্য ডিফল্ট মোবাইল ব্যাংকিং হিসাব।",
        },
      ),
      f(
        "cashSession",
        "Use cash sessions",
        "ক্যাশ সেশন ব্যবহার",
        "Shows or hides the workspace cash-session control.",
        "switch",
        { advanced: true, live: true, hintBn: "প্রতিদিন ক্যাশ ড্রয়ার খোলা ও দিন শেষে মিলিয়ে বন্ধ করার সুবিধা চালু বা বন্ধ করুন।" },
      ),
      f(
        "closeCount",
        "Cash count at closing",
        "সেশন শেষে নগদ গণনা",
        "Policy preview for closing a cash session.",
        "switch",
        { advanced: true, hintBn: "ক্যাশ সেশন বন্ধ করার আগে ড্রয়ারের নগদ টাকা গুনে লেখা বাধ্যতামূলক করবে।" },
      ),
      f(
        "lockDate",
        "Lock posting through date",
        "লেনদেন লক করার তারিখ",
        "Policy preview: transaction editing is not locked in this demo.",
        "date",
        { advanced: true, hintBn: "এই তারিখ পর্যন্ত পুরনো লেনদেন সুরক্ষিত রাখতে তারিখ নির্ধারণ করুন।" },
      ),
      f(
        "adjustment",
        "Adjustment access",
        "সমন্বয়ের অনুমতি",
        "Review the intended permission for financial adjustments.",
        "select",
        { options: ["Owner only", "Authorized employee"], advanced: true, hintBn: "হিসাব সমন্বয় বা সংশোধন কে করতে পারবে — শুধু মালিক নাকি অনুমতিপ্রাপ্ত কর্মী।" },
      ),
    ],
    invoices: [
      f(
        "paper",
        "Default paper size",
        "ডিফল্ট কাগজের মাপ",
        "Changes the invoice layout preview.",
        "select",
        { options: ["A4", "80 mm", "58 mm"], hintBn: "প্রিন্টারের কাগজের মাপ বেছে নিন (A4, ৮০ মিমি বা ৫৮ মিমি থার্মাল রসিদ)।" },
      ),
      f(
        "showLogo",
        "Show business logo",
        "ব্যবসার লোগো দেখান",
        "Used in new POS receipts and this invoice preview.",
        "switch",
        { live: true, hintBn: "নতুন বিল ও পিওএস রসিদের উপরে দোকানের লোগো ছাপা হবে।" },
      ),
      f(
        "showBangla",
        "Show Bangla product names",
        "পণ্যের বাংলা নাম",
        "Invoice layout preview.",
        "switch",
        { hintBn: "রসিদ বা বিলে পণ্যের বাংলা নাম দেখাতে এটি চালু করুন।" },
      ),
      f(
        "footer",
        "Invoice footer",
        "বিলের নিচের লেখা",
        "Appears on new POS receipts.",
        "textarea",
        { live: true, hintBn: "রসিদের একেবারে নিচে ধন্যবাদ বা ফেরতের শর্তাবলি লিখুন।" },
      ),
      f(
        "showSerial",
        "Show serial numbers",
        "সিরিয়াল নম্বর দেখান",
        "Invoice layout preview.",
        "switch",
        { advanced: true, hintBn: "বিক্রি করা পণ্যের সিরিয়াল নম্বর বিলে ছাপা হবে।" },
      ),
      f(
        "showWarranty",
        "Show warranty details",
        "ওয়ারেন্টির তথ্য দেখান",
        "Invoice layout preview.",
        "switch",
        { advanced: true, hintBn: "পণ্যের ওয়ারেন্টির মেয়াদ ও শর্ত বিলে দেখানো হবে।" },
      ),
      f(
        "showPurchaseCost",
        "Show purchase cost in staff preview",
        "কর্মীর জন্য ক্রয়মূল্য",
        "Staff-only layout preview. Customer receipts never show this cost.",
        "switch",
        { advanced: true, hintBn: "শুধু কর্মীর দেখার জন্য ক্রয়মূল্য দেখাবে; ক্রেতার বিলে কখনো ছাপা হবে না।" },
      ),
      f(
        "copies",
        "Print copies",
        "প্রিন্টের কপি",
        "Print setup preview, between 1 and 5 copies.",
        "number",
        { advanced: true, min: 1, max: 5, hintBn: "একবার প্রিন্ট দিলে বিলের কয়টি কপি বের হবে (১ থেকে ৫ কপি)।" },
      ),
    ],
    notifications: [
      f(
        "lowStock",
        "Low-stock notifications",
        "কম স্টকের বিজ্ঞপ্তি",
        "Include low stock in the alert preview.",
        "switch",
        { hintBn: "কোনো পণ্যের স্টক কমে গেলে বিজ্ঞপ্তি পাবেন।" },
      ),
      f(
        "expiry",
        "Expiry notifications",
        "মেয়াদের বিজ্ঞপ্তি",
        "Include expiring items in the alert preview.",
        "switch",
        { hintBn: "মেয়াদ শেষ হওয়ার কাছাকাছি পণ্য থাকলে বিজ্ঞপ্তি পাবেন।" },
      ),
      f(
        "dues",
        "Payment-due notifications",
        "বকেয়ার বিজ্ঞপ্তি",
        "Include customer dues in the alert preview.",
        "switch",
        { hintBn: "ক্রেতার বকেয়া টাকা আদায়ের অনুস্মারক পাবেন।" },
      ),
      f(
        "channel",
        "Notification channel",
        "বিজ্ঞপ্তির মাধ্যম",
        "SMS uses paid credits when connected. No messages are sent from this demo.",
        "select",
        { options: ["In-app only", "In-app + SMS"], advanced: true, hintBn: "বিজ্ঞপ্তি শুধু অ্যাপে পাবেন নাকি এসএমএস-এও পাঠানো হবে।" },
      ),
      f(
        "recipients",
        "Recipients",
        "প্রাপকেরা",
        "Names or roles for the notification setup preview.",
        "text",
        { advanced: true, hintBn: "কারা এই বিজ্ঞপ্তিগুলো পাবেন (মালিক বা নির্দিষ্ট কর্মী)।" },
      ),
      f(
        "time",
        "Preferred time",
        "পছন্দের সময়",
        "Asia/Dhaka. No background schedule runs in this demo.",
        "time",
        { advanced: true, hintBn: "প্রতিদিন কোন সময়ে (বাংলাদেশ সময়) বিজ্ঞপ্তি পাঠাতে চান।" },
      ),
      f(
        "expiryDays",
        "Expiry lead time (days)",
        "মেয়াদের আগের দিন",
        "Preview when expiry reminders should appear.",
        "number",
        { advanced: true, min: 0, max: 3650, hintBn: "মেয়াদ শেষ হওয়ার কত দিন আগে বিজ্ঞপ্তি শুরু হবে।" },
      ),
      f(
        "dueDays",
        "Due reminder interval (days)",
        "বকেয়ার অনুস্মারক",
        "Preview reminder intervals.",
        "number",
        { advanced: true, min: 1, max: 3650, hintBn: "কত দিন পর পর বকেয়ার কথা মনে করিয়ে দেবে।" },
      ),
      f(
        "smsTemplate",
        "SMS template",
        "এসএমএসের লেখা",
        "Review the message content; previewing does not use credits.",
        "textarea",
        { advanced: true, hintBn: "ক্রেতার কাছে পাঠানো এসএমএস বার্তার নমুনা লেখা।" },
      ),
    ],
  };
