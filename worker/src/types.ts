export interface Env {
  DB: D1Database;
  LIB: R2Bucket;
  ASSETS: Fetcher;
  ACCESS_TEAM: string;
  ACCESS_AUD: string;
  RUNNER_TOKEN?: string;
  DEV_BYPASS?: string;
}

export interface AppEnv {
  Bindings: Env;
  Variables: { identity: { email: string; service: boolean } };
}

export type JobKind =
  | "idea_generate"
  | "idea_variants"
  | "idea_normalize"
  | "characters"
  | "beats"
  | "draft"
  | "polish"
  | "review"
  | "rewrite"
  | "logic_check"
  | "logic_fix";

export interface JobRow {
  id: string;
  book_id: string | null;
  kind: JobKind;
  payload: string;
  status: string;
  progress: number;
  stream_text: string;
  result: string | null;
  error: string | null;
  model: string | null;
  runner_id: string | null;
  attempts: number;
  max_attempts: number;
  not_before: number | null;
  created_at: number;
  updated_at: number;
}
