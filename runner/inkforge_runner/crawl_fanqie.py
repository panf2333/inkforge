"""Daily snapshot of Fanqie's public ranking pages (metadata only, no text).

Title, author and intro on the ranking pages are rendered in an obfuscated
font; we do not decode it (PLAN 4.5.1). From the ranking page we keep only the
plain-text fields (rank, book id, reader count, status, category). Book
metadata (title, author, word count, intro, tags) comes from the plain-text
JSON embedded in each book's own page, fetched once per new book and cached.
When throttled we wait BACKOFF and retry the same page, so runs are slow but
complete.
"""

from __future__ import annotations

import datetime as dt
import html
import json
import logging
import os
import random
import re
import time
import urllib.error
import urllib.request

log = logging.getLogger("inkforge.crawl.fanqie")

BASE = "https://fanqienovel.com"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 inkforge-research"
GENDER = {"0": "女频", "1": "男频"}
LIST_TYPE = {"2": "阅读榜", "1": "新书榜"}
PUA = re.compile(r"[-]")

NAV = re.compile(r'<a level="2" href="/rank/(\d)_(\d)_(\d+)">([^<]+)</a>')
ITEM = re.compile(r'<div class="rank-book-item">(.*?)(?=<div class="rank-book-item">|</div></div></div><div class="muye-rank-pagination|$)', re.S)
STATS_DATE = re.compile(r"统计时间截止至(?:<!-- -->)?\s*(\d{2})-(\d{2})")


# Politeness limits. We are a single reader of public pages and would rather
# take all afternoon than look like load. We fetch in small batches and rest
# between them on our own, without waiting to be told off. If the site still
# refuses or strips a response, we go quiet for a while and retry the same
# page, so the day's data still ends up complete.
LIST_DELAY = (20.0, 40.0)  # seconds between ranking pages
BOOK_DELAY = (30.0, 60.0)  # seconds between book pages
BATCH_SIZE = 30  # requests per batch
BATCH_REST = (30 * 60.0, 45 * 60.0)  # seconds to rest between batches
BACKOFF = (45 * 60.0, 60 * 60.0)  # seconds to wait if throttled anyway
MAX_ATTEMPTS = 4  # per page; a page that keeps failing after 3 waits is skipped
RUN_HOURS = 20.0  # give up on whatever is left so tomorrow's run starts clean


class Throttled(Exception):
    """The site is refusing or stripping responses."""


class OutOfTime(Exception):
    """The run passed RUN_HOURS; leave the rest for tomorrow."""


