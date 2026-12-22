import type { Lang } from "../i18n/lang";

export function MemoCategories({ language, category, tag, tags, onCategory, onTag }: {
  language: Lang; category: string; tag: string; tags: string[];
  onCategory: (category: string) => void; onTag: (tag: string) => void;
}) {
  const en = language === "en";
  return <nav className="memo-categories" aria-label={en ? "Note categories" : "笔记分类"}>
    {[["all", en ? "All notes" : "全部笔记"], ["pinned", en ? "Pinned" : "固定"], ["archived", en ? "Archived" : "归档"]].map(([id, label]) =>
      <button key={id} className={category === id ? "active" : ""} aria-current={category === id ? "page" : undefined} onClick={() => onCategory(id)}>{label}</button>)}
    <label>{en ? "Tags" : "标签"}
      <select aria-label={en ? "Filter by tag" : "标签筛选"} value={tag} onChange={event => onTag(event.target.value)}>
        <option value="">{en ? "All tags" : "全部标签"}</option>
        {tags.map(value => <option key={value} value={value}>{value}</option>)}
      </select>
    </label>
  </nav>;
}
