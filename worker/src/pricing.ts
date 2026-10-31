// Reference API prices in USD per million tokens, used to show what our calls
// would cost at list price. Calls through agy run on the subscription quota and
// are not billed per token; this is for comparing models and tasks.
//
// Each model lists price periods in date order; a call is priced by the period
// in effect on the day it ran. Model names in llm_call_log carry an effort
// suffix (e.g. "-medium") which is stripped before lookup.
//
// Sources (checked 2026-10-31):
// - Claude: Anthropic API pricing.
// - Gemini: third-party price trackers; Google's own page was not checked.
//   Re-verify against ai.google.dev/gemini-api/docs/pricing when updating.

export interface Price {
  from: string; // YYYY-MM-DD, inclusive
  in: number;
  out: number;
}

export const PRICES: Record<string, Price[]> = {
  "claude-opus-5-5": [{ from: "2000-01-01", in: 4, out: 20 }],
  "claude-sonnet-5-5": [{ from: "2000-01-01", in: 2, out: 10 }],
  "gemini-4-argon": [
    { from: "2000-01-01", in: 2, out: 10 },
    { from: "2026-12-01", in: 4, out: 20 },
  ],
  "gemini-3.8-flash": [
    { from: "2000-01-01", in: 0.75, out: 3.75 },
    { from: "2027-01-01", in: 1.5, out: 7.5 },
  ],
};

const EFFORT = /-(minimal|low|medium|high|xhigh|max)$/;

export function baseModel(model: string): string {
  return model.replace(EFFORT, "");
}

export function priceFor(model: string, day: string): Price | null {
  const periods = PRICES[baseModel(model)];
  if (!periods) return null;
  let hit: Price | null = null;
  for (const p of periods) if (p.from <= day) hit = p;
  return hit;
}

export function costUsd(p: Price, tokensIn: number, tokensOut: number): number {
  return (tokensIn * p.in + tokensOut * p.out) / 1e6;
}
