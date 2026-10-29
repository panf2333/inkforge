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
}

export default function UsagePage() {
  const usage = useAsync(() => api.get<UsageRow[]>("/stats/usage"), []);
  const jobs = useAsync(() => api.get<Job[]>("/jobs"), []);
  return (
    <div className="page">
      <header className="pagehead">
        <h1>任务与用量</h1>
        <p className="sub">近 7 天各模型的调用次数和 token，以及最近的生成任务。</p>
      </header>
      <ErrorLine error={usage.error ?? jobs.error} />
      <section className="panel">
        <h2>模型用量（7 天）</h2>
        {usage.data?.length === 0 && <Empty>还没有调用记录。</Empty>}
        {!!usage.data?.length && (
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
                </tr>
              </thead>
              <tbody>
                {usage.data.map((r) => (
                  <tr key={r.model + r.task}>
                    <td>{r.model}</td>
                    <td>{JOB_LABEL[r.task] ?? r.task}</td>
                    <td>{r.calls}</td>
                    <td>{(r.tokens_in ?? 0).toLocaleString()}</td>
                    <td>{(r.tokens_out ?? 0).toLocaleString()}</td>
                    <td>{r.avg_latency_ms ? `${(r.avg_latency_ms / 1000).toFixed(1)}s` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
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
