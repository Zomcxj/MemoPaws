import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SegmentedControl } from "../components/SegmentedControl";
import { MemoCategories } from "../components/MemoCategories";
import type { Lang } from "../i18n/lang";
import type { Theme } from "../hooks/useTheme";
import { notifyWorkspaceChanged, type NoteNavigationRequest } from "../workspace";
import "./MemoPage.css";

interface Memo {
  id: number;
  time: string;
  created: string;
  modified: string;
  title: string;
  content: string;
  tags: string[];
  _file?: string;
  pinned?: boolean;
  archived?: boolean;
}

interface SearchResult {
  memo: Memo;
  line_number: number;
}

interface Revision {
  id: string;
  time: string;
  content: string;
}

type ViewMode = "edit" | "split" | "preview";

const MIN_PREVIEW_SCALE = 0.85;
const MAX_PREVIEW_SCALE = 1.35;
const PREVIEW_SCALE_STEP = 0.001;
const PREVIEW_CACHE_MAX = 50;

const copy = {
  zh: {
    page: "备忘录",
    new: "+ 新建",
    import: "导入",
    export: "导出",
    delete: "删除",
    search: "搜索备忘录...",
    loading: "正在整理备忘录…",
    searching: "正在搜索备忘录…",
    searchFail: "搜索失败：",
    noMatch: "没有匹配的备忘录",
    empty: "还没有备忘录，点击 + 开始记录",
    untitled: "未命名备忘录",
    mergeCopy: (n: number) => `合并复制 (${n})`,
    merged: "已合并复制",
    mergePick: "选择备忘录",
    insertDate: "插入日期",
    history: "历史版本",
    noRevisions: "暂无历史版本",
    restore: "恢复",
    restored: "已恢复该版本",
    counting: "搜索中…",
    count: (n: number) => `${n} 条`,
    close: "关闭",
    blankTitle: "选择一条备忘录",
    blankHint: "或创建一条新的记录。",
    title: "标题",
    tags: "标签:",
    tagsPh: "逗号分隔，如：工作,重要",
    content: "Markdown 内容",
    contentPh: "用 Markdown 写下此刻…",
    previewing: "正在生成预览…",
    save: "保存",
    saving: "保存中…",
    edit: "编辑",
    sync: "同步",
    preview: "预览",
    mode: "视图模式",
    newTitle: "新备忘录",
    imported: "导入的备忘录",
    importFail: "导入失败：",
    defaultFile: "备忘录",
    unsaved: "当前备忘录有未保存修改，确定切换吗？",
    externalUpdate: "该笔记已在其他窗口更新，草稿尚未保存。",
    reload: "重新加载",
    confirmDelete: "确定删除这条备忘录吗？",
    syncTodo: "暂未实现",
    copyCode: "复制代码",
    copied: "已复制",
    allCategory: "全部笔记", pinnedCategory: "固定", archivedCategory: "归档",
    pin: "固定", unpin: "取消固定", archive: "归档", restoreArchive: "恢复归档", archived: "查看归档", addTags: "批量加标签", removeTags: "批量移除标签", tagPrompt: "输入标签",
  },
  en: {
    page: "Memos",
    new: "+ New",
    import: "Import",
    export: "Export",
    delete: "Delete",
    search: "Search memos...",
    loading: "Loading memos…",
    searching: "Searching…",
    searchFail: "Search failed: ",
    noMatch: "No matching memos",
    empty: "No memos yet. Click + to start.",
    untitled: "Untitled memo",
    mergeCopy: (n: number) => `Merge copy (${n})`,
    merged: "Merged to clipboard",
    mergePick: "Select memo",
    insertDate: "Insert date",
    history: "History",
    noRevisions: "No revisions yet",
    restore: "Restore",
    restored: "Revision restored",
    counting: "Searching…",
    count: (n: number) => `${n} items`,
    close: "Close",
    blankTitle: "Select a memo",
    blankHint: "Or create a new one.",
    title: "Title",
    tags: "Tags:",
    tagsPh: "Comma-separated, e.g. work,important",
    content: "Markdown content",
    contentPh: "Write in Markdown…",
    previewing: "Rendering preview…",
    save: "Save",
    saving: "Saving…",
    edit: "Edit",
    sync: "Split",
    preview: "Preview",
    mode: "View mode",
    newTitle: "New memo",
    imported: "Imported memo",
    importFail: "Import failed: ",
    defaultFile: "memo",
    unsaved: "Memo has unsaved changes. Switch anyway?",
    externalUpdate: "This note was updated in another window. Your draft has not been saved.",
    reload: "Reload",
    confirmDelete: "Delete this memo?",
    syncTodo: "Not implemented yet",
    copyCode: "Copy code",
    copied: "Copied",
    allCategory: "All notes", pinnedCategory: "Pinned", archivedCategory: "Archived",
    pin: "Pin", unpin: "Unpin", archive: "Archive", restoreArchive: "Restore", archived: "Show archived", addTags: "Add tags", removeTags: "Remove tags", tagPrompt: "Enter tags",
  },
} as const;

