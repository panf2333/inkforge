-- Per-call reference cost, filled by the runner from LiteLLM's price list
-- (the source ccusage uses). USD; prices are per million tokens.
ALTER TABLE llm_call_log ADD COLUMN price_in REAL;
ALTER TABLE llm_call_log ADD COLUMN price_out REAL;
ALTER TABLE llm_call_log ADD COLUMN cost_usd REAL;

-- Backfill calls made before this column existed, at LiteLLM's rates on
-- 2026-10-31 for the models used so far.
UPDATE llm_call_log SET price_in = 4, price_out = 20 WHERE price_in IS NULL AND model LIKE 'claude-opus-5-5%';
UPDATE llm_call_log SET price_in = 2, price_out = 10 WHERE price_in IS NULL AND model LIKE 'claude-sonnet-5-5%';
UPDATE llm_call_log SET price_in = 2, price_out = 10 WHERE price_in IS NULL AND model LIKE 'gemini-4-argon%';
UPDATE llm_call_log SET price_in = 0.75, price_out = 3.75 WHERE price_in IS NULL AND model LIKE 'gemini-3.8-flash%';
UPDATE llm_call_log
SET cost_usd = (COALESCE(tokens_in, 0) * price_in + (COALESCE(tokens_out, 0) + COALESCE(thinking_tokens, 0)) * price_out) / 1e6
WHERE cost_usd IS NULL AND price_in IS NOT NULL;
