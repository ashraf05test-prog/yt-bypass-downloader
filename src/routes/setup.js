'use strict';

// =====================================================================
// Bulk YT Downloader v3.0 — Setup routes
//
// Removed (per user request):
//   - POT_PROVIDER_URL / BotGuard endpoints
//   - ffmpeg drawtext/subtitles checks
//
// Added:
//   - Deno runtime status
//   - Stronger proxy/VMess health-check (so "expired" warning is real)
// =====================================================================

const router = require('express').Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { spawn, execSync } = require('child_process');
const { logger } = require('../utils/logger');
const xray = require('../services/xray');

const COOKIES_FILE = process.env.COOKIES_FILE || '/app/data/cookies/cookies.txt';
const CONFIG_FILE  = process.env.CONFIG_FILE  || '/app/data/config.json';

const upload = multer({ dest: '/tmp/', limits: { fileSize: 10 * 1024 * 1024 } });

const ALLOWED_CONFIG_KEYS = new Set([
  'YTDLP_PROXY',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_REDIRECT_URI',
  'VMESS_LINK',
]);

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (e) { logger.warn('config.json parse fail:', e.message); }
  return {};
}

function saveConfigFile(obj) {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(obj, null, 2));
}

function applyConfigToEnv() {
  const cfg = loadConfig();
  for (const [k, v] of Object.entries(cfg)) {
    if (ALLOWED_CONFIG_KEYS.has(k) && v) process.env[k] = v;
  }
}
applyConfigToEnv();

router.get('/config', (req, res) => {
  const cfg = loadConfig();
  const out = { ...cfg };
  if (out.GOOGLE_CLIENT_SECRET) out.GOOGLE_CLIENT_SECRET = true;
  res.json(out);
});

router.post('/config', (req, res) => {
  try {
    const incoming = req.body || {};
    const current  = loadConfig();
    let xrayKeyChanged = false;

    for (const [k, v] of Object.entries(incoming)) {
      if (!ALLOWED_CONFIG_KEYS.has(k)) continue;
      if (v === '' || v === null) {
        delete current[k];
        delete process.env[k];
      } else if (typeof v === 'string') {
        current[k] = v.trim();
        process.env[k] = v.trim();
      }
      if (k === 'VMESS_LINK' || k === 'YTDLP_PROXY') xrayKeyChanged = true;
    }
    saveConfigFile(current);
    logger.info(`✓ config saved: ${Object.keys(incoming).join(', ')}`);

    if (xrayKeyChanged) {
      try {
        if (process.env.VMESS_LINK) {
          xray.startXray();
        } else if (process.env.YTDLP_PROXY) {
          xray.stopXray();
        } else {
          xray.stopXray();
        }
      } catch (e) { logger.error('xray restart failed:', e.message); }
    }
    res.json({ ok: true });
  } catch (e) {
    logger.error('config save failed:', e);
    res.status(500).json({ error: e.message });
  }
});

// ---------- Cookies upload ----------
router.post('/cookies', upload.single('cookies'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'cookies file required (form field name: "cookies")' });
    const content = fs.readFileSync(req.file.path, 'utf8');
    const looksValid =
      content.includes('# Netscape HTTP Cookie File') ||
      content.includes('youtube.com') || content.includes('.google.com');
    if (!looksValid) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'Not a valid cookies.txt. Export Netscape format from "Get cookies.txt LOCALLY" in Firefox.' });
    }
    fs.mkdirSync(path.dirname(COOKIES_FILE), { recursive: true });
    fs.copyFileSync(req.file.path, COOKIES_FILE);
    fs.unlinkSync(req.file.path);
    const size = fs.statSync(COOKIES_FILE).size;
    const ytLines = content.split('\n').filter(l => /youtube|google/i.test(l)).length;
    logger.info(`✓ cookies.txt uploaded (${size} bytes, ~${ytLines} entries)`);
    res.json({ ok: true, path: COOKIES_FILE, size, youtubeEntries: ytLines });
  } catch (e) {
    logger.error(e);
    res.status(500).json({ error: e.message });
  }
});

