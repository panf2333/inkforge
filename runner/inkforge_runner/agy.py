"""Headless calls to the `agy` CLI.

Each generation is a one-shot call: a fresh process, no conversation history,
the whole context comes from the prompt (see PLAN 2.1 / 5.2).
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
from dataclasses import dataclass, field
from typing import Callable


class AgyError(RuntimeError):
    def __init__(self, message: str, retryable: bool = True):
        super().__init__(message)
        self.retryable = retryable


@dataclass
class AgyResult:
    text: str
    usage: dict = field(default_factory=dict)


NO_TOOLS = "不要使用任何工具，不要读写文件，不要执行命令，直接输出结果。\n\n"


def run_once(
    model: str,
    prompt: str,
    workdir: str,
    timeout: float = 600,
    on_delta: Callable[[str], None] | None = None,
    agy_bin: str = "agy",
) -> AgyResult:
    os.makedirs(workdir, exist_ok=True)
    cmd = [agy_bin, "--output-format", "stream-json", "--model", model, "--sandbox", f"-p={NO_TOOLS}{prompt}"]
    proc = subprocess.Popen(
        cmd,
        cwd=workdir,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        stdin=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
    )
    killed = threading.Event()

    def _kill():
        killed.set()
        proc.kill()

    timer = threading.Timer(timeout, _kill)
    timer.start()
    started = time.monotonic()
    chunks: list[str] = []
    final: dict | None = None
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            kind = ev.get("event")
            if kind == "step_update":
                step = ev["step_update"]
                if step.get("step_type") == "tool":
                    # The model ignored the no-tools instruction; never let it act.
                    _kill()
                    raise AgyError(f"model attempted tool call: {step.get('tool_name')}", retryable=True)
                delta = step.get("text_delta")
                if step.get("step_type") == "agent_response" and delta:
                    chunks.append(delta)
                    if on_delta:
                        on_delta(delta)
            elif kind == "result":
                # agy can linger after the result event; we have what we need.
                final = ev["result"]
                break
        if final is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        proc.wait()
    finally:
        timer.cancel()
        if proc.poll() is None:
            proc.kill()
    if killed.is_set() and final is None:
        raise AgyError(f"agy timed out after {timeout:.0f}s")
    if final is None:
        err = (proc.stderr.read() if proc.stderr else "")[-500:]
        raise AgyError(f"agy exited without result: {err}")
    if final.get("status") != "SUCCESS":
        raise AgyError(f"agy error: {final.get('error') or final.get('status')}")
    usage = dict(final.get("usage") or {})
    usage.update(provider="agy", model=model, duration_seconds=final.get("duration_seconds", time.monotonic() - started))
    text = final.get("response") or "".join(chunks)
    return AgyResult(text=text.strip(), usage=usage)


_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.MULTILINE)


def parse_json(text: str):
    """Pull the JSON object out of a model reply (tolerates code fences and chatter)."""
    s = _FENCE.sub("", text.strip())
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        pass
    start, end = s.find("{"), s.rfind("}")
    if start == -1 or end <= start:
        raise ValueError("no JSON object in reply")
    return json.loads(s[start : end + 1])
