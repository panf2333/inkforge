"""Client for the Worker's /api/runner/* endpoints."""

from __future__ import annotations

import json
import urllib.error
import urllib.request


class ApiError(RuntimeError):
    def __init__(self, status: int, body: str):
        super().__init__(f"HTTP {status}: {body[:300]}")
        self.status = status


class Api:
    def __init__(self, base: str, runner_token: str, access_id: str = "", access_secret: str = "", runner_id: str = "runner"):
        self.base = base.rstrip("/")
        self.runner_id = runner_id
        self.headers = {"Content-Type": "application/json", "X-Runner-Token": runner_token, "User-Agent": "inkforge-runner"}
        if access_id:
            # Cloudflare Access service token; without it Access blocks the request.
            self.headers["CF-Access-Client-Id"] = access_id
            self.headers["CF-Access-Client-Secret"] = access_secret

    def _post(self, path: str, body: dict, timeout: float = 30):
        req = urllib.request.Request(
            f"{self.base}/api/runner{path}",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers=self.headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8")
                return resp.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            raise ApiError(e.code, e.read().decode("utf-8", "replace")) from None

    def claim(self):
        status, data = self._post("/claim", {"runner_id": self.runner_id})
        return None if status == 204 else data

    def progress(self, job_id: str, text: str = "", progress: float | None = None) -> bool:
        """Returns False when the job was cancelled or taken over."""
        try:
            self._post(f"/jobs/{job_id}/progress", {"runner_id": self.runner_id, "text": text, "progress": progress})
            return True
        except ApiError as e:
            if e.status == 409:
                return False
            raise

    def complete(self, job_id: str, result, usage: list[dict]):
        return self._post(f"/jobs/{job_id}/complete", {"runner_id": self.runner_id, "result": result, "usage": usage}, timeout=60)

    def fail(self, job_id: str, error: str, retry: bool):
        return self._post(f"/jobs/{job_id}/fail", {"runner_id": self.runner_id, "error": error, "retry": retry})

    def defer(self, job_id: str, error: str, wait_seconds: float):
        return self._post(f"/jobs/{job_id}/defer", {"runner_id": self.runner_id, "error": error, "wait_seconds": wait_seconds})

    def ingest(self, batch: dict):
        return self._post("/research/ingest", batch, timeout=120)[1]
