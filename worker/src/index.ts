import { Hono } from "hono";
import { requireAccess, requireRunner } from "./auth";
import { buildContext, chapterPath, claim, complete, enqueue, fail, newId, now, progress, saveChapterText } from "./jobs";
import { ingestRanking } from "./research";
import type { AppEnv, Env, JobKind } from "./types";

const app = new Hono<AppEnv>().basePath("/api");

app.use("*", requireAccess);
app.use("/runner/*", requireRunner);

app.onError((err, c) => {
  console.error(err);
  return c.json({ error: err.message }, 500);
});

app.get("/me", (c) => c.json(c.get("identity")));

// ---------------------------------------------------------------- tags

app.get("/tags", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, dimension, name FROM tag ORDER BY dimension, id").all();
  return c.json(results);
});

async function tagIds(env: Env, names: string[]): Promise<number[]> {
  const ids: number[] = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    let row = await env.DB.prepare("SELECT id FROM tag WHERE name = ? ORDER BY id LIMIT 1").bind(name).first<{ id: number }>();
    if (!row) {
      row = await env.DB.prepare("INSERT INTO tag (dimension, name) VALUES ('自定义', ?) RETURNING id").bind(name).first<{ id: number }>();
    }
    if (row && !ids.includes(row.id)) ids.push(row.id);
  }
  return ids;
}

// ---------------------------------------------------------------- ideas

const IDEA_FIELDS = ["title", "logline", "hook", "twist", "ending", "status"] as const;
const parseIdea = (r: any) => ({ ...r, tags: JSON.parse(r.tags) });

app.get("/ideas", async (c) => {
  const status = c.req.query("status");
  const tag = c.req.query("tag");
  let sql = "SELECT * FROM idea";
  const where: string[] = [];
  const args: unknown[] = [];
  if (status) {
    where.push("status = ?");
    args.push(status);
  } else {
    where.push("status != 'dropped'");
  }
  if (tag) {
    where.push("EXISTS (SELECT 1 FROM json_each(idea.tags) WHERE value = ?)");
    args.push(tag);
  }
  sql += ` WHERE ${where.join(" AND ")} ORDER BY CASE status WHEN 'starred' THEN 0 ELSE 1 END, created_at DESC LIMIT 200`;
  const { results } = await c.env.DB.prepare(sql).bind(...args).all();
  return c.json(results.map(parseIdea));
});

// Pasted idea: keep the raw text, let the model tidy it into the standard shape.
app.post("/ideas", async (c) => {
  const body = await c.req.json<{ raw_text: string; tags?: string[] }>();
  const raw = (body.raw_text ?? "").trim();
  if (!raw) return c.json({ error: "raw_text required" }, 400);
  const id = newId();
  const t = now();
  const title = raw.split("\n")[0].slice(0, 40);
  await c.env.DB.prepare(
    `INSERT INTO idea (id, title, logline, tags, source, raw_text, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'pasted', ?, ?, ?)`,
  )
    .bind(id, title, raw.slice(0, 300), JSON.stringify(body.tags ?? []), raw, t, t)
    .run();
  const jobId = await enqueue(c.env, "idea_normalize", { idea_id: id, tags: body.tags ?? [] });
  return c.json({ id, job_id: jobId });
});

app.post("/ideas/generate", async (c) => {
  const body = await c.req.json<{ tags?: string[]; count?: number; hint?: string }>();
  const count = Math.min(Math.max(body.count ?? 10, 1), 20);
  const jobId = await enqueue(c.env, "idea_generate", { tags: body.tags ?? [], count, hint: body.hint ?? "" });
  return c.json({ job_id: jobId });
});

