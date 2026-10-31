import { useState } from "react";
import { api, JOB_LABEL, type Job } from "../api";
import { Empty, ErrorLine, fmtTime } from "../components";
import { useAsync } from "../hooks";

interface UsageRow {
  model: string;
  task: string;
  calls: number;
  tokens_in: number;
  tokens_out: number;
  avg_latency_ms: number;
  cost_usd: number;
  priced: boolean;
  price_in: number | null; // USD per million tokens, latest rate seen
  price_out: number | null;
}

interface Usage {
  days: number;
  rows: UsageRow[];
  total_usd: number;
  unpriced: string[];
}

const usd = (n: number) => (n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`);

export default function UsagePage() {
  const [days, setDays] = useState(7);
  const usage = useAsync(() => api.get<Usage>(`/stats/usage?days=${days}`), [days]);
  const rows = usage.data?.rows;
  const jobs = useAsync(() => api.get<Job[]>("/jobs"), []);
  return (
    <div className="page">
      <header className="pagehead">
        <h1>任务与用量</h1>
        <p className="sub">各模型的调用次数、token 和按官方 API 单价折算的费用，以及最近的生成任务。</p>
      </header>
      <ErrorLine error={usage.error ?? jobs.error} />
      <section className="panel">
        <div className="row wrap">
          <h2>模型用量</h2>
          <div className="row">
            {[7, 30, 90].map((d) => (
              <button key={d} className={`chip ${d === days ? "on" : ""}`} onClick={() => setDays(d)}>
                {d} 天
              </button>
            ))}
          </div>
          {usage.data && (
            <span className="muted">
              合计 <strong>{usd(usage.data.total_usd)}</strong>
            </span>
          )}
        </div>
        {rows?.length === 0 && <Empty>这段时间没有调用记录。</Empty>}
        {!!rows?.length && (
          <div className="tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th>模型</th>
                  <th>任务</th>
                  <th>次数</th>
                  <th>输入 token</th>
                  <th>输出 token</th>
                  <th>平均耗时</th>
                  <th>单价（输入 / 输出，每百万 token）</th>
                  <th>费用</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.model + r.task}>
                    <td>{r.model}</td>
                    <td>{JOB_LABEL[r.task] ?? r.task}</td>
                    <td>{r.calls}</td>
                    <td>{(r.tokens_in ?? 0).toLocaleString()}</td>
                    <td>{(r.tokens_out ?? 0).toLocaleString()}</td>
                    <td>{r.avg_latency_ms ? `${(r.avg_latency_ms / 1000).toFixed(1)}s` : "—"}</td>
                    <td className="muted">{r.price_in == null ? "未定价" : `$${r.price_in} / $${r.price_out}`}</td>
                    <td>{r.priced ? usd(r.cost_usd) : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted sm">
          单价来自 LiteLLM 价格表（和 ccusage 同一个来源），每次调用时由 Runner 按当天价格算好费用；单价列是最近一次调用时的价格。通过 agy 订阅额度调用时不会按 token 计费，这里只用来对比模型和任务的花费。
          {!!usage.data?.unpriced.length && ` 未定价模型：${usage.data.unpriced.join("、")}（不计入合计）。`}
        </p>
      </section>
      <section className="panel">
        <h2>最近任务</h2>
        <div className="tablewrap">
          <table className="table">
            <thead>
              <tr>
                <th>时间</th>
                <th>任务</th>
                <th>状态</th>
                <th>模型</th>
                <th>尝试</th>
                <th>错误</th>
              </tr>
            </thead>
            <tbody>
              {(jobs.data ?? []).map((j) => (
                <tr key={j.id}>
                  <td>{fmtTime(j.created_at)}</td>
                  <td>{JOB_LABEL[j.kind] ?? j.kind}</td>
                  <td className={j.status === "failed" ? "error" : j.status === "done" ? "ok" : ""}>{j.status}</td>
                  <td>{j.model ?? "—"}</td>
                  <td>{j.attempts}</td>
                  <td className="muted sm clamp">{j.error}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
