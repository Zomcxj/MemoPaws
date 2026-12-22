import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Lang } from "../components/Sidebar";
import "./WorkbenchPage.css";

type Page = "recognize" | "memo" | "keys" | "clipboard" | "settings";
interface Memo { id: number; title: string; content: string; modified: string; pinned: boolean; archived: boolean }
interface ClipboardEntry { id: number; text: string | null; content_type: string; time: string }
interface Result { source: "memo" | "clipboard"; id: number; title: string; text: string; time: string }

const labels = {
  zh: { title: "工作台", subtitle: "最近内容与常用笔记，一览即达", search: "搜索剪贴板文本和笔记…", recentClip: "最近剪贴板", fixed: "固定笔记", recent: "最近修改", capture: "截图", new: "新建笔记", open: "打开", copy: "复制", copied: "已复制", empty: "没有匹配结果", emptyClips: "还没有剪贴板记录", emptyPinned: "固定的笔记会显示在这里", emptyRecent: "最近修改的笔记会显示在这里" },
  en: { title: "Workbench", subtitle: "Your recent activity and notes, at a glance", search: "Search clipboard text and notes…", recentClip: "Recent clipboard", fixed: "Pinned notes", recent: "Recently modified", capture: "Capture", new: "New note", open: "Open", copy: "Copy", copied: "Copied", empty: "No matching results", emptyClips: "No clipboard activity yet", emptyPinned: "Pinned notes will appear here", emptyRecent: "Recently edited notes will appear here" },
};

