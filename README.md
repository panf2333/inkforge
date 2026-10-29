# 星墨 InkForge

个人小说写作平台：热点调研 → 创意池 → 人物卡 → 节拍表 → 正文 → 润色 → 导出。计划见 [docs/PLAN.md](docs/PLAN.md)。

```
web/      React + Vite 前端（星空蓝主题），构建产物由 Worker 托管
worker/   Cloudflare Worker（Hono）：API、D1、R2、任务队列
runner/   本机 Python：领取任务调用 agy、每日抓番茄榜单
scripts/  Cloudflare Access 配置
```

## 本地开发

```bash
cd web && npm install && npm run build          # 或 npm run dev（代理到 8787）
cd worker && npm install
printf 'DEV_BYPASS=1\nRUNNER_TOKEN=dev-runner-token\n' > .dev.vars
npm run db:migrate:local && npm run dev        # http://127.0.0.1:8787
cd runner && INKFORGE_API=http://127.0.0.1:8787 RUNNER_TOKEN=dev-runner-token python3 -m inkforge_runner.main
```

## 部署

```bash
python3 scripts/setup_access.py                # 登录保护 + Runner 服务令牌，输出 ACCESS_AUD
# 把 ACCESS_AUD 填进 worker/wrangler.jsonc
cd web && npm run build
cd ../worker
npx wrangler secret put RUNNER_TOKEN            # 与 ~/.config/inkforge/runner.env 里的一致
npm run db:migrate:remote && npm run deploy
```

Cloudflare 凭据在 `~/.config/inkforge/cf.env`（`CLOUDFLARE_API_TOKEN=...`），只用个人账号。
