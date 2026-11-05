import { useEffect, useLayoutEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type ReadData } from "../api";
import { ErrorLine, ScoreBadge } from "../components";
import { useAsync } from "../hooks";

// Reading position and font size are per-viewer conveniences; losing them is harmless.
const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* private window */
    }
  },
};

const posKey = (id: string) => `inkforge:read:${id}`;
const FONT_KEY = "inkforge:read:font";

export function readProgress(id: string): number {
  const v = Number(store.get(posKey(id)));
  return Number.isFinite(v) ? v : 0;
}

const scrollFraction = () => {
  const room = document.documentElement.scrollHeight - innerHeight;
  return room > 0 ? Math.min(1, scrollY / room) : 0;
};

export default function ReaderPage() {
  const { id = "" } = useParams();
  const data = useAsync(() => api.get<ReadData>(`/books/${id}/read`), [id]);
  const [font, setFont] = useState(() => Number(store.get(FONT_KEY)) || 18);
  const [pct, setPct] = useState(0);

  // Return to where the reader left off.
  useLayoutEffect(() => {
    if (!data.data) return;
    scrollTo(0, readProgress(id) * (document.documentElement.scrollHeight - innerHeight));
  }, [data.data, id]);

  useEffect(() => {
    if (!data.data) return;
    const onScroll = () => {
      const f = scrollFraction();
      setPct(f);
      store.set(posKey(id), f.toFixed(4));
    };
    onScroll();
    addEventListener("scroll", onScroll, { passive: true });
    return () => removeEventListener("scroll", onScroll);
  }, [data.data, id]);

  const size = (d: number) => {
    const next = Math.min(26, Math.max(14, font + d));
    setFont(next);
    store.set(FONT_KEY, String(next));
  };

  if (data.error) return <div className="page"><ErrorLine error={data.error} /></div>;
  if (!data.data) return <div className="page"><div className="muted">加载中…</div></div>;
  const { book, chapters, ai_score_max: max } = data.data;
  const written = chapters.filter((c) => c.text);
  const pending = chapters.filter((c) => !c.text);

  return (
    <div className="reader">
      <div className="readbar">
        <Link to="/shelf" className="btn ghost sm">
          ← 书架
        </Link>
        <details className="toc">
          <summary>目录</summary>
          <ol>
            {chapters.map((c) => (
              <li key={c.id}>
                {c.text ? (
                  <a
                    href={`#ch-${c.ord}`}
                    onClick={(e) => {
                      e.preventDefault();
                      document.getElementById(`ch-${c.ord}`)?.scrollIntoView();
                      e.currentTarget.closest("details")?.removeAttribute("open");
                    }}
                  >
                    {c.title}
                  </a>
                ) : (
                  <span className="muted">{c.title}（还在写）</span>
                )}
              </li>
            ))}
          </ol>
        </details>
        <span className="readtitle">{book.title}</span>
        <span className="spacer" />
        <span className="muted sm">{Math.round(pct * 100)}%</span>
        <button className="btn ghost sm" onClick={() => size(-1)} aria-label="字号减小">
          A-
        </button>
        <button className="btn ghost sm" onClick={() => size(1)} aria-label="字号增大">
          A+
        </button>
        <div className="readprogress" style={{ width: `${pct * 100}%` }} />
      </div>

      <article className="readpage" style={{ fontSize: font }}>
        <header>
          <h1>{book.title}</h1>
          <p>{book.premise}</p>
        </header>
        {written.map((c) => (
          <section key={c.id} id={`ch-${c.ord}`}>
            <h2>{c.title}</h2>
            <div className="readchap-meta">
              {c.word_count.toLocaleString()} 字 <ScoreBadge score={c.ai_score} max={max} />
            </div>
            {c.text
              .split(/\n+/)
              .filter((p) => p.trim())
              .map((p, i) => (
                <p key={i}>{p.trim()}</p>
              ))}
          </section>
        ))}
        <footer>
          {pending.length > 0 ? (
            <>
              后面还有 {pending.length} 段没写完。<Link to={`/books/${book.id}?tab=write`}>去工作台看进度</Link>
            </>
          ) : (
            "全文完"
          )}
        </footer>
      </article>
    </div>
  );
}
