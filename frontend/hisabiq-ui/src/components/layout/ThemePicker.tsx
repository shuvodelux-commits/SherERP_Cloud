import { Columns3, LayoutGrid, Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, type Theme } from '../../contexts/ThemeContext';
import { FloatingPanel } from './FloatingPanel';
import { uiText, type UiLanguage } from '../../i18n/uiCopy';
import { useSummaryCardStyle, type SummaryCardStyle } from '../../utils/useSummaryCardStyle';
import { useThemePalette, type ThemePalette } from '../../utils/useThemePalette';

const options = [
  { value: 'light' as Theme, label: 'Light', Icon: Sun },
  { value: 'dark' as Theme, label: 'Dark', Icon: Moon },
  { value: 'system' as Theme, label: 'System', Icon: Monitor }
];

const paletteOptions: Array<{ value: ThemePalette; label: string; labelBn: string; swatch: string }> = [
  { value: 'default', label: 'HisabIQ Teal', labelBn: 'হিসাবআইকিউ টিল', swatch: 'rgb(13 124 116)' },
  { value: 'cobalt', label: 'Cobalt Neutral', labelBn: 'কোবাল্ট নীল', swatch: 'rgb(20 71 230)' },
  { value: 'corporate', label: 'Corporate Blue', labelBn: 'কর্পোরেট নীল', swatch: 'rgb(29 78 216)' },
  { value: 'zinc', label: 'Zinc Neutral', labelBn: 'জিঙ্ক নিউট্রাল', swatch: 'rgb(24 24 27)' }
];

const cardStyleOptions: Array<{ value: SummaryCardStyle; label: string; labelBn: string; Icon: typeof LayoutGrid }> = [
  { value: 'cards', label: 'Cards', labelBn: 'কার্ড ভিউ', Icon: LayoutGrid },
  { value: 'strip', label: 'Compact strip', labelBn: 'এক লাইন স্ট্রিপ', Icon: Columns3 }
];

/** The SaaS shell has no ERP personal-language provider; default safely to English. */
export function ThemePicker({ language = 'English' }: { language?: UiLanguage } = {}) {
  const { theme, setTheme } = useTheme();
  const [palette, setPalette] = useThemePalette();
  const [cardStyle, setCardStyle] = useSummaryCardStyle();
  const text = (english: string, bangla: string) => uiText(language, english, bangla);
  const Icon = options.find(option => option.value === theme)!.Icon;
  return (
    <FloatingPanel label={text("Appearance","চেহারা")} width={224} trigger={({ open, toggle }) => (
      <button type="button" onClick={toggle} aria-label={`${text("Appearance","চেহারা")}: ${text(theme, theme === "light" ? "হালকা" : theme === "dark" ? "গাঢ়" : "সিস্টেম")}`} aria-expanded={open}
        className="flex size-8 items-center justify-center rounded-lg text-ink-500 hover:bg-ink-50 hover:text-ink">
        <Icon className="size-4" />
      </button>
    )}>
      {(close) => <div className="p-2">
        <fieldset>
          <legend className="sr-only">{text("Appearance","চেহারা")}</legend>
          <p className="px-2 pb-1 text-xs font-medium text-ink-500">{text("Appearance","চেহারা")}</p>
          {options.map(({ value, label, Icon: OptionIcon }) => (
            <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-[13px] text-ink hover:bg-ink-50">
              <OptionIcon className="size-4 text-ink-500" aria-hidden="true" />
              <span className="flex-1">{text(label, value === "light" ? "হালকা" : value === "dark" ? "গাঢ়" : "সিস্টেম")}</span>
              <input type="radio" name="appearance" aria-label={text(label, value === "light" ? "হালকা" : value === "dark" ? "গাঢ়" : "সিস্টেম")} value={value} checked={theme === value} autoFocus={theme === value}
                onChange={() => { setTheme(value); close(); }} className="size-4 accent-primary" />
            </label>
          ))}
        </fieldset>
        <div role="separator" className="my-1.5 border-t border-border" />
        <fieldset data-theme-palette-picker="">
          <legend className="sr-only">{text("Color theme","রঙের থিম")}</legend>
          <p className="px-2 pb-1 text-xs font-medium text-ink-500">{text("Color theme","রঙের থিম")}</p>
          {paletteOptions.map(({ value, label, labelBn, swatch }) => (
            <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-[13px] text-ink hover:bg-ink-50">
              <span className="size-3.5 shrink-0 rounded-full border border-border" style={{ backgroundColor: swatch }} aria-hidden="true" />
              <span className="flex-1">{text(label, labelBn)}</span>
              <input type="radio" name="theme-palette" aria-label={text(label, labelBn)} value={value} checked={palette === value}
                onChange={() => { setPalette(value); close(); }} className="size-4 accent-primary" />
            </label>
          ))}
        </fieldset>
        <div role="separator" className="my-1.5 border-t border-border" />
        <fieldset data-summary-card-style-picker="">
          <legend className="sr-only">{text("Summary cards","সারাংশ কার্ড")}</legend>
          <p className="px-2 pb-1 text-xs font-medium text-ink-500">{text("Summary cards","সারাংশ কার্ড")}</p>
          {cardStyleOptions.map(({ value, label, labelBn, Icon: StyleIcon }) => (
            <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-[13px] text-ink hover:bg-ink-50">
              <StyleIcon className="size-4 text-ink-500" aria-hidden="true" />
              <span className="flex-1">{text(label, labelBn)}</span>
              <input type="radio" name="summary-card-style" aria-label={text(label, labelBn)} value={value} checked={cardStyle === value}
                onChange={() => { setCardStyle(value); close(); }} className="size-4 accent-primary" />
            </label>
          ))}
        </fieldset>
      </div>}
    </FloatingPanel>
  );
}
