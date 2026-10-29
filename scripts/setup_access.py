"""Create the Cloudflare Access protection for ink.clarkpf.top (idempotent).

- One-time PIN login, only the allowed email can get in
- A service token for the runner (written to ~/.config/inkforge/runner.env)
- Prints the app's AUD tag for worker/wrangler.jsonc

Usage: python3 scripts/setup_access.py  (reads CLOUDFLARE_API_TOKEN from ~/.config/inkforge/cf.env)
"""

from __future__ import annotations

import json
import os
import secrets
import sys
import urllib.error
import urllib.request

ACCOUNT = "1f5728ba10d7332f32cace018adeec4f"
DOMAIN = "ink.clarkpf.top"
ALLOWED_EMAILS = ["panf2333@gmail.com"]
APP_NAME = "InkForge"
TOKEN_NAME = "inkforge-runner"
CONF_DIR = os.path.expanduser("~/.config/inkforge")


def load_token() -> str:
    with open(os.path.join(CONF_DIR, "cf.env"), encoding="utf-8") as f:
        for line in f:
            if line.startswith("CLOUDFLARE_API_TOKEN="):
                return line.split("=", 1)[1].strip()
    sys.exit("CLOUDFLARE_API_TOKEN not found")


TOKEN = load_token()


def cf(method: str, path: str, body: dict | None = None):
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT}/access{path}",
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)["result"]
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path} failed: {e.code} {e.read().decode()[:400]}")


def ensure_otp() -> str:
    for idp in cf("GET", "/identity_providers"):
        if idp["type"] == "onetimepin":
            return idp["id"]
    return cf("POST", "/identity_providers", {"name": "One-time PIN", "type": "onetimepin", "config": {}})["id"]


def ensure_service_token() -> str:
    for t in cf("GET", "/service_tokens"):
        if t["name"] == TOKEN_NAME:
            print(f"service token {TOKEN_NAME} exists (secret only shown at creation; delete it to rotate)")
            return t["id"]
    t = cf("POST", "/service_tokens", {"name": TOKEN_NAME, "duration": "8760h"})
    write_runner_env(t["client_id"], t["client_secret"])
    return t["id"]


def write_runner_env(client_id: str, client_secret: str):
    path = os.path.join(CONF_DIR, "runner.env")
    lines = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            lines = dict(l.rstrip("\n").split("=", 1) for l in f if "=" in l)
    lines.update(
        INKFORGE_API=f"https://{DOMAIN}",
        CF_ACCESS_CLIENT_ID=client_id,
        CF_ACCESS_CLIENT_SECRET=client_secret,
    )
    lines.setdefault("RUNNER_TOKEN", secrets.token_urlsafe(32))
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.writelines(f"{k}={v}\n" for k, v in lines.items())
    print(f"wrote {path}")


def ensure_app(otp_id: str, token_id: str) -> str:
    policies = [
        {"name": "Owner", "decision": "allow", "include": [{"email": {"email": e}} for e in ALLOWED_EMAILS]},
        {"name": "Runner", "decision": "non_identity", "include": [{"service_token": {"token_id": token_id}}]},
    ]
    body = {
        "name": APP_NAME,
        "domain": DOMAIN,
        "type": "self_hosted",
        "session_duration": "720h",
        "allowed_idps": [otp_id],
        "auto_redirect_to_identity": True,
        "app_launcher_visible": True,
        "policies": policies,
    }
    for app in cf("GET", "/apps"):
        if app.get("domain") == DOMAIN:
            return cf("PUT", f"/apps/{app['id']}", body)["aud"]
    return cf("POST", "/apps", body)["aud"]


if __name__ == "__main__":
    otp = ensure_otp()
    token_id = ensure_service_token()
    aud = ensure_app(otp, token_id)
    print(f"ACCESS_AUD={aud}")
