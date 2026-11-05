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


DEFAULT_QUOTA_WAIT = 30 * 60


class AgyError(RuntimeError):
    def __init__(self, message: str, retryable: bool = True):
        super().__init__(message)
        self.retryable = retryable


class QuotaError(AgyError):
    """The model's quota is used up; try again after wait_seconds."""

    def __init__(self, message: str, wait_seconds: float = DEFAULT_QUOTA_WAIT):
        super().__init__(message)
        self.wait_seconds = wait_seconds


@dataclass
class AgyResult:
    text: str
    usage: dict = field(default_factory=dict)


NO_TOOLS = "不要使用任何工具，不要读写文件，不要执行命令，直接输出结果。\n\n"

# A route prefixed "cc/" runs on the local Claude Code CLI, which has its own
# subscription quota, separate from agy's.
CLAUDE_CODE = "cc/"
CLAUDE_CODE_SYSTEM = "你是中文小说写作助手。严格按用户消息的要求直接输出结果，不要解释。"
_EFFORT = re.compile(r"-(low|medium|high|xhigh|max)$")
_RESETS_IN = re.compile(r"Resets in (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?")


def _pump(cmd: list[str], workdir: str, timeout: float, handle: Callable[[dict], dict | None], stdin_text: str | None = None) -> dict:
    """Run one CLI call, passing each JSON line to handle() until it returns the final result."""
    os.makedirs(workdir, exist_ok=True)
    proc = subprocess.Popen(
        cmd,
        cwd=workdir,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        stdin=subprocess.DEVNULL if stdin_text is None else subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    killed = threading.Event()

    def _kill():
        killed.set()
        proc.kill()

    timer = threading.Timer(timeout, _kill)
    timer.start()
    final: dict | None = None
    try:
        if stdin_text is not None:
            assert proc.stdin is not None
            try:
                proc.stdin.write(stdin_text)
                proc.stdin.close()
            except BrokenPipeError:
                pass  # the process died early; reported below as "exited without result"
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            final = handle(ev)
            if final is not None:
                break
        # The CLI can linger after the result event; we have what we need.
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
        raise AgyError(f"{cmd[0]} timed out after {timeout:.0f}s")
    if final is None:
        err = (proc.stderr.read() if proc.stderr else "")[-500:]
        raise AgyError(f"{cmd[0]} exited without result: {err}")
    return final


def run_once(
    model: str,
    prompt: str,
    workdir: str,
    timeout: float = 600,
    on_delta: Callable[[str], None] | None = None,
    agy_bin: str = "agy",
) -> AgyResult:
    if model.startswith(CLAUDE_CODE):
        return _run_claude_code(model[len(CLAUDE_CODE) :], prompt, workdir, timeout, on_delta)
    started = time.monotonic()
    chunks: list[str] = []

    def handle(ev: dict) -> dict | None:
        kind = ev.get("event")
        if kind == "step_update":
            step = ev["step_update"]
            if step.get("step_type") == "tool":
                # The model ignored the no-tools instruction; never let it act.
                raise AgyError(f"model attempted tool call: {step.get('tool_name')}", retryable=True)
            delta = step.get("text_delta")
            if step.get("step_type") == "agent_response" and delta:
                chunks.append(delta)
                if on_delta:
                    on_delta(delta)
        elif kind == "result":
            return ev["result"]
        return None

    cmd = [agy_bin, "--output-format", "stream-json", "--model", model, "--sandbox", f"-p={NO_TOOLS}{prompt}"]
    final = _pump(cmd, workdir, timeout, handle)
    if final.get("status") != "SUCCESS":
        error = final.get("error") or final.get("status")
        if "quota" in str(error).lower():
            raise QuotaError(f"agy error: {error}", _resets_in(str(error)))
        raise AgyError(f"agy error: {error}")
    usage = dict(final.get("usage") or {})
    usage.update(provider="agy", model=model, duration_seconds=final.get("duration_seconds", time.monotonic() - started))
    text = final.get("response") or "".join(chunks)
    return AgyResult(text=text.strip(), usage=usage)


def _resets_in(error: str) -> float:
    """Seconds from "Resets in 2h38m23s"."""
    m = _RESETS_IN.search(error)
    if not m or not any(m.groups()):
        return DEFAULT_QUOTA_WAIT
    h, mins, s = (int(x or 0) for x in m.groups())
    return h * 3600 + mins * 60 + s


def _run_claude_code(
    model: str,
    prompt: str,
    workdir: str,
    timeout: float,
    on_delta: Callable[[str], None] | None,
) -> AgyResult:
    """One call through the local `claude` CLI, with no tools, settings or saved session."""
    started = time.monotonic()
    effort = _EFFORT.search(model)
    cmd = [
        "claude",
        "-p",
        "--model",
        _EFFORT.sub("", model),
        "--tools",
        "",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--system-prompt",
        CLAUDE_CODE_SYSTEM,
    ]
    if effort:
        cmd += ["--effort", effort[1]]
    limit: dict = {}

    def handle(ev: dict) -> dict | None:
        if ev.get("type") == "stream_event":
            delta = ev["event"].get("delta") or {}
            if delta.get("type") == "text_delta" and on_delta:
                on_delta(delta["text"])
        elif ev.get("type") == "rate_limit_event":
            limit.update(ev.get("rate_limit_info") or {})
        elif ev.get("type") == "result":
            return ev
        return None

    # The prompt goes over stdin: a book's context can pass the 128 KB limit on one argument.
    final = _pump(cmd, workdir, timeout, handle, stdin_text=prompt)
    if final.get("is_error"):
        error = f"claude error: {final.get('result') or final.get('subtype')}"
        if limit.get("status") == "rejected":
            raise QuotaError(error, max(limit.get("resetsAt", 0) - time.time(), 0) or DEFAULT_QUOTA_WAIT)
        raise AgyError(error)
    u = final.get("usage") or {}
    # Claude counts thinking inside output_tokens; pricing adds the two together.
    thinking = (u.get("output_tokens_details") or {}).get("thinking_tokens") or 0
    cache_read = u.get("cache_read_input_tokens") or 0
    tin = (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0) + cache_read
    tout = u.get("output_tokens") or 0
    usage = {
        "provider": "claude-code",
        "model": model,
        "input_tokens": tin,
        "output_tokens": tout - thinking,
        "thinking_tokens": thinking,
        "cache_read_tokens": cache_read,
        "total_tokens": tin + tout,
        "duration_seconds": time.monotonic() - started,
    }
    return AgyResult(text=(final.get("result") or "").strip(), usage=usage)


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
