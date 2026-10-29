import { useState } from "react";
import { Link } from "react-router-dom";
import { api, STATUS_LABEL, type Book } from "../api";
import { Empty, ErrorLine, fmtTime, Tags, useTags } from "../components";
import { useAsync } from "../hooks";

export default function BooksPage() {
  const [tag, setTag] = useState("");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const { data: tags } = useTags();
  const books = useAsync(() => {
    const p = new URLSearchParams();
    if (tag) p.set("tag", tag);
    if (status) p.set("status", status);
    if (q) p.set("q", q);
    return api.get<Book[]>(`/books?${p}`);
  }, [tag, status, q]);

  return (
    <div className="page">
      <header className="pagehead">
        <h1>书库</h1>
        <p className="sub">所有开过的书。按标签、状态筛选，或者搜书名。</p>
      </header>
      <div className="toolbar">
        <input placeholder="搜索书名、梗概" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">所有标签</option>
          {(tags ?? []).map((t) => (
            <option key={t.id} value={t.name}>
              {t.dimension} · {t.name}
            </option>
          ))}
        </select>
      </div>
      <ErrorLine error={books.error} />
      {books.data?.length === 0 && (
        <Empty>
          书库是空的。去 <Link to="/">创意池</Link> 挑一条创意开书。
        </Empty>
      )}
      <div className="cards">
        {(books.data ?? []).map((b) => (
          <Link key={b.id} to={`/books/${b.id}`} className="card book">
            <div className="cardtop">
              <span className="badge">{STATUS_LABEL[b.status] ?? b.status}</span>
              <span className="badge">{b.form === "short" ? "短故事" : "长篇"}</span>
              <span className="spacer" />
              <span className="muted sm">{fmtTime(b.updated_at)}</span>
            </div>
            <h3>{b.title}</h3>
            <p className="logline">{b.premise}</p>
            <Progress value={b.word_count} total={b.target_words} />
            <Tags tags={b.tags} />
          </Link>
        ))}
      </div>
    </div>
  );
}

export function Progress({ value, total }: { value: number; total: number }) {
  const pct = total ? Math.min(100, Math.round((value / total) * 100)) : 0;
  return (
    <div className="progress" title={`${value} / ${total} 字`}>
      <div className="bar" style={{ width: `${pct}%` }} />
      <span>
        {value.toLocaleString()} / {total.toLocaleString()} 字
      </span>
    </div>
  );
}
