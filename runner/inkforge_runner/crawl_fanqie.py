"""Daily snapshot of Fanqie's public ranking pages (metadata only, no text).

Title, author and intro on the ranking pages are rendered in an obfuscated
font; we do not decode it (PLAN 4.5.1). From the ranking page we keep only the
plain-text fields (rank, book id, reader count, status, category). Book
metadata (title, author, word count, intro, tags) comes from the plain-text
JSON embedded in each book's own page, fetched once per new book and cached.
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


def fetch(path: str) -> str:
    req = urllib.request.Request(BASE + path, headers={"User-Agent": UA, "Accept-Language": "zh-CN"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read().decode("utf-8", "replace")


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


CACHE_TTL_DAYS = 7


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

    def __init__(self, path: str):
        self.path = path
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
        meta = parse_book_page(fetch(f"/page/{book_id}"))
        self.data[book_id] = {"fetched": today.isoformat(), "meta": meta}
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


def crawl(ingest, cache_path: str, today: dt.date | None = None, delay: tuple[float, float] = (3, 7), limit: int | None = None) -> dict:
    """Fetch every category page and hand each list to `ingest(batch)`."""
    today = today or dt.date.today()
    cache = BookCache(cache_path)
    nav = fetch("/rank")
    lists = sorted(set(NAV.findall(nav)), key=lambda x: (x[0], x[1], int(x[2])))
    log.info("fanqie: %d lists", len(lists))
    summary = {"ok": 0, "rejected": 0, "error": 0}
    for gender, kind, cat, name in lists[:limit]:
        time.sleep(random.uniform(*delay))
        path = f"/rank/{gender}_{kind}_{cat}"
        try:
            page = fetch(path)
            items = parse_items(page)
            for it in items:
                try:
                    meta = cache.get(it["platform_book_id"], today, delay)
                except Exception as e:  # noqa: BLE001
                    log.warning("fanqie book %s: %s", it["platform_book_id"], e)
                    meta = {}
                for k, v in meta.items():
                    if v:
                        it[k] = v
                it["channel"] = GENDER.get(gender)
                it["category"] = plain(name)
            cache.save()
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
        except Exception as e:  # noqa: BLE001 - one bad page must not stop the run
            summary["error"] += 1
            log.warning("fanqie %s failed: %s", path, e)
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
