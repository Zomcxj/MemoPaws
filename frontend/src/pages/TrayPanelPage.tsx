import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTheme } from "../hooks/useTheme";
import "./TrayPanelPage.css";

type Lang = "zh" | "en";
type Tab = "translate" | "clipboard" | "markdown";
type LanguageCode = "zh" | "en" | "ja" | "ko" | "fr" | "de" | "es" | "ru";

interface TranslateResult {
  text: string;
  requested: boolean;
}

interface ClipboardEntry {
  id: number;
  text?: string;
  content_type?: string;
  kind?: string;
  image_path?: string | null;
  time?: string;
  locked?: boolean;
}

interface Memo {
  id: number;
  title: string;
  content: string;
  time: string;
  created: string;
  modified: string;
  tags?: string[];
}

interface WorkspaceMemoItem {
  memo: Memo;
  pinned: boolean;
  archived: boolean;
}

interface PendingAction {
  kind: "list" | "new" | "open";
  id?: number;
}

const APP_ICON_URL = "/assets/app.png";

const COPY = {
  zh: {
    title: "MemoPaws",
    pin: "固定面板",
    unpin: "取消固定",
    openMain: "打开桌面",
    tabTranslate: "翻译",
    tabClipboard: "剪贴板",
    tabMarkdown: "Markdown",
    translatePlaceholder: "输入或粘贴要翻译的文字…",
    paste: "粘贴剪贴板",
    autoDetect: "自动检测",
    translateBtn: "翻译",
    translating: "翻译中…",
    resultPlaceholder: "翻译结果会显示在这里",
    copy: "复制",
    copied: "已复制",
    delete: "删除",
    confirmDelete: "确认删除",
    translateFail: "翻译失败：",
    clipSearch: "搜索剪贴板…",
    clipEmpty: "暂无剪贴板记录",
    clipImage: "[图片]",
    viewAll: "查看全部",
    memoSearch: "搜索笔记…",
    memoEmpty: "暂无笔记",
    newMemo: "新建",
    back: "返回",
    save: "保存",
    saving: "保存中…",
    saved: "已保存",
    openInMain: "主窗口编辑",
    titlePlaceholder: "无标题",
    contentPlaceholder: "写点 Markdown…",
    dirtyHint: "有未保存修改",
    discard: "放弃修改",
    cancel: "取消",
    saveAndContinue: "保存并继续",
    externalUpdate: "该笔记已在其他窗口更新",
    reload: "重新加载",
    memoFail: "笔记操作失败：",
    clipFail: "剪贴板操作失败：",
    pinTag: "置顶",
    footer: "双击托盘打开完整桌面 · Esc 隐藏",
  },
  en: {
    title: "MemoPaws",
    pin: "Pin panel",
    unpin: "Unpin panel",
    openMain: "Desktop",
    tabTranslate: "Translate",
    tabClipboard: "Clipboard",
    tabMarkdown: "Markdown",
    translatePlaceholder: "Type or paste text to translate…",
    paste: "Paste",
    autoDetect: "Auto",
    translateBtn: "Translate",
    translating: "Translating…",
    resultPlaceholder: "Translation result appears here",
    copy: "Copy",
    copied: "Copied",
    delete: "Delete",
    confirmDelete: "Confirm",
    translateFail: "Translation failed: ",
    clipSearch: "Search clipboard…",
    clipEmpty: "No clipboard items",
    clipImage: "[Image]",
    viewAll: "View all",
    memoSearch: "Search notes…",
    memoEmpty: "No notes yet",
    newMemo: "New",
    back: "Back",
    save: "Save",
    saving: "Saving…",
    saved: "Saved",
    openInMain: "Open in desktop",
    titlePlaceholder: "Untitled",
    contentPlaceholder: "Write Markdown…",
    dirtyHint: "Unsaved changes",
    discard: "Discard",
    cancel: "Cancel",
    saveAndContinue: "Save & continue",
    externalUpdate: "This note was updated in another window",
    reload: "Reload",
    memoFail: "Note action failed: ",
    clipFail: "Clipboard operation failed: ",
    pinTag: "Pinned",
    footer: "Double-click tray for desktop · Esc to hide",
  },
} as const;

