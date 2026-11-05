import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, JOB_LABEL, SEGMENT_LABEL, STATUS_LABEL, type Beat, type BookDetail, type Character, type Job, type LogicReport, type Review, type Segment } from "../api";
import { cancelJob, Empty, ErrorLine, fmtTime, JobPanel, retryJob, ScoreBadge, TagPicker, Tags } from "../components";
import { isActive, useAsync, useJob } from "../hooks";
import { Progress } from "./Books";
import RelationGraph from "./RelationGraph";

type Tab = "overview" | "characters" | "beats" | "write";
const TABS: [Tab, string][] = [
  ["overview", "选题与设定"],
  ["characters", "人物卡"],
  ["beats", "节拍表"],
  ["write", "正文"],
];

export default function BookPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || "overview";
  const detail = useAsync(() => api.get<BookDetail>(`/books/${id}`), [id]);
  // Job ids keyed by "kind" or "kind:chapterId". Polled, because the auto-write
  // queues each next job on the server.
  const [jobs, setJobs] = useState<Record<string, string>>({});
  const [latest, setLatest] = useState<Job | null>(null);
  const activeIds = useRef("");
  const reloadDetail = detail.reload;
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const list = await api.get<Job[]>(`/jobs?book_id=${id}`);
        if (stop) return;
        const active = list.filter((j) => isActive(j));
        setJobs((m) => {
          const next = { ...m };
          for (const j of active) {
            const p = JSON.parse(j.payload || "{}");
            next[p.chapter_id ? `${j.kind}:${p.chapter_id}` : j.kind] = j.id;
          }
          return Object.keys(next).every((k) => next[k] === m[k]) ? m : next;
        });
        setLatest(list[0] ?? null);
        const ids = active.map((j) => j.id).join();
        if (ids !== activeIds.current) {
          activeIds.current = ids;
          reloadDetail();
        }
      } catch {
        /* transient; keep polling */
      }
      timer = setTimeout(tick, 5000);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id, reloadDetail]);

  const startJob = async (kind: string, extra: Record<string, unknown> = {}) => {
    const r = await api.post<{ job_id: string }>(`/books/${id}/jobs`, { kind, ...extra });
    const key = extra.chapter_id ? `${kind}:${extra.chapter_id}` : kind;
    setJobs((m) => ({ ...m, [key]: r.job_id }));
    return r.job_id;
  };

  if (detail.error) return <div className="page"><ErrorLine error={detail.error} /></div>;
  if (!detail.data) return <div className="page"><div className="muted">加载中…</div></div>;
  const d = detail.data;

  return (
    <div className="page">
      <header className="pagehead">
        <div className="crumbs">
          <Link to="/books">书库</Link> / {d.book.title}
        </div>
        <h1>{d.book.title}</h1>
        <div className="row wrap">
          <span className="badge">{STATUS_LABEL[d.book.status]}</span>
          <Tags tags={d.tags.map((t) => t.name)} />
          <span className="spacer" />
          {d.book.word_count > 0 && (
            <Link className="btn ghost sm" to={`/read/${id}`}>
              阅读
            </Link>
          )}
          <a className="btn ghost sm" href={`/api/books/${id}/export`}>
            导出 Markdown
          </a>
        </div>
        <Progress value={d.book.word_count} total={d.book.target_words} />
      </header>

      <nav className="tabs">
        {TABS.map(([k, label]) => (
          <button key={k} className={tab === k ? "on" : ""} onClick={() => setParams({ tab: k })}>
            {label}
            {k === "characters" && d.characters.length > 0 && <small>{d.characters.length}</small>}
            {k === "beats" && d.segments.length > 0 && <small>{d.segments.length}</small>}
          </button>
        ))}
      </nav>

      {tab === "overview" && <Overview d={d} reload={detail.reload} />}
      {tab === "characters" && <Characters d={d} reload={detail.reload} jobId={jobs.characters} startJob={startJob} next={() => setParams({ tab: "beats" })} />}
      {tab === "beats" && <Beats d={d} reload={detail.reload} jobId={jobs.beats} startJob={startJob} next={() => setParams({ tab: "write" })} />}
      {tab === "write" && <Write d={d} reload={detail.reload} jobs={jobs} latest={latest} startJob={startJob} />}
    </div>
  );
}

// ---------------------------------------------------------------- overview

