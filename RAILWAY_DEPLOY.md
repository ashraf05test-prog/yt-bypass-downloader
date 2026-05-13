# 🚂 Railway Deploy — Bulk YT Downloader v3.0

## 1-minute TL;DR

```bash
# Local machine:
rm -rf bulk-yt-downloader
unzip bulk-yt-downloader-v3.0.zip -d bulk-yt-downloader
cd bulk-yt-downloader
rm -rf node_modules     # critical (Railway will install fresh)
railway up              # build & deploy
```

In the Railway dashboard:

1. Mount a persistent volume at `/app/data` (size ~2 GB is plenty for cookies, config, logs and download cache).
2. Generate a public domain.
3. Open your domain → **Config tab** → paste:
   - VMess (or VLESS / Trojan / SS / direct SOCKS5 / HTTP) link, OR
   - Direct proxy URL.
4. **Setup tab** → upload `cookies.txt` exported from a logged-in YouTube tab.
5. **Setup tab → Test single download** to confirm everything works.
6. **Downloader tab** → paste URLs (one per line) → pick a mode → Start.

## Required env vars (Railway → service → Variables)

```
SESSION_SECRET=<random 32-char string>
```

That's it for the minimum. Everything else is configurable from the UI Config tab and persisted to `/app/data/config.json`.

## Optional env vars (only if you don't want to use the UI)

```
VMESS_LINK=vmess://...           # or vless://, trojan://, ss://, socks5://
YTDLP_PROXY=socks5://user:pass@host:1080
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-...
GOOGLE_REDIRECT_URI=https://<your-domain>/auth/google/callback
```

## What's removed from previous versions

- ❌ `bgutil-pot-provider` service — not needed anymore.
- ❌ `POT_PROVIDER_URL` — removed entirely.
- ❌ Bengali fonts, Pillow / libraqm, ffmpeg render pipeline.

## What was added

- ✅ Deno 2.x — required for YouTube's JavaScript challenge (n-sig solver).
- ✅ Per-URL filename = `<Title> #hashtag1 #hashtag2.<ext>`.
- ✅ Two-probe proxy/VMess health check (kills false "expired" warnings).

## Health check

`GET /health` → `{ ok: true, version: "3.0.0", ... }`

`GET /version` → full diagnostic JSON (yt-dlp, Deno, Xray versions, cookies/proxy state).

## Common issues

- **"JS challenge failed" / "n-sig"** → Deno missing. Confirm `/version` shows `deno_installed: true`. Dockerfile installs it; if you customised the image, make sure `deno --version` works inside the container.
- **"Sign in to confirm you're not a bot"** → upload fresh `cookies.txt`. If still failing, add a VMess/SOCKS5 tunnel.
- **Proxy reports as expired but you think it's fine** → v3.0 runs two probes (ipify + youtube.com). The warning only appears when both fail. If only one fails, it's a transient hiccup and the next download will retry.
- **Filenames missing hashtags** → the source video has no `#tag` text in its description. The downloader extracts `#word` patterns from the description text only.