const LANGUAGES: Array<{ code: LanguageCode; zh: string; en: string }> = [
  { code: "zh", zh: "中文", en: "Chinese" },
  { code: "en", zh: "英语", en: "English" },
  { code: "ja", zh: "日语", en: "Japanese" },
  { code: "ko", zh: "韩语", en: "Korean" },
  { code: "fr", zh: "法语", en: "French" },
  { code: "de", zh: "德语", en: "German" },
  { code: "es", zh: "西语", en: "Spanish" },
  { code: "ru", zh: "俄语", en: "Russian" },
];

function nowStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function isImageEntry(entry: ClipboardEntry): boolean {
  return entry.content_type === "image" || entry.kind === "image" || Boolean(entry.image_path);
}

export function TrayPanelPage() {
  useTheme();
  const [language, setLanguage] = useState<Lang>("zh");
  const [tab, setTab] = useState<Tab>("translate");
  const [pinned, setPinned] = useState(false);

  // Translate state
  const [sourceLang, setSourceLang] = useState<"auto" | LanguageCode>("auto");
  const [targetLang, setTargetLang] = useState<LanguageCode>("zh");
  const [translateInput, setTranslateInput] = useState("");
  const [translateOutput, setTranslateOutput] = useState("");
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState("");
  const [translateCopied, setTranslateCopied] = useState(false);

  // Clipboard state
  const [clipQuery, setClipQuery] = useState("");
  const [clips, setClips] = useState<ClipboardEntry[]>([]);
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});
  const [copiedClipId, setCopiedClipId] = useState<number | null>(null);
  const thumbUrls = useRef<Record<number, string>>({});

  // Markdown state
  const [memoQuery, setMemoQuery] = useState("");
  const [memoItems, setMemoItems] = useState<WorkspaceMemoItem[]>([]);
  const [editing, setEditing] = useState(false);
  const [activeMemo, setActiveMemo] = useState<Memo | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState("");
  const [memoError, setMemoError] = useState("");
  const [externalConflict, setExternalConflict] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [clipboardError, setClipboardError] = useState("");
  const [confirmDeleteMemo, setConfirmDeleteMemo] = useState<number | null>(null);

  const dirtyRef = useRef(false);
  const editingRef = useRef(false);
  const activeMemoIdRef = useRef<number | null>(null);
  const savingOwnIdRef = useRef<number | null>(null);
  const memoActionVersionRef = useRef(0);
  const memoRefreshVersionRef = useRef(0);
  const draftVersionRef = useRef(0);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    dirtyRef.current = dirty;
    editingRef.current = editing;
    activeMemoIdRef.current = activeMemo?.id ?? null;
  }, [dirty, editing, activeMemo]);

  const t = COPY[language];

  const loadClipboard = useCallback(async () => {
    try {
      const list = await invoke<ClipboardEntry[]>("clipboard_list");
      setClips(list.slice(0, 30));
      setClipboardError("");
    } catch (reason) {
      setClipboardError(`${COPY[language].clipFail}${errorText(reason)}`);
    }
  }, [language]);

  const loadMemos = useCallback(async () => {
    try {
      const list = await invoke<WorkspaceMemoItem[]>("memo_workspace_list", { includeArchived: false });
      setMemoItems(list);
    } catch (reason) {
      setMemoError(`${COPY[language].memoFail}${errorText(reason)}`);
    }
  }, [language]);

  useEffect(() => {
    invoke<Record<string, unknown>>("get_config")
      .then((cfg) => {
        if (cfg?.language === "en" || cfg?.language === "zh") setLanguage(cfg.language);
      })
      .catch(() => {});
    invoke<boolean>("tray_panel_get_pinned")
      .then((val) => setPinned(Boolean(val)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadClipboard();
    void loadMemos();
  }, [loadClipboard, loadMemos]);

  // No open/close animation: the panel is shown and hidden as is. The backend
  // announces both transitions so the page can reset any stale state.
  useEffect(() => {
    const unlistenShow = listen("tray-panel-show", () => {});
    const unlistenHide = listen("tray-panel-hide", () => {
      void invoke("tray_panel_finish_hide").catch(() => {});
    });
    return () => {
      void unlistenShow.then((stop) => stop());
      void unlistenHide.then((stop) => stop());
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        void invoke("tray_panel_hide").catch(() => {});
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const unlistenClip = listen("clipboard-changed", () => {
      void loadClipboard();
    });
    const unlistenWorkspace = listen<{ id?: number | null }>("workspace-changed", (event) => {
      void loadMemos();
      const changedId = event.payload?.id ?? null;
      if (
        editingRef.current &&
        (changedId === null || activeMemoIdRef.current === changedId) &&
        (changedId === null || savingOwnIdRef.current !== changedId)
      ) {
        if (dirtyRef.current) {
          setExternalConflict(true);
        } else {
          const id = activeMemoIdRef.current;
          if (id === null) return;
          const actionVersion = memoActionVersionRef.current;
          const refreshVersion = ++memoRefreshVersionRef.current;
          const stillCurrent = () => actionVersion === memoActionVersionRef.current
            && refreshVersion === memoRefreshVersionRef.current && activeMemoIdRef.current === id;
          invoke<Memo>("memo_get", { id })
            .then((fresh) => {
              if (!stillCurrent()) return;
              if (dirtyRef.current) {
                setExternalConflict(true);
              } else {
                setActiveMemo(fresh);
                setDraftTitle(fresh.title);
                setDraftContent(fresh.content);
              }
            })
            .catch((reason) => {
              if (!stillCurrent()) return;
              if (dirtyRef.current) setExternalConflict(true);
              setMemoError(`${COPY[language].memoFail}${errorText(reason)}`);
            });
        }
      }
    });
    const unlistenLanguage = listen<string>("language-changed", ({ payload }) => {
      if (payload === "zh" || payload === "en") setLanguage(payload);
    });
    return () => {
      void unlistenClip.then((stop) => stop());
      void unlistenWorkspace.then((stop) => stop());
      void unlistenLanguage.then((stop) => stop());
    };
  }, [loadClipboard, loadMemos]);

  useEffect(() => {
    let cancelled = false;
    const imageClips = clips.filter(isImageEntry).slice(0, 12);
    for (const clip of imageClips) {
      if (thumbUrls.current[clip.id]) continue;
      invoke<ArrayBuffer>("clipboard_get_thumbnail", { id: clip.id })
        .then((buf) => {
          if (cancelled || thumbUrls.current[clip.id]) return;
          const url = URL.createObjectURL(new Blob([buf], { type: "image/png" }));
          thumbUrls.current[clip.id] = url;
          setThumbnails((prev) => ({ ...prev, [clip.id]: url }));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [clips]);

  useEffect(() => () => {
    Object.values(thumbUrls.current).forEach((url) => URL.revokeObjectURL(url));
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
  }, []);

  const togglePinned = async () => {
    const next = !pinned;
    setPinned(next);
    try {
      await invoke("tray_panel_set_pinned", { pinned: next });
    } catch {
      setPinned(!next);
    }
  };

  const openMain = async (page?: string, memoId?: number) => {
    if (dirtyRef.current && editingRef.current) {
      if (!(await saveMemo())) return;
    }
    await invoke("tray_panel_open_main", { page: page ?? null, memoId: memoId ?? null }).catch((reason) => {
      setMemoError(`${t.memoFail}${errorText(reason)}`);
    });
  };

  const runTranslate = async () => {
    const text = translateInput.trim();
    if (!text || translating) return;
    setTranslating(true);
    setTranslateError("");
    try {
      const res = await invoke<TranslateResult>("ai_translate", {
        text,
        target: targetLang,
        source: sourceLang === "auto" ? null : sourceLang,
      });
      setTranslateOutput(res.text);
    } catch (reason) {
      setTranslateError(`${t.translateFail}${errorText(reason)}`);
    } finally {
      setTranslating(false);
    }
  };

  const pasteForTranslate = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setTranslateInput(text);
    } catch (reason) {
      setTranslateError(`${t.translateFail}${errorText(reason)}`);
    }
  };

  const copyText = async (value: string, onDone: () => void) => {
    try {
      await navigator.clipboard.writeText(value);
      onDone();
    } catch (reason) {
      setTranslateError(`${t.translateFail}${errorText(reason)}`);
    }
  };

  const copyClipEntry = async (entry: ClipboardEntry) => {
    setClipboardError("");
    try {
      if (isImageEntry(entry)) {
        const buf = await invoke<ArrayBuffer>("clipboard_get_image", { id: entry.id });
        await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([buf], { type: "image/png" }) })]);
      } else {
        await navigator.clipboard.writeText(entry.text || "");
      }
    } catch (reason) {
      setClipboardError(`${t.clipFail}${errorText(reason)}`);
      return;
    }
    setCopiedClipId(entry.id);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedClipId(null), 1200);
  };

  const deleteClip = async (id: number) => {
    setClipboardError("");
    try {
      await invoke("clipboard_delete", { id });
      await loadClipboard();
    } catch (reason) {
      setClipboardError(`${t.clipFail}${errorText(reason)}`);
    }
  };

  const deleteMemo = async (id: number) => {
    memoActionVersionRef.current += 1;
    setConfirmDeleteMemo(null);
    setMemoError("");
    try {
      await invoke("memo_delete", { id });
      if (activeMemoIdRef.current === id) {
        setEditing(false);
        setActiveMemo(null);
        setDirty(false);
      }
      await loadMemos();
    } catch (reason) {
      setMemoError(`${t.memoFail}${errorText(reason)}`);
    }
  };

  const filteredClips = useMemo(() => {
    const q = clipQuery.trim().toLowerCase();
    if (!q) return clips;
    return clips.filter((c) => (c.text || "").toLowerCase().includes(q) || (c.image_path || "").toLowerCase().includes(q));
  }, [clips, clipQuery]);

  const filteredMemos = useMemo(() => {
    const q = memoQuery.trim().toLowerCase();
    const sorted = [...memoItems].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.memo.modified || "").localeCompare(a.memo.modified || "");
    });
    if (!q) return sorted;
    return sorted.filter(
      (item) =>
        item.memo.title.toLowerCase().includes(q) ||
        item.memo.content.toLowerCase().includes(q),
    );
  }, [memoItems, memoQuery]);

  const executePendingAction = async (action: PendingAction) => {
    const version = ++memoActionVersionRef.current;
    setPendingAction(null);
    setExternalConflict(false);
    setMemoError("");
    setSaveFeedback("");
    if (action.kind === "list") {
      setEditing(false);
      setActiveMemo(null);
      setDirty(false);
      return;
    }
    if (action.kind === "new") {
      setActiveMemo(null);
      setDraftTitle("");
      setDraftContent("");
      setDirty(false);
      setEditing(true);
      return;
    }
    if (action.kind === "open" && action.id !== undefined) {
      try {
        const fresh = await invoke<Memo>("memo_get", { id: action.id });
        if (version !== memoActionVersionRef.current) return;
        setActiveMemo(fresh);
        setDraftTitle(fresh.title);
        setDraftContent(fresh.content);
        setDirty(false);
        setEditing(true);
      } catch (reason) {
        setMemoError(`${t.memoFail}${errorText(reason)}`);
      }
    }
  };

  const requestMemoAction = (action: PendingAction) => {
    if (dirtyRef.current && editingRef.current) {
      setPendingAction(action);
      return;
    }
    void executePendingAction(action);
  };

  const saveMemo = async (): Promise<boolean> => {
    if (saving) return false;
    memoRefreshVersionRef.current += 1;
    setSaving(true);
    setMemoError("");
    setSaveFeedback("");
    const now = nowStamp();
    const title = draftTitle.trim() || t.titlePlaceholder;
    const saveVersion = memoActionVersionRef.current;
    const draftVersion = draftVersionRef.current;
    try {
      let saved: Memo;
      if (activeMemo) {
        savingOwnIdRef.current = activeMemo.id;
        saved = await invoke<Memo>("memo_update", {
          memo: { ...activeMemo, title, content: draftContent, modified: now, time: now },
          expected: activeMemo,
        });
      } else {
        const id = Date.now();
        savingOwnIdRef.current = id;
        saved = await invoke<Memo>("memo_create", {
          memo: { id, title, content: draftContent, time: now, created: now, modified: now, tags: [] },
        });
      }
      if (saveVersion !== memoActionVersionRef.current) return false;
      setActiveMemo(saved);
      setExternalConflict(false);
      const unchanged = draftVersion === draftVersionRef.current;
      if (unchanged) {
        setDraftTitle(saved.title);
        setDraftContent(saved.content);
        dirtyRef.current = false;
        setDirty(false);
        setSaveFeedback(t.saved);
        window.setTimeout(() => setSaveFeedback(""), 1400);
      }
      await loadMemos();
      return unchanged && saveVersion === memoActionVersionRef.current && draftVersion === draftVersionRef.current;
    } catch (reason) {
      if (saveVersion === memoActionVersionRef.current) {
        if (reason === "memo_conflict") setExternalConflict(true);
        else setMemoError(`${t.memoFail}${errorText(reason)}`);
      }
      return false;
    } finally {
      setSaving(false);
      savingOwnIdRef.current = null;
    }
  };

  const reloadActiveMemo = async () => {
    if (!activeMemo) return;
    const actionVersion = memoActionVersionRef.current;
    const refreshVersion = ++memoRefreshVersionRef.current;
    const draftVersion = draftVersionRef.current;
    const stillCurrent = () => actionVersion === memoActionVersionRef.current
      && refreshVersion === memoRefreshVersionRef.current && draftVersion === draftVersionRef.current;
    try {
      const fresh = await invoke<Memo>("memo_get", { id: activeMemo.id });
      if (!stillCurrent()) return;
      setActiveMemo(fresh);
      setDraftTitle(fresh.title);
      setDraftContent(fresh.content);
      setDirty(false);
      setExternalConflict(false);
      setMemoError("");
    } catch (reason) {
      if (stillCurrent()) setMemoError(`${t.memoFail}${errorText(reason)}`);
    }
  };

  return (
    <div className="tray-panel" data-lang={language}>
      <header className="tray-panel-header">
        <div className="tray-panel-brand">
          <img className="tray-panel-paw" src={APP_ICON_URL} alt="" aria-hidden="true" />
          <h1>{t.title}</h1>
        </div>
        <div className="tray-panel-header-actions">
          <button
            type="button"
            className={`tray-panel-icon-btn${pinned ? " is-pinned" : ""}`}
            aria-pressed={pinned}
            aria-label={pinned ? t.unpin : t.pin}
            title={pinned ? t.unpin : t.pin}
            onClick={() => void togglePinned()}
          >
            {pinned ? "📌" : "📍"}
          </button>
          <button
            type="button"
            className="tray-panel-open-main"
            onClick={() => openMain()}
          >
            {t.openMain} ↗
          </button>
        </div>
      </header>

      <nav className="tray-panel-tabs" role="tablist">
        {(["translate", "clipboard", "markdown"] as Tab[]).map((key) => {
          const label = key === "translate" ? t.tabTranslate : key === "clipboard" ? t.tabClipboard : t.tabMarkdown;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`tray-panel-tab${tab === key ? " is-active" : ""}`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          );
        })}
      </nav>

      <main className="tray-panel-body">
        <section className="tray-panel-pane tray-translate-pane" hidden={tab !== "translate"}>
          <div className="tray-row-between">
            <div className="tray-lang-bar">
              <select
                aria-label="source language"
                value={sourceLang}
                onChange={(e) => setSourceLang(e.target.value as "auto" | LanguageCode)}
              >
                <option value="auto">{t.autoDetect}</option>
                {LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>{lang[language]}</option>
                ))}
              </select>
              <span className="tray-lang-arrow" aria-hidden="true">→</span>
              <select
                aria-label="target language"
                value={targetLang}
                onChange={(e) => setTargetLang(e.target.value as LanguageCode)}
              >
                {LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>{lang[language]}</option>
                ))}
              </select>
            </div>
            <button type="button" className="tray-ghost-btn" onClick={() => void pasteForTranslate()}>
              {t.paste}
            </button>
          </div>
          <textarea
            className="tray-textarea"
            placeholder={t.translatePlaceholder}
            value={translateInput}
            onChange={(e) => setTranslateInput(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void runTranslate();
              }
            }}
          />
          <div className="tray-row-end">
            <button
              type="button"
              className="tray-accent-btn"
              disabled={translating || !translateInput.trim()}
              onClick={() => void runTranslate()}
            >
              {translating ? t.translating : t.translateBtn}
            </button>
          </div>
          {translateError && <p className="tray-error" role="alert">{translateError}</p>}
          <div className="tray-result-box">
            <div className="tray-result-text">
              {translateOutput || <span className="tray-muted">{t.resultPlaceholder}</span>}
            </div>
            <div className="tray-row-end">
              <button
                type="button"
                className="tray-neutral-btn"
                disabled={!translateOutput}
                onClick={() => void copyText(translateOutput, () => {
                  setTranslateCopied(true);
                  window.setTimeout(() => setTranslateCopied(false), 1200);
                })}
              >
                {translateCopied ? t.copied : t.copy}
              </button>
            </div>
          </div>
        </section>

        <section className="tray-panel-pane tray-clipboard-pane" hidden={tab !== "clipboard"}>
          <div className="tray-row-between">
            <input
              type="search"
              className="tray-input"
              placeholder={t.clipSearch}
              value={clipQuery}
              onChange={(e) => setClipQuery(e.target.value)}
            />
            <button type="button" className="tray-ghost-btn" onClick={() => openMain("clipboard")}>
              {t.viewAll} →
            </button>
          </div>
           {clipboardError && <p className="tray-error" role="alert">{clipboardError}</p>}
           <div className="tray-list">
            {filteredClips.length === 0 ? (
              <p className="tray-empty">{t.clipEmpty}</p>
            ) : filteredClips.map((entry) => (
              <div className="tray-clip-row" key={entry.id}>
                <div className="tray-clip-content">
                  {thumbnails[entry.id] ? (
                    <img src={thumbnails[entry.id]} alt="" className="tray-clip-thumb" />
                  ) : null}
                  <span className="tray-clip-text">
                    {entry.text || (isImageEntry(entry) ? t.clipImage : "")}
                  </span>
                </div>
                <button
                  type="button"
                  className="tray-neutral-btn tray-sm-btn"
                  onClick={() => void copyClipEntry(entry)}
                >
                  {copiedClipId === entry.id ? t.copied : t.copy}
                </button>
                <button
                  type="button"
                  className="tray-ghost-btn tray-sm-btn tray-delete-btn"
                  onClick={() => void deleteClip(entry.id)}
                >
                  {t.delete}
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="tray-panel-pane tray-markdown-pane" hidden={tab !== "markdown"}>
          {!editing ? (
            <>
              <div className="tray-row-between">
                <input
                  type="search"
                  className="tray-input"
                  placeholder={t.memoSearch}
                  value={memoQuery}
                  onChange={(e) => setMemoQuery(e.target.value)}
                />
                <button
                  type="button"
                  className="tray-accent-btn tray-sm-btn"
                  onClick={() => requestMemoAction({ kind: "new" })}
                >
                  + {t.newMemo}
                </button>
              </div>
              {memoError && <p className="tray-error" role="alert">{memoError}</p>}
              <div className="tray-list">
                {filteredMemos.length === 0 ? (
                  <p className="tray-empty">{t.memoEmpty}</p>
                ) : filteredMemos.map((item) => (
                  <div key={item.memo.id} className="tray-memo-row">
                    <button
                      type="button"
                      className="tray-memo-main"
                      onClick={() => requestMemoAction({ kind: "open", id: item.memo.id })}
                    >
                      <div className="tray-memo-row-head">
                        <span className="tray-memo-title">{item.memo.title || t.titlePlaceholder}</span>
                        {item.pinned && <span className="tray-badge">{t.pinTag}</span>}
                      </div>
                      <span className="tray-memo-snippet">
                        {item.memo.content.replace(/\s+/g, " ").trim() || "…"}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="tray-ghost-btn tray-sm-btn tray-delete-btn"
                      onClick={() =>
                        confirmDeleteMemo === item.memo.id
                          ? void deleteMemo(item.memo.id)
                          : setConfirmDeleteMemo(item.memo.id)
                      }
                    >
                      {confirmDeleteMemo === item.memo.id ? t.confirmDelete : t.delete}
                    </button>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="tray-memo-editor">
              <div className="tray-row-between">
                <button
                  type="button"
                  className="tray-ghost-btn"
                  onClick={() => requestMemoAction({ kind: "list" })}
                >
                  ← {t.back}
                </button>
                <div className="tray-editor-actions">
                  {activeMemo && (
                    <button
                      type="button"
                      className="tray-ghost-btn"
                      onClick={() => openMain("memo", activeMemo.id)}
                    >
                      {t.openInMain}
                    </button>
                  )}
                  <button
                    type="button"
                    className="tray-accent-btn tray-sm-btn"
                    disabled={saving}
                    onClick={() => void saveMemo()}
                  >
                    {saving ? t.saving : saveFeedback || t.save}
                  </button>
                </div>
              </div>
              {externalConflict && (
                <div className="tray-banner" role="status">
                  <span>{t.externalUpdate}</span>
                  <button type="button" className="tray-neutral-btn tray-sm-btn" onClick={() => void reloadActiveMemo()}>
                    {t.reload}
                  </button>
                </div>
              )}
              {pendingAction && (
                <div className="tray-banner tray-confirm" role="alertdialog" aria-label={t.dirtyHint}>
                  <span>{t.dirtyHint}</span>
                  <div className="tray-confirm-btns">
                    <button
                      type="button"
                      className="tray-accent-btn tray-sm-btn"
                      onClick={async () => {
                        if (await saveMemo()) await executePendingAction(pendingAction);
                      }}
                    >
                      {t.saveAndContinue}
                    </button>
                    <button
                      type="button"
                      className="tray-neutral-btn tray-sm-btn"
                      onClick={() => void executePendingAction(pendingAction)}
                    >
                      {t.discard}
                    </button>
                    <button
                      type="button"
                      className="tray-ghost-btn"
                      onClick={() => setPendingAction(null)}
                    >
                      {t.cancel}
                    </button>
                  </div>
                </div>
              )}
              {memoError && <p className="tray-error" role="alert">{memoError}</p>}
              <input
                type="text"
                className="tray-input tray-title-input"
                placeholder={t.titlePlaceholder}
                value={draftTitle}
                onChange={(e) => {
                  draftVersionRef.current += 1;
                  dirtyRef.current = true;
                  setDraftTitle(e.target.value);
                  setDirty(true);
                }}
              />
              <textarea
                className="tray-textarea tray-memo-textarea"
                placeholder={t.contentPlaceholder}
                value={draftContent}
                onChange={(e) => {
                  draftVersionRef.current += 1;
                  dirtyRef.current = true;
                  setDraftContent(e.target.value);
                  setDirty(true);
                }}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    void saveMemo();
                  }
                }}
              />
            </div>
          )}
        </section>
      </main>

      <footer className="tray-panel-footer">{t.footer}</footer>
    </div>
  );
}