function Overview({ d, reload }: { d: BookDetail; reload: () => void }) {
  const [f, setF] = useState({
    title: d.book.title,
    status: d.book.status,
    premise: d.book.premise,
    style: d.book.style,
    target_words: d.book.target_words,
    tags: d.tags.map((t) => t.name),
    angle: d.rationale?.angle ?? "",
    hypothesis: d.rationale?.hypothesis ?? "",
  });
  const [msg, setMsg] = useState<string | null>(null);
  const save = async () => {
    await api.patch(`/books/${d.book.id}`, f);
    setMsg("已保存");
    reload();
    setTimeout(() => setMsg(null), 2000);
  };
  return (
    <div className="grid2">
      <section className="panel">
        <h2>基本设定</h2>
        <label className="field">
          书名
          <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </label>
        <label className="field">
          一句话梗概
          <textarea rows={3} value={f.premise} onChange={(e) => setF({ ...f, premise: e.target.value })} />
        </label>
        <label className="field">
          文风要求
          <textarea rows={3} placeholder="例如：第一人称，冷幽默，短句多，少用比喻" value={f.style} onChange={(e) => setF({ ...f, style: e.target.value })} />
        </label>
        <div className="row">
          <label className="field">
            目标字数
            <input type="number" step={1000} value={f.target_words} onChange={(e) => setF({ ...f, target_words: Number(e.target.value) })} />
          </label>
          <label className="field">
            状态
            <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              {Object.entries(STATUS_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="field">
          标签
          <TagPicker value={f.tags} onChange={(tags) => setF({ ...f, tags })} />
        </div>
      </section>
      <section className="panel">
        <h2>选题卡 · 为什么写这个</h2>
        <label className="field">
          差异点
          <textarea rows={3} value={f.angle} onChange={(e) => setF({ ...f, angle: e.target.value })} />
        </label>
        <label className="field">
          预期假设
          <textarea rows={3} placeholder="例如：同类里做女主彻底不原谅的反套路，完读率会更高" value={f.hypothesis} onChange={(e) => setF({ ...f, hypothesis: e.target.value })} />
        </label>
        <div className="field">
          热度证据
          {d.rationale?.evidence?.length ? (
            <pre className="mono">{JSON.stringify(d.rationale.evidence, null, 1)}</pre>
          ) : (
            <p className="muted">榜单数据积累后（P2）会自动附上标签热度、趋势和对标书。</p>
          )}
        </div>
        {d.idea && (
          <details className="raw">
            <summary>来源创意</summary>
            <p>
              <b>{d.idea.title}</b>：{d.idea.logline}
            </p>
            {d.idea.raw_text && <p className="muted">原文：{d.idea.raw_text}</p>}
          </details>
        )}
      </section>
      <div className="actions sticky">
        <button className="btn primary" onClick={save}>
          保存
        </button>
        {msg && <span className="ok">{msg}</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- characters

const CARD_FIELDS: [string, string, number?][] = [
  ["gender", "性别"],
  ["age", "年龄"],
  ["appearance", "外貌", 2],
  ["personality", "性格（逗号分隔）"],
  ["motivation", "动机", 2],
  ["secret", "秘密", 2],
  ["speech_style", "说话风格"],
  ["arc", "人物弧线", 2],
  ["bio", "小传", 3],
  ["image_prompt", "立绘提示词", 2],
];

function Characters({
  d,
  reload,
  jobId,
  startJob,
  next,
}: {
  d: BookDetail;
  reload: () => void;
  jobId?: string;
  startJob: (k: string, e?: any) => Promise<string>;
  next: () => void;
}) {
  const job = useJob(jobId ?? null, reload);
  const [err, setErr] = useState<string | null>(null);
  const regen = async () => {
    if (d.characters.length && !confirm("重新生成会替换现有人物卡和关系，确定吗？")) return;
    setErr(null);
    await startJob("characters").catch((e) => setErr(e.message));
  };
  const add = async () => {
    await api.post(`/books/${d.book.id}/characters`, { name: "新人物", role: "配角" });
    reload();
  };
  return (
    <div>
      <div className="toolbar">
        <button className="btn primary" onClick={regen} disabled={isActive(job)}>
          {d.characters.length ? "重新生成人物卡" : "生成人物卡"}
        </button>
        <button className="btn ghost" onClick={add}>
          手动添加人物
        </button>
        <span className="spacer" />
        {d.characters.length > 0 && (
          <button className="btn ghost" onClick={next}>
            下一步：节拍表 →
          </button>
        )}
      </div>
      <ErrorLine error={err} />
      <JobPanel job={job} onCancel={() => jobId && cancelJob(jobId)} onRetry={() => jobId && retryJob(jobId)} />
      {d.characters.length === 0 && !isActive(job) && <Empty>还没有人物卡。点"生成人物卡"，AI 会根据创意设计主角、对手和关键配角。</Empty>}
      {d.characters.length > 0 && (
        <section className="panel">
          <h2>关系图</h2>
          <RelationGraph characters={d.characters} relations={d.relations} />
          <RelationEditor d={d} reload={reload} />
        </section>
      )}
      <div className="cards wide">
        {d.characters.map((c) => (
          <CharacterCard key={c.id} c={c} reload={reload} />
        ))}
      </div>
    </div>
  );
}

function CharacterCard({ c, reload }: { c: Character; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ name: c.name, role: c.role, data: { ...c.data } });
  const save = async () => {
    const data = { ...f.data };
    if (typeof data.personality === "string") data.personality = data.personality.split(/[,，、]/).map((s: string) => s.trim()).filter(Boolean);
    await api.put(`/characters/${c.id}`, { ...f, data });
    setEditing(false);
    reload();
  };
  const del = async () => {
    if (!confirm(`删除人物「${c.name}」？`)) return;
    await api.del(`/characters/${c.id}`);
    reload();
  };
  const show = (v: any) => (Array.isArray(v) ? v.join("、") : v);
  return (
    <article className="card character">
      <div className="portrait" title={c.data.image_prompt || "立绘位"}>
        <span>{c.name.slice(0, 1)}</span>
        <small>立绘位</small>
      </div>
      <div className="charbody">
        {editing ? (
          <>
            <div className="row">
              <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
              <input value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} className="narrow" />
            </div>
            {CARD_FIELDS.map(([k, label, rows]) => (
              <label key={k} className="field">
                {label}
                {rows ? (
                  <textarea rows={rows} value={show(f.data[k]) ?? ""} onChange={(e) => setF({ ...f, data: { ...f.data, [k]: e.target.value } })} />
                ) : (
                  <input value={show(f.data[k]) ?? ""} onChange={(e) => setF({ ...f, data: { ...f.data, [k]: e.target.value } })} />
                )}
              </label>
            ))}
            <div className="actions">
              <button className="btn primary sm" onClick={save}>
                保存
              </button>
              <button className="btn ghost sm" onClick={() => setEditing(false)}>
                取消
              </button>
            </div>
          </>
        ) : (
          <>
            <h3>
              {c.name} <span className="badge">{c.role}</span>
            </h3>
            <dl className="facts">
              {CARD_FIELDS.filter(([k]) => c.data[k]).map(([k, label]) => (
                <div key={k}>
                  <dt>{label.replace(/（.*）/, "")}</dt>
                  <dd>{show(c.data[k])}</dd>
                </div>
              ))}
            </dl>
            <div className="actions">
              <button className="btn ghost sm" onClick={() => setEditing(true)}>
                编辑
              </button>
              <button className="btn ghost sm danger" onClick={del}>
                删除
              </button>
            </div>
          </>
        )}
      </div>
    </article>
  );
}

function RelationEditor({ d, reload }: { d: BookDetail; reload: () => void }) {
  const [f, setF] = useState({ from_id: d.characters[0]?.id ?? "", to_id: d.characters[1]?.id ?? "", type: "" });
  const name = (id: string) => d.characters.find((c) => c.id === id)?.name ?? "?";
  const add = async () => {
    if (!f.type.trim()) return;
    await api.post(`/books/${d.book.id}/relations`, f);
    setF({ ...f, type: "" });
    reload();
  };
  return (
    <div className="relations">
      <ul>
        {d.relations.map((r) => (
          <li key={r.id}>
            {name(r.from_id)} → {name(r.to_id)}：<b>{r.type}</b>
            {r.note && <span className="muted">（{r.note}）</span>}
            <button className="link danger" onClick={() => api.del(`/relations/${r.id}`).then(reload)}>
              删除
            </button>
          </li>
        ))}
      </ul>
      <div className="row wrap">
        <select value={f.from_id} onChange={(e) => setF({ ...f, from_id: e.target.value })}>
          {d.characters.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        →
        <select value={f.to_id} onChange={(e) => setF({ ...f, to_id: e.target.value })}>
          {d.characters.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <input placeholder="关系，例如：契约婚姻" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} />
        <button className="btn ghost sm" onClick={add}>
          添加关系
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- beats

function Beats({
  d,
  reload,
  jobId,
  startJob,
  next,
}: {
  d: BookDetail;
  reload: () => void;
  jobId?: string;
  startJob: (k: string, e?: any) => Promise<string>;
  next: () => void;
}) {
  const job = useJob(jobId ?? null, reload);
  const [err, setErr] = useState<string | null>(null);
  const gen = async () => {
    setErr(null);
    try {
      await startJob("beats");
    } catch (e) {
      if (e instanceof ApiError && e.body?.needs_force) {
        if (confirm(`${e.message}\n\n继续？`)) await startJob("beats", { force: true }).catch((x) => setErr(x.message));
      } else setErr((e as Error).message);
    }
  };
  const noChars = d.characters.length === 0;
  return (
    <div>
      <div className="toolbar">
        <button className="btn primary" onClick={gen} disabled={isActive(job) || noChars}>
          {d.segments.length ? "重新生成节拍表" : "生成节拍表"}
        </button>
        {noChars && <span className="muted">先生成人物卡</span>}
        <span className="spacer" />
        {d.segments.length > 0 && (
          <button className="btn ghost" onClick={next}>
            下一步：写正文 →
          </button>
        )}
      </div>
      <ErrorLine error={err} />
      <JobPanel job={job} onCancel={() => jobId && cancelJob(jobId)} onRetry={() => jobId && retryJob(jobId)} />
      {d.segments.length === 0 && !isActive(job) && !noChars && (
        <Empty>节拍表把故事拆成几段，每段 3–5 个节拍：开篇钩子 → 冲突升级 → 反转 → 高潮 → 结局。</Empty>
      )}
      <div className="segments">
        {d.segments.map((s) => (
          <SegmentBeats key={s.id} s={s} d={d} reload={reload} />
        ))}
      </div>
    </div>
  );
}

function SegmentBeats({ s, d, reload }: { s: Segment; d: BookDetail; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(s.title);
  const [purpose, setPurpose] = useState(s.outline.purpose ?? "");
  const [beats, setBeats] = useState<Beat[]>(s.outline.beats ?? []);
  const names = useMemo(() => new Map(d.characters.map((c) => [c.slug, c.name])), [d.characters]);
  const save = async () => {
    await api.put(`/outline/${s.outline_node_id}`, { title, outline: { ...s.outline, purpose, beats } });
    setEditing(false);
    reload();
  };
  const setBeat = (i: number, patch: Partial<Beat>) => setBeats(beats.map((b, k) => (k === i ? { ...b, ...patch } : b)));
  return (
    <section className="panel segment">
      <div className="seghead">
        <span className="segno">{s.ord}</span>
        {editing ? <input value={title} onChange={(e) => setTitle(e.target.value)} /> : <h3>{s.title}</h3>}
        <span className="badge">{SEGMENT_LABEL[s.status]}</span>
        <span className="spacer" />
        {!editing && (
          <button className="btn ghost sm" onClick={() => setEditing(true)}>
            编辑
          </button>
        )}
      </div>
      {editing ? (
        <>
          <label className="field">
            这一段的作用
            <input value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          </label>
          {beats.map((b, i) => (
            <div key={i} className="beatedit">
              <textarea rows={2} value={b.event} onChange={(e) => setBeat(i, { event: e.target.value })} />
              <input placeholder="情绪" value={b.emotion ?? ""} onChange={(e) => setBeat(i, { emotion: e.target.value })} className="narrow" />
              <button className="link danger" onClick={() => setBeats(beats.filter((_, k) => k !== i))}>
                删除
              </button>
            </div>
          ))}
          <div className="actions">
            <button className="btn ghost sm" onClick={() => setBeats([...beats, { event: "", emotion: "" }])}>
              + 节拍
            </button>
            <button className="btn primary sm" onClick={save}>
              保存
            </button>
            <button className="btn ghost sm" onClick={() => setEditing(false)}>
              取消
            </button>
          </div>
        </>
      ) : (
        <>
          {s.outline.purpose && <p className="muted">{s.outline.purpose}</p>}
          <ol className="beats">
            {(s.outline.beats ?? []).map((b, i) => (
              <li key={i}>
                <span>{b.event}</span>
                {b.emotion && <span className="emo">{b.emotion}</span>}
                {b.characters?.length ? <span className="muted sm"> · {b.characters.map((x) => names.get(x) ?? x).join("、")}</span> : null}
                {b.hook && <div className="hook">钩子：{b.hook}</div>}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- write

const CHAPTER_KINDS = ["draft", "polish", "review", "rewrite"];

// One button to write the rest of the book, and where that run is now.
function AutoBar({ d, latest, onJump, reload }: { d: BookDetail; latest: Job | null; onJump: (id: string) => void; reload: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const payload = latest ? JSON.parse(latest.payload || "{}") : {};
  const auto = latest && payload.auto ? latest : null;
  const seg = auto ? d.segments.find((s) => s.id === payload.chapter_id) : null;
  const left = d.segments.filter((s) => s.status !== "final" && s.status !== "flagged").length;
  const logicLeft = d.segments.filter((s) => s.logic_version !== s.version).length;
  const passed = d.segments.filter((s) => s.status === "final").length;
  const flagged = d.segments.filter((s) => s.status === "flagged").length;
  const start = () => {
    setErr(null);
    api.post(`/books/${d.book.id}/write`).then(reload).catch((e) => setErr(e.message));
  };
  const running = isActive(latest);
  return (
    <section className="panel autobar">
      <div className="row wrap">
        {running && auto ? (
          <>
            <span className="spinner" />
            <span>
              自动写作中 · {seg ? <button className="link" onClick={() => onJump(seg.id)}>第 {seg.ord} 段</button> : null} · {JOB_LABEL[auto.kind] ?? auto.kind}
              {auto.kind === "rewrite" && seg ? `（第 ${seg.rewrites + 1}/${d.max_rewrites} 轮）` : ""}
              {auto.not_before != null && auto.not_before > Date.now() ? ` · 模型额度用完，${fmtTime(auto.not_before)} 后自动继续` : ""}
            </span>
          </>
        ) : left > 0 ? (
          <button className="btn primary" onClick={start} disabled={running}>
            {passed + flagged > 0 || auto ? "继续写完全书" : "一键写完全书"}
          </button>
        ) : logicLeft > 0 ? (
          <button className="btn primary" onClick={start} disabled={running}>
            复核全书逻辑
          </button>
        ) : (
          <b>全书写完了</b>
        )}
        <span className="muted sm">
          已过审 {passed}/{d.segments.length} 段{flagged > 0 ? `，${flagged} 段重写 ${d.max_rewrites} 轮仍偏高` : ""}
        </span>
        <span className="spacer" />
        {running && auto && (
          <button className="btn ghost sm" onClick={() => cancelJob(auto.id).then(reload)}>
            停下
          </button>
        )}
      </div>
      {auto?.status === "failed" && <div className="joberr">上一步失败了，可以点“继续写完全书”重试：{auto.error}</div>}
      <ErrorLine error={err} />
      <p className="muted sm autohelp">
        流程：Argon 4 写初稿 → Argon 4 审稿打 AI 味分 → 超过 {d.ai_score_max} 分由 Opus 按意见重写再审，最多 {d.max_rewrites} 轮，还没过就留下分数最低的版本并标出来。旧版本都保留。
      </p>
    </section>
  );
}

function Write({
  d,
  reload,
  jobs,
  latest,
  startJob,
}: {
  d: BookDetail;
  reload: () => void;
  jobs: Record<string, string>;
  latest: Job | null;
  startJob: (k: string, e?: any) => Promise<string>;
}) {
  const [sel, setSel] = useState<string | null>(d.segments.find((s) => s.status === "todo")?.id ?? d.segments[0]?.id ?? null);
  if (!d.segments.length) return <Empty>先生成节拍表，再逐段写正文。</Empty>;
  const seg = d.segments.find((s) => s.id === sel) ?? d.segments[0];
  return (
    <div className="writer-wrap">
    <AutoBar d={d} latest={latest} onJump={setSel} reload={reload} />
    <div className="writer">
      <aside className="seglist">
        {d.segments.map((s) => (
          <button key={s.id} className={`segitem ${s.id === seg.id ? "on" : ""}`} onClick={() => setSel(s.id)}>
            <span className="segno">{s.ord}</span>
            <span className="grow">{s.title}</span>
            {s.ai_score != null && <span className={`segscore ${s.ai_score <= d.ai_score_max ? "pass" : "over"}`}>{s.ai_score}</span>}
            <span className={`dot ${s.status}`} title={SEGMENT_LABEL[s.status]} />
            {latest && isActive(latest) && JSON.parse(latest.payload || "{}").chapter_id === s.id && <span className="spinner sm" />}
          </button>
        ))}
      </aside>
      <SegmentWriter key={seg.id} seg={seg} d={d} reload={reload} jobs={jobs} autoRunning={isActive(latest)} startJob={startJob} />
    </div>
    </div>
  );
}

function ReviewPanel({ seg, max }: { seg: Segment; max: number }) {
  const data = useAsync(() => api.get<Review[]>(`/chapters/${seg.id}/reviews`), [seg.id, seg.version, seg.ai_score]);
  const reviews = data.data ?? [];
  const r = reviews[0];
  if (!r) return null;
  const history = reviews.slice().reverse();
  return (
    <section className="panel review">
      <div className="panelhead">
        <h2>Argon 4 审稿</h2>
        <span className="muted sm">
          v{r.version} · {r.model} · {fmtTime(r.created_at)}
          {r.version !== seg.version && ` · 当前已是 v${seg.version}，${seg.logic_version === seg.version ? "只修了逻辑，分数沿用" : "还没评"}`}
        </span>
      </div>
      <div className="reviewtop">
        <ScoreBadge score={r.ai_score} max={max} />
        {r.quality != null && (
          <span>
            故事质量 <b>{r.quality}</b>
          </span>
        )}
        {history.length > 1 && <span className="muted sm">历次：{history.map((h) => `v${h.version} ${h.ai_score}`).join(" → ")}</span>}
      </div>
      {r.verdict && <p>{r.verdict}</p>}
      <ol className="bars dims">
        {Object.entries(r.dimensions ?? {}).map(([k, v]) => (
          <li key={k}>
            <div className="dimrow">
              <span className="bar-label">{k}</span>
              <span className="bar-track">
                <span className="bar-fill" style={{ width: `${v}%` }} />
              </span>
              <span className="bar-value">{v}</span>
            </div>
          </li>
        ))}
      </ol>
      {!!r.issues?.length && (
        <details open={seg.status !== "final"}>
          <summary>要改的问题（{r.issues.length}）</summary>
          <ul className="issues">
            {r.issues.map((i, n) => (
              <li key={n}>
                <span className="badge">{i.type}</span> <q>{i.quote}</q>
                <div className="muted sm">{i.problem}</div>
                {i.fix && <div className="sm">建议：{i.fix}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!!r.strengths?.length && (
        <details>
          <summary>写得好的地方</summary>
          <ul>{r.strengths.map((s, n) => <li key={n}>{s}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

function LogicPanel({ seg }: { seg: Segment }) {
  const data = useAsync(() => api.get<LogicReport[]>(`/chapters/${seg.id}/logic`), [seg.id, seg.version, seg.logic_version]);
  const r = data.data?.[0];
  if (!r) return null;
  const edits = r.fix?.edits ?? [];
  const skipped = r.fix?.skipped ?? [];
  return (
    <section className="panel review">
      <div className="panelhead">
        <h2>逻辑复核</h2>
        <span className="muted sm">
          v{r.version} · {r.model} · {fmtTime(r.created_at)}
        </span>
      </div>
      {r.issues.length === 0 ? (
        <p>没有查出时间、事实上的矛盾。</p>
      ) : (
        <p>
          查出 {r.issues.length} 处，{r.fix ? `改了 ${edits.length} 处，没改 ${skipped.length} 处` : "等待修改"}。
        </p>
      )}
      {edits.length > 0 && (
        <ul className="issues">
          {edits.map((e, n) => (
            <li key={n}>
              <del>{e.old}</del>
              <div>{e.new}</div>
              {e.why && <div className="muted sm">{e.why}</div>}
            </li>
          ))}
        </ul>
      )}
      {skipped.length > 0 && (
        <details>
          <summary>没改的（{skipped.length}）</summary>
          <ul className="issues">
            {skipped.map((s, n) => (
              <li key={n}>
                <q>{s.quote}</q>
                <div className="muted sm">{s.why}</div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {!r.fix && r.issues.length > 0 && (
        <ul className="issues">
          {r.issues.map((i, n) => (
            <li key={n}>
              <span className="badge">{i.type}</span> <q>{i.quote}</q>
              <div className="muted sm">{i.problem}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SegmentWriter({
  seg,
  d,
  reload,
  jobs,
  autoRunning,
  startJob,
}: {
  seg: Segment;
  d: BookDetail;
  reload: () => void;
  jobs: Record<string, string>;
  autoRunning: boolean;
  startJob: (k: string, e?: any) => Promise<string>;
}) {
  const chapter = useAsync(() => api.get<{ text: string; version: number; summary: string }>(`/chapters/${seg.id}`), [seg.id]);
  const [text, setText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (chapter.data && !dirty) setText(chapter.data.text);
  }, [chapter.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const after = () => {
    setDirty(false);
    chapter.reload();
    reload();
  };
  const draftJob = useJob(jobs[`draft:${seg.id}`] ?? null, after);
  const polishJob = useJob(jobs[`polish:${seg.id}`] ?? null, after);
  const reviewJob = useJob(jobs[`review:${seg.id}`] ?? null, after);
  const rewriteJob = useJob(jobs[`rewrite:${seg.id}`] ?? null, after);
  const tracked = [draftJob, polishJob, reviewJob, rewriteJob].filter((j): j is Job => !!j);
  const running = tracked.find((j) => isActive(j)) ?? null;
  const lastJob = running ?? tracked.reduce<Job | null>((a, j) => (!a || j.updated_at > a.updated_at ? j : a), null);
  const busy = !!running || autoRunning;

  const run = async (kind: (typeof CHAPTER_KINDS)[number]) => {
    if (kind !== "review" && dirty && !confirm("有未保存的修改，生成会覆盖当前正文（旧版本会保留）。继续？")) return;
    setErr(null);
    await startJob(kind, { chapter_id: seg.id, instruction: instruction || undefined }).catch((e) => setErr(e.message));
  };
  const save = async () => {
    await api.put(`/chapters/${seg.id}`, { text });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
    after();
  };
  const count = text.replace(/\s/g, "").length;

  return (
    <div className="segwriter">
      <section className="panel">
        <div className="seghead">
          <span className="segno">{seg.ord}</span>
          <h3>{seg.title}</h3>
          <span className="badge">{SEGMENT_LABEL[seg.status]}</span>
          {seg.version > 0 && <span className="muted sm">v{seg.version}</span>}
          {seg.status !== "todo" && <ScoreBadge score={seg.ai_score} max={d.ai_score_max} />}
        </div>
        <ol className="beats compact">
          {(seg.outline.beats ?? []).map((b, i) => (
            <li key={i}>
              {b.event}
              {b.emotion && <span className="emo">{b.emotion}</span>}
            </li>
          ))}
        </ol>
        <div className="row wrap">
          <input className="grow" placeholder="这次的额外要求（可选），例如：多写男主的反应、结尾更虐" value={instruction} onChange={(e) => setInstruction(e.target.value)} />
          <button className="btn primary" onClick={() => run("draft")} disabled={busy}>
            {seg.status === "todo" ? "写这一段" : "推翻重写"}
          </button>
          <button className="btn ghost" onClick={() => run("polish")} disabled={busy || seg.status === "todo"}>
            润色
          </button>
          <button className="btn ghost" onClick={() => run("review")} disabled={busy || seg.status === "todo"}>
            让 Argon 4 审稿
          </button>
          <button className="btn ghost" onClick={() => run("rewrite")} disabled={busy || seg.ai_score == null}>
            按审稿意见重写
          </button>
        </div>
        <ErrorLine error={err} />
        <JobPanel job={lastJob} onCancel={() => running && cancelJob(running.id)} onRetry={() => lastJob && retryJob(lastJob.id)} />
      </section>

      <ReviewPanel seg={seg} max={d.ai_score_max} />
      <LogicPanel seg={seg} />

      {running?.stream_text && running.kind !== "review" ? (
        <article className="manuscript live">{running.stream_text}</article>
      ) : (
        <section className="panel editor">
          <textarea
            className="manuscript"
            value={text}
            placeholder={seg.status === "todo" ? "还没有正文。点上面的「写这一段」，或者直接在这里写。" : ""}
            onChange={(e) => {
              setText(e.target.value);
              setDirty(true);
            }}
          />
          <div className="row">
            <span className="muted">{count.toLocaleString()} 字</span>
            {seg.summary && <span className="muted sm grow">摘要：{seg.summary}</span>}
            <span className="spacer" />
            {saved && <span className="ok">已保存</span>}
            <button className="btn primary" onClick={save} disabled={!dirty}>
              保存修改
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