export function WorkbenchPage({ language, active: visible, onNavigate, onOpenMemo, onNewMemo }: { language: Lang; active: boolean; onNavigate: (page: Page) => void; onOpenMemo: (id: number) => void; onNewMemo: () => void }) {
  const t = labels[language];
  const [memos, setMemos] = useState<Memo[]>([]);
  const [clips, setClips] = useState<ClipboardEntry[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const request = useRef(0);
  const refreshToken = useRef(0);
  const feedbackTimer = useRef<number>();
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});

  const refresh = async () => {
    const token = ++refreshToken.current;
    const [notes, clipboard] = await Promise.all([
      invoke<Array<{memo: Memo; pinned: boolean; archived: boolean}>>("memo_workspace_list", { includeArchived: false }),
      invoke<ClipboardEntry[]>("clipboard_list"),
    ]);
    if (token !== refreshToken.current) return;
    setMemos(notes.map(({memo, pinned, archived}) => ({...memo, pinned, archived})).sort((a,b) => b.modified.localeCompare(a.modified)));
    const timestamp = (time: string) => Number.isNaN(Number(time)) ? Date.parse(time) : Number(time) * (Number(time) > 1e12 ? 1 : 1000);
    setClips([...clipboard].sort((a,b) => timestamp(b.time) - timestamp(a.time)).slice(0, 8));
  };
  useEffect(() => {
    const changed = () => { void refresh().catch(reason => setError(String(reason))); setRevision(value => value + 1); };
    const unlisten = listen("clipboard-changed", changed);
    window.addEventListener("memopaws-workspace-refresh", changed);
    return () => { refreshToken.current += 1; window.removeEventListener("memopaws-workspace-refresh", changed); void unlisten.then(stop => stop()); window.clearTimeout(feedbackTimer.current); };
  }, []);
  useEffect(() => { if (visible) { void refresh().catch(reason => setError(String(reason))); setRevision(value => value + 1); } }, [visible]);
  useEffect(() => {
    let live = true;
    const urls: string[] = [];
    setThumbnails({});
    for (const clip of clips.filter((item) => item.content_type === "image")) {
      invoke<ArrayBuffer>("clipboard_get_thumbnail", { id: clip.id }).then((buffer) => {
        if (!live) return;
        const url = URL.createObjectURL(new Blob([buffer]));
        urls.push(url);
        setThumbnails((current) => ({ ...current, [clip.id]: url }));
      }).catch(() => {});
    }
    return () => { live = false; urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [clips]);
  useEffect(() => {
    const token = ++request.current;
    const trimmed = query.trim();
    setResults([]); setError("");
    if (!trimmed) { setResults([]); setActive(0); return; }
    void invoke<Result[]>("global_search", { query: trimmed }).then((next) => {
      if (token === request.current) { setResults(next); setActive(0); }
    }).catch(reason => { if (token === request.current) { setResults([]); setError(String(reason)); } });
    return () => { request.current += 1; };
  }, [query, revision]);
  const open = (result: Result) => result.source === "memo" ? onOpenMemo(result.id) : onNavigate("clipboard");
  const copyResult = async (result: Result) => {
    try { await navigator.clipboard.writeText(result.text); setCopied(true); window.clearTimeout(feedbackTimer.current); feedbackTimer.current = window.setTimeout(() => setCopied(false), 1200); }
    catch (reason) { setError(String(reason)); }
  };

  return <section className="workbench" aria-label={t.title}>
    <header className="workbench-header"><div className="workbench-heading"><h1>{t.title}</h1><p>{t.subtitle}</p></div><div className="workbench-actions"><button className="workbench-action workbench-capture" onClick={() => { window.dispatchEvent(new CustomEvent("memopaws-capture")); }}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 6.5h3l1.2-2h5.6l1.2 2h3v9H3z"/><circle cx="10" cy="11" r="3"/></svg>{t.capture}</button><button className="workbench-action workbench-new" onClick={onNewMemo}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg>{t.new}</button></div></header>
    {error && <p role="alert">{error}</p>}
    <label className="workbench-search"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.8" cy="8.8" r="5.7"/><path d="m13 13 4 4"/></svg><input aria-label={t.search} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.search} onKeyDown={event => {
      if (event.key === "ArrowDown") { event.preventDefault(); setActive(index => Math.min(Math.max(0, results.length - 1), index + 1)); }
      if (event.key === "ArrowUp") { event.preventDefault(); setActive(index => Math.max(0, index - 1)); }
      if (event.key === "Enter" && results[active]) { event.preventDefault(); open(results[active]); }
    }} /></label>
    {query.trim() ? <div className="workbench-results" role="listbox" aria-label={t.search}>
      {results.length === 0 ? <p>{t.empty}</p> : results.map((result, index) => <article key={`${result.source}-${result.id}`} className={active === index ? "active" : ""} role="option" aria-selected={active === index}>
        <button className="workbench-result-open" aria-label={`${t.open}: ${result.title}`} onMouseEnter={() => setActive(index)} onClick={() => open(result)}><small>{result.source === "memo" ? (language === "en" ? "Note" : "笔记") : (language === "en" ? "Clipboard" : "剪贴板")} · {result.time}</small><strong>{result.title}</strong><span>{result.text}</span><span>{t.open}</span></button>
        <button onClick={() => void copyResult(result)}>{copied ? t.copied : t.copy}</button>
      </article>)}
    </div> : <div className="workbench-columns">
      <section className="workbench-card workbench-clipboard-card"><h2>{t.recentClip}<span>{clips.length}</span></h2>{clips.length ? clips.map((item) => <button className="workbench-clip" key={item.id} onClick={() => onNavigate("clipboard")}>{thumbnails[item.id] ? <img src={thumbnails[item.id]} alt="" /> : null}<span>{item.text || "[图片]"}</span></button>) : <p className="workbench-empty">{t.emptyClips}</p>}</section>
      <div className="workbench-side-cards"><section className="workbench-card workbench-pinned"><h2>{t.fixed}<span>{memos.filter((memo) => memo.pinned).length}</span></h2>{memos.filter((memo) => memo.pinned).length ? memos.filter((memo) => memo.pinned).map((memo) => <button className="workbench-note" key={memo.id} onClick={() => onOpenMemo(memo.id)}><strong>{memo.title}</strong><time>{memo.modified}</time></button>) : <p className="workbench-empty">{t.emptyPinned}</p>}</section><section className="workbench-card workbench-recent"><h2>{t.recent}<span>{Math.min(memos.length, 8)}</span></h2>{memos.length ? memos.slice(0, 8).map((memo) => <button className="workbench-note" key={`recent-${memo.id}`} onClick={() => onOpenMemo(memo.id)}><strong>{memo.title}</strong><time>{memo.modified}</time></button>) : <p className="workbench-empty">{t.emptyRecent}</p>}</section></div>
    </div>}
  </section>;
}
