## 📸 Screenshots



![Downloader](https://github.com/user-attachments/assets/961f5916-bdfb-4e01-8561-f457580e22c6)




![Config](https://github.com/user-attachments/assets/91501210-380c-4f1c-b8ad-53eebbb97b6e)




![Setup](https://github.com/user-attachments/assets/ae792787-720a-4a4a-adb7-f0984e3279a9)

# 📥 Bulk YT Downloader v3.0

> Self-hosted YouTube Shorts bulk downloader with bot-bypass stack — Cookies + VMess/VLESS proxy + Deno JS solver + 5 fallback strategies. Uploads directly to Google Drive.

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/template/deploy?template=https://github.com/ashraf05test-prog/bulk-yt-downloader)

---

## ✨ Features

- **Bulk URL queue** — paste URLs line by line, processes one at a time, failures auto-skipped
- **3 download modes** — Video+Audio (mp4) / Audio only (m4a) / Video only (mp4)
- **Smart filenames** — `<Title> #hashtag1 #hashtag2.mp4` (auto-extracted from YouTube, max 8 hashtags)
- **100% download rate** — 5-strategy bot bypass stack (see below)
- **Google Drive upload** — direct upload with original filename preserved
- **Proxy health check** — two-probe detection, no false positives

## 🛡️ Bot Bypass Stack

YouTube aggressively blocks server IPs. This tool handles it with a layered approach:

| Layer | Method |
|-------|--------|
| 1 | **Cookies** — upload `cookies.txt` from logged-in YouTube tab |
| 2 | **VMess/VLESS/Trojan/SS tunnel** — Xray-core → local SOCKS5 |
| 3 | **Direct proxy** — `YTDLP_PROXY=socks5://...` or `http://...` |
| 4 | **5 player_client strategies** — `web_safari` → `tv_simply` → `mweb` → `web_embedded` → `android_vr` |
| 5 | **Deno JS solver** — handles YouTube's JS challenge (`--extractor-args youtube:jsruntime=deno`) |

## 🚀 Deploy on Railway

1. Click the **Deploy on Railway** button above
2. Mount a volume at `/app/data`
3. Open the app → **Setup tab** → upload `cookies.txt` and set VMess link
4. Start downloading

```
railway up
```

> ⚠️ Persistent volume must be mounted at `/app/data` (stores cookies, config, logs)

## 🐳 Local Run

```bash
docker compose up --build
# → http://localhost:3000
```

## 📁 File Layout

```
src/
  server.js
  routes/
    auth.js          Google OAuth
    drive.js         Drive upload
    jobs.js          Bulk job CRUD
    setup.js         Cookies, config, proxy test
  services/
    drive.js         googleapis upload helper
    ytdlp.js         downloader + filename builder + 5-strategy fallback
    jobManager.js    sequential queue, skip-on-error
    xray.js          VMess/VLESS/Trojan/SS → local SOCKS5
  utils/
    logger.js        ring-buffer logger with SSE live stream
  public/
    index.html       3-tab UI (Downloader / Config / Setup)
```

## 🔌 API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/version` | yt-dlp, Deno, Xray versions |
| GET | `/health` | liveness probe |
| POST | `/api/jobs` | `{ urlsText, mode }` — enqueue bulk job |
| GET | `/api/jobs/:id` | job status |
| GET | `/api/jobs/:id/logs` | SSE live log stream |
| POST | `/api/setup/cookies` | upload `cookies.txt` |
| POST | `/api/setup/config` | save VMess/proxy/OAuth keys |
| POST | `/api/setup/proxy-test` | two-probe proxy health check |
| POST | `/api/drive/upload` | push completed items to Drive folder |

## 🔧 Troubleshooting

**"Sign in to confirm you're not a bot"**
→ Upload fresh `cookies.txt` from a logged-in YouTube tab. If still failing, add a VMess/residential proxy.

**"JS challenge failed" / "n-sig" error**
→ Deno must be installed. Check `/version` endpoint. Railway Dockerfile installs it automatically.

**Proxy shows expired but it's working**
→ Click *Test connectivity* in Config tab. v3.0 uses two probes (ipify + youtube.com) — only flags when both fail.

## 📄 License

MIT