app.patch("/ideas/:id", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const sets: string[] = [];
  const args: unknown[] = [];
  for (const f of IDEA_FIELDS) {
    if (typeof body[f] === "string") {
      sets.push(`${f} = ?`);
      args.push(body[f]);
    }
  }
  if (Array.isArray(body.tags)) {
    sets.push("tags = ?");
    args.push(JSON.stringify(body.tags));
  }
  if (!sets.length) return c.json({ error: "nothing to update" }, 400);
  sets.push("updated_at = ?");
  args.push(now(), c.req.param("id"));
  await c.env.DB.prepare(`UPDATE idea SET ${sets.join(", ")} WHERE id = ?`).bind(...args).run();
  return c.json({ ok: true });
});

app.post("/ideas/:id/variants", async (c) => {
  const body = await c.req.json<{ count?: number; direction?: string }>().catch(() => ({}) as any);
  const jobId = await enqueue(c.env, "idea_variants", {
    idea_id: c.req.param("id"),
    count: Math.min(Math.max(body.count ?? 4, 1), 8),
    direction: body.direction ?? "",
  });
  return c.json({ job_id: jobId });
});

// Open a book from an idea: creates the book, its topic card, and queues the
// character-card job as the first step.
app.post("/ideas/:id/start", async (c) => {
  const idea = await c.env.DB.prepare("SELECT * FROM idea WHERE id = ?").bind(c.req.param("id")).first<any>();
  if (!idea) return c.json({ error: "idea not found" }, 404);
  if (idea.book_id) return c.json({ book_id: idea.book_id });
  const tags: string[] = JSON.parse(idea.tags);
  const bookId = newId();
  const t = now();
  const slug = `${new Date(t).toISOString().slice(0, 10).replace(/-/g, "")}-${bookId.slice(0, 6)}`;
  const channel = tags.includes("男频") ? "男频" : "女频";
  const ids = await tagIds(c.env, tags);
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO book (id, slug, title, form, channel, premise, idea_id, created_at, updated_at)
       VALUES (?, ?, ?, 'short', ?, ?, ?, ?, ?)`,
    ).bind(bookId, slug, idea.title, channel, idea.logline, idea.id, t, t),
    ...ids.map((tid) => c.env.DB.prepare("INSERT OR IGNORE INTO book_tag (book_id, tag_id) VALUES (?, ?)").bind(bookId, tid)),
    c.env.DB.prepare(
      "INSERT INTO rationale (book_id, decided_at, angle, hypothesis, evidence_json) VALUES (?, ?, ?, ?, ?)",
    ).bind(bookId, t, [idea.hook, idea.twist, idea.ending].filter(Boolean).join("；"), "", idea.heat_evidence_json ?? "[]"),
    c.env.DB.prepare("UPDATE idea SET status = 'started', book_id = ?, updated_at = ? WHERE id = ?").bind(bookId, t, idea.id),
  ]);
  const jobId = await enqueue(c.env, "characters", {}, bookId);
  return c.json({ book_id: bookId, job_id: jobId });
});

// ---------------------------------------------------------------- books

app.get("/books", async (c) => {
  const tag = c.req.query("tag");
  const status = c.req.query("status");
  const q = c.req.query("q");
  const where: string[] = ["1 = 1"];
  const args: unknown[] = [];
  if (tag) {
    where.push("EXISTS (SELECT 1 FROM book_tag bt JOIN tag t ON t.id = bt.tag_id WHERE bt.book_id = b.id AND t.name = ?)");
    args.push(tag);
  }
  if (status) {
    where.push("b.status = ?");
    args.push(status);
  }
  if (q) {
    where.push("(b.title LIKE ? OR b.premise LIKE ?)");
    args.push(`%${q}%`, `%${q}%`);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT b.*, (SELECT json_group_array(t.name) FROM book_tag bt JOIN tag t ON t.id = bt.tag_id WHERE bt.book_id = b.id) AS tags
     FROM book b WHERE ${where.join(" AND ")} ORDER BY b.updated_at DESC LIMIT 200`,
  )
    .bind(...args)
    .all<any>();
  return c.json(results.map((b) => ({ ...b, tags: JSON.parse(b.tags) })));
});