class Patience:
    """Fetch a page, waiting out throttling and retrying the same page."""

    def __init__(
        self,
        hours: float = RUN_HOURS,
        backoff: tuple[float, float] = BACKOFF,
        batch: int = BATCH_SIZE,
        rest: tuple[float, float] = BATCH_REST,
        sleep=time.sleep,
    ):
        self.deadline = time.monotonic() + hours * 3600
        self.backoff, self.batch, self.rest = backoff, batch, rest
        self.sleep = sleep
        self.waits = 0  # throttled waits
        self.rests = 0  # planned rests between batches
        self.requests = 0

    def _pace(self):
        """Rest on our own after every `batch` requests."""
        if self.requests and self.requests % self.batch == 0:
            wait = random.uniform(*self.rest)
            if time.monotonic() + wait > self.deadline:
                raise OutOfTime("batch rest")
            self.rests += 1
            log.info("fanqie: %d requests so far; resting %d min", self.requests, wait // 60)
            self.sleep(wait)
        self.requests += 1

    def get(self, path: str, ok) -> str | None:
        """Return the page once `ok(page)` holds; None if it keeps failing."""
        for attempt in range(1, MAX_ATTEMPTS + 1):
            self._pace()
            try:
                page = fetch(path)
                if ok(page):
                    return page
                why = "response without data"
            except Throttled as e:
                why = str(e)
            if attempt == MAX_ATTEMPTS:
                log.warning("fanqie %s: still failing after %d tries (%s); skipping", path, attempt, why)
                return None
            wait = random.uniform(*self.backoff)
            if time.monotonic() + wait > self.deadline:
                raise OutOfTime(path)
            self.waits += 1
            log.info("fanqie %s: %s; waiting %d min before retrying", path, why, wait // 60)
            self.sleep(wait)
        return None


def fetch(path: str) -> str:
    req = urllib.request.Request(BASE + path, headers={"User-Agent": UA, "Accept-Language": "zh-CN"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        if e.code in (403, 429, 503):
            raise Throttled(f"HTTP {e.code} on {path}") from e
        raise


def plain(s: str | None) -> str | None:
    if not s:
        return None
    s = html.unescape(s).strip()
    return None if not s or PUA.search(s) else s


def parse_count(s: str | None) -> int | None:
    if not s:
        return None
    m = re.match(r"([\d.]+)\s*(万|亿)?", s.strip())
    if not m:
        return None
    n = float(m.group(1)) * {"万": 1e4, "亿": 1e8}.get(m.group(2) or "", 1)
    return int(n)


def stats_date(page: str, today: dt.date) -> str:
    m = STATS_DATE.search(page)
    if not m:
        return (today - dt.timedelta(days=1)).isoformat()
    d = dt.date(today.year, int(m.group(1)), int(m.group(2)))
    if d > today:  # December data read in January
        d = d.replace(year=today.year - 1)
    return d.isoformat()


CACHE_TTL_DAYS = 30  # title/author/intro rarely change; refetch monthly


def _json_field(page: str, key: str):
    m = re.search(r'"%s":("(?:[^"\\]|\\.)*"|-?[\d.]+)' % key, page)
    if not m:
        return None
    try:
        return json.loads(m.group(1))
    except json.JSONDecodeError:
        return None


def parse_book_page(page: str) -> dict:
    """Plain-text metadata from a book page's embedded JSON."""
    cats = _json_field(page, "categoryV2")
    tags = []
    if isinstance(cats, str):
        try:
            tags = [c["Name"] for c in json.loads(cats) if c.get("Name")]
        except (json.JSONDecodeError, TypeError, KeyError):
            tags = []
    intro = _json_field(page, "abstract")
    return {
        "title": plain(_json_field(page, "bookName")),
        "author": plain(_json_field(page, "authorName")),
        "word_count": _json_field(page, "wordNumber"),
        "intro": plain(intro[:500]) if isinstance(intro, str) else None,
        "tags": [t for t in (plain(x) for x in tags) if t],
    }


class BookCache:
    """book id -> metadata, kept on disk so each book page is fetched rarely."""

    def __init__(self, path: str, patience: Patience | None = None):
        self.path = path
        self.patience = patience or Patience()
        self.fetched = 0
        self.failed = 0
        try:
            with open(path, encoding="utf-8") as f:
                self.data = json.load(f)
        except (OSError, json.JSONDecodeError):
            self.data = {}

    def get(self, book_id: str, today: dt.date, delay: tuple[float, float]) -> dict:
        hit = self.data.get(book_id)
        if hit and (today - dt.date.fromisoformat(hit["fetched"])).days < CACHE_TTL_DAYS:
            return hit["meta"]
        time.sleep(random.uniform(*delay))
        # A page without bookName means we are being throttled; never cache it.
        page = self.patience.get(f"/page/{book_id}", lambda p: bool(parse_book_page(p).get("title")))
        if page is None:
            self.failed += 1
            return hit["meta"] if hit else {}  # stale is still better than nothing
        meta = parse_book_page(page)
        self.data[book_id] = {"fetched": today.isoformat(), "meta": meta}
        self.fetched += 1
        self.save()  # a long run may be interrupted; keep what we have
        return meta

    def save(self):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.data, f, ensure_ascii=False)
        os.replace(tmp, self.path)


def parse_items(page: str) -> list[dict]:
    items = []
    for block in ITEM.findall(page):
        rank = re.search(r'book-item-index"><h1>(\d+)</h1>', block)
        book = re.search(r'href="/page/(\d+)"', block)
        alt = re.search(r'<img class="book-cover-img[^"]*"[^>]*alt="([^"]*)"', block)
        status = re.search(r'book-item-footer-status">([^<]+)<', block)
        readers = re.search(r"在读：(?:<!-- -->)?([^<]+)<", block)
        if not (rank and book):
            continue
        items.append(
            {
                "rank": int(rank.group(1)),
                "platform_book_id": book.group(1),
                "title": plain(alt.group(1) if alt else None) or "",
                "url": f"{BASE}/page/{book.group(1)}",
                "status": plain(status.group(1) if status else None),
                "readers": parse_count(plain(readers.group(1) if readers else None)),
            }
        )
    return items


def crawl(
    ingest,
    cache_path: str,
    today: dt.date | None = None,
    delay: tuple[float, float] = LIST_DELAY,
    book_delay: tuple[float, float] = BOOK_DELAY,
    limit: int | None = None,
    patience: Patience | None = None,
) -> dict:
    """Fetch every category page and hand each list to `ingest(batch)`."""
    today = today or dt.date.today()
    patience = patience or Patience()
    cache = BookCache(cache_path, patience)
    summary = {"ok": 0, "rejected": 0, "error": 0, "skipped": 0}
    try:
        nav = patience.get("/rank", lambda p: bool(NAV.search(p)))
    except OutOfTime:
        nav = None
    if nav is None:
        log.warning("fanqie: ranking index unavailable; skipping today")
        return {**summary, "skipped": -1}
    lists = sorted(set(NAV.findall(nav)), key=lambda x: (x[0], x[1], int(x[2])))
    todo = lists[:limit]
    log.info("fanqie: %d lists", len(todo))
    for n, (gender, kind, cat, name) in enumerate(todo):
        time.sleep(random.uniform(*delay))
        path = f"/rank/{gender}_{kind}_{cat}"
        try:
            page = patience.get(path, lambda p: bool(parse_items(p)))
            if page is None:
                summary["error"] += 1
                continue
            items = parse_items(page)
            for it in items:
                for k, v in cache.get(it["platform_book_id"], today, book_delay).items():
                    if v:
                        it[k] = v
                it["channel"] = GENDER.get(gender)
                it["category"] = plain(name)
            res = ingest(
                {
                    "platform": "番茄",
                    "list_name": f"{GENDER.get(gender, gender)}{LIST_TYPE.get(kind, kind)}·{name}",
                    "date": stats_date(page, today),
                    "min_items": 8,
                    "items": items,
                }
            )
            summary["ok" if res and res.get("ok") else "rejected"] += 1
        except OutOfTime:
            summary["skipped"] = len(todo) - n
            log.warning("fanqie: run hit its %.0fh limit; %d lists left for tomorrow", RUN_HOURS, summary["skipped"])
            break
        except Exception as e:  # noqa: BLE001 - one bad page must not stop the run
            summary["error"] += 1
            log.warning("fanqie %s failed: %s", path, e)
    summary.update(book_fetches=cache.fetched, book_failed=cache.failed, waits=patience.waits, rests=patience.rests, requests=patience.requests)
    cache.save()
    log.info("fanqie done: %s", summary)
    return summary


if __name__ == "__main__":
    import sys

    logging.basicConfig(level=logging.INFO)
    page = open(sys.argv[1], encoding="utf-8").read()
    if "/page/" in sys.argv[1] or "bookName" in page:
        print(json.dumps(parse_book_page(page), ensure_ascii=False, indent=1))
    else:
        print(json.dumps(parse_items(page)[:3], ensure_ascii=False, indent=1))
