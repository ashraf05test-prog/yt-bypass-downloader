'use strict';

// =====================================================================
// Bulk YT Downloader v3.0 — Pure download service (no clipping/render)
//
// Purpose:
//   Bulk download YouTube Shorts (and regular videos) line-by-line.
//   Three modes: video+audio, audio-only, video-only (no audio).
//   Each download independent — failure of one URL skips to the next.
//
// Bot bypass stack (POT/BotGuard fully removed per user request):
//   - Cookies (uploaded via UI, persisted on disk)
//   - VMess/VLESS/Trojan/SS/SOCKS5 tunnel via Xray-core
//   - Deno JS runtime for YouTube's new JavaScript challenge
//     (yt-dlp ≥ 2025.11 needs Deno; we register it explicitly)
//   - IP rotation through proxy
//   - Multiple player_client strategies as fallback
//
// File naming:
//   <Title> #hashtag1 #hashtag2.<ext>
//   (hashtags appended automatically from yt-dlp metadata)
// =====================================================================

const YTDLP_MODULE_VERSION = '3.0.0-bulk-shorts';

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { logger } = require('../utils/logger');

const COOKIES_FILE = process.env.COOKIES_FILE || '/app/data/cookies/cookies.txt';
const TEMP_DIR     = process.env.TEMP_DIR     || '/tmp/waz';
const OUTPUT_DIR   = process.env.OUTPUT_DIR   || '/app/data/output';

// ---------- Deno JS runtime detection ----------
let DENO_BIN = null;
function detectDeno() {
  if (DENO_BIN !== null) return DENO_BIN;
  for (const candidate of ['/usr/local/bin/deno', '/usr/bin/deno', 'deno']) {
    try {
      execSync(`${candidate} --version`, { stdio: 'pipe' });
      DENO_BIN = candidate;
      return DENO_BIN;
    } catch (_) {}
  }
  DENO_BIN = '';
  return DENO_BIN;
}

