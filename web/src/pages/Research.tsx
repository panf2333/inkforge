import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { Empty, ErrorLine, fmtTime } from "../components";
import { useAsync } from "../hooks";

interface Run {
  platform: string;
  list_name: string;
  date: string;
  status: string;
  item_count: number;
  message: string | null;
  created_at: number;
}

interface Overview {
  runs: Run[];
  run_summary: { date: string; status: string; n: number }[];
  lists: { platform: string; list_name: string; latest: string; days: number }[];
  ext_books: number;
}

interface RankItem {
  rank: number;
  id: number;
  title: string;
  author: string;
  category: string | null;
  intro: string | null;
  url: string | null;
  word_count: number | null;
  readers: number | null;
  status: string | null;
  prev_rank: number | null;
  prev_date: string | null;
  best_rank: number;
  days_on_list: number;
}

interface GroupStats {
  date: string | null;
  prev_date: string | null;
  rows: { list_name: string; category: string; books: number; readers: number | null; prev_readers: number | null }[];
}

const CHANNELS = ["女频", "男频"] as const;
const KINDS = ["阅读榜", "新书榜"] as const;
const PLATFORM = "番茄";

// "女频阅读榜·古言脑洞" -> { channel: "女频", kind: "阅读榜", category: "古言脑洞" }
function parseList(name: string) {
  const [group, category = ""] = name.split("·");
  return { group, channel: group.slice(0, 2), kind: group.slice(2), category };
}

const wan = (n: number | null | undefined) => (n == null ? "—" : n >= 1e8 ? `${(n / 1e8).toFixed(2)}亿` : n >= 1e4 ? `${(n / 1e4).toFixed(1)}万` : `${n}`);
const md = (d: string | null | undefined) => (d ? d.slice(5).replace("-", "/") : "");

