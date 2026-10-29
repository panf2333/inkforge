import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, SEGMENT_LABEL, STATUS_LABEL, type Beat, type BookDetail, type Character, type Job, type Segment } from "../api";
import { cancelJob, Empty, ErrorLine, JobPanel, retryJob, TagPicker, Tags } from "../components";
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
  // Job ids keyed by "kind" or "kind:chapterId", restored from the server on load.
  const [jobs, setJobs] = useState<Record<string, string>>({});
  useEffect(() => {
    api.get<Job[]>(`/jobs?book_id=${id}&active=1`).then((list) => {
      const m: Record<string, string> = {};
      for (const j of list.reverse()) {
        const p = JSON.parse(j.payload || "{}");
        m[p.chapter_id ? `${j.kind}:${p.chapter_id}` : j.kind] = j.id;
      }
      setJobs(m);
    });
  }, [id]);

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
      {tab === "write" && <Write d={d} reload={detail.reload} jobs={jobs} startJob={startJob} />}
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

function Write({
  d,
  reload,
  jobs,
  startJob,
}: {
  d: BookDetail;
  reload: () => void;
  jobs: Record<string, string>;
  startJob: (k: string, e?: any) => Promise<string>;
}) {
  const [sel, setSel] = useState<string | null>(d.segments.find((s) => s.status === "todo")?.id ?? d.segments[0]?.id ?? null);
  if (!d.segments.length) return <Empty>先生成节拍表，再逐段写正文。</Empty>;
  const seg = d.segments.find((s) => s.id === sel) ?? d.segments[0];
  return (
    <div className="writer">
      <aside className="seglist">
        {d.segments.map((s) => (
          <button key={s.id} className={`segitem ${s.id === seg.id ? "on" : ""}`} onClick={() => setSel(s.id)}>
            <span className="segno">{s.ord}</span>
            <span className="grow">{s.title}</span>
            <span className={`dot ${s.status}`} title={SEGMENT_LABEL[s.status]} />
            {(jobs[`draft:${s.id}`] || jobs[`polish:${s.id}`]) && <span className="spinner sm" />}
          </button>
        ))}
      </aside>
      <SegmentWriter key={seg.id} seg={seg} d={d} reload={reload} jobs={jobs} startJob={startJob} />
    </div>
  );
}

function SegmentWriter({
  seg,
  d,
  reload,
  jobs,
  startJob,
}: {
  seg: Segment;
  d: BookDetail;
  reload: () => void;
  jobs: Record<string, string>;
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
  const running = isActive(draftJob) ? draftJob : isActive(polishJob) ? polishJob : null;
  const lastJob = running ?? (draftJob && polishJob ? (draftJob.updated_at > polishJob.updated_at ? draftJob : polishJob) : draftJob ?? polishJob);

  const run = async (kind: "draft" | "polish") => {
    if (dirty && !confirm("有未保存的修改，生成会覆盖当前正文（旧版本会保留）。继续？")) return;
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
          <button className="btn primary" onClick={() => run("draft")} disabled={!!running}>
            {seg.status === "todo" ? "写这一段" : "重写"}
          </button>
          <button className="btn ghost" onClick={() => run("polish")} disabled={!!running || seg.status === "todo"}>
            润色 / 去 AI 味
          </button>
        </div>
        <ErrorLine error={err} />
        <JobPanel job={lastJob} onCancel={() => running && cancelJob(running.id)} onRetry={() => lastJob && retryJob(lastJob.id)} />
      </section>

      {running?.stream_text ? (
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
