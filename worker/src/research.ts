import { now } from "./jobs";
import type { Env } from "./types";

export interface RankItem {
  rank: number;
  platform_book_id: string;
  title: string;
  author?: string;
  channel?: string;
  category?: string;
  intro?: string;
  url?: string;
  word_count?: number | null;
  readers?: number | null;
  status?: string;
  tags?: string[];
}

export interface RankBatch {
  platform: string;
  list_name: string;
  date: string; // YYYY-MM-DD
  min_items?: number;
  items: RankItem[];
}

// Private-use code points are what font obfuscation renders as; a field
// containing them is not plain text and must not be stored.
const PUA = /[-]/;

function clean(v: string | undefined): string | null {
  if (v == null) return null;
  const s = v.trim();
  return !s || PUA.test(s) ? null : s;
}

export async function ingestRanking(env: Env, batch: RankBatch) {
  const t = now();
  const minItems = batch.min_items ?? 15;
  // Titles come from each book's own page, which the crawler may fetch later;
  // a ranked book id is enough to store the rank and reader count now.
  const valid = batch.items.filter((i) => i.rank > 0 && clean(i.platform_book_id));
  const log = (status: string, message: string, count: number) =>
    env.DB.prepare(
      "INSERT INTO crawl_run (platform, list_name, date, status, item_count, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(batch.platform, batch.list_name, batch.date, status, count, message, t)
      .run();

  if (valid.length < minItems) {
    await log("rejected", `only ${valid.length} valid items (< ${minItems})`, valid.length);
    return { ok: false, reason: "too few valid items", valid: valid.length };
  }

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare("DELETE FROM rank_snapshot WHERE platform = ? AND list_name = ? AND date = ?").bind(batch.platform, batch.list_name, batch.date),
  ];
  for (const i of valid) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO ext_book (platform, platform_book_id, title, author, channel, category, intro, url, first_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (platform, platform_book_id) DO UPDATE SET
           title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE title END, author = COALESCE(excluded.author, author),
           channel = COALESCE(excluded.channel, channel), category = COALESCE(excluded.category, category),
           intro = COALESCE(excluded.intro, intro), url = COALESCE(excluded.url, url)`,
      ).bind(
        batch.platform,
        i.platform_book_id,
        clean(i.title) ?? "",
        clean(i.author) ?? "",
        clean(i.channel),
        clean(i.category),
        clean(i.intro),
        clean(i.url),
        batch.date,
      ),
    );
    const idSql = "(SELECT id FROM ext_book WHERE platform = ? AND platform_book_id = ?)";
    stmts.push(
      env.DB.prepare(`INSERT OR REPLACE INTO rank_snapshot (platform, list_name, date, rank, ext_book_id) VALUES (?, ?, ?, ?, ${idSql})`).bind(
        batch.platform,
        batch.list_name,
        batch.date,
        i.rank,
        batch.platform,
        i.platform_book_id,
      ),
      env.DB.prepare(
        `INSERT OR REPLACE INTO ext_book_metric (ext_book_id, date, word_count, readers, status) VALUES (${idSql}, ?, ?, ?, ?)`,
      ).bind(batch.platform, i.platform_book_id, batch.date, num(i.word_count), num(i.readers), clean(i.status)),
    );
    for (const raw of i.tags ?? []) {
      const name = clean(raw);
      if (!name) continue;
      stmts.push(
        env.DB.prepare("INSERT OR IGNORE INTO platform_tag (platform, raw_name) VALUES (?, ?)").bind(batch.platform, name),
      );
    }
  }
  // D1 batches are transactional; keep each under the statement limit.
  for (let k = 0; k < stmts.length; k += 90) await env.DB.batch(stmts.slice(k, k + 90));
  await mapPlatformTags(env, batch.platform);
  // Link books to unified tags through the platform tag mapping.
  const tagLinks = valid.flatMap((i) =>
    (i.tags ?? []).map((raw) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO ext_book_tag (ext_book_id, tag_id, source)
         SELECT e.id, p.tag_id, 'native' FROM ext_book e JOIN platform_tag p ON p.platform = e.platform AND p.raw_name = ?
         WHERE e.platform = ? AND e.platform_book_id = ? AND p.tag_id IS NOT NULL`,
      ).bind(raw.trim(), batch.platform, i.platform_book_id),
    ),
  );
  for (let k = 0; k < tagLinks.length; k += 90) await env.DB.batch(tagLinks.slice(k, k + 90));
  await log("ok", "", valid.length);
  return { ok: true, stored: valid.length };
}

// Platform tags whose raw name equals a known tag map automatically; the rest
// stay pending for review.
async function mapPlatformTags(env: Env, platform: string) {
  await env.DB.prepare(
    `UPDATE platform_tag SET tag_id = (SELECT id FROM tag WHERE tag.name = platform_tag.raw_name ORDER BY id LIMIT 1), status = 'mapped'
     WHERE platform = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM tag WHERE tag.name = platform_tag.raw_name)`,
  )
    .bind(platform)
    .run();
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
