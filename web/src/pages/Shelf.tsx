import { Link } from "react-router-dom";
import { api, type ShelfBook } from "../api";
import { Empty, ErrorLine, ScoreBadge, Tags } from "../components";
import { useAsync } from "../hooks";
import { readProgress } from "./Reader";

// A stable cover colour per title, from the same night-sky family as the site.
function coverHue(title: string) {
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return 200 + (h % 90);
}

export default function ShelfPage() {
  const shelf = useAsync(() => api.get<{ ai_score_max: number; books: ShelfBook[] }>("/shelf"), []);
  const books = shelf.data?.books ?? [];
  const finished = books.filter((b) => b.finished);
  const writing = books.filter((b) => !b.finished);
  const row = (list: ShelfBook[]) => (
    <div className="shelf">
      {list.map((b) => (
        <Cover key={b.id} b={b} max={shelf.data!.ai_score_max} />
      ))}
    </div>
  );
  return (
    <div className="page">
      <header className="pagehead">
        <h1>书架</h1>
        <p className="sub">写好的书都在这里，点封面就能读，读到哪儿会记住。</p>
      </header>
      <ErrorLine error={shelf.error} />
      {shelf.data && books.length === 0 && (
        <Empty>
          书架还是空的。去 <Link to="/books">书库</Link> 打开一本书，在“正文”里写完第一段就会出现在这里。
        </Empty>
      )}
      {finished.length > 0 && (
        <section>
          <h2 className="shelfhead">已写完</h2>
          {row(finished)}
        </section>
      )}
      {writing.length > 0 && (
        <section>
          <h2 className="shelfhead">还在写</h2>
          {row(writing)}
        </section>
      )}
    </div>
  );
}

function Cover({ b, max }: { b: ShelfBook; max: number }) {
  const read = readProgress(b.id);
  const hue = coverHue(b.title);
  return (
    <article className="shelfbook">
      <Link to={`/read/${b.id}`} className="cover" style={{ background: `linear-gradient(155deg, hsl(${hue} 55% 30%), hsl(${hue + 25} 60% 14%))` }}>
        <span className="cover-title">{b.title}</span>
        <span className="cover-foot">{b.channel}</span>
      </Link>
      <div className="shelfmeta">
        <h3>
          <Link to={`/read/${b.id}`}>{b.title}</Link>
        </h3>
        <p className="logline">{b.premise}</p>
        <div className="rankmeta">
          <span>
            <b>{b.word_count.toLocaleString()}</b> 字
          </span>
          <span>
            {b.finished ? "全 " : "写到 "}
            <b>{b.finished ? b.chapters : `${b.written}/${b.chapters}`}</b> 段
          </span>
          {read > 0 && (
            <span>
              读到 <b>{Math.round(read * 100)}%</b>
            </span>
          )}
          <ScoreBadge score={b.ai_score} max={max} />
          {b.flagged > 0 && <span className="error-ink">{b.flagged} 段没过审</span>}
        </div>
        <Tags tags={b.tags} />
        <Link to={`/books/${b.id}?tab=write`} className="muted sm">
          去工作台
        </Link>
      </div>
    </article>
  );
}
