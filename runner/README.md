# InkForge Runner

Runs on the machine where `agy` is logged in. It polls the Worker for jobs,
runs them through `agy` one-shot calls, streams progress back, and runs the
daily Fanqie ranking crawl. No inbound ports; only outbound HTTPS.

Python 3.11+, standard library only.

## Configuration

`~/.config/inkforge/runner.env` (mode 600, created by `scripts/setup_access.py`):

| Variable | Meaning |
|---|---|
| `INKFORGE_API` | `https://ink.clarkpf.top` |
| `RUNNER_TOKEN` | Shared secret, must equal the Worker secret `RUNNER_TOKEN` |
| `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` | Cloudflare Access service token |
| `RUNNER_ID` | Optional, defaults to `hostname-pid` |
| `AGY_WORKDIR` | Empty sandbox dir for agy, default `~/.inkforge/agy-sandbox` |
| `AGY_TIMEOUT` | Seconds per call, default 600 |
| `INKFORGE_ROUTES` | Optional JSON file overriding model routing (`{"draft": ["model", ...]}`) |
| `CRAWL_ENABLED` / `CRAWL_AT` | Daily crawl, default on at 15:30 Beijing time |
| `INKFORGE_STATE` | Crawl state and book cache, default `~/.inkforge` |

## Run

```bash
# as a user service
mkdir -p ~/.config/systemd/user
cp runner/inkforge-runner.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now inkforge-runner
journalctl --user -u inkforge-runner -f

# or in the foreground against a local `wrangler dev`
INKFORGE_API=http://127.0.0.1:8787 RUNNER_TOKEN=dev-runner-token python3 -m inkforge_runner.main
```
