export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: any,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `HTTP ${res.status}`, data);
  return data as T;
}

function safeJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 200) };
  }
}

export const api = {
  get: <T>(p: string) => request<T>("GET", p),
  post: <T>(p: string, b: unknown = {}) => request<T>("POST", p, b),
  put: <T>(p: string, b: unknown) => request<T>("PUT", p, b),
  patch: <T>(p: string, b: unknown) => request<T>("PATCH", p, b),
  del: <T>(p: string) => request<T>("DELETE", p),
};

export interface Tag {
  id: number;
  dimension: string;
  name: string;
}

export interface Idea {
  id: string;
  title: string;
  logline: string;
  tags: string[];
  hook: string;
  twist: string;
  ending: string;
  source: "ai" | "pasted" | "variant" | "weekly_report";
  parent_id: string | null;
  raw_text: string | null;
  status: "candidate" | "starred" | "started" | "dropped";
  book_id: string | null;
  created_at: number;
}

export interface Book {
  id: string;
  slug: string;
  title: string;
  form: string;
  channel: string;
  status: string;
  premise: string;
  style: string;
  target_words: number;
  word_count: number;
  tags: string[];
  updated_at: number;
}

export interface Character {
  id: string;
  slug: string;
  name: string;
  role: string;
  data: Record<string, any>;
}

export interface Relation {
  id: number;
  from_id: string;
  to_id: string;
  type: string;
  note: string;
}

export interface Beat {
  event: string;
  characters?: string[];
  emotion?: string;
  hook?: string;
}

export interface Segment {
  id: string;
  ord: number;
  title: string;
  status: "todo" | "draft" | "polished" | "final" | "flagged";
  word_count: number;
  version: number;
  summary: string;
  ai_score: number | null;
  rewrites: number;
  logic_version: number | null;
  outline_node_id: string;
  outline: { beats?: Beat[]; purpose?: string; target_words?: number };
}

export interface BookDetail {
  book: Book;
  tags: Tag[];
  idea: Idea | null;
  rationale: { angle: string; hypothesis: string; evidence: any[]; decided_at: number } | null;
  characters: Character[];
  relations: Relation[];
  segments: Segment[];
  ai_score_max: number;
  max_rewrites: number;
}

export interface Review {
  id: number;
  version: number;
  ai_score: number;
  quality: number | null;
  model: string;
  created_at: number;
  dimensions: Record<string, number>;
  verdict?: string;
  strengths?: string[];
  issues?: { type: string; quote: string; problem: string; fix?: string }[];
  rewrite_brief?: string[];
}

export interface ShelfBook {
  id: string;
  title: string;
  channel: string;
  premise: string;
  word_count: number;
  tags: string[];
  chapters: number;
  written: number;
  flagged: number;
  ai_score: number | null;
  finished: boolean;
}

export interface ReadData {
  book: { id: string; title: string; channel: string; premise: string; word_count: number };
  chapters: { id: string; ord: number; title: string; status: string; word_count: number; ai_score: number | null; text: string }[];
  ai_score_max: number;
}

export interface Job {
  id: string;
  book_id: string | null;
  kind: string;
  payload: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  stream_text?: string;
  error: string | null;
  model: string | null;
  attempts: number;
  not_before: number | null;
  created_at: number;
  updated_at: number;
}

export interface LogicIssue {
  type: string;
  quote: string;
  evidence?: string;
  problem: string;
  fix?: string;
}

export interface LogicReport {
  id: number;
  version: number;
  model: string | null;
  created_at: number;
  issues: LogicIssue[];
  fix: { edits: { old: string; new: string; why?: string }[]; skipped: { quote: string; why: string }[] } | null;
}

export const STATUS_LABEL: Record<string, string> = {
  idea: "构思",
  outline: "大纲",
  writing: "写作中",
  polishing: "待润色",
  finished: "已写完",
  published: "已发布",
  dropped: "弃坑",
};

export const SEGMENT_LABEL: Record<string, string> = {
  todo: "待写",
  draft: "初稿",
  polished: "已润色",
  final: "定稿",
  flagged: "没过审",
};

export const JOB_LABEL: Record<string, string> = {
  idea_generate: "生成创意",
  idea_variants: "生成变体",
  idea_normalize: "整理创意",
  characters: "生成人物卡",
  beats: "生成节拍表",
  draft: "写正文",
  polish: "润色",
  review: "Argon 审稿",
  rewrite: "按审稿意见重写",
  logic_check: "逻辑复核",
  logic_fix: "修逻辑错误",
};
