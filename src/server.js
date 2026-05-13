'use strict';

require('dotenv').config();
const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

// Apply persistent config to process.env BEFORE loading routes
const CONFIG_FILE = process.env.CONFIG_FILE || '/app/data/config.json';
try {
  if (fs.existsSync(CONFIG_FILE)) {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    for (const [k, v] of Object.entries(cfg)) {
      if (v && typeof v === 'string') process.env[k] = v;
    }
    console.log(`[boot] applied ${Object.keys(cfg).length} config keys from ${CONFIG_FILE}`);
  }
} catch (e) { console.warn('[boot] config load failed:', e.message); }

const authRoutes  = require('./routes/auth');
const jobRoutes   = require('./routes/jobs');
const driveRoutes = require('./routes/drive');
const setupRoutes = require('./routes/setup');
const xray        = require('./services/xray');
const { logger }  = require('./utils/logger');

const APP_VERSION = '3.0.0';
const BUILD_TAG   = 'v3.0-bulk-shorts-downloader';

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR    = process.env.OUTPUT_DIR  || '/app/data/output';
const TEMP_DIR    = process.env.TEMP_DIR    || '/tmp/waz';
const COOKIES_DIR = path.dirname(process.env.COOKIES_FILE || '/app/data/cookies/cookies.txt');
[DATA_DIR, TEMP_DIR, COOKIES_DIR, path.dirname(CONFIG_FILE)].forEach(d => {
  try { fs.mkdirSync(d, { recursive: true }); } catch (_) {}
});

app.use(express.json({ limit: '5mb' }));    // bigger limit for big URL lists
app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'change-this-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 1000 * 60 * 60 * 24 * 30,
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production'
  }
}));
app.set('trust proxy', 1);
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => res.json({ ok: true, version: APP_VERSION, ts: Date.now() }));

app.get('/version', (req, res) => {
  let ytdlpVersion = 'unknown', denoVersion = 'unknown', xrayVersion = 'not installed';
  try { ytdlpVersion = execSync('yt-dlp --version 2>&1').toString().trim(); } catch (_) {}
  try { denoVersion  = execSync('deno --version 2>&1 | head -n1').toString().trim(); } catch (_) {}
  try { xrayVersion  = execSync('xray version 2>&1 | head -n1').toString().trim(); } catch (_) {}

  res.json({
    app: 'bulk-yt-downloader',
    version: APP_VERSION,
    build: BUILD_TAG,
    ytdlp: ytdlpVersion,
    deno: denoVersion,
    deno_installed: !denoVersion.includes('unknown'),
    xray: xrayVersion,
    xray_installed: xray.isXrayInstalled(),
    cookies_present: fs.existsSync(process.env.COOKIES_FILE || '/app/data/cookies/cookies.txt'),
    proxy_configured: !!process.env.YTDLP_PROXY,
    vmess_configured: !!process.env.VMESS_LINK,
    google_oauth_configured: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
    config_persisted: fs.existsSync(CONFIG_FILE),
    node: process.version,
    uptime_sec: Math.floor(process.uptime()),
  });
});

app.use('/auth',       authRoutes);
app.use('/api/jobs',   jobRoutes);
app.use('/api/drive',  driveRoutes);
app.use('/api/setup',  setupRoutes);

app.use('/files', express.static(DATA_DIR, {
  setHeaders: (res) => res.set('Cache-Control', 'no-store')
}));

app.use((err, req, res, next) => {
  logger.error('Unhandled error', err);
  res.status(500).json({ error: err.message || 'Internal Server Error' });
});

app.listen(PORT, () => {
  logger.info(`🚀 Bulk YT Downloader v${APP_VERSION} (${BUILD_TAG}) on port ${PORT}`);

  try { logger.info(`   yt-dlp : ${execSync('yt-dlp --version 2>&1').toString().trim()}`); }
  catch (_) { logger.warn('   yt-dlp : not found'); }

  try { logger.info(`   deno   : ${execSync('deno --version 2>&1 | head -n1').toString().trim()}`); }
  catch (_) { logger.warn('   deno   : ✗ not installed (YouTube JS challenge may fail)'); }

  try { logger.info(`   xray   : ${execSync('xray version 2>&1 | head -n1').toString().trim()}`); }
  catch (_) { logger.warn('   xray   : not found'); }

  logger.info(`   Cookies: ${fs.existsSync(process.env.COOKIES_FILE || '/app/data/cookies/cookies.txt') ? '✓' : '✗'}`);
  logger.info(`   VMess  : ${process.env.VMESS_LINK ? '✓ link saved' : '✗ none'}`);
  logger.info(`   Proxy  : ${process.env.YTDLP_PROXY ? '✓ ' + process.env.YTDLP_PROXY.replace(/:[^:@]*@/, ':***@') : '✗ none'}`);
  logger.info(`   Output : ${DATA_DIR}`);

  if (process.env.VMESS_LINK) {
    setTimeout(() => xray.startXray(), 1000);
  }
});

['SIGTERM', 'SIGINT'].forEach(sig => {
  process.on(sig, () => {
    logger.info(`Received ${sig}, shutting down...`);
    xray.stopXray();
    process.exit(0);
  });
});
