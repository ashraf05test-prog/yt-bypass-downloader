'use strict';

// =====================================================================
// Bulk YT Downloader v3.0 — Drive upload route
//
// Uploads downloaded files to Google Drive. Filename = title + hashtags,
// already baked in by jobManager — we just upload as-is.
// =====================================================================

const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const { uploadFile, extractFolderId } = require('../services/drive');
const { getJob } = require('../services/jobManager');
const { logger } = require('../utils/logger');

const OUTPUT_DIR = process.env.OUTPUT_DIR || '/app/data/output';

function requireAuth(req, res, next) {
  if (!req.session.googleTokens) return res.status(401).json({ error: 'Not authenticated. Login at /auth/google' });
  next();
}

router.post('/upload', requireAuth, async (req, res) => {
  try {
    const { jobId, folderUrl, indices } = req.body || {};
    if (!jobId)     return res.status(400).json({ error: 'jobId required' });
    if (!folderUrl) return res.status(400).json({ error: 'folderUrl required' });

    const folderId = extractFolderId(folderUrl);
    if (!folderId) return res.status(400).json({ error: 'Could not parse Drive folder ID' });

    const job = getJob(jobId);
    if (!job) return res.status(404).json({ error: 'job not found' });

    let targets = job.items.filter(it => it.status === 'ready' && it.fileName);
    if (Array.isArray(indices) && indices.length) {
      const set = new Set(indices.map(Number));
      targets = targets.filter(it => set.has(it.index));
    }
    if (!targets.length) return res.status(400).json({ error: 'no ready items to upload' });

    const results = [];
    for (const item of targets) {
      const fp = path.join(OUTPUT_DIR, item.fileName);
      if (!fs.existsSync(fp)) {
        results.push({ index: item.index, ok: false, error: 'file missing' });
        continue;
      }
      try {
        // Filename ALREADY contains "<title> #hashtag1 #hashtag2.ext" — use as-is.
        const displayName = item.fileName;
        const description = `Source: ${item.url}\nMode: ${job.mode}\nTitle: ${item.title || '-'}\nHashtags: ${(item.hashtags || []).join(' ')}`;
        const r = await uploadFile(req.session.googleTokens, fp, folderId, displayName, description);
        item.driveFileId = r.id;
        results.push({ index: item.index, ok: true, id: r.id, name: r.name, link: r.webViewLink });
      } catch (e) {
        logger.error('Drive upload failed:', e);
        results.push({ index: item.index, ok: false, error: e.message });
      }
    }
    res.json({ ok: true, results });
  } catch (e) {
    logger.error(e);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
