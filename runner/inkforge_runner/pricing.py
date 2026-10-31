"""Reference API prices for the models we call, from LiteLLM's price list.

This is the same source ccusage uses. We download it at most once a day into
the runner's state dir; if the download fails we keep the last copy, and if we
have never downloaded it we fall back to ccusage's own HTTP cache. Each call's
cost is computed here and reported with its usage, so the Worker stores what
the call cost at the price in effect that day.

agy calls run on the subscription quota and are not billed per token; these
numbers are for comparing models and tasks.
"""

from __future__ import annotations

import glob
import json
import logging
import os
import re
import threading
import time
import urllib.request

log = logging.getLogger("inkforge.pricing")

URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"
MAX_AGE = 24 * 3600
CCUSAGE_CACHE = os.path.expanduser("~/.cache/ccusage/http-cache/raw.githubusercontent.com-BerriAI-litellm-main-model_prices*")
# agy model names carry an effort suffix: "claude-opus-5-5-medium".
EFFORT = re.compile(r"-(minimal|low|medium|high|xhigh|max)$")
# Prefer the provider's own listing over resellers and cloud regions.
PREFIXES = ("", "anthropic/", "gemini/", "vertex_ai/")


def _parse(text: str) -> dict:
    # ccusage's cache file starts with an ETag line before the JSON.
    return json.loads(text[text.index("{") :])


class Prices:
    def __init__(self, state_dir: str):
        self.path = os.path.join(state_dir, "litellm_prices.json")
        self.lock = threading.Lock()
        self.table: dict = {}
        self.loaded_at = 0.0

    def _refresh(self):
        fresh = os.path.exists(self.path) and time.time() - os.path.getmtime(self.path) < MAX_AGE
        if not fresh:
            try:
                req = urllib.request.Request(URL, headers={"User-Agent": "inkforge-runner"})
                with urllib.request.urlopen(req, timeout=30) as resp:
                    body = resp.read().decode("utf-8")
                _parse(body)  # don't overwrite a good copy with garbage
                os.makedirs(os.path.dirname(self.path), exist_ok=True)
                tmp = self.path + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    f.write(body)
                os.replace(tmp, self.path)
                log.info("prices: downloaded LiteLLM price list")
            except Exception as e:  # noqa: BLE001
                log.warning("prices: download failed (%s); using last copy", e)
        for src in [self.path, *sorted(glob.glob(CCUSAGE_CACHE))]:
            try:
                with open(src, encoding="utf-8") as f:
                    self.table = _parse(f.read())
                self.loaded_at = time.time()
                return
            except (OSError, ValueError):
                continue
        log.warning("prices: no price list available; costs will be blank")
        self.loaded_at = time.time()

    def lookup(self, model: str) -> dict | None:
        """{"in": $/MTok, "out": $/MTok, "key": litellm key} or None."""
        with self.lock:
            if time.time() - self.loaded_at > MAX_AGE:
                self._refresh()
            base = EFFORT.sub("", model)
            for prefix in PREFIXES:
                entry = self.table.get(prefix + base)
                if entry and entry.get("input_cost_per_token") is not None:
                    return {
                        "in": entry["input_cost_per_token"] * 1e6,
                        "out": entry.get("output_cost_per_token", 0) * 1e6,
                        "key": prefix + base,
                    }
        return None

    def annotate(self, usage: dict) -> dict:
        """Add price_in / price_out ($ per MTok) and cost_usd to one call's usage."""
        p = self.lookup(usage.get("model") or "")
        if not p:
            return usage
        tin = usage.get("input_tokens") or 0
        tout = (usage.get("output_tokens") or 0) + (usage.get("thinking_tokens") or 0)
        usage.update(price_in=p["in"], price_out=p["out"], cost_usd=(tin * p["in"] + tout * p["out"]) / 1e6)
        return usage
