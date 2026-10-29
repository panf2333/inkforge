import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { Empty, ErrorLine, fmtTime } from "../components";
import { useAsync } from "../hooks";

interface Overview {
  runs: { platform: string; list_name: string; date: string; status: string; item_count: number; message: string; created_at: number }[];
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
  best_rank: number;
  days_on_list: number;
}

export default function ResearchPage() {
  const ov = useAsync(() => api.get<Overview>("/research/overview"), []);
  const [sel, setSel] = useState<{ platform: string; list: string } | null>(null);
  useEffect(() => {
    if (!sel && ov.data?.lists.length) setSel({ platform: ov.data.lists[0].platform, list: ov.data.lists[0].list_name });
  }, [ov.data, sel]);

  return (
    <div className="page">
      <header className="pagehead">
        <h1>调研</h1>
        <p className="sub">每天自动抓取公开榜单的元数据（不抓正文），积累趋势。</p>
      </header>
      <ErrorLine error={ov.error} />
      {ov.data && (
        <div className="stats">
          <div className="stat">
            <b>{ov.data.lists.length}</b>
            <span>个榜单</span>
          </div>
          <div className="stat">
            <b>{ov.data.ext_books}</b>
            <span>本书在库</span>
          </div>
          <div className="stat">
            <b>{Math.max(0, ...ov.data.lists.map((l) => l.days))}</b>
            <span>天数据</span>
          </div>
        </div>
      )}
      {ov.data && ov.data.lists.length === 0 && <Empty>还没有榜单数据。本机 Runner 的采集任务每天会自动跑一次。</Empty>}

      {ov.data && ov.data.lists.length > 0 && (
        <>
          <div className="toolbar">
            <select
              value={sel ? `${sel.platform}|${sel.list}` : ""}
              onChange={(e) => {
                const [platform, list] = e.target.value.split("|");
                setSel({ platform, list });
              }}
            >
              {groupLists(ov.data.lists).map(([group, lists]) => (
                <optgroup key={group} label={group}>
                  {lists.map((l) => (
                    <option key={l.list_name} value={`${l.platform}|${l.list_name}`}>
                      {l.list_name.split("·").pop()}（{l.days} 天）
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          {sel && <CategoryHeat platform={sel.platform} />}
          {sel && <RankTable platform={sel.platform} list={sel.list} />}
        </>
      )}

      {ov.data && ov.data.runs.length > 0 && (
        <section className="panel">
          <h2>最近采集</h2>
          <table className="table">
            <thead>
              <tr>
                <th>时间</th>
                <th>榜单</th>
                <th>日期</th>
                <th>结果</th>
                <th>条目</th>
              </tr>
            </thead>
            <tbody>
              {ov.data.runs.map((r, i) => (
                <tr key={i}>
                  <td>{fmtTime(r.created_at)}</td>
                  <td>
                    {r.platform} · {r.list_name}
                  </td>
                  <td>{r.date}</td>
                  <td className={r.status === "ok" ? "ok" : "error"}>{r.status === "ok" ? "成功" : `${r.status} ${r.message ?? ""}`}</td>
                  <td>{r.item_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

// "番茄 · 女频阅读榜" -> its category lists.
function groupLists(lists: Overview["lists"]) {
  const groups = new Map<string, Overview["lists"]>();
  for (const l of lists) {
    const key = `${l.platform} · ${l.list_name.split("·")[0]}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(l);
  }
  return [...groups];
}

function RankTable({ platform, list }: { platform: string; list: string }) {
  const data = useAsync(
    () => api.get<{ date: string; items: RankItem[] }>(`/research/ranks?platform=${encodeURIComponent(platform)}&list=${encodeURIComponent(list)}`),
    [platform, list],
  );
  if (!data.data) return null;
  return (
    <section className="panel">
      <h2>
        {platform} · {list} <span className="muted sm">{data.data.date}</span>
      </h2>
      <div className="tablewrap">
        <table className="table">
          <thead>
            <tr>
              <th>#</th>
              <th>书名</th>
              <th>分类</th>
              <th>字数</th>
              <th>在读</th>
              <th>最高名次</th>
              <th>在榜天数</th>
            </tr>
          </thead>
          <tbody>
            {data.data.items.map((it) => (
              <tr key={it.rank}>
                <td>{it.rank}</td>
                <td>
                  {it.url ? (
                    <a href={it.url} target="_blank" rel="noreferrer">
                      {it.title}
                    </a>
                  ) : (
                    it.title
                  )}
                  <div className="muted sm clamp">{it.intro}</div>
                </td>
                <td>{it.category}</td>
                <td>{it.word_count ? `${(it.word_count / 10000).toFixed(1)}万` : "—"}</td>
                <td>{it.readers ? `${(it.readers / 10000).toFixed(1)}万` : "—"}</td>
                <td>{it.best_rank}</td>
                <td>{it.days_on_list}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const PALETTE = ["#6fa8ff", "#b48cff", "#5fd4c4", "#ffc66b", "#ff8fa3", "#9be37a"];

// Rank-weighted heat per category over the last 30 days, top six categories.
function CategoryHeat({ platform }: { platform: string }) {
  const data = useAsync(() => api.get<{ category: string; date: string; h: number }[]>(`/research/categories?platform=${encodeURIComponent(platform)}`), [platform]);
  const chart = useMemo(() => {
    const rows = data.data ?? [];
    const dates = [...new Set(rows.map((r) => r.date))].sort();
    const totals = new Map<string, number>();
    for (const r of rows) totals.set(r.category, (totals.get(r.category) ?? 0) + r.h);
    const top = [...totals].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c]) => c);
    const max = Math.max(1, ...rows.filter((r) => top.includes(r.category)).map((r) => r.h));
    return { dates, top, max, rows };
  }, [data.data]);
  if (!data.data?.length) return null;
  const { dates, top, max, rows } = chart;
  const W = 720;
  const H = 220;
  const P = 32;
  const x = (d: string) => (dates.length === 1 ? W / 2 : P + ((W - 2 * P) * dates.indexOf(d)) / (dates.length - 1));
  const y = (h: number) => H - P - ((H - 2 * P) * h) / max;
  return (
    <section className="panel">
      <h2>分类热度（近 30 天，按排名加权）</h2>
      {dates.length < 2 && <p className="muted">目前只有 {dates.length} 天数据，积累几天后会形成趋势线。</p>}
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="分类热度趋势">
        <line x1={P} x2={W - P} y1={H - P} y2={H - P} className="axis" />
        {dates.map((d, i) =>
          i % Math.ceil(dates.length / 6) === 0 ? (
            <text key={d} x={x(d)} y={H - 10} textAnchor="middle" className="ticklabel">
              {d.slice(5)}
            </text>
          ) : null,
        )}
        {top.map((cat, i) => {
          const pts = rows.filter((r) => r.category === cat).sort((a, b) => a.date.localeCompare(b.date));
          return (
            <g key={cat}>
              <polyline points={pts.map((p) => `${x(p.date)},${y(p.h)}`).join(" ")} fill="none" stroke={PALETTE[i]} strokeWidth={2} />
              {pts.map((p) => (
                <circle key={p.date} cx={x(p.date)} cy={y(p.h)} r={3} fill={PALETTE[i]}>
                  <title>
                    {cat} {p.date}：{p.h.toFixed(2)}
                  </title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
      <div className="legend">
        {top.map((c, i) => (
          <span key={c}>
            <i style={{ background: PALETTE[i] }} />
            {c}
          </span>
        ))}
      </div>
    </section>
  );
}