export default function ResearchPage() {
  const ov = useAsync(() => api.get<Overview>("/research/overview"), []);
  const [channel, setChannel] = useState<string>("女频");
  const [kind, setKind] = useState<string>("阅读榜");
  const [category, setCategory] = useState<string | null>(null);

  const lists = useMemo(() => (ov.data?.lists ?? []).filter((l) => l.platform === PLATFORM).map((l) => ({ ...l, ...parseList(l.list_name) })), [ov.data]);
  const countBy = (ch: string, k?: string) => lists.filter((l) => l.channel === ch && (!k || l.kind === k)).length;
  const categories = lists.filter((l) => l.channel === channel && l.kind === kind);
  const group = `${channel}${kind}`;

  // Keep the selection valid when the channel or list type changes.
  useEffect(() => {
    if (!lists.length) return;
    if (!countBy(channel)) {
      const other = CHANNELS.find((c) => countBy(c));
      if (other) setChannel(other);
      return;
    }
    if (!countBy(channel, kind)) {
      const k = KINDS.find((k) => countBy(channel, k));
      if (k) setKind(k);
      return;
    }
    if (!category || !categories.some((c) => c.category === category)) setCategory(categories[0]?.category ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lists, channel, kind, category]);

  const latest = ov.data?.run_summary[0]?.date;
  const latestRuns = (ov.data?.run_summary ?? []).filter((r) => r.date === latest);
  const okN = latestRuns.find((r) => r.status === "ok")?.n ?? 0;
  const badN = latestRuns.filter((r) => r.status !== "ok").reduce((s, r) => s + r.n, 0);

  return (
    <div className="page research">
      <header className="pagehead">
        <h1>调研</h1>
        <p className="sub">每天自动抓取番茄公开榜单的元数据（不抓正文），看各分类的热度和书的排名变化。</p>
      </header>
      <ErrorLine error={ov.error} />

      {ov.data && (
        <div className="stats">
          <div className="stat">
            <b>
              {okN}
              <small> / {Math.max(lists.length, okN + badN)}</small>
            </b>
            <span>个榜单已更新到 {md(latest)}</span>
          </div>
          <div className="stat">
            <b>{ov.data.ext_books}</b>
            <span>本书在库</span>
          </div>
          <div className="stat">
            <b>{Math.max(0, ...lists.map((l) => l.days))}</b>
            <span>天数据</span>
          </div>
          <div className="stat">
            <b>{md(latest) || "—"}</b>
            <span>最新榜单日期</span>
          </div>
        </div>
      )}

      {ov.data && badN === 0 && lists.length > 0 && countBy("男频") === 0 && (
        <div className="notice">男频榜单还没有数据，今天的采集正在进行（先抓女频再抓男频），抓到后会自动出现。</div>
      )}

      {badN > 0 && (
        <div className="notice">
          {md(latest)} 有 {badN} 个榜单没抓全
          {countBy("男频") === 0 ? "（男频全部缺失）" : ""}。爬虫正在放慢速度分批补抓，补齐后这里会自动出现。暂缺书名的书先显示“书名待补”，排名和在读人数照常更新。
        </div>
      )}

      {ov.data && lists.length === 0 && <Empty>还没有榜单数据。本机 Runner 的采集任务每天会自动跑一次。</Empty>}

      {lists.length > 0 && (
        <section className="panel picker">
          <div className="picker-row">
            <div className="seg" role="tablist" aria-label="频道">
              {CHANNELS.map((c) => (
                <button key={c} role="tab" aria-selected={c === channel} className={c === channel ? "on" : ""} disabled={!countBy(c)} onClick={() => setChannel(c)}>
                  {c}
                  <small>{countBy(c) || "补抓中"}</small>
                </button>
              ))}
            </div>
            <div className="seg" role="tablist" aria-label="榜单类型">
              {KINDS.map((k) => (
                <button key={k} role="tab" aria-selected={k === kind} className={k === kind ? "on" : ""} disabled={!countBy(channel, k)} onClick={() => setKind(k)}>
                  {k}
                </button>
              ))}
            </div>
          </div>
          <div className="catchips">
            {categories.map((c) => (
              <button key={c.list_name} className={`chip ${c.category === category ? "on" : ""}`} onClick={() => setCategory(c.category)}>
                {c.category}
              </button>
            ))}
          </div>
        </section>
      )}

      {categories.length > 0 && (
        <div className="research-grid">
          <GroupChart group={group} selected={category} onSelect={setCategory} />
          {category && <RankList list={`${group}·${category}`} />}
        </div>
      )}

      {ov.data && ov.data.runs.length > 0 && <CrawlLog overview={ov.data} />}
    </div>
  );
}

function GroupChart({ group, selected, onSelect }: { group: string; selected: string | null; onSelect: (c: string) => void }) {
  const data = useAsync(() => api.get<GroupStats>(`/research/groups?platform=${encodeURIComponent(PLATFORM)}&group=${encodeURIComponent(group)}`), [group]);
  const rows = data.data?.rows ?? [];
  const max = Math.max(1, ...rows.map((r) => r.readers ?? 0));
  return (
    <section className="panel">
      <div className="panelhead">
        <h2>{group} · 分类热度</h2>
        <span className="muted sm">
          各分类前 {rows[0]?.books ?? 10} 本的在读人数合计 · {md(data.data?.date)}
          {data.data?.prev_date && ` 对比 ${md(data.data.prev_date)}`}
        </span>
      </div>
      <ErrorLine error={data.error} />
      <ol className="bars">
        {rows.map((r) => {
          const delta = r.prev_readers ? ((r.readers ?? 0) - r.prev_readers) / r.prev_readers : null;
          return (
            <li key={r.list_name}>
              <button
                className={r.category === selected ? "on" : ""}
                onClick={() => onSelect(r.category)}
                title={`${r.category}：在读 ${wan(r.readers)}${r.prev_readers ? `，前一天 ${wan(r.prev_readers)}` : ""}`}
              >
                <span className="bar-label">{r.category}</span>
                <span className="bar-track">
                  <span className="bar-fill" style={{ width: `${((r.readers ?? 0) / max) * 100}%` }} />
                </span>
                <span className="bar-value">{wan(r.readers)}</span>
                <span className={`bar-delta ${delta == null ? "" : delta > 0.0005 ? "up" : delta < -0.0005 ? "down" : ""}`}>
                  {delta == null ? "" : `${delta > 0 ? "▲" : delta < 0 ? "▼" : ""}${Math.abs(delta * 100).toFixed(1)}%`}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function RankChange({ it }: { it: RankItem }) {
  if (!it.prev_date) return <span className="chg" />;
  if (it.prev_rank == null) return <span className="chg new">新</span>;
  const d = it.prev_rank - it.rank;
  if (d === 0) return <span className="chg same">–</span>;
  return <span className={`chg ${d > 0 ? "up" : "down"}`}>{d > 0 ? `▲${d}` : `▼${-d}`}</span>;
}

function RankList({ list }: { list: string }) {
  const data = useAsync(
    () => api.get<{ date: string; items: RankItem[] }>(`/research/ranks?platform=${encodeURIComponent(PLATFORM)}&list=${encodeURIComponent(list)}`),
    [list],
  );
  const { category, group } = parseList(list);
  const prev = data.data?.items[0]?.prev_date;
  return (
    <section className="panel">
      <div className="panelhead">
        <h2>
          {category} <span className="muted">· {group}</span>
        </h2>
        <span className="muted sm">
          {md(data.data?.date)}
          {prev && ` · 排名变化对比 ${md(prev)}`}
        </span>
      </div>
      <ErrorLine error={data.error} />
      <ol className="ranklist">
        {(data.data?.items ?? []).map((it) => (
          <li key={it.rank}>
            <div className={`rankno ${it.rank <= 3 ? "top" : ""}`}>{it.rank}</div>
            <RankChange it={it} />
            <div className="rankbody">
              <div className="ranktitle">
                {it.url ? (
                  <a href={it.url} target="_blank" rel="noreferrer" className={it.title ? "" : "muted"}>
                    {it.title || "书名待补"}
                  </a>
                ) : (
                  it.title || "书名待补"
                )}
                {it.author && <span className="muted sm"> · {it.author}</span>}
              </div>
              {it.intro && <div className="muted sm clamp">{it.intro}</div>}
              <div className="rankmeta">
                <span>
                  在读 <b>{wan(it.readers)}</b>
                </span>
                <span>
                  字数 <b>{wan(it.word_count)}</b>
                </span>
                {it.status && <span>{it.status}</span>}
                <span>
                  最高第 <b>{it.best_rank}</b> 名
                </span>
                <span>
                  在榜 <b>{it.days_on_list}</b> 天
                </span>
              </div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function CrawlLog({ overview }: { overview: Overview }) {
  const byDate = new Map<string, { ok: number; bad: number }>();
  for (const r of overview.run_summary) {
    const e = byDate.get(r.date) ?? { ok: 0, bad: 0 };
    if (r.status === "ok") e.ok += r.n;
    else e.bad += r.n;
    byDate.set(r.date, e);
  }
  // Latest attempt per list for the newest date, failures first.
  const latest = overview.run_summary[0]?.date;
  const seen = new Set<string>();
  const failed = overview.runs.filter((r) => {
    if (r.date !== latest || seen.has(r.list_name)) return false;
    seen.add(r.list_name);
    return r.status !== "ok";
  });
  return (
    <section className="panel">
      <h2>采集记录</h2>
      <div className="crawlsum">
        {[...byDate].map(([date, e]) => (
          <div key={date} className="crawlday">
            <b>{md(date)}</b>
            <span className="ok">✓ {e.ok} 成功</span>
            {e.bad > 0 && <span className="error-ink">✕ {e.bad} 未抓全</span>}
          </div>
        ))}
      </div>
      {failed.length > 0 && (
        <details className="crawlfail">
          <summary>
            {md(latest)} 未抓全的 {failed.length} 个榜单
          </summary>
          <ul>
            {failed.map((r) => (
              <li key={r.list_name}>
                {r.list_name} <span className="muted sm">（有效条目 {r.item_count}，{fmtTime(r.created_at)}）</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
