import type { Env, JobKind, JobRow } from "./types";

const LEASE_MS = 5 * 60 * 1000;
const TAIL_CHARS = 2000;

export const now = () => Date.now();
export const newId = () => crypto.randomUUID();

export function wordCount(text: string): number {
  return text.replace(/\s/g, "").length;
}

export function chapterPath(slug: string, ord: number, version?: number): string {
  const n = String(ord).padStart(4, "0");
  return version === undefined ? `books/${slug}/chapters/${n}.md` : `books/${slug}/chapters/${n}.v${version}.md`;
}

export async function enqueue(env: Env, kind: JobKind, payload: object, bookId: string | null = null) {
  const id = newId();
  const t = now();
  await env.DB.prepare(
    "INSERT INTO job (id, book_id, kind, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, bookId, kind, JSON.stringify(payload), t, t)
    .run();
  return id;
}

// Single statement so two runners can never claim the same job. Jobs whose
// lease expired (runner died) are picked up again until max_attempts.
export async function claim(env: Env, runnerId: string): Promise<JobRow | null> {
  const t = now();
  await env.DB.prepare(
    `UPDATE job SET status = 'failed', error = 'max attempts reached', updated_at = ?
     WHERE status = 'running' AND lease_until < ? AND attempts >= max_attempts`,
  )
    .bind(t, t)
    .run();
  return env.DB.prepare(
    `UPDATE job SET status = 'running', runner_id = ?, claimed_at = ?, heartbeat_at = ?,
       lease_until = ?, attempts = attempts + 1, stream_text = '', progress = 0, updated_at = ?
     WHERE id = (
       SELECT id FROM job
       WHERE (status = 'queued' OR (status = 'running' AND lease_until < ?))
         AND attempts < max_attempts
       ORDER BY created_at LIMIT 1)
     RETURNING *`,
  )
    .bind(runnerId, t, t, t + LEASE_MS, t, t)
    .first<JobRow>();
}

export async function progress(
  env: Env,
  jobId: string,
  runnerId: string,
  textDelta: string,
  fraction: number | null,
): Promise<boolean> {
  const t = now();
  const res = await env.DB.prepare(
    `UPDATE job SET stream_text = stream_text || ?, progress = COALESCE(?, progress),
       heartbeat_at = ?, lease_until = ?, updated_at = ?
     WHERE id = ? AND runner_id = ? AND status = 'running'`,
  )
    .bind(textDelta, fraction, t, t + LEASE_MS, t, jobId, runnerId)
    .run();
  return res.meta.changes > 0;
}

export async function fail(env: Env, jobId: string, runnerId: string, error: string, retry: boolean) {
  const t = now();
  // retry=true puts it back in the queue (if attempts remain); otherwise final.
  await env.DB.prepare(
    `UPDATE job SET status = CASE WHEN ? AND attempts < max_attempts THEN 'queued' ELSE 'failed' END,
       error = ?, runner_id = NULL, lease_until = NULL, updated_at = ?
     WHERE id = ? AND runner_id = ? AND status = 'running'`,
  )
    .bind(retry ? 1 : 0, error.slice(0, 2000), t, jobId, runnerId)
    .run();
}

export interface Usage {
  provider?: string;
  model?: string;
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  duration_seconds?: number;
  // Filled by the runner from LiteLLM's price list (USD, per million tokens).
  price_in?: number;
  price_out?: number;
  cost_usd?: number;
}

export async function complete(
  env: Env,
  jobId: string,
  runnerId: string,
  result: any,
  usage: Usage[],
): Promise<{ ok: boolean; error?: string }> {
  const job = await env.DB.prepare("SELECT * FROM job WHERE id = ?").bind(jobId).first<JobRow>();
  if (!job || job.runner_id !== runnerId || job.status !== "running") {
    return { ok: false, error: "job not owned by this runner" };
  }
  const payload = JSON.parse(job.payload);
  try {
    await applyResult(env, job, payload, result);
  } catch (e) {
    await fail(env, jobId, runnerId, `apply failed: ${(e as Error).message}`, false);
    return { ok: false, error: (e as Error).message };
  }
  const t = now();
  const stmts = [
    env.DB.prepare(
      `UPDATE job SET status = 'done', progress = 1, result = ?, model = ?, lease_until = NULL, updated_at = ?
       WHERE id = ?`,
    ).bind(JSON.stringify(result), usage[0]?.model ?? null, t, jobId),
    ...usage.map((u) =>
      env.DB.prepare(
        `INSERT INTO llm_call_log (job_id, task, provider, model, tokens_in, tokens_out, thinking_tokens, latency_ms,
                                   price_in, price_out, cost_usd, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        jobId,
        job.kind,
        u.provider ?? "agy",
        u.model ?? "",
        u.input_tokens ?? null,
        u.output_tokens ?? null,
        u.thinking_tokens ?? null,
        u.duration_seconds != null ? Math.round(u.duration_seconds * 1000) : null,
        u.price_in ?? null,
        u.price_out ?? null,
        u.cost_usd ?? null,
        t,
      ),
    ),
  ];
  await env.DB.batch(stmts);
  return { ok: true };
}

// ---------------------------------------------------------------- results

async function applyResult(env: Env, job: JobRow, payload: any, result: any) {
  const t = now();
  switch (job.kind) {
    case "idea_generate":
    case "idea_variants": {
      const ideas: any[] = result.ideas ?? [];
      const source = job.kind === "idea_generate" ? "ai" : "variant";
      await env.DB.batch(
        ideas.map((i) =>
          env.DB.prepare(
            `INSERT INTO idea (id, title, logline, tags, hook, twist, ending, source, parent_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
            newId(),
            str(i.title),
            str(i.logline),
            JSON.stringify(i.tags ?? payload.tags ?? []),
            str(i.hook),
            str(i.twist),
            str(i.ending),
            source,
            payload.idea_id ?? null,
            t,
            t,
          ),
        ),
      );
      return;
    }
    case "idea_normalize": {
      const i = result.idea ?? {};
      await env.DB.prepare(
        `UPDATE idea SET title = ?, logline = ?, tags = ?, hook = ?, twist = ?, ending = ?, updated_at = ? WHERE id = ?`,
      )
        .bind(str(i.title), str(i.logline), JSON.stringify(i.tags ?? []), str(i.hook), str(i.twist), str(i.ending), t, payload.idea_id)
        .run();
      return;
    }
    case "characters": {
      const bookId = job.book_id!;
      const chars: any[] = result.characters ?? [];
      const ids = new Map<string, string>();
      const stmts = [
        env.DB.prepare("DELETE FROM character WHERE book_id = ?").bind(bookId),
        env.DB.prepare("DELETE FROM relation WHERE book_id = ?").bind(bookId),
      ];
      chars.forEach((ch, idx) => {
        const id = newId();
        const slug = str(ch.slug) || `c${idx + 1}`;
        ids.set(slug, id);
        const { slug: _s, name, role, ...rest } = ch;
        stmts.push(
          env.DB.prepare(
            `INSERT INTO character (id, book_id, slug, name, role, data_json, ord, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(id, bookId, slug, str(name), str(role), JSON.stringify(rest), idx, t, t),
        );
      });
      for (const r of result.relations ?? []) {
        const from = ids.get(r.from);
        const to = ids.get(r.to);
        if (!from || !to) continue;
        stmts.push(
          env.DB.prepare(
            "INSERT INTO relation (book_id, from_id, to_id, type, since_ch, until_ch, note) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ).bind(bookId, from, to, str(r.type), r.since ?? null, r.until ?? null, str(r.note)),
        );
      }
      stmts.push(env.DB.prepare("UPDATE book SET updated_at = ? WHERE id = ?").bind(t, bookId));
      await env.DB.batch(stmts);
      return;
    }
    case "beats": {
      const bookId = job.book_id!;
      const segments: any[] = result.segments ?? [];
      const stmts = [
        env.DB.prepare("DELETE FROM outline_node WHERE book_id = ? AND level = 'segment'").bind(bookId),
        env.DB.prepare("DELETE FROM chapter WHERE book_id = ?").bind(bookId),
      ];
      segments.forEach((s, idx) => {
        const nodeId = newId();
        const ord = idx + 1;
        stmts.push(
          env.DB.prepare(
            `INSERT INTO outline_node (id, book_id, level, ord, title, data_json, updated_at)
             VALUES (?, ?, 'segment', ?, ?, ?, ?)`,
          ).bind(nodeId, bookId, ord, str(s.title), JSON.stringify({ beats: s.beats ?? [], target_words: s.target_words ?? null, purpose: s.purpose ?? "" }), t),
          env.DB.prepare(
            `INSERT INTO chapter (id, book_id, outline_node_id, ord, title, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
          ).bind(newId(), bookId, nodeId, ord, str(s.title), t),
        );
      });
      stmts.push(env.DB.prepare("UPDATE book SET status = 'outline', updated_at = ? WHERE id = ?").bind(t, bookId));
      await env.DB.batch(stmts);
      return;
    }
    case "draft":
    case "polish": {
      const text = str(result.text);
      if (!text) throw new Error("empty text");
      await saveChapterText(env, payload.chapter_id, text, job.kind === "draft" ? "draft" : "polished", result.summary);
      return;
    }
  }
}

export async function saveChapterText(env: Env, chapterId: string, text: string, status: string, summary?: string) {
  const ch = await env.DB.prepare(
    "SELECT c.*, b.slug FROM chapter c JOIN book b ON b.id = c.book_id WHERE c.id = ?",
  )
    .bind(chapterId)
    .first<{ id: string; book_id: string; ord: number; version: number; r2_path: string | null; slug: string; summary: string }>();
  if (!ch) throw new Error("chapter not found");
  const path = chapterPath(ch.slug, ch.ord);
  // Keep the previous version next to the current one.
  if (ch.r2_path && ch.version > 0) {
    const prev = await env.LIB.get(path);
    if (prev) await env.LIB.put(chapterPath(ch.slug, ch.ord, ch.version), await prev.text());
  }
  await env.LIB.put(path, text, { httpMetadata: { contentType: "text/markdown; charset=utf-8" } });
  const t = now();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE chapter SET r2_path = ?, word_count = ?, status = ?, version = version + 1,
         summary = COALESCE(?, summary), updated_at = ? WHERE id = ?`,
    ).bind(path, wordCount(text), status, summary ? str(summary) : null, t, chapterId),
    env.DB.prepare(
      `UPDATE book SET word_count = (SELECT COALESCE(SUM(word_count), 0) FROM chapter WHERE book_id = ?),
         status = CASE WHEN status IN ('idea', 'outline') THEN 'writing' ELSE status END, updated_at = ?
       WHERE id = ?`,
    ).bind(ch.book_id, t, ch.book_id),
  ]);
}

// ---------------------------------------------------------------- context

// Everything the runner needs to build the prompt; the Worker owns the data,
// the runner only formats it.
export async function buildContext(env: Env, job: JobRow): Promise<any> {
  const payload = JSON.parse(job.payload);
  switch (job.kind) {
    case "idea_generate": {
      const { results } = await env.DB.prepare(
        "SELECT title, logline FROM idea ORDER BY created_at DESC LIMIT 60",
      ).all();
      return { existing: results };
    }
    case "idea_variants":
    case "idea_normalize":
      return { idea: await getIdea(env, payload.idea_id) };
    case "characters":
    case "beats":
    case "draft":
    case "polish":
      return bookContext(env, job.book_id!, payload);
  }
}

async function getIdea(env: Env, id: string) {
  const row = await env.DB.prepare("SELECT * FROM idea WHERE id = ?").bind(id).first<any>();
  if (row) row.tags = JSON.parse(row.tags);
  return row;
}

async function bookContext(env: Env, bookId: string, payload: any) {
  const book = await env.DB.prepare("SELECT * FROM book WHERE id = ?").bind(bookId).first<any>();
  if (!book) throw new Error("book not found");
  const idea = book.idea_id ? await getIdea(env, book.idea_id) : null;
  const tags = (
    await env.DB.prepare("SELECT t.name FROM book_tag bt JOIN tag t ON t.id = bt.tag_id WHERE bt.book_id = ?")
      .bind(bookId)
      .all<{ name: string }>()
  ).results.map((r) => r.name);
  const characters = (
    await env.DB.prepare("SELECT id, slug, name, role, data_json FROM character WHERE book_id = ? ORDER BY ord")
      .bind(bookId)
      .all<any>()
  ).results.map((c) => ({ slug: c.slug, name: c.name, role: c.role, ...JSON.parse(c.data_json), _id: c.id }));
  const slugOf = new Map(characters.map((c) => [c._id, c.slug]));
  const relations = (
    await env.DB.prepare("SELECT * FROM relation WHERE book_id = ?").bind(bookId).all<any>()
  ).results.map((r) => ({ from: slugOf.get(r.from_id), to: slugOf.get(r.to_id), type: r.type, note: r.note }));
  characters.forEach((c) => delete c._id);
  const segments = (
    await env.DB.prepare(
      `SELECT c.id AS chapter_id, c.ord, c.title, c.summary, c.status, c.word_count, o.data_json
       FROM chapter c LEFT JOIN outline_node o ON o.id = c.outline_node_id
       WHERE c.book_id = ? ORDER BY c.ord`,
    )
      .bind(bookId)
      .all<any>()
  ).results.map((s) => ({ ...s, ...JSON.parse(s.data_json ?? "{}"), data_json: undefined }));

  const ctx: any = { book, idea, tags, characters, relations, segments };
  if (payload.chapter_id) {
    const cur = segments.find((s) => s.chapter_id === payload.chapter_id);
    if (!cur) throw new Error("chapter not in book");
    ctx.current = cur;
    if (payload.instruction) ctx.instruction = payload.instruction;
    const prev = segments.find((s) => s.ord === cur.ord - 1);
    if (prev && prev.status !== "todo") {
      const obj = await env.LIB.get(chapterPath(book.slug, prev.ord));
      if (obj) ctx.previous_tail = (await obj.text()).slice(-TAIL_CHARS);
    }
    if (cur.status !== "todo") {
      const obj = await env.LIB.get(chapterPath(book.slug, cur.ord));
      if (obj) ctx.current_text = await obj.text();
    }
  }
  return ctx;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v);
}