function detectProxyType() {
  const link = process.env.VMESS_LINK || '';
  if (/^vmess:/i.test(link))   return 'vmess';
  if (/^vless:/i.test(link))   return 'vless';
  if (/^trojan:/i.test(link))  return 'trojan';
  if (/^ss:/i.test(link))      return 'shadowsocks';
  if (/^socks5/i.test(link))   return 'socks5';
  const proxy = process.env.YTDLP_PROXY || '';
  if (/^socks5/i.test(proxy))  return 'socks5';
  if (/^https?:\/\//i.test(proxy)) return 'http-proxy';
  return 'direct';
}

function buildCommonArgs(jobLog) {
  const proxyType = detectProxyType();
  const isSocks   = proxyType !== 'direct' && proxyType !== 'http-proxy';
  const denoBin   = detectDeno();

  const args = [
    '--no-warnings',
    '--no-progress',
    '--newline',
    '--no-playlist',
    '--retries', '10',
    '--fragment-retries', '10',
    '--retry-sleep', '3',
    '--socket-timeout', '60',
    '--user-agent',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    '--add-header', 'Accept-Language:en-US,en;q=0.9',
    '--geo-bypass',
    '--referer', 'https://www.youtube.com/',
    '--add-header', 'Origin:https://www.youtube.com',
  ];

  // Deno JS runtime — REQUIRED for YouTube's JS challenge (n-sig solver)
  // since yt-dlp 2025.11+. Without it, downloads fail or get throttled.
  if (denoBin) {
    args.push('--extractor-args', `youtube:jsruntime=deno`);
    if (jobLog) jobLog.info(`✓ Deno JS runtime: ${denoBin}`);
  } else if (jobLog) {
    jobLog.warn('⚠ Deno not installed — YouTube JS challenge may fail');
  }

  // SOCKS5 / VMess tunnel: prefer ffmpeg HLS downloader for stability
  if (isSocks) {
    args.push(
      '--hls-prefer-ffmpeg',
      '--concurrent-fragments', '1',
      '-N', '1',
      '--no-part',
    );
    if (jobLog) jobLog.info('🔧 Tunnel mode: ffmpeg HLS downloader, single fragment');
  } else {
    args.push('--hls-prefer-native', '--concurrent-fragments', '4');
  }

  if (fs.existsSync(COOKIES_FILE) && fs.statSync(COOKIES_FILE).size > 100) {
    args.push('--cookies', COOKIES_FILE);
    if (jobLog) jobLog.info(`✓ cookies: ${COOKIES_FILE}`);
  } else if (jobLog) {
    jobLog.warn(`⚠ No cookies.txt at ${COOKIES_FILE} — bot detection more likely`);
  }

  if (process.env.YTDLP_PROXY) {
    args.push('--proxy', process.env.YTDLP_PROXY);
    if (jobLog) jobLog.info(`✓ proxy: ${process.env.YTDLP_PROXY.replace(/:[^:@]*@/, ':***@')} (type: ${proxyType})`);
  }

  return args;
}

// Fallback player clients in order of cookie/IP friendliness
const STRATEGIES = [
  { name: 'web_safari',   client: 'web_safari',   desc: 'HLS, cookie-friendly' },
  { name: 'tv_simply',    client: 'tv_simply',    desc: 'no PO required' },
  { name: 'mweb',         client: 'mweb',         desc: 'mobile web' },
  { name: 'web_embedded', client: 'web_embedded', desc: 'embeddable only' },
  { name: 'android_vr',   client: 'android_vr',   desc: 'kids-safe fallback' },
];

// ---------- Format selectors per download mode ----------
function formatForMode(mode) {
  switch (mode) {
    case 'audio':
      // Best audio only (m4a preferred, fallback bestaudio)
      return {
        format: 'bestaudio[ext=m4a]/bestaudio',
        mergeFormat: null,
        ext: 'm4a',
        extraArgs: ['-x', '--audio-format', 'm4a', '--audio-quality', '0'],
      };
    case 'video':
      // Video only, NO audio
      return {
        format: 'bv*[ext=mp4]/bv*',
        mergeFormat: 'mp4',
        ext: 'mp4',
        extraArgs: [],
      };
    case 'video_audio':
    default:
      // Video + audio combined (default)
      return {
        format: 'bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b[ext=mp4]/b',
        mergeFormat: 'mp4',
        ext: 'mp4',
        extraArgs: [],
      };
  }
}

function runYtdlpOnce(args, jobLog) {
  return new Promise((resolve, reject) => {
    jobLog.info('yt-dlp', args.map(a => a.includes(' ') ? `"${a}"` : a).join(' '));
    const proc = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrBuf = '', stdoutBuf = '';
    proc.stdout.on('data', d => {
      const s = d.toString(); stdoutBuf += s;
      s.split(/\r?\n/).forEach(line => { if (line) jobLog.info(`yt-dlp> ${line}`); });
    });
    proc.stderr.on('data', d => {
      const text = d.toString(); stderrBuf += text;
      text.split(/\r?\n/).forEach(line => {
        if (!line) return;
        if (/WARNING/i.test(line)) jobLog.warn(`yt-dlp> ${line}`);
        else jobLog.error(`yt-dlp> ${line}`);
      });
    });
    proc.on('error', reject);
    proc.on('close', code => {
      if (code === 0) resolve({ stdout: stdoutBuf, stderr: stderrBuf });
      else reject(Object.assign(new Error(`yt-dlp exited ${code}`), { code, stderr: stderrBuf }));
    });
  });
}

// ---------- Filename helpers ----------
function sanitizeFilename(s) {
  return String(s || '')
    .replace(/[\\/:"*?<>|\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractHashtags(description) {
  if (!description) return [];
  // Match #word (Unicode-aware: letters, digits, underscore, marks (matras),
  // and joiner/halant — needed for Bengali/Devanagari conjuncts like "#শর্ট")
  const matches = description.match(/#[\p{L}\p{N}\p{M}_\u200C\u200D]+/gu) || [];
  // Dedupe, preserve order, max 8
  const seen = new Set();
  const out = [];
  for (const tag of matches) {
    const lc = tag.toLowerCase();
    if (!seen.has(lc)) { seen.add(lc); out.push(tag); }
    if (out.length >= 8) break;
  }
  return out;
}

function buildOutputFilename(title, hashtags, ext) {
  const safeTitle = sanitizeFilename(title) || 'video';
  let name = safeTitle;
  if (hashtags && hashtags.length) {
    const tagStr = hashtags.map(t => sanitizeFilename(t)).filter(Boolean).join(' ');
    if (tagStr) name = `${safeTitle} ${tagStr}`;
  }
  // OS filename limit ~ 255 bytes; reserve 20 for ext + uniquifier
  if (name.length > 200) name = name.slice(0, 200).trim();
  return `${name}.${ext}`;
}

// ---------- Metadata fetch (so we can name file by title+hashtags) ----------
async function fetchMetadata(url, jobLog) {
  const args = [
    ...buildCommonArgs(jobLog),
    '--skip-download',
    '--print', '%(.{id,title,description,uploader,duration,ext})j',
    url,
  ];
  return new Promise((resolve, reject) => {
    const proc = spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    proc.stdout.on('data', d => stdout += d.toString());
    proc.stderr.on('data', d => stderr += d.toString());
    proc.on('error', reject);
    proc.on('close', code => {
      if (code !== 0) return reject(new Error(`metadata fetch failed: ${stderr.slice(-300)}`));
      try {
        const line = stdout.trim().split('\n').find(l => l.trim().startsWith('{'));
        if (!line) return reject(new Error('no metadata JSON in output'));
        resolve(JSON.parse(line));
      } catch (e) { reject(e); }
    });
  });
}

// ---------- Single URL download ----------
/**
 * Download a single YouTube URL.
 *
 * @param {string} url
 * @param {string} jobId
 * @param {object} jobLog
 * @param {object} opts
 * @param {string} opts.mode  'video_audio' | 'audio' | 'video'
 *
 * @returns {Promise<{ filePath, fileName, title, hashtags, mode, strategy, sizeBytes }>}
 */
async function downloadOne(url, jobId, jobLog, opts = {}) {
  const mode = ['video_audio', 'audio', 'video'].includes(opts.mode) ? opts.mode : 'video_audio';
  jobLog.info(`[ytdlp=${YTDLP_MODULE_VERSION}] mode=${mode} url=${url}`);

  const workDir = path.join(TEMP_DIR, jobId);
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  // --- 1) Fetch metadata for filename ---
  let meta = {};
  try {
    meta = await fetchMetadata(url, jobLog);
    jobLog.info(`📄 title="${(meta.title || '').slice(0, 80)}" | duration=${meta.duration || '?'}s`);
  } catch (e) {
    jobLog.warn(`metadata fetch failed (${e.message}) — will use yt-dlp output template`);
  }

  const fmtSpec = formatForMode(mode);
  const hashtags = extractHashtags(meta.description || '');
  const baseTitle = meta.title || meta.id || 'video';
  // Final extension may differ for audio (e.g., m4a). Use template-based name first,
  // then rename.
  const tmpTemplate = path.join(workDir, `dl_%(id)s.%(ext)s`);

  const proxyType  = detectProxyType();
  const errors     = [];

  for (let i = 0; i < STRATEGIES.length; i++) {
    const strategy = STRATEGIES[i];
    jobLog.info(`━━━ Strategy ${i + 1}/${STRATEGIES.length}: ${strategy.name} (${strategy.desc}) ━━━`);

    // Clean stale tmp files
    try {
      for (const f of fs.readdirSync(workDir)) {
        if (f.startsWith('dl_') || f.endsWith('.part') || f.endsWith('.ytdl')) {
          fs.unlinkSync(path.join(workDir, f));
        }
      }
    } catch (_) {}

    const args = [
      ...buildCommonArgs(jobLog),
      '--extractor-args', `youtube:player_client=${strategy.client}`,
      '-f', fmtSpec.format,
      ...(fmtSpec.mergeFormat ? ['--merge-output-format', fmtSpec.mergeFormat] : []),
      ...fmtSpec.extraArgs,
      '-o', tmpTemplate,
      url,
    ];

    const startMs = Date.now();
    try {
      await runYtdlpOnce(args, jobLog);
      const files = fs.readdirSync(workDir).filter(f =>
        f.startsWith('dl_') && !f.endsWith('.part') && !f.endsWith('.ytdl')
      );
      if (!files.length) throw new Error('finished but no output file produced');

      // Pick largest matching file
      let pick = files[0];
      let pickSize = 0;
      for (const f of files) {
        const sz = fs.statSync(path.join(workDir, f)).size;
        if (sz > pickSize) { pickSize = sz; pick = f; }
      }
      const tmpPath = path.join(workDir, pick);
      const realExt = path.extname(pick).slice(1) || fmtSpec.ext;

      // Build final filename: <Title> #hash.<ext>, ensure unique
      let finalName = buildOutputFilename(baseTitle, hashtags, realExt);
      let finalPath = path.join(OUTPUT_DIR, finalName);
      let counter = 1;
      while (fs.existsSync(finalPath)) {
        const stem = finalName.replace(new RegExp(`\\.${realExt}$`), '');
        finalName  = `${stem} (${counter}).${realExt}`;
        finalPath  = path.join(OUTPUT_DIR, finalName);
        counter++;
      }
      fs.renameSync(tmpPath, finalPath);

      const elapsed = Date.now() - startMs;
      const sizeMB = (pickSize / (1024 * 1024)).toFixed(2);
      jobLog.info(`✅ "${strategy.name}" SUCCESS in ${(elapsed/1000).toFixed(1)}s (${sizeMB} MB) → ${finalName}`);

      return {
        filePath: finalPath,
        fileName: finalName,
        title:    baseTitle,
        hashtags,
        mode,
        strategy: strategy.name,
        proxyType,
        sizeBytes: pickSize,
        durationMs: elapsed,
      };
    } catch (e) {
      const elapsed = Date.now() - startMs;
      const isBotError = /Sign in to confirm|not a bot|requires.*login/i.test(e.stderr || e.message || '');
      const isFormatError = /requested format|no video formats|HTTP Error 4\d\d/i.test(e.stderr || '');
      const isJsError = /jsruntime|deno|n.?sig|JSChallenge/i.test(e.stderr || '');
      const reason = isBotError ? 'BOT_DETECTION' : isJsError ? 'JS_CHALLENGE' : isFormatError ? 'FORMAT_UNAVAILABLE' : 'OTHER';
      jobLog.warn(`✗ "${strategy.name}" failed (${reason}) after ${(elapsed/1000).toFixed(1)}s`);
      errors.push(`[${strategy.name}] ${(e.message || '').slice(0, 200)}`);
    }
  }

  throw new Error(
    `All ${STRATEGIES.length} strategies failed for ${url}.\n` +
    `Possible fixes: 1) refresh cookies.txt 2) check VMess/proxy validity 3) ensure Deno is installed.\n` +
    `Errors:\n  → ${errors.join('\n  → ')}`
  );
}

module.exports = {
  downloadOne,
  YTDLP_MODULE_VERSION,
  STRATEGIES,
  detectDeno,
  detectProxyType,
  formatForMode,
  extractHashtags,
  buildOutputFilename,
};
