import { useEffect, useState } from "react";
import "./Sidebar.css";

const COLLAPSED_STORAGE_KEY = "sidebar-collapsed";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export type Page = "workbench" | "recognize" | "memo" | "keys" | "clipboard" | "settings";
export type Lang = "zh" | "en";

interface SidebarProps {
  currentPage: Page;
  onNavigate: (page: Page) => void;
  language?: Lang;
  updateAvailable?: boolean;
}

const labels: Record<Lang, Record<Page, string>> = {
  zh: { workbench: "工作台", settings: "设置", recognize: "图片识别", clipboard: "剪切板", memo: "备忘录", keys: "密钥" },
  en: { workbench: "Workbench", settings: "Settings", recognize: "Recognition", clipboard: "Clipboard", memo: "Notes", keys: "Keys" },
};

const navItems = [
  { page: "workbench" as Page, icon: "memo.svg" },
  { page: "recognize" as Page, icon: "camera.svg" },
  { page: "clipboard" as Page, icon: "clipboard.svg" },
  { page: "memo" as Page, icon: "memo.svg" },
  { page: "keys" as Page, icon: "key.svg" },
  // Settings sits last, below the other entries (update dot included).
  { page: "settings" as Page, icon: "settings.svg" },
];

export default function Sidebar({ currentPage, onNavigate, language = "zh", updateAvailable }: SidebarProps) {
  const [expanded, setExpanded] = useState(() => !readCollapsed());
  const t = labels[language] || labels.zh;
  const collapseLabel = language === "en" ? (expanded ? "Collapse sidebar" : "Expand sidebar") : (expanded ? "折叠侧边栏" : "展开侧边栏");

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_STORAGE_KEY, String(!expanded));
    } catch {
      /* storage unavailable (private mode / quota) — keep in-memory state only */
    }
  }, [expanded]);

  return (
    <aside className={`sidebar ${expanded ? "expanded" : "collapsed"}`}>
      <button
        className="sidebar-toggle"
        type="button"
        aria-label={collapseLabel}
        aria-expanded={expanded}
        title={collapseLabel}
        onClick={() => setExpanded((value) => !value)}
      >
        <img src="/assets/icons/panel-left.svg" alt="" aria-hidden="true" />
      </button>
      <nav className="sidebar-nav">
        {navItems.map(({ page, icon }) => {
          const label = t[page];
          return (
            <button
              key={page}
              type="button"
              className={`sidebar-item ${currentPage === page ? "active" : ""}`}
              onClick={() => onNavigate(page)}
              title={label}
              aria-label={label}
              aria-current={currentPage === page ? "page" : undefined}
            >
              {page === "settings" && updateAvailable ? (
                <span className="sidebar-update-dot" aria-hidden="true" />
              ) : null}
              <img src={`/assets/icons/${icon}`} alt="" aria-hidden="true" />
              <span className="sidebar-label">{label}</span>
            </button>
          );
        })}
      </nav>
    </aside>
  );
}
