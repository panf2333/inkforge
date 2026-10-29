import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, type Idea } from "../api";
import { cancelJob, Empty, ErrorLine, JobPanel, retryJob, TagPicker, Tags } from "../components";
import { isActive, useAsync, useJob } from "../hooks";

const SOURCE_LABEL: Record<string, string> = { ai: "AI 推荐", pasted: "我粘贴的", variant: "变体", weekly_report: "周报推荐" };

export default function IdeasPage() {
  const [filterTag, setFilterTag] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const ideas = useAsync(() => {
    const q = new URLSearchParams();
    if (filterTag) q.set("tag", filterTag);
    if (filterStatus) q.set("status", filterStatus);
    return api.get<Idea[]>(`/ideas?${q}`);
  }, [filterTag, filterStatus]);

  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId, () => ideas.reload());

  const allTags = [...new Set((ideas.data ?? []).flatMap((i) => i.tags))];

  return (
    <div className="page">
      <header className="pagehead">
        <h1>创意池</h1>
        <p className="sub">让 AI 推荐，或者粘贴你自己的灵感。挑一条开书。</p>
      </header>

      <div className="grid2">
        <GeneratePanel onJob={setJobId} busy={isActive(job)} />
        <PastePanel onJob={setJobId} onCreated={() => ideas.reload()} busy={isActive(job)} />
      </div>

      <JobPanel job={job} onCancel={() => jobId && cancelJob(jobId)} onRetry={() => jobId && retryJob(jobId).then(() => setJobId(jobId))} />

      <div className="toolbar">
        <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
          <option value="">全部（不含已放弃）</option>
          <option value="starred">已收藏</option>
          <option value="candidate">候选</option>
          <option value="started">已开书</option>
          <option value="dropped">已放弃</option>
        </select>
        <select value={filterTag} onChange={(e) => setFilterTag(e.target.value)}>
          <option value="">所有标签</option>
          {allTags.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <span className="muted">{ideas.data?.length ?? 0} 条</span>
      </div>

      <ErrorLine error={ideas.error} />
      {ideas.data && ideas.data.length === 0 && <Empty>还没有创意。上面点"生成"让 AI 推荐一批，或者粘贴一段你的灵感。</Empty>}
      <div className="cards">
        {(ideas.data ?? []).map((i) => (
          <IdeaCard key={i.id} idea={i} onChanged={() => ideas.reload()} onJob={setJobId} />
        ))}
      </div>
    </div>
  );
}