app.get("/books/:id", async (c) => {
  const id = c.req.param("id");
  const db = c.env.DB;
  const book = await db.prepare("SELECT * FROM book WHERE id = ?").bind(id).first<any>();
  if (!book) return c.json({ error: "not found" }, 404);
  const [tags, idea, rationale, characters, relations, segments] = await Promise.all([
    db.prepare("SELECT t.id, t.dimension, t.name FROM book_tag bt JOIN tag t ON t.id = bt.tag_id WHERE bt.book_id = ?").bind(id).all(),
    book.idea_id ? db.prepare("SELECT * FROM idea WHERE id = ?").bind(book.idea_id).first<any>() : null,
    db.prepare("SELECT * FROM rationale WHERE book_id = ?").bind(id).first<any>(),
    db.prepare("SELECT * FROM character WHERE book_id = ? ORDER BY ord").bind(id).all<any>(),
    db.prepare("SELECT * FROM relation WHERE book_id = ?").bind(id).all(),
    db
      .prepare(
        `SELECT c.id, c.ord, c.title, c.status, c.word_count, c.version, c.summary, c.updated_at,
                o.id AS outline_node_id, o.data_json
         FROM chapter c LEFT JOIN outline_node o ON o.id = c.outline_node_id
         WHERE c.book_id = ? ORDER BY c.ord`,
      )
      .bind(id)
      .all<any>(),
  ]);
  return c.json({
    book,
    tags: tags.results,
    idea: idea ? parseIdea(idea) : null,
    rationale: rationale ? { ...rationale, evidence: JSON.parse(rationale.evidence_json) } : null,
    characters: characters.results.map((ch) => ({ ...ch, data: JSON.parse(ch.data_json), data_json: undefined })),
    relations: relations.results,
    segments: segments.results.map((s) => ({ ...s, outline: JSON.parse(s.data_json ?? "{}"), data_json: undefined })),
  });
});

app.patch("/books/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json<Record<string, unknown>>();
  const sets: string[] = [];
  const args: unknown[] = [];
  for (const f of ["title", "status", "style", "premise", "channel"]) {
    if (typeof body[f] === "string") {
      sets.push(`${f} = ?`);
      args.push(body[f]);
    }
  }
  if (typeof body.target_words === "number") {
    sets.push("target_words = ?");
    args.push(body.target_words);
  }
  const stmts: D1PreparedStatement[] = [];
  if (sets.length) {
    sets.push("updated_at = ?");
    args.push(now(), id);
    stmts.push(c.env.DB.prepare(`UPDATE book SET ${sets.join(", ")} WHERE id = ?`).bind(...args));
  }
  if (Array.isArray(body.tags)) {
    const ids = await tagIds(c.env, body.tags as string[]);
    stmts.push(c.env.DB.prepare("DELETE FROM book_tag WHERE book_id = ?").bind(id));
    for (const tid of ids) stmts.push(c.env.DB.prepare("INSERT INTO book_tag (book_id, tag_id) VALUES (?, ?)").bind(id, tid));
  }
  if (typeof body.hypothesis === "string" || typeof body.angle === "string") {
    stmts.push(
      c.env.DB.prepare(
        "UPDATE rationale SET angle = COALESCE(?, angle), hypothesis = COALESCE(?, hypothesis) WHERE book_id = ?",
      ).bind(body.angle ?? null, body.hypothesis ?? null, id),
    );
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

app.get("/books/:id/export", async (c) => {
  const book = await c.env.DB.prepare("SELECT * FROM book WHERE id = ?").bind(c.req.param("id")).first<any>();
  if (!book) return c.json({ error: "not found" }, 404);
  const { results } = await c.env.DB.prepare("SELECT ord, title FROM chapter WHERE book_id = ? ORDER BY ord").bind(book.id).all<any>();
  const parts = [`# ${book.title}\n`];
  for (const ch of results) {
    const obj = await c.env.LIB.get(chapterPath(book.slug, ch.ord));
    if (!obj) continue;
    parts.push(`## ${ch.title || `第${ch.ord}节`}\n\n${(await obj.text()).trim()}\n`);
  }
  return new Response(parts.join("\n"), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(book.title)}.md`,
    },
  });
});

// ---------------------------------------------------------------- characters

app.post("/books/:id/characters", async (c) => {
  const bookId = c.req.param("id");
  const body = await c.req.json<{ name: string; role?: string; data?: object }>();
  const t = now();
  const id = newId();
  const ord = await c.env.DB.prepare("SELECT COALESCE(MAX(ord), -1) + 1 AS n FROM character WHERE book_id = ?").bind(bookId).first<number>("n");
  await c.env.DB.prepare(
    `INSERT INTO character (id, book_id, slug, name, role, data_json, ord, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, bookId, `c-${id.slice(0, 6)}`, body.name, body.role ?? "", JSON.stringify(body.data ?? {}), ord, t, t)
    .run();
  return c.json({ id });
});

app.put("/characters/:id", async (c) => {
  const body = await c.req.json<{ name: string; role: string; data: object }>();
  await c.env.DB.prepare("UPDATE character SET name = ?, role = ?, data_json = ?, updated_at = ? WHERE id = ?")
    .bind(body.name, body.role, JSON.stringify(body.data ?? {}), now(), c.req.param("id"))
    .run();
  return c.json({ ok: true });
});

app.delete("/characters/:id", async (c) => {
  const id = c.req.param("id");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM relation WHERE from_id = ? OR to_id = ?").bind(id, id),
    c.env.DB.prepare("DELETE FROM character WHERE id = ?").bind(id),
  ]);
  return c.json({ ok: true });
});