const emptyDraft = (title: string): Memo => {
  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  return { id: Date.now(), time: now, created: now, modified: now, title, content: "", tags: [] };
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Template variables resolve at render/export time so the editor keeps the raw
// {{date}}/{{time}}/{{datetime}} text for future renders.
export const resolveTemplateVariables = (text: string) => {
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return text.replace(/\{\{datetime\}\}/g, `${date} ${time}`).replace(/\{\{date\}\}/g, date).replace(/\{\{time\}\}/g, time);
};

interface MemoPageProps {
  language?: Lang;
  onDirtyChange?: (dirty: boolean) => void;
  renderTheme: Theme;
  navigationRequest?: NoteNavigationRequest | null;
  onNavigationResult?: (key: number, accepted: boolean) => void;
}

export function MemoPage({ language = "zh", onDirtyChange, renderTheme, navigationRequest, onNavigationResult }: MemoPageProps) {
  const t = copy[language];
  const [memos, setMemos] = useState<Memo[]>([]);
  const [selected, setSelected] = useState<Memo | null>(null);
  const [mergeSelected, setMergeSelected] = useState<number[]>([]);
  const [merged, setMerged] = useState(false);
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restored, setRestored] = useState(false);
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [mode, setMode] = useState<ViewMode>("edit");
  const [preview, setPreview] = useState("");
  const [previewScale, setPreviewScale] = useState(1);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [filterTag, setFilterTag] = useState("");
  const [category, setCategory] = useState("all");
  const [batchTag, setBatchTag] = useState("");
  const dirtyRef = useRef(false);
  const showArchivedRef = useRef(showArchived);
  const queryRef = useRef(query);
  const knownMemoIds = useRef(new Set<number>());
  const editorSession = useRef({ id: selected?.id ?? null, generation: 0 });
  const selectedRef = useRef(selected);
  const savedSnapshot = useRef<Memo | null>(null);
  selectedRef.current = selected;
  dirtyRef.current = dirty;
  showArchivedRef.current = showArchived;
  queryRef.current = query;
  const navigationToken = useRef(0);
  const loadToken = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const searchToken = useRef(0);
  const renderToken = useRef(0);
  const previewCache = useRef(new Map<string, string>());
  const copyFeedbackTimer = useRef<number | null>(null);

  // A returning write may refresh the list, but only its original editor session.
  const isCurrentSession = (session: typeof editorSession.current) =>
    editorSession.current.id === session.id && editorSession.current.generation === session.generation;
  const replaceEditor = (memo: Memo | null) => {
    editorSession.current = { id: memo?.id ?? null, generation: editorSession.current.generation + 1 };
    selectedRef.current = memo;
    setSelected(memo);
  };
  const openSavedMemo = (memo: Memo | null) => {
    savedSnapshot.current = memo;
    replaceEditor(memo);
  };
  const syncMemoList = (memo: Memo) => {
    setMemos((current) => [memo, ...current.filter((item) => item.id !== memo.id)].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.modified.localeCompare(a.modified)));
  };

  const runSearch = async (value: string) => {
    const token = ++searchToken.current;
    setSearchError("");
    if (!value.trim()) {
      searchToken.current += 1;
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearchResults([]);
    setSearching(true);
    try {
      const [results, flags] = await Promise.all([
        invoke<SearchResult[]>("memo_search", { query: value }),
        invoke<Array<{memo: Memo; pinned: boolean; archived: boolean}>>("memo_workspace_list", { includeArchived: true }),
      ]);
      if (token === searchToken.current) {
        const byId = new Map(flags.map((entry) => [entry.memo.id, entry]));
        setSearchResults(results.flatMap((result) => {
          const entry = byId.get(result.memo.id);
          if (!entry) return [];
          return [{ ...result, memo: { ...result.memo, pinned: entry.pinned, archived: entry.archived } }];
        }));
      }
    } catch (reason) {
      if (token === searchToken.current) setSearchError(errorText(reason));
    } finally {
      if (token === searchToken.current) setSearching(false);
    }
  };

  const loadMemos = async (preferredId?: number, includeArchived = showArchivedRef.current, expectedSession = editorSession.current) => {
    const token = ++loadToken.current;
    setLoading(true);
    setError("");
    try {
      const values = await invoke<Array<{memo: Memo; pinned: boolean; archived: boolean}>>("memo_workspace_list", { includeArchived });
      if (token !== loadToken.current) return;
      const memosWithFlags = values.map(({memo, pinned, archived}) => ({...memo, pinned, archived})).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.modified.localeCompare(a.modified));
      for (const memo of memosWithFlags) knownMemoIds.current.add(memo.id);
      setMemos(memosWithFlags);
      if (isCurrentSession(expectedSession) && !(dirtyRef.current && !preferredId)) {
        const next = memosWithFlags.find((memo) => memo.id === (preferredId ?? editorSession.current.id)) ?? memosWithFlags.find((memo) => !memo.archived) ?? null;
        if (next?.id !== editorSession.current.id) openSavedMemo(next);
        else { savedSnapshot.current = next; selectedRef.current = next; setSelected(next); }
      }
      if (queryRef.current.trim()) await runSearch(queryRef.current);
    } catch (reason) {
      if (token === loadToken.current) setError(errorText(reason));
    } finally {
      if (token === loadToken.current) setLoading(false);
    }
  };

  useEffect(() => {
    void loadMemos();
    const refresh = () => { void loadMemos(); };
    window.addEventListener("memopaws-workspace-refresh", refresh);
    return () => { loadToken.current += 1; window.removeEventListener("memopaws-workspace-refresh", refresh); };
  }, []);
  useEffect(() => {
    if (!navigationRequest) return;
    const { key, id, create } = navigationRequest;
    const token = ++navigationToken.current;
    if (dirtyRef.current && !window.confirm(t.unsaved)) { onNavigationResult?.(key, false); return; }
    void Promise.all([
        create ? invoke<Memo>("memo_create", { memo: emptyDraft(t.newTitle) }) : invoke<Memo>("memo_get", { id }),
        invoke<Array<{memo: Memo; pinned: boolean; archived: boolean}>>("memo_workspace_list", { includeArchived: true }),
      ]).then(([memo, entries]) => {
        if (token !== navigationToken.current) return;
        loadToken.current += 1;
        const flags = entries.find((entry) => entry.memo.id === memo.id);
        const opened = { ...memo, pinned: flags?.pinned ?? false, archived: flags?.archived ?? false };
        knownMemoIds.current.add(memo.id);
        openSavedMemo(opened);
        syncMemoList(opened);
        setDirty(false); dirtyRef.current = false; setRevisions(null); setLoading(false);
        setShowArchived(flags?.archived ?? false); setCategory(flags?.archived ? "archived" : "all"); setFilterTag(""); setQuery(""); setSearchResults(null); searchToken.current += 1;
        onNavigationResult?.(key, true);
        if (create) notifyWorkspaceChanged();
      }).catch((reason) => { if (token === navigationToken.current) { setError(errorText(reason)); onNavigationResult?.(key, false); } });
    return () => { navigationToken.current += 1; };
  }, [navigationRequest?.key]);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => { onDirtyChange?.(false); }, [onDirtyChange]);

  useEffect(() => {
    if ((mode !== "preview" && mode !== "split") || !selected) {
      setPreviewLoading(false);
      return;
    }
    const token = ++renderToken.current;
    let active = true;
    const delay = mode === "split" ? 150 : 0;
    // Keep previous HTML while re-rendering to avoid flash (Python debounce behavior).
    if (!preview) setPreviewLoading(true);
    const timer = window.setTimeout(() => {
      const renderSource = resolveTemplateVariables(selected.content);
      const cacheKey = JSON.stringify({ content: renderSource, theme: renderTheme, scale: previewScale });
      const cached = previewCache.current.get(cacheKey);
      if (cached !== undefined) {
        if (active && token === renderToken.current) {
          setPreview(cached);
          setPreviewLoading(false);
        }
        return;
      }
      invoke<string>("memo_render", { content: renderSource, theme: renderTheme })
        .then((html) => {
          previewCache.current.set(cacheKey, html);
          if (previewCache.current.size > PREVIEW_CACHE_MAX) {
            const oldest = previewCache.current.keys().next().value;
            if (oldest !== undefined) previewCache.current.delete(oldest);
          }
          if (active && token === renderToken.current) setPreview(html);
        })
        .catch((reason) => {
          if (active && token === renderToken.current) setError(errorText(reason));
        })
        .finally(() => {
          if (active && token === renderToken.current) setPreviewLoading(false);
        });
    }, delay);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [mode, selected?.content, selected?.id, previewScale, renderTheme]);

  const visibleMemos: SearchResult[] = (query.trim()
    ? (searchResults ?? [])
    : memos.map((memo) => ({ memo, line_number: 1 }))).filter(({ memo }) =>
      Boolean(memo.archived) === showArchived && (!filterTag || memo.tags.includes(filterTag)) && (category !== "pinned" || memo.pinned));

  const workspaceFlag = async (flag: "pinned" | "archived", value: boolean) => {
    if (!selected || saving || (flag === "archived" && !canDiscard())) return;
    const session = { ...editorSession.current };
    const memoId = selected.id;
    setSaving(true);
    try {
      await invoke("memo_set_workspace_flag", { id: memoId, flag, value });
      const currentSession = isCurrentSession(session);
      setMemos((current) => current.map((memo) => memo.id === memoId ? { ...memo, [flag]: value } : memo));
      if (currentSession) {
        const updated = selectedRef.current?.id === memoId ? { ...selectedRef.current, [flag]: value } : null;
        if (updated) { selectedRef.current = updated; setSelected(updated); }
      }
      if (flag === "archived") {
        if (currentSession) { setDirty(false); dirtyRef.current = false; }
        await loadMemos(undefined, showArchivedRef.current, session);
      }
      notifyWorkspaceChanged();
    }
    catch (reason) { if (isCurrentSession(session)) setError(errorText(reason)); }
    finally { setSaving(false); }
  };
  const updateBatchTags = async (remove: boolean) => {
    if (!batchTag.trim() || saving || (selected && mergeSelected.includes(selected.id) && !canDiscard())) return;
    const affected = !!selected && mergeSelected.includes(selected.id);
    const session = { ...editorSession.current };
    setSaving(true);
    const tags = batchTag.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean);
    try {
      const result = await invoke<{updated: number; failed: Array<[number, string]>}>("memo_batch_update_tags", { ids: mergeSelected, add: remove ? [] : tags, remove: remove ? tags : [] });
      const reloadSelected = isCurrentSession(session) && affected && !result.failed.some(([id]) => id === session.id);
      if (reloadSelected) { setDirty(false); dirtyRef.current = false; }
      setBatchTag(""); await loadMemos(reloadSelected ? selected?.id : undefined, showArchivedRef.current, session);
      notifyWorkspaceChanged();
      if (result.failed.length && isCurrentSession(session)) setError(`${result.updated} updated; ${result.failed.map(([id, reason]) => `${id}: ${reason}`).join("; ")}`);
    } catch (reason) { if (isCurrentSession(session)) setError(errorText(reason)); }
    finally { setSaving(false); }
  };

  const search = async (value: string) => {
    setQuery(value);
    await runSearch(value);
  };

  useEffect(() => () => {
    searchToken.current += 1;
    renderToken.current += 1;
    if (copyFeedbackTimer.current !== null) window.clearTimeout(copyFeedbackTimer.current);
  }, []);

  const copyPreviewCode = async (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLButtonElement>("button[data-memo-code-copy]");
    if (!button) return;
    const block = button.closest<HTMLElement>(".memo-code-block");
    const code = block?.querySelector("pre")?.textContent;
    if (code === undefined || code === null) return;
    try {
      await navigator.clipboard.writeText(code);
      button.textContent = t.copied;
      button.setAttribute("aria-label", t.copied);
      if (copyFeedbackTimer.current !== null) window.clearTimeout(copyFeedbackTimer.current);
      copyFeedbackTimer.current = window.setTimeout(() => {
        button.textContent = t.copyCode;
        button.setAttribute("aria-label", t.copyCode);
      }, 1600);
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  const handlePreviewWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    setPreviewScale((current) => Math.min(
      MAX_PREVIEW_SCALE,
      Math.max(MIN_PREVIEW_SCALE, current - event.deltaY * PREVIEW_SCALE_STEP),
    ));
  };

  const canDiscard = () => !dirty || window.confirm(t.unsaved);

  const toggleMerge = (id: number) => {
    setMergeSelected((ids) => (ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id]));
  };
  // Merge source and button count share one derived set: every checked memo in
  // the full list, regardless of the current search filter.
  const mergePicked = memos.filter((memo) => mergeSelected.includes(memo.id));
  const mergeCopy = async () => {
    if (mergePicked.length < 2) return;
    const text = mergePicked.map((memo) => `# ${memo.title || t.untitled}\n\n${memo.content}`).join("\n\n---\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setMerged(true);
      window.setTimeout(() => setMerged(false), 1500);
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  const insertDate = () => {
    const editor = document.querySelector<HTMLTextAreaElement>(".memo-editor");
    if (!editor || !selected) return;
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const start = editor.selectionStart ?? selected.content.length;
    const end = editor.selectionEnd ?? start;
    patchSelected({ content: selected.content.slice(0, start) + stamp + selected.content.slice(end) });
    requestAnimationFrame(() => {
      editor.focus();
      editor.setSelectionRange(start + stamp.length, start + stamp.length);
    });
  };

  const openHistory = async () => {
    if (!selected) return;
    // Toggle: a second click hides the panel instead of refetching.
    if (revisions !== null) {
      setRevisions(null);
      return;
    }
    try {
      setRevisions(await invoke<Revision[]>("memo_revision_list", { id: selected.id }));
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  const restoreRevision = async (revisionId: string) => {
    if (!selected) return;
    // Restoring overwrites the editor: respect unsaved edits first.
    if (!canDiscard()) return;
    const session = { ...editorSession.current };
    setRestoring(true);
    try {
      const now = new Date().toISOString().replace("T", " ").slice(0, 19);
      const saved = await invoke<Memo>("memo_revision_restore", { id: selected.id, revisionId, now });
      if (isCurrentSession(session)) {
        const restoredMemo = { ...saved, pinned: selected.pinned, archived: selected.archived };
        savedSnapshot.current = restoredMemo;
        selectedRef.current = restoredMemo;
        setSelected(restoredMemo);
        setDirty(false); dirtyRef.current = false;
        setRestored(true);
        window.setTimeout(() => { if (isCurrentSession(session)) setRestored(false); }, 1500);
        const revisions = await invoke<Revision[]>("memo_revision_list", { id: selected.id });
        if (isCurrentSession(session)) setRevisions(revisions);
      }
      await loadMemos(isCurrentSession(session) ? saved.id : undefined, Boolean(selected.archived) || showArchivedRef.current, session);
      notifyWorkspaceChanged();
    } catch (reason) {
      if (isCurrentSession(session)) setError(errorText(reason));
    } finally {
      setRestoring(false);
    }
  };

  const deleteRevision = async (revisionId: string) => {
    if (!selected) return;
    const session = { ...editorSession.current };
    setRestoring(true);
    try {
      await invoke("memo_revision_delete", { id: selected.id, revisionId });
      const revisions = await invoke<Revision[]>("memo_revision_list", { id: selected.id });
      if (isCurrentSession(session)) setRevisions(revisions);
    } catch (reason) {
      if (isCurrentSession(session)) setError(errorText(reason));
    } finally {
      setRestoring(false);
    }
  };
  const selectMemo = (memo: Memo) => {
    if (selected?.id === memo.id || !canDiscard()) return;
    openSavedMemo(memo);
    navigationToken.current += 1;
    setDirty(false); dirtyRef.current = false;
    setRevisions(null);
  };

  const createDraft = async () => {
    if (!canDiscard()) return;
    const session = { ...editorSession.current };
    setSaving(true);
    setError("");
    try {
      const draft = emptyDraft(t.newTitle);
      const saved = await invoke<Memo>("memo_create", { memo: draft });
      knownMemoIds.current.add(saved.id);
      if (isCurrentSession(session)) {
        setDirty(false); dirtyRef.current = false;
        setMode("edit");
        searchToken.current += 1;
        setSearchResults(null);
        setQuery("");
      }
      await loadMemos(isCurrentSession(session) ? saved.id : undefined, showArchivedRef.current, session);
      notifyWorkspaceChanged();
    } catch (reason) {
      if (isCurrentSession(session)) setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (!selected) return;
    const session = { ...editorSession.current };
    setSaving(true);
    setError("");
    try {
      const now = new Date().toISOString().replace("T", " ").slice(0, 19);
      const memo = { ...selected, title: selected.title.trim() || t.defaultFile, time: now, modified: now };
      const exists = knownMemoIds.current.has(memo.id);
      const saved = exists
        ? await invoke<Memo>("memo_update", { memo, expected: savedSnapshot.current })
        : await invoke<Memo>("memo_create", { memo });
      knownMemoIds.current.add(saved.id);
      const persisted = { ...saved, pinned: memo.pinned, archived: memo.archived };
      syncMemoList(persisted);
      const currentSession = isCurrentSession(session);
      if (currentSession) {
        savedSnapshot.current = persisted;
        selectedRef.current = persisted;
        setSelected(persisted);
        setDirty(false); dirtyRef.current = false;
        searchToken.current += 1;
        setSearchResults([]);
      }
      await loadMemos(currentSession ? saved.id : undefined, Boolean(memo.archived) || showArchivedRef.current, session);
      notifyWorkspaceChanged();
    } catch (reason) {
      if (isCurrentSession(session)) setError(reason === "memo_conflict" ? t.externalUpdate : errorText(reason));
    } finally {
      setSaving(false);
    }
  };

  const reloadMemo = async () => {
    if (!selected) return;
    const session = { ...editorSession.current };
    try {
      const fresh = await invoke<Memo>("memo_get", { id: selected.id });
      if (!isCurrentSession(session)) return;
      openSavedMemo({ ...fresh, pinned: selected.pinned, archived: selected.archived });
      setDirty(false); dirtyRef.current = false;
      setError("");
    } catch (reason) {
      if (isCurrentSession(session)) setError(errorText(reason));
    }
  };

  const remove = async () => {
    if (!selected || !knownMemoIds.current.has(selected.id)) return;
    if (!window.confirm(t.confirmDelete)) return;
    const session = { ...editorSession.current };
    const memoId = selected.id;
    setSaving(true);
    setError("");
    try {
      await invoke("memo_delete", { id: memoId });
      knownMemoIds.current.delete(memoId);
      if (isCurrentSession(session)) {
        setDirty(false); dirtyRef.current = false;
        searchToken.current += 1;
        setSearchResults([]);
      }
      await loadMemos(undefined, showArchivedRef.current, session);
      notifyWorkspaceChanged();
    } catch (reason) {
      if (isCurrentSession(session)) { setError(errorText(reason)); await runSearch(query); }
    } finally {
      setSearching(false);
      setSaving(false);
    }
  };

  const patchSelected = (patch: Partial<Memo>) => {
    navigationToken.current += 1;
    const memo = selectedRef.current;
    replaceEditor(memo ? { ...memo, ...patch } : memo);
    setDirty(true); dirtyRef.current = true;
  };

  const importMemos = async (files: FileList | null) => {
    if (!files?.length || !canDiscard()) return;
    const session = { ...editorSession.current };
    const imported: Memo[] = [];
    for (const file of Array.from(files)) {
      try {
        const now = new Date().toISOString().replace("T", " ").slice(0, 19);
        imported.push({
          id: Date.now() + imported.length,
          time: now,
          created: now,
          modified: now,
          title: file.name.replace(/\.(md|txt)$/i, "") || t.imported,
          content: await file.text(),
          tags: [],
        });
      } catch (reason) {
        setError(`${t.importFail}${errorText(reason)}`);
      }
    }
    for (const memo of imported) {
      try {
        await invoke("memo_create", { memo });
      } catch (reason) {
        setError(`${t.importFail}${errorText(reason)}`);
      }
    }
    if (imported.length) {
      if (isCurrentSession(session)) { setDirty(false); dirtyRef.current = false; }
      await loadMemos(isCurrentSession(session) ? imported[imported.length - 1].id : undefined, showArchivedRef.current, session);
      notifyWorkspaceChanged();
    }
    if (fileInput.current) fileInput.current.value = "";
  };

  const exportMemo = () => {
    if (!selected) return;
    const title = selected.title || t.defaultFile;
    const body = `# ${title}\n\n${resolveTemplateVariables(selected.content)}`;
    const url = URL.createObjectURL(new Blob([body], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${title.replace(/[\\/:*?"<>|]/g, "_")}.md`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="memo-page" aria-label={t.page}>
      <MemoCategories language={language} category={category} tag={filterTag} tags={Array.from(new Set(memos.flatMap(memo => memo.tags))).sort()}
        onCategory={value => {
          setCategory(value);
          const archived = value === "archived";
          setShowArchived(archived);
          showArchivedRef.current = archived;
          void loadMemos(undefined, archived);
        }} onTag={setFilterTag} />
      <aside className="memo-rail">
        <header className="memo-rail-header">
          <div className="memo-rail-buttons">
            <button onClick={() => void createDraft()} disabled={saving}>{t.new}</button>
            <button onClick={() => fileInput.current?.click()} disabled={saving}>{t.import}</button>
            <button onClick={exportMemo} disabled={saving || !selected}>{t.export}</button>
            <button onClick={() => void mergeCopy()} disabled={saving || merged || mergePicked.length < 2}>{merged ? t.merged : t.mergeCopy(mergePicked.length)}</button>
            <button className="danger" onClick={() => void remove()} disabled={saving}>{t.delete}</button>
          </div>
          <input ref={fileInput} className="memo-file-input" type="file" accept=".md,.txt,text/markdown,text/plain" multiple onChange={(event) => void importMemos(event.target.files)} />
        </header>
        <label className="memo-search">
          <input value={query} disabled={saving} onChange={(event) => void search(event.target.value)} placeholder={t.search} />
        </label>
        <div className="memo-library-tools">
          <input aria-label={t.tagPrompt} value={batchTag} onChange={(event) => setBatchTag(event.target.value)} placeholder={t.tagPrompt} />
          <button disabled={!mergeSelected.length} onClick={() => void updateBatchTags(false)}>{t.addTags}</button><button disabled={!mergeSelected.length} onClick={() => void updateBatchTags(true)}>{t.removeTags}</button>
        </div>
        <div className="memo-list">
          {loading && <div className="memo-state">{t.loading}</div>}
          {!loading && searching && <div className="memo-state">{t.searching}</div>}
          {!loading && !searching && searchError && (
            <div className="memo-state memo-search-error" role="alert">{t.searchFail}{searchError}</div>
          )}
          {!loading && !searching && !searchError && visibleMemos.length === 0 && (
            <div className="memo-state">{query ? t.noMatch : t.empty}</div>
          )}
          {!loading && !searching && !searchError && visibleMemos.map((result) => (
            <div className="memo-list-row" key={result.memo.id}>
              <input
                type="checkbox"
                aria-label={t.mergePick}
                checked={mergeSelected.includes(result.memo.id)}
                onChange={() => toggleMerge(result.memo.id)}
              />
              <button
                disabled={saving}
                className={`memo-list-item ${selected?.id === result.memo.id ? "active" : ""}`}
                onClick={() => selectMemo(result.memo)}
              >
                <strong>{result.memo.pinned ? "★ " : ""}{result.memo.title || t.untitled}</strong>
                <span>{result.memo.tags.map((tag) => `#${tag}`).join(" ") || result.memo.content.split("\n")[0] || ""}</span>
              </button>
            </div>
          ))}
        </div>
        <div className="memo-count">{searching ? t.counting : t.count(visibleMemos.length)}</div>
      </aside>

      <main className="memo-workspace">
        {error && (
          <div className="memo-error" role="alert">
            <span>{error}</span>
            {error === t.externalUpdate && <button onClick={() => void reloadMemo()}>{t.reload}</button>}
            <button onClick={() => setError("")}>{t.close}</button>
          </div>
        )}
        {!loading && !selected && (
          <div className="memo-blank">
            <span>MP</span>
            <h2>{t.blankTitle}</h2>
            <p>{t.blankHint}</p>
          </div>
        )}
        {selected && (
          <>
            <div className="memo-editor-head">
              <input
                className="memo-title"
                aria-label={t.title}
                disabled={saving}
                value={selected.title}
                onChange={(event) => patchSelected({ title: event.target.value })}
                placeholder={t.title}
              />
              <div className="memo-tags-row">
                <span>{t.tags}</span>
                <input
                  className="memo-tags"
                  aria-label={t.tags}
                  disabled={saving}
                  value={selected.tags.join(", ")}
                  onChange={(event) =>
                    patchSelected({
                      tags: event.target.value
                        .split(/[,，]/)
                        .map((tag) => tag.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder={t.tagsPh}
                />
                <button className="memo-date-insert" onClick={insertDate} disabled={saving || mode === "preview"}>{t.insertDate}</button>
                <button onClick={() => void openHistory()} disabled={saving || restoring || !selected}>{restored ? t.restored : t.history}</button>
                <button disabled={saving} onClick={() => void workspaceFlag("pinned", !selected.pinned)}>{selected.pinned ? t.unpin : t.pin}</button>
                <button disabled={saving} onClick={() => void workspaceFlag("archived", !selected.archived)}>{selected.archived ? t.restoreArchive : t.archive}</button>
              </div>
            </div>
            {revisions !== null && (
              <div className="memo-history" role="list">
                {revisions.length === 0 && <div className="memo-history-empty">{t.noRevisions}</div>}
                {revisions.map((revision) => (
                  <div className="memo-history-row" key={revision.id} role="listitem">
                    <span className="memo-history-time">{revision.time}</span>
                    <span className="memo-history-preview">{revision.content.split("\n")[0] || t.untitled}</span>
                    <button onClick={() => void restoreRevision(revision.id)} disabled={restoring || saving}>{t.restore}</button>
                    <button onClick={() => void deleteRevision(revision.id)} disabled={restoring || saving}>{t.delete}</button>
                  </div>
                ))}
              </div>
            )}
            <div className={`memo-content memo-content-${mode}`}>
              {(mode === "edit" || mode === "split") && (
                <textarea
                  className="memo-editor"
                  aria-label={t.content}
                  disabled={saving}
                  value={selected.content}
                  onChange={(event) => patchSelected({ content: event.target.value })}
                  placeholder={t.contentPh}
                  spellCheck
                />
              )}
              {(mode === "split" || mode === "preview") && (
                previewLoading && !preview ? (
                  <div className="memo-preview-state" role="status">{t.previewing}</div>
                ) : (
                  <div
                    className="memo-preview"
                    onClick={copyPreviewCode}
                    onWheel={handlePreviewWheel}
                    style={{ "--memo-preview-scale": previewScale } as React.CSSProperties}
                    dangerouslySetInnerHTML={{ __html: preview }}
                  />
                )
              )}
            </div>
            <footer className="memo-footer">
              <div className="memo-footer-left">
                <button className="primary memo-save" onClick={() => void save()} disabled={saving}>
                  <img src="/assets/icons/save.svg" alt="" />
                  {saving ? t.saving : t.save}
                </button>
              </div>
              <SegmentedControl
                className="memo-mode is-wide"
                ariaLabel={t.mode}
                disabled={saving}
                value={mode}
                options={[
                  ["edit", t.edit],
                  ["split", t.sync],
                  ["preview", t.preview],
                ]}
                onChange={(next) => setMode(next as ViewMode)}
              />
            </footer>
          </>
        )}
      </main>
    </section>
  );
}
