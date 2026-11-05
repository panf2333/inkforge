import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, JOB_LABEL, type Job, type Tag } from "./api";
import { isActive, useAsync } from "./hooks";

// Slowly twinkling star field drawn behind everything.
export function Starfield() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let stars: { x: number; y: number; r: number; a: number; s: number }[] = [];
    let raf = 0;
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = innerWidth * dpr;
      canvas.height = innerHeight * dpr;
      canvas.style.width = `${innerWidth}px`;
      canvas.style.height = `${innerHeight}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round((innerWidth * innerHeight) / 5000);
      stars = Array.from({ length: n }, () => ({
        x: Math.random() * innerWidth,
        y: Math.random() * innerHeight,
        r: Math.random() < 0.08 ? 1.3 + Math.random() : 0.4 + Math.random() * 0.7,
        a: Math.random() * Math.PI * 2,
        s: 0.004 + Math.random() * 0.012,
      }));
    };
    const draw = () => {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      for (const st of stars) {
        st.a += st.s;
        const o = 0.35 + 0.65 * Math.abs(Math.sin(st.a));
        ctx.globalAlpha = o;
        ctx.fillStyle = st.r > 1.2 ? "#d8e8ff" : "#9cc2ff";
        ctx.beginPath();
        ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
        ctx.fill();
      }
      if (!reduce) raf = requestAnimationFrame(draw);
    };
    resize();
    draw();
    addEventListener("resize", resize);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("resize", resize);
    };
  }, []);
  return <canvas ref={ref} className="starfield" aria-hidden />;
}

export function useTags() {
  return useAsync(() => api.get<Tag[]>("/tags"), []);
}

// Tags grouped by dimension; click to toggle. Free-text entry adds custom tags.
export function TagPicker({
  value,
  onChange,
  dimensions,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  dimensions?: string[];
}) {
  const { data: tags } = useTags();
  const [custom, setCustom] = useState("");
  const groups = new Map<string, string[]>();
  for (const t of tags ?? []) {
    if (dimensions && !dimensions.includes(t.dimension)) continue;
    if (!groups.has(t.dimension)) groups.set(t.dimension, []);
    groups.get(t.dimension)!.push(t.name);
  }
  const toggle = (n: string) => onChange(value.includes(n) ? value.filter((x) => x !== n) : [...value, n]);
  const extra = value.filter((v) => !(tags ?? []).some((t) => t.name === v));
  return (
    <div className="tagpicker">
      {[...groups].map(([dim, names]) => (
        <div key={dim} className="tagrow">
          <span className="tagdim">{dim}</span>
          {names.map((n) => (
            <button key={n} type="button" className={`chip ${value.includes(n) ? "on" : ""}`} onClick={() => toggle(n)}>
              {n}
            </button>
          ))}
        </div>
      ))}
      <div className="tagrow">
        <span className="tagdim">自定义</span>
        {extra.map((n) => (
          <button key={n} type="button" className="chip on" onClick={() => toggle(n)}>
            {n} ×
          </button>
        ))}
        <input
          className="chip-input"
          placeholder="输入后回车"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && custom.trim()) {
              e.preventDefault();
              if (!value.includes(custom.trim())) onChange([...value, custom.trim()]);
              setCustom("");
            }
          }}
        />
      </div>
    </div>
  );
}

export function Tags({ tags }: { tags: string[] }) {
  return (
    <div className="tags">
      {tags.map((t) => (
        <span key={t} className="tag">
          {t}
        </span>
      ))}
    </div>
  );
}

// Live view of a job: status line plus the streamed text.
export function JobPanel({ job, onCancel, onRetry }: { job: Job | null; onCancel?: () => void; onRetry?: () => void }) {
  const boxRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [job?.stream_text]);
  if (!job) return null;
  const label = JOB_LABEL[job.kind] ?? job.kind;
  return (
    <div className={`jobpanel ${job.status}`}>
      <div className="jobhead">
        {isActive(job) && <span className="spinner" />}
        <span>
          {label} · {jobStatusText(job)}
        </span>
        <span className="spacer" />
        {isActive(job) && onCancel && (
          <button className="btn ghost sm" onClick={onCancel}>
            取消
          </button>
        )}
        {(job.status === "failed" || job.status === "cancelled") && onRetry && (
          <button className="btn ghost sm" onClick={onRetry}>
            重试
          </button>
        )}
      </div>
      {job.error && <div className="joberr">{job.error}</div>}
      {isActive(job) && job.stream_text && !["review", "logic_check", "logic_fix"].includes(job.kind) && <pre ref={boxRef} className="stream">{job.stream_text}</pre>}
    </div>
  );
}

function jobStatusText(j: Job) {
  switch (j.status) {
    case "queued":
      return "排队中，等待本机 Runner 领取";
    case "running":
      return `生成中${j.model ? ` · ${j.model}` : ""}`;
    case "done":
      return "完成";
    case "failed":
      return "失败";
    case "cancelled":
      return "已取消";
  }
}

export async function cancelJob(id: string) {
  await api.post(`/jobs/${id}/cancel`);
}

export async function retryJob(id: string) {
  await api.post(`/jobs/${id}/retry`);
}

// The AI score with its verdict in words, so it never relies on colour alone.
export function ScoreBadge({ score, max }: { score: number | null | undefined; max: number }) {
  if (score == null) return <span className="score muted">AI 味未评</span>;
  const pass = score <= max;
  return (
    <span className={`score ${pass ? "pass" : "over"}`} title={`Argon 4 的编辑判断，0-100，越高越像 AI；${max} 分以内算过`}>
      AI 味 {Math.round(score)} · {pass ? "过" : "偏高"}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function ErrorLine({ error }: { error: string | null }) {
  return error ? <div className="error">{error}</div> : null;
}

export function fmtTime(ms: number) {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