app.post("/books/:id/relations", async (c) => {
  const body = await c.req.json<{ from_id: string; to_id: string; type: string; note?: string }>();
  await c.env.DB.prepare("INSERT INTO relation (book_id, from_id, to_id, type, note) VALUES (?, ?, ?, ?, ?)")
    .bind(c.req.param("id"), body.from_id, body.to_id, body.type, body.note ?? "")
    .run();
  return c.json({ ok: true });
});

app.delete("/relations/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM relation WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- outline & chapters

app.put("/outline/:id", async (c) => {
  const body = await c.req.json<{ title: string; outline: object }>();
  const t = now();
  const id = c.req.param("id");
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE outline_node SET title = ?, data_json = ?, updated_at = ? WHERE id = ?").bind(body.title, JSON.stringify(body.outline ?? {}), t, id),
    c.env.DB.prepare("UPDATE chapter SET title = ?, updated_at = ? WHERE outline_node_id = ?").bind(body.title, t, id),
  ]);
  return c.json({ ok: true });
});

app.get("/chapters/:id", async (c) => {
  const ch = await c.env.DB.prepare(
    "SELECT c.*, b.slug, b.title AS book_title FROM chapter c JOIN book b ON b.id = c.book_id WHERE c.id = ?",
  )
    .bind(c.req.param("id"))
    .first<any>();
  if (!ch) return c.json({ error: "not found" }, 404);
  const obj = ch.r2_path ? await c.env.LIB.get(ch.r2_path) : null;
  return c.json({ ...ch, text: obj ? await obj.text() : "" });
});

app.get("/chapters/:id/versions/:v", async (c) => {
  const ch = await c.env.DB.prepare("SELECT c.ord, b.slug FROM chapter c JOIN book b ON b.id = c.book_id WHERE c.id = ?")
    .bind(c.req.param("id"))
    .first<any>();
  if (!ch) return c.json({ error: "not found" }, 404);
  const obj = await c.env.LIB.get(chapterPath(ch.slug, ch.ord, Number(c.req.param("v"))));
  return c.json({ text: obj ? await obj.text() : null });
});

