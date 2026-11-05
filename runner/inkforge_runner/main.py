"""InkForge runner: claims jobs from the Worker, runs them through agy, reports back.

Configuration comes from environment variables (see runner/README.md).
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import os
import socket
import sys
import threading
import time

from . import crawl_fanqie, pricing, prompts
from .agy import AgyError, QuotaError, parse_json, run_once
from .api import Api, ApiError

log = logging.getLogger("inkforge.runner")

PRICES: pricing.Prices | None = None  # set in main()

# Initial routing from the 2026-10-29 pilot (docs/benchmarks). Each task lists
# models in fallback order; creative tasks never fall back to a free API tier.
DEFAULT_ROUTES: dict[str, list[str]] = {
    # Argon's medium effort does no thinking at all (0 thinking tokens). In the
    # 2026-11-05 trial, drafting on high scored about 3 points lower on AI score
    # and about 5 higher on quality, for about 6x the output tokens.
    "idea_generate": ["gemini-4-argon-high", "gemini-4-argon-medium", "claude-sonnet-5-5-medium"],
    "idea_variants": ["gemini-4-argon-high", "gemini-4-argon-medium", "claude-sonnet-5-5-medium"],
    "idea_normalize": ["gemini-3.8-flash-low", "gemini-4-argon-low"],
    # "cc/" is the local Claude Code CLI, used when agy's Claude quota runs out.
    "characters": ["claude-opus-5-5-medium", "cc/claude-opus-5-5-medium", "claude-sonnet-5-5-medium"],
    "beats": ["claude-opus-5-5-medium", "cc/claude-opus-5-5-medium", "claude-sonnet-5-5-medium"],
    "draft": ["gemini-4-argon-high", "gemini-4-argon-medium", "claude-sonnet-5-5-medium"],
    "polish": ["claude-sonnet-5-5-medium", "cc/claude-sonnet-5-5-medium", "claude-opus-5-5-medium"],
    # Only Argon reviews, so scores stay comparable across versions.
    "review": ["gemini-4-argon-high", "gemini-4-argon-medium"],
    # In the 2026-11-05 trial Opus brought a chapter from about 60 to 36; Sonnet
    # and Argon only reached about 50.
    "rewrite": ["claude-opus-5-5-medium", "cc/claude-opus-5-5-medium", "claude-sonnet-5-5-medium"],
    # In the 2026-11-05 trial on one chapter, Flash high found the same two timeline
    # errors in both runs (about 6 min each). Flash low took 13 s but its findings
    # differed each run and included false alarms. Argon high timed out at 500 s.
    "logic_check": ["gemini-3.8-flash-high", "gemini-3.8-flash-medium"],
    # The reply is a few replaced sentences, not a whole chapter.
    "logic_fix": ["claude-opus-5-5-medium", "cc/claude-opus-5-5-medium", "claude-sonnet-5-5-medium"],
}

JSON_TASKS = {"idea_generate", "idea_variants", "idea_normalize", "characters", "beats", "review", "logic_check", "logic_fix"}


class Cancelled(Exception):
    pass


class Streamer:
    """Batches text deltas and pushes them to the Worker every couple of seconds."""

    def __init__(self, api: Api, job_id: str, interval: float = 2.0):
        self.api, self.job_id, self.interval = api, job_id, interval
        self.buf: list[str] = []
        self.last = time.monotonic()
        self.cancelled = False

    def __call__(self, delta: str):
        self.buf.append(delta)
        if time.monotonic() - self.last >= self.interval:
            self.flush()
        if self.cancelled:
            raise Cancelled()

    def flush(self, progress: float | None = None):
        text = "".join(self.buf)
        self.buf.clear()
        self.last = time.monotonic()
        if not self.api.progress(self.job_id, text, progress):
            self.cancelled = True


class Heartbeat(threading.Thread):
    """Keeps the job lease alive while a long call produces no text."""

    def __init__(self, api: Api, job_id: str, every: float = 30):
        super().__init__(daemon=True)
        self.api, self.job_id, self.every = api, job_id, every
        self.stop = threading.Event()

    def run(self):
        while not self.stop.wait(self.every):
            try:
                self.api.progress(self.job_id)
            except Exception as e:  # noqa: BLE001 - heartbeat must never kill the job
                log.warning("heartbeat failed: %s", e)


def run_job(api: Api, job: dict, ctx: dict, routes: dict, workdir: str, timeout: float):
    kind = job["kind"]
    payload = job.get("payload") or {}
    prompt = getattr(prompts, kind)(payload, ctx)
    stream = Streamer(api, job["id"])
    usage: list[dict] = []
    last_err: Exception | None = None
    quota_waits: list[float] = []
    for model in routes.get(kind, DEFAULT_ROUTES[kind]):
        for attempt in range(2):  # second try only for unparsable JSON
            try:
                res = run_once(model, prompt, workdir, timeout=timeout, on_delta=stream)
            except AgyError as e:
                last_err = e
                if isinstance(e, QuotaError):
                    quota_waits.append(e.wait_seconds)
                log.warning("%s on %s failed: %s", kind, model, e)
                break  # next model
            usage.append(PRICES.annotate(res.usage) if PRICES else res.usage)
            stream.flush()
            if kind in JSON_TASKS:
                try:
                    data = parse_json(res.text)
                    if kind == "review":
                        data = prompts.score_review(data)
                        data.update(model=model, version=ctx["current"]["version"])
                    elif kind == "logic_check":
                        data = prompts.check_logic_report(data)
                        data.update(model=model, version=ctx["current"]["version"])
                    elif kind == "logic_fix":
                        data = prompts.apply_edits(ctx.get("current_text", ""), data)
                    return data, usage
                except (ValueError, json.JSONDecodeError) as e:
                    last_err = e
                    log.warning("%s on %s returned bad JSON (attempt %d)", kind, model, attempt + 1)
                    continue
            if kind in ("draft", "rewrite"):
                body, summary = prompts.split_summary(res.text)
                return {"text": prompts.normalize_punct(body), "summary": summary}, usage
            return {"text": prompts.normalize_punct(res.text)}, usage
    if quota_waits:
        # A minute's margin: the reset time is only as exact as the reply.
        raise QuotaError(f"模型额度用完，恢复后自动继续：{last_err}", min(quota_waits) + 60)
    raise AgyError(f"all models failed: {last_err}")


CST = dt.timezone(dt.timedelta(hours=8))


class CrawlScheduler(threading.Thread):
    """Runs the ranking crawl once a day after `at` (Beijing time).

    Fanqie publishes the previous day's ranking before 15:00, so the default
    15:30 picks up a complete list. Crawling uses no LLM quota.
    """

    def __init__(self, api: Api, state_dir: str, at: str = "15:30"):
        super().__init__(daemon=True)
        self.api = api
        self.state_path = os.path.join(state_dir, "state.json")
        self.cache_path = os.path.join(state_dir, "fanqie_books.json")
        self.at = dt.time.fromisoformat(at)

    def _state(self) -> dict:
        try:
            with open(self.state_path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, json.JSONDecodeError):
            return {}

    def _save(self, state: dict):
        os.makedirs(os.path.dirname(self.state_path), exist_ok=True)
        with open(self.state_path, "w", encoding="utf-8") as f:
            json.dump(state, f)

    def run(self):
        while True:
            now = dt.datetime.now(CST)
            state = self._state()
            today = now.date().isoformat()
            # Daily after `at`; "crawl_now": true in state.json asks for one run right away.
            if (now.time() >= self.at and state.get("fanqie_last") != today) or state.get("crawl_now"):
                try:
                    # Stop filling in books half an hour before the next day's run.
                    nxt = dt.datetime.combine(now.date(), self.at, tzinfo=CST)
                    if nxt <= now:
                        nxt += dt.timedelta(days=1)
                    hours = (nxt - now).total_seconds() / 3600 - 0.5
                    crawl_fanqie.crawl(self.api.ingest, self.cache_path, today=now.date(), patience=crawl_fanqie.Patience(hours=hours))
                    state = self._state()
                    if now.time() >= self.at:
                        state["fanqie_last"] = today
                    state.pop("crawl_now", None)
                    self._save(state)
                except Exception:  # noqa: BLE001
                    log.exception("fanqie crawl failed; retrying in an hour")
                    time.sleep(3600)
                    continue
            time.sleep(300)


def serve(api: Api, routes: dict, workdir: str, timeout: float, poll: float):
    log.info("runner %s polling %s", api.runner_id, api.base)
    while True:
        try:
            claimed = api.claim()
        except Exception as e:  # noqa: BLE001
            log.error("claim failed: %s", e)
            time.sleep(poll * 3)
            continue
        if not claimed:
            time.sleep(poll)
            continue
        job, ctx = claimed["job"], claimed["context"]
        log.info("job %s %s", job["id"], job["kind"])
        hb = Heartbeat(api, job["id"])
        hb.start()
        try:
            result, usage = run_job(api, job, ctx, routes, workdir, timeout)
            api.complete(job["id"], result, usage)
            log.info("job %s done", job["id"])
        except Cancelled:
            log.info("job %s cancelled", job["id"])
        except QuotaError as e:
            log.warning("job %s waiting %.0fs for quota", job["id"], e.wait_seconds)
            api.defer(job["id"], str(e), e.wait_seconds)
        except AgyError as e:
            api.fail(job["id"], str(e), retry=e.retryable)
        except ApiError as e:
            log.error("job %s api error: %s", job["id"], e)
        except Exception as e:  # noqa: BLE001
            log.exception("job %s crashed", job["id"])
            try:
                api.fail(job["id"], f"runner crash: {e}", retry=True)
            except Exception:  # noqa: BLE001
                pass
        finally:
            hb.stop.set()


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    env = os.environ
    missing = [k for k in ("INKFORGE_API", "RUNNER_TOKEN") if not env.get(k)]
    if missing:
        sys.exit(f"missing env: {', '.join(missing)}")
    routes = dict(DEFAULT_ROUTES)
    if env.get("INKFORGE_ROUTES"):
        with open(env["INKFORGE_ROUTES"], encoding="utf-8") as f:
            routes.update(json.load(f))
    api = Api(
        env["INKFORGE_API"],
        env["RUNNER_TOKEN"],
        env.get("CF_ACCESS_CLIENT_ID", ""),
        env.get("CF_ACCESS_CLIENT_SECRET", ""),
        runner_id=env.get("RUNNER_ID") or f"{socket.gethostname()}-{os.getpid()}",
    )
    state_dir = os.path.expanduser(env.get("INKFORGE_STATE", "~/.inkforge"))
    global PRICES
    PRICES = pricing.Prices(state_dir)
    if env.get("CRAWL_ENABLED", "1") != "0":
        CrawlScheduler(api, state_dir, at=env.get("CRAWL_AT", "15:30")).start()
    serve(
        api,
        routes,
        workdir=os.path.expanduser(env.get("AGY_WORKDIR", "~/.inkforge/agy-sandbox")),
        timeout=float(env.get("AGY_TIMEOUT", "600")),
        poll=float(env.get("POLL_SECONDS", "3")),
    )


if __name__ == "__main__":
    main()