router.delete('/cookies', (req, res) => {
  try {
    if (fs.existsSync(COOKIES_FILE)) fs.unlinkSync(COOKIES_FILE);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- Proxy / VMess health-check ----------
//
// FIX for "proxy says expired even though it's still valid":
// We now run TWO independent probes (api.ipify.org + youtube.com) with
// 20s timeout each, and only flag as expired when BOTH fail. A single
// transient failure no longer triggers the warning.
async function probe(url, proxyUrl) {
  return new Promise(resolve => {
    const start = Date.now();
    const proc = spawn('curl', [
      '-x', proxyUrl,
      '-s', '-I',
      '--max-time', '20',
      '-o', '/dev/null',
      '-w', '%{http_code}',
      url,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    proc.stdout.on('data', d => out += d.toString());
    proc.on('close', code => {
      const latency = Date.now() - start;
      const httpCode = parseInt((out || '').trim(), 10) || 0;
      const ok = code === 0 && httpCode >= 200 && httpCode < 500;
      resolve({ ok, httpCode, latency, target: url });
    });
    proc.on('error', () => resolve({ ok: false, httpCode: 0, latency: Date.now() - start, target: url }));
  });
}

async function checkProxyHealth() {
  if (!process.env.YTDLP_PROXY) return { configured: false };
  const proxy = process.env.YTDLP_PROXY;

  // Two probes, sequentially (so xray doesn't get hammered)
  const probes = [];
  probes.push(await probe('https://api.ipify.org', proxy));
  if (!probes[0].ok) {
    probes.push(await probe('https://www.youtube.com', proxy));
  }
  const ok = probes.some(p => p.ok);

  let ip = null;
  if (ok) {
    try {
      ip = execSync(`curl -x "${proxy}" -s --max-time 15 https://api.ipify.org`).toString().trim();
    } catch (_) {}
  }

  return {
    configured: true,
    healthy:    ok,
    expired:    !ok,
    ip,
    probes,
    proxyUrl:   proxy.replace(/:[^:@]*@/, ':***@'),
  };
}

router.post('/proxy-test', async (req, res) => {
  const r = await checkProxyHealth();
  if (!r.configured) return res.json({ ok: false, error: 'No proxy configured' });
  res.json({ ok: r.healthy, ...r });
});

// ---------- VMess link decoder preview ----------
router.post('/vmess-decode', (req, res) => {
  try {
    const link = (req.body && req.body.link) || '';
    const decoded = xray.decodeLink(link);
    const safe = { ...decoded };
    if (safe.uuid)     safe.uuid     = safe.uuid.slice(0, 8) + '…';
    if (safe.password) safe.password = '••••••';
    res.json({ ok: true, decoded: safe });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

// ---------- Deno detector ----------
function denoStatus() {
  try {
    const ver = execSync('deno --version 2>&1 | head -n1').toString().trim();
    return { installed: true, version: ver };
  } catch (_) {
    return { installed: false, version: null };
  }
}

// ---------- Status snapshot ----------
router.get('/status', async (req, res) => {
  const status = {
    cookies: { exists: false },
    proxy: { configured: !!process.env.YTDLP_PROXY, healthy: false },
    xray: {
      installed:   xray.isXrayInstalled(),
      vmess_set:   !!process.env.VMESS_LINK,
      local_proxy: xray.LOCAL_PROXY,
    },
    deno: denoStatus(),
    google_oauth: {
      client_id: !!process.env.GOOGLE_CLIENT_ID,
      client_secret: !!process.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: process.env.GOOGLE_REDIRECT_URI || null,
    },
  };

  if (fs.existsSync(COOKIES_FILE)) {
    const st = fs.statSync(COOKIES_FILE);
    status.cookies = { exists: true, size: st.size, updatedAt: st.mtime };
  }

  if (status.proxy.configured) {
    const ph = await checkProxyHealth();
    status.proxy = { ...status.proxy, ...ph };
  }

  res.json(status);
});

// ---------- Test download (single URL, simulate only) ----------
router.post('/test', async (req, res) => {
  let url = (req.body && req.body.url) || 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  url = String(url).trim().replace(/^Https?:/i, m => m.toLowerCase());
  const log = [];
  const push = (level, msg) => { log.push(`[${level}] ${msg}`); logger[level](`[setup-test] ${msg}`); };
  push('info', `Testing yt-dlp with URL: ${url}`);

  const args = [
    '--no-warnings', '--simulate', '--skip-download',
    '--socket-timeout', '20',
    '--user-agent',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    '--extractor-args', 'youtube:player_client=web_safari,tv_simply,mweb',
  ];

  // Deno JS runtime
  try { execSync('deno --version', { stdio: 'pipe' }); args.push('--extractor-args', 'youtube:jsruntime=deno'); }
  catch (_) {}

  if (fs.existsSync(COOKIES_FILE) && fs.statSync(COOKIES_FILE).size > 100) args.push('--cookies', COOKIES_FILE);
  if (process.env.YTDLP_PROXY) args.push('--proxy', process.env.YTDLP_PROXY);
  args.push('--print', '%(title)s | %(duration)s seconds | %(uploader)s', url);

  let stderr = '', stdout = '';
  const proc = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', d => { stdout += d.toString(); });
  proc.stderr.on('data', d => { stderr += d.toString(); });
  proc.on('close', code => {
    if (code === 0) {
      push('info', `✓ SUCCESS: ${stdout.trim()}`);
      res.json({ ok: true, info: stdout.trim(), log });
    } else {
      push('error', `✗ FAILED (exit ${code})`);
      const isBot = /Sign in to confirm|not a bot/i.test(stderr);
      const isJs  = /jsruntime|deno|n.?sig/i.test(stderr);
      const stderrTail = stderr.split('\n').slice(-10).join('\n');
      push('error', stderrTail);
      res.json({
        ok: false,
        botDetected: isBot,
        jsChallenge: isJs,
        suggestion: isBot
          ? 'YouTube blocked. Try: 1) fresh cookies.txt 2) VMESS_LINK or YTDLP_PROXY 3) ensure Deno is installed'
          : isJs
            ? 'JS challenge failed. Make sure Deno is installed (yt-dlp 2025.11+ requires it).'
            : 'yt-dlp failed. Check stderr.',
        stderr: stderrTail, log
      });
    }
  });
});

module.exports = router;