app.put("/chapters/:id", async (c) => {
  const body = await c.req.json<{ text: string }>();
  await saveChapterText(c.env, c.req.param("id"), body.text ?? "", "final");
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- jobs

const BOOK_JOBS: JobKind[] = ["characters", "beats", "draft", "polish"];

app.post("/books/:id/jobs", async (c) => {
  const bookId = c.req.param("id");
  const body = await c.req.json<{ kind: JobKind; chapter_id?: string; instruction?: string; force?: boolean }>();
  if (!BOOK_JOBS.includes(body.kind)) return c.json({ error: "bad kind" }, 400);
  if ((body.kind === "draft" || body.kind === "polish") && !body.chapter_id) {
    return c.json({ error: "chapter_id required" }, 400);
  }
  if (body.kind === "beats" && !body.force) {
    const written = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM chapter WHERE book_id = ? AND status != 'todo'").bind(bookId).first<number>("n");
    if (written) return c.json({ error: "已有正文，重新生成节拍表会清空正文。确认请勾选强制。", needs_force: true }, 409);
  }
  const active = await c.env.DB.prepare(
    "SELECT id FROM job WHERE book_id = ? AND kind = ? AND status IN ('queued', 'running') AND json_extract(payload, '$.chapter_id') IS ?",
  )
    .bind(bookId, body.kind, body.chapter_id ?? null)
    .first<string>("id");
  if (active) return c.json({ job_id: active });
  const jobId = await enqueue(c.env, body.kind, { chapter_id: body.chapter_id, instruction: body.instruction }, bookId);
  return c.json({ job_id: jobId });
});

app.get("/jobs", async (c) => {
  const bookId = c.req.query("book_id");
  const active = c.req.query("active") === "1";
  const where: string[] = ["1 = 1"];
  const args: unknown[] = [];
  if (bookId) {
    where.push("book_id = ?");
    args.push(bookId);
  }
  if (active) where.push("status IN ('queued', 'running')");
  const { results } = await c.env.DB.prepare(
    `SELECT id, book_id, kind, payload, status, progress, error, model, attempts, created_at, updated_at
     FROM job WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(...args)
    .all();
  return c.json(results);
});

app.get("/jobs/:id", async (c) => {
  const job = await c.env.DB.prepare("SELECT * FROM job WHERE id = ?").bind(c.req.param("id")).first();
  return job ? c.json(job) : c.json({ error: "not found" }, 404);
});

app.post("/jobs/:id/cancel", async (c) => {
  await c.env.DB.prepare("UPDATE job SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('queued', 'running')")
    .bind(now(), c.req.param("id"))
    .run();
  return c.json({ ok: true });
});

app.post("/jobs/:id/retry", async (c) => {
  await c.env.DB.prepare(
    "UPDATE job SET status = 'queued', attempts = 0, error = NULL, updated_at = ? WHERE id = ? AND status IN ('failed', 'cancelled')",
  )
    .bind(now(), c.req.param("id"))
    .run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- stats & research

app.get("/stats/usage", async (c) => {
  const since = now() - 7 * 24 * 3600 * 1000;
  const { results } = await c.env.DB.prepare(
    `SELECT model, task, COUNT(*) AS calls, SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out,
            AVG(latency_ms) AS avg_latency_ms
     FROM llm_call_log WHERE created_at >= ? GROUP BY model, task ORDER BY calls DESC`,
  )
    .bind(since)
    .all();
  return c.json(results);
});

app.get("/research/overview", async (c) => {
  const db = c.env.DB;
  const [runs, lists, books] = await Promise.all([
    db.prepare("SELECT * FROM crawl_run ORDER BY created_at DESC LIMIT 30").all(),
    db.prepare(
      `SELECT platform, list_name, MAX(date) AS latest, COUNT(DISTINCT date) AS days
       FROM rank_snapshot GROUP BY platform, list_name ORDER BY platform, list_name`,
    ).all(),
    db.prepare("SELECT COUNT(*) AS n FROM ext_book").first<number>("n"),
  ]);
  return c.json({ runs: runs.results, lists: lists.results, ext_books: books });
});

app.get("/research/ranks", async (c) => {
  const platform = c.req.query("platform") ?? "";
  const list = c.req.query("list") ?? "";
  const date =
    c.req.query("date") ??
    (await c.env.DB.prepare("SELECT MAX(date) AS d FROM rank_snapshot WHERE platform = ? AND list_name = ?").bind(platform, list).first<string>("d"));
  const { results } = await c.env.DB.prepare(
    `SELECT r.rank, e.id, e.title, e.author, e.category, e.intro, e.url, m.word_count, m.readers, m.status,
            (SELECT MIN(r2.rank) FROM rank_snapshot r2 WHERE r2.ext_book_id = e.id AND r2.platform = r.platform AND r2.list_name = r.list_name) AS best_rank,
            (SELECT COUNT(DISTINCT r3.date) FROM rank_snapshot r3 WHERE r3.ext_book_id = e.id AND r3.platform = r.platform AND r3.list_name = r.list_name) AS days_on_list
     FROM rank_snapshot r JOIN ext_book e ON e.id = r.ext_book_id
     LEFT JOIN ext_book_metric m ON m.ext_book_id = e.id AND m.date = r.date
     WHERE r.platform = ? AND r.list_name = ? AND r.date = ? ORDER BY r.rank`,
  )
    .bind(platform, list, date ?? "")
    .all();
  return c.json({ date, items: results });
});

// Category heat on the latest snapshot vs 7 days earlier, weighted by rank.
app.get("/research/categories", async (c) => {
  const platform = c.req.query("platform") ?? "";
  const { results } = await c.env.DB.prepare(
    `WITH d AS (SELECT MAX(date) AS latest FROM rank_snapshot WHERE platform = ?),
     heat AS (
       SELECT e.category, r.date, SUM(1.0 / (1 + r.rank * 0.1)) AS h
       FROM rank_snapshot r JOIN ext_book e ON e.id = r.ext_book_id, d
       WHERE r.platform = ? AND e.category IS NOT NULL AND r.date >= date(d.latest, '-30 day')
       GROUP BY e.category, r.date)
     SELECT category, date, h FROM heat ORDER BY date`,
  )
    .bind(platform, platform)
    .all();
  return c.json(results);
});

// ---------------------------------------------------------------- runner

app.post("/runner/claim", async (c) => {
  const { runner_id } = await c.req.json<{ runner_id: string }>();
  const job = await claim(c.env, runner_id);
  if (!job) return c.body(null, 204);
  try {
    const context = await buildContext(c.env, job);
    return c.json({ job: { ...job, payload: JSON.parse(job.payload) }, context });
  } catch (e) {
    await fail(c.env, job.id, runner_id, `context: ${(e as Error).message}`, false);
    return c.body(null, 204);
  }
});

app.post("/runner/jobs/:id/progress", async (c) => {
  const body = await c.req.json<{ runner_id: string; text?: string; progress?: number }>();
  const ok = await progress(c.env, c.req.param("id"), body.runner_id, body.text ?? "", body.progress ?? null);
  // A cancelled or reassigned job tells the runner to stop.
  return c.json({ ok }, ok ? 200 : 409);
});

app.post("/runner/jobs/:id/complete", async (c) => {
  const body = await c.req.json<{ runner_id: string; result: unknown; usage?: any[] }>();
  const res = await complete(c.env, c.req.param("id"), body.runner_id, body.result, body.usage ?? []);
  return c.json(res, res.ok ? 200 : 409);
});

app.post("/runner/jobs/:id/fail", async (c) => {
  const body = await c.req.json<{ runner_id: string; error: string; retry?: boolean }>();
  await fail(c.env, c.req.param("id"), body.runner_id, body.error, body.retry ?? true);
  return c.json({ ok: true });
});

app.post("/runner/research/ingest", async (c) => {
  const body = await c.req.json<any>();
  return c.json(await ingestRanking(c.env, body));
});

export default app;