function GeneratePanel({ onJob, busy }: { onJob: (id: string) => void; busy: boolean }) {
  const [tags, setTags] = useState<string[]>(["女频", "短故事"]);
  const [count, setCount] = useState(10);
  const [hint, setHint] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setErr(null);
    try {
      const r = await api.post<{ job_id: string }>("/ideas/generate", { tags, count, hint });
      onJob(r.job_id);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  return (
    <section className="panel">
      <h2>AI 推荐</h2>
      <TagPicker value={tags} onChange={setTags} dimensions={["形态", "频道", "题材", "元素"]} />
      <div className="row">
        <label>
          数量
          <input type="number" min={1} max={20} value={count} onChange={(e) => setCount(Number(e.target.value))} className="num" />
        </label>
        <input className="grow" placeholder="额外要求（可选），例如：女主不回头、反套路结局" value={hint} onChange={(e) => setHint(e.target.value)} />
      </div>
      <button className="btn primary" onClick={go} disabled={busy}>
        生成 {count} 个创意
      </button>
      <ErrorLine error={err} />
    </section>
  );
}

function PastePanel({ onJob, onCreated, busy }: { onJob: (id: string) => void; onCreated: () => void; busy: boolean }) {
  const [text, setText] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setErr(null);
    try {
      const r = await api.post<{ id: string; job_id: string }>("/ideas", { raw_text: text, tags });
      setText("");
      onCreated();
      onJob(r.job_id);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  return (
    <section className="panel">
      <h2>粘贴我的灵感</h2>
      <textarea
        rows={7}
        placeholder="一句话、一段梗概、一段笔记都可以。AI 会整理成创意卡并补上标签，原文会保留。"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <details>
        <summary>先选几个标签（可选）</summary>
        <TagPicker value={tags} onChange={setTags} dimensions={["形态", "频道", "题材", "元素"]} />
      </details>
      <button className="btn primary" onClick={go} disabled={busy || !text.trim()}>
        整理成创意卡
      </button>
      <ErrorLine error={err} />
    </section>
  );
}

function IdeaCard({ idea, onChanged, onJob }: { idea: Idea; onChanged: () => void; onJob: (id: string) => void }) {
  const nav = useNavigate();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(idea);
  const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const setStatus = (status: string) => act(() => api.patch(`/ideas/${idea.id}`, { status }).then(onChanged));
  const start = () =>
    act(async () => {
      const r = await api.post<{ book_id: string }>(`/ideas/${idea.id}/start`);
      nav(`/books/${r.book_id}`);
    });
  const variants = () =>
    act(async () => {
      const r = await api.post<{ job_id: string }>(`/ideas/${idea.id}/variants`, { count: 4 });
      onJob(r.job_id);
    });
  const save = () =>
    act(async () => {
      await api.patch(`/ideas/${idea.id}`, draft);
      setEditing(false);
      onChanged();
    });

  if (editing) {
    return (
      <article className="card idea editing">
        <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        <textarea rows={3} value={draft.logline} onChange={(e) => setDraft({ ...draft, logline: e.target.value })} />
        {(["hook", "twist", "ending"] as const).map((k) => (
          <label key={k} className="field">
            {{ hook: "开篇钩子", twist: "反转", ending: "结局" }[k]}
            <input value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
          </label>
        ))}
        <TagPicker value={draft.tags} onChange={(tags) => setDraft({ ...draft, tags })} dimensions={["形态", "频道", "题材", "元素"]} />
        <div className="actions">
          <button className="btn primary sm" onClick={save}>
            保存
          </button>
          <button className="btn ghost sm" onClick={() => setEditing(false)}>
            取消
          </button>
        </div>
        <ErrorLine error={err} />
      </article>
    );
  }

  return (
    <article className={`card idea ${idea.status}`}>
      <div className="cardtop">
        <span className="badge">{SOURCE_LABEL[idea.source] ?? idea.source}</span>
        {idea.status === "starred" && <span className="badge star">★ 收藏</span>}
        {idea.status === "started" && <span className="badge ok">已开书</span>}
      </div>
      <h3>{idea.title}</h3>
      <p className="logline">{idea.logline}</p>
      <dl className="ideafacts">
        {idea.hook && (
          <>
            <dt>钩子</dt>
            <dd>{idea.hook}</dd>
          </>
        )}
        {idea.twist && (
          <>
            <dt>反转</dt>
            <dd>{idea.twist}</dd>
          </>
        )}
        {idea.ending && (
          <>
            <dt>结局</dt>
            <dd>{idea.ending}</dd>
          </>
        )}
      </dl>
      <Tags tags={idea.tags} />
      {idea.raw_text && (
        <details className="raw">
          <summary>原文</summary>
          <p>{idea.raw_text}</p>
        </details>
      )}
      <div className="actions">
        {idea.status === "started" ? (
          <button className="btn primary sm" onClick={() => nav(`/books/${idea.book_id}`)}>
            打开书
          </button>
        ) : (
          <button className="btn primary sm" onClick={start}>
            开书
          </button>
        )}
        <button className="btn ghost sm" onClick={() => setStatus(idea.status === "starred" ? "candidate" : "starred")}>
          {idea.status === "starred" ? "取消收藏" : "收藏"}
        </button>
        <button className="btn ghost sm" onClick={variants}>
          要变体
        </button>
        <button className="btn ghost sm" onClick={() => setEditing(true)}>
          编辑
        </button>
        {idea.status !== "started" &&
          (idea.status === "dropped" ? (
            <button className="btn ghost sm" onClick={() => setStatus("candidate")}>
              恢复
            </button>
          ) : (
            <button className="btn ghost sm danger" onClick={() => setStatus("dropped")}>
              放弃
            </button>
          ))}
      </div>
      <ErrorLine error={err} />
    </article>
  );
}
