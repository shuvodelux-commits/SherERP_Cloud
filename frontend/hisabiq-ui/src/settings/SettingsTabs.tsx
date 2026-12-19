import { useState, type HTMLAttributes } from "react";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { MotionTabList, MotionTabIndicator } from "../motion/MotionTabList";
import { WorkspaceLibrary } from "../components/WorkspaceLibrary";
import { HorizontalScrollRail } from "../components/HorizontalScrollRail";
import { matchesSearch } from "../utils/fuzzySearch";

export type SettingsTab = { id: string; label: string; bn: string };

/** Party's desktop boundary; compact screens retain underline tabs. */
export function SettingsTabs({ items, value, onChange, label, id, panelId, secondary = false,
  language = "English + Bangla", libraryTitle, libraryGroup, libraryFooter, inline = false,
}: {
  items: readonly SettingsTab[]; value: string; onChange: (value: string) => void;
  label: string; id: string; panelId: string; secondary?: boolean; inline?: boolean; language?: string;
  libraryTitle?: string; libraryGroup?: string; libraryFooter?: string;
}) {
  const desktop = useMediaQuery("(min-width: 1024px)");
  const vertical = secondary && desktop && !inline;
  const [search, setSearch] = useState("");
  const text = (en: string, bn: string) => language === "Bangla" ? bn : en;
  const visible = vertical && search.trim() ? items.filter(item => matchesSearch(search, [item.label, item.bn])) : items;
  const focusId = visible.some(item => item.id === value) ? value : visible[0]?.id;
  if (!items.length) return null;
  const tabs = <MotionTabList id={id} aria-label={label} aria-orientation={vertical ? "vertical" : "horizontal"}
    className={vertical ? "flex min-w-0 flex-col gap-0.5" : "flex min-w-max border-b border-border"}>
    {items.map(item => {
      const index = visible.findIndex(candidate => candidate.id === item.id);
      return <button key={item.id} type="button" role="tab" hidden={index < 0} id={`${id}-${item.id}`}
        aria-controls={panelId} aria-selected={value === item.id} tabIndex={focusId === item.id ? 0 : -1}
        data-settings-section={secondary ? undefined : item.id}
        onKeyDown={event => {
          const forward = vertical ? "ArrowDown" : "ArrowRight", back = vertical ? "ArrowUp" : "ArrowLeft";
          if (![forward, back, "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1
            : (index + (event.key === back ? -1 : 1) + visible.length) % visible.length;
          if (visible[next]) document.getElementById(`${id}-${visible[next].id}`)?.focus();
        }}
        onClick={() => { onChange(item.id); setSearch(""); }}
        className={vertical
          ? `h-9 w-full shrink-0 rounded-lg px-2 text-left text-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${value === item.id ? "bg-teal-50 font-medium text-teal-700 dark:text-ink" : "text-ink-600 hover:bg-ink-50"}`
          : `relative shrink-0 whitespace-nowrap px-3 py-3 text-left text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${value === item.id ? "text-primary dark:text-ink" : "text-ink-500 hover:text-ink"}`}>
        {text(item.label, item.bn)}
        {!vertical && language === "English + Bangla" && <span lang="bn" className={`ml-1 text-[11px] font-normal text-helper ${secondary ? "hidden" : "hidden md:inline"}`}>{item.bn}</span>}
        {!vertical && <MotionTabIndicator active={value === item.id} />}
      </button>;
    })}
  </MotionTabList>;

  if (vertical) {
    return (
      <div className="min-w-0 flex-1 self-start" data-settings-navigation={secondary ? "subsections" : "sections"}>
        <WorkspaceLibrary title={libraryTitle ?? label} search={search} onSearch={setSearch}
          searchLabel={text("Find a setting", "সেটিং খুঁজুন")} placeholder={text("Find a setting…", "সেটিং খুঁজুন…")}
          footer={libraryFooter ?? text(`${items.length} settings · Changes stay in your draft until saved.`, `${items.length}টি সেটিং · সংরক্ষণের আগে পরিবর্তন খসড়ায় থাকে।`)}>
          {libraryGroup && !search && <p className="px-2 py-1 text-[11px] text-ink-500">{libraryGroup}</p>}
          {tabs}
          {!visible.length && <p role="status" className="p-2 text-xs text-ink-500">{text("No matching settings.", "মিলে এমন সেটিং নেই।")}</p>}
        </WorkspaceLibrary>
      </div>
    );
  }

  return (
    <HorizontalScrollRail
      surface="card"
      scrollLabel={label}
      leftAriaLabel={text(`Scroll ${label} left`, secondary ? "আগের উপ-সেটিং ট্যাব দেখুন" : "আগের সেটিং বিভাগ দেখুন")}
      rightAriaLabel={text(`Scroll ${label} right`, secondary ? "পরের উপ-সেটিং ট্যাব দেখুন" : "পরের সেটিং বিভাগ দেখুন")}
      controlsId={id}
      insetBottomPx={true}
      className="w-full self-start"
      scrollerClassName="min-w-0"
      scrollerProps={{ "data-settings-navigation": secondary ? "subsections" : "sections" } as HTMLAttributes<HTMLElement>}
      autoRevealSelector='[aria-selected="true"]'
      revealDeps={[value, language, items]}
    >
      {tabs}
    </HorizontalScrollRail>
  );
}
