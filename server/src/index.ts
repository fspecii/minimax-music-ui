import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync, readFileSync } from 'fs';

// Load .env from project root (parent of server directory)
const __filename_init = fileURLToPath(import.meta.url);
const __dirname_init = path.dirname(__filename_init);
dotenv.config({ path: path.join(__dirname_init, '../../.env') });
import cron from 'node-cron';
import { config, DEFAULT_JWT_SECRET } from './config/index.js';
import { checkEngineReadiness } from './services/minimax.js';
import { coverArtSvg } from './services/coverArt.js';
import { runCleanupJob, cleanupDeletedSongs, failInterruptedJobs } from './services/cleanup.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import authRoutes from './routes/auth.js';
import songsRoutes from './routes/songs.js';
import generateRoutes from './routes/generate.js';
import usersRoutes from './routes/users.js';
import playlistsRoutes from './routes/playlists.js';
import contactRoutes from './routes/contact.js';
import referenceTrackRoutes from './routes/referenceTrack.js';
import loraRoutes from './routes/lora.js';
import modelsRoutes from './routes/models.js';
import { pool } from './db/pool.js';
import './db/migrate.js';

const app = express();

// Security headers
// LAN-friendly hardening. This app is designed to be reached over plain HTTP on a
// private network (http://<host-ip>:3001), so two of helmet's HTTPS-oriented
// defaults must be off or the browser rewrites every asset URL to https:// and
// the page fails with ERR_SSL_PROTOCOL_ERROR:
//   * upgrade-insecure-requests  - rewrites http asset URLs to https
//   * Strict-Transport-Security  - pins the origin to https for future visits
// Set FORCE_HTTPS=1 when deploying behind a TLS terminator to restore both.
const forceHttps = process.env.FORCE_HTTPS === '1';

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  crossOriginEmbedderPolicy: false,
  // helmet enables these by default; on a plain-HTTP LAN origin they make the
  // browser rewrite asset URLs to https:// (ERR_SSL_PROTOCOL_ERROR) and warn
  // about an untrustworthy origin. They must be switched off, not just omitted.
  crossOriginOpenerPolicy: forceHttps,
  originAgentCluster: forceHttps,
  hsts: forceHttps,
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      fontSrc: ["'self'", 'https:', 'data:'],
      formAction: ["'self'"],
      frameAncestors: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'", 'blob:'],
      scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'", 'https:', "'unsafe-inline'"],
      workerSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'", 'blob:', 'data:'],
      // `null` removes helmet's default directive; omitting it would keep the default.
      upgradeInsecureRequests: forceHttps ? [] : null,
    },
  },
}));

// Middleware
app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (mobile apps, curl, etc.)
    if (!origin) return callback(null, true);
    // Always allow loopback origins on the server's own port — this covers the
    // Electron desktop shell, which imports and starts the Express server in the
    // same process and loads http://127.0.0.1:PORT in a BrowserWindow.
    const loopbackOrigins = new Set([
      `http://localhost:${config.port}`,
      `http://127.0.0.1:${config.port}`,
    ]);
    if (loopbackOrigins.has(origin)) return callback(null, true);
    // Private-network origins are allowed in every mode, not just development.
    // This app is meant to be self-hosted and opened from other machines on the
    // same LAN (http://192.168.x.x:3001); rejecting those in production made the
    // browser receive a JSON error for every asset, while curl — which sends no
    // Origin header — appeared to work. Set STRICT_CORS=1 to require an exact
    // match against FRONTEND_URL instead.
    const privateOrigin =
      /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/;
    if (process.env.STRICT_CORS !== '1' && privateOrigin.test(origin)) {
      return callback(null, true);
    }
    // Allow configured frontend URL
    if (origin === config.frontendUrl) {
      return callback(null, true);
    }
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));

app.use(express.json());

// Serve static audio files from the configured audio directory so that any
// AUDIO_DIR env override is honoured consistently across upload, spawn, and serving.
app.use('/audio', express.static(config.storage.audioDir));

// Audio Editor (AudioMass) - needs relaxed CSP for inline scripts and external images
app.use('/editor', (req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' blob: data: http://localhost:* https:; connect-src 'self' http://localhost:* https:; worker-src 'self' blob:");
  next();
}, express.static(path.join(__dirname, '../audio-editor')));

// Demucs Web (Stem Extraction) - requires COOP/COEP headers for SharedArrayBuffer and relaxed CSP for ONNX runtime
app.use('/demucs-web', (req, res, next) => {
  if (forceHttps) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: https:",
    "media-src 'self' blob: data: http://localhost:* https:",
    "connect-src 'self' blob: http://localhost:* https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co",
    "worker-src 'self' blob:",
    "child-src 'self' blob:"
  ].join('; '));
  next();
}, express.static(path.join(__dirname, '../public/demucs-web')));

// FFmpeg WASM core — served locally so the video generator works offline.
// Requires COOP + COEP for SharedArrayBuffer (same as demucs-web).
app.use('/ffmpeg-core', (req, res, next) => {
  if (forceHttps) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  // Serve .wasm with the correct MIME type
  if (req.path.endsWith('.wasm')) {
    res.setHeader('Content-Type', 'application/wasm');
  }
  next();
}, express.static(path.join(__dirname, '../public/ffmpeg-core')));

// Health check
// Locally generated placeholder artwork. Deterministic per seed, so a song
// keeps the same cover, and cacheable forever because it can never change.
app.get('/api/cover/:seed', (req, res) => {
  res.type('image/svg+xml')
     .set('Cache-Control', 'public, max-age=31536000, immutable')
     .send(coverArtSvg(String(req.params.seed)));
});

app.get('/health', async (_req, res) => {
  const engine = await checkEngineReadiness();
  // Still 200 when the engine is not ready: the server itself is healthy and
  // able to say what is wrong, which is more useful to whoever is debugging
  // than a container that keeps restarting.
  res.json({
    status: engine.ready ? 'ok' : 'degraded',
    service: 'MiniMax Music UI API',
    engine: {
      ready: engine.ready,
      backend: engine.backend,
      modelDir: engine.modelDir,
      ...(engine.gpu ? { gpu: engine.gpu } : {}),
      ...(engine.problems.length ? { problems: engine.problems } : {}),
    },
  });
});

// oEmbed endpoint for rich embeds
app.get('/api/oembed', async (req, res) => {
  const url = req.query.url as string;
  if (!url) {
    res.status(400).json({ error: 'URL required' });
    return;
  }

  const match = url.match(/\/song\/([a-zA-Z0-9-]+)/);
  if (!match) {
    res.status(404).json({ error: 'Song not found' });
    return;
  }

  try {
    const result = await pool.query(
      `SELECT s.id, s.title, s.style, s.cover_url, s.duration,
              COALESCE(u.username, 'Anonymous') as creator
       FROM songs s
       LEFT JOIN users u ON s.user_id = u.id
       WHERE s.id = ? AND s.is_public = 1`,
      [match[1]]
    );

    if (result.rows.length === 0) {
      res.status(404).json({ error: 'Song not found' });
      return;
    }

    const song = result.rows[0];
    res.json({
      version: '1.0',
      type: 'rich',
      provider_name: 'ACE-Step UI',
      provider_url: config.frontendUrl,
      title: song.title,
      author_name: song.creator,
      thumbnail_url: song.cover_url,
      thumbnail_width: 400,
      thumbnail_height: 400,
      html: `<iframe src="${config.frontendUrl}/embed/${song.id}" width="100%" height="152" frameborder="0" allow="autoplay; encrypted-media" allowfullscreen></iframe>`,
      width: 400,
      height: 152
    });
  } catch (error) {
    console.error('oEmbed error:', error);
    res.status(500).json({ error: 'Internal error' });
  }
});

// Song share page handler
app.get('/song/:id', async (req, res) => {
  const songId = req.params.id;
  const userAgent = req.get('User-Agent') || '';

  // Check if request is from a social media bot
  const isSocialBot = /twitterbot|facebookexternalhit|linkedinbot|slackbot|redditbot|discordbot|telegrambot|whatsapp|pinterestbot|tumblr|embedly|quora|outbrain|vkshare|w3c_validator|baiduspider|bingbot/i.test(userAgent);

  if (!isSocialBot) {
    res.redirect(`${config.frontendUrl}?song=${songId}`);
    return;
  }

  try {
    const result = await pool.query(
      `SELECT s.id, s.title, s.style, s.cover_url, s.audio_url, s.duration, s.like_count, s.view_count,
              COALESCE(u.username, 'Anonymous') as creator
       FROM songs s
       LEFT JOIN users u ON s.user_id = u.id
       WHERE s.id = ? AND s.is_public = 1`,
      [songId]
    );

    if (result.rows.length === 0) {
      res.redirect(config.frontendUrl);
      return;
    }

    const song = result.rows[0];
    const coverUrl = song.cover_url || `${config.frontendUrl}/api/cover/${song.id}`;
    const title = `${song.title} by ${song.creator}`;
    const description = `🎵 ${song.style} • Create your own AI music free on MiniMax Music UI`;
    const pageUrl = `${config.frontendUrl}/song/${song.id}`;

    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} | ACE-Step UI</title>
  <meta name="title" content="${title}">
  <meta name="description" content="${description}">
  <meta property="og:type" content="music.song">
  <meta property="og:url" content="${pageUrl}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${coverUrl}">
  <meta property="og:site_name" content="ACE-Step UI">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${coverUrl}">
  <meta http-equiv="refresh" content="0;url=${config.frontendUrl}?song=${song.id}">
</head>
<body>
  <p>Redirecting to <a href="${config.frontendUrl}?song=${song.id}">ACE-Step UI</a>...</p>
</body>
</html>`);
  } catch (error) {
    console.error('Error serving song share page:', error);
    res.redirect(config.frontendUrl);
  }
});

// Image proxy for CORS
app.get('/api/proxy/image', async (req, res) => {
  const url = req.query.url as string;
  if (!url) {
    res.status(400).json({ error: 'URL required' });
    return;
  }

  try {
    const response = await fetch(url);
    if (!response.ok) {
      res.status(response.status).json({ error: 'Failed to fetch image' });
      return;
    }

    const contentType = response.headers.get('content-type') || 'image/jpeg';
    const buffer = await response.arrayBuffer();

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(buffer));
  } catch (error) {
    console.error('Image proxy error:', error);
    res.status(500).json({ error: 'Failed to proxy image' });
  }
});

// Pexels API proxy - accepts API key from header or uses server config
app.get('/api/pexels/photos', async (req, res) => {
  const query = req.query.query as string;
  if (!query) {
    res.status(400).json({ error: 'Query required' });
    return;
  }

  // Accept API key from header (user-provided) or fall back to server config
  const apiKey = req.headers['x-pexels-api-key'] as string || config.pexels.apiKey;

  if (!apiKey) {
    res.status(400).json({ error: 'Pexels API key not configured. Please set your API key in the Video Generator settings.' });
    return;
  }

  try {
    const response = await fetch(
      `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=20&orientation=landscape`,
      { headers: { Authorization: apiKey } }
    );

    if (!response.ok) {
      if (response.status === 401) {
        res.status(401).json({ error: 'Invalid Pexels API key' });
        return;
      }
      res.status(response.status).json({ error: 'Pexels API error' });
      return;
    }

    const data = await response.json();
    res.json(data);
  } catch (error) {
    console.error('Pexels photos error:', error);
    res.status(500).json({ error: 'Failed to fetch from Pexels' });
  }
});

app.get('/api/pexels/videos', async (req, res) => {
  const query = req.query.query as string;
  if (!query) {
    res.status(400).json({ error: 'Query required' });
    return;
  }

  // Accept API key from header (user-provided) or fall back to server config
  const apiKey = req.headers['x-pexels-api-key'] as string || config.pexels.apiKey;

  if (!apiKey) {
    res.status(400).json({ error: 'Pexels API key not configured. Please set your API key in the Video Generator settings.' });
    return;
  }

  try {
    const response = await fetch(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=15&orientation=landscape`,
      { headers: { Authorization: apiKey } }
    );

    if (!response.ok) {
      if (response.status === 401) {
        res.status(401).json({ error: 'Invalid Pexels API key' });
        return;
      }
      res.status(response.status).json({ error: 'Pexels API error' });
      return;
    }

    const data = await response.json();
    res.json(data);
  } catch (error) {
    console.error('Pexels videos error:', error);
    res.status(500).json({ error: 'Failed to fetch from Pexels' });
  }
});

// Search endpoint
app.get('/api/search', async (req, res) => {
  const query = (req.query.q as string)?.trim();
  const type = req.query.type as string;

  if (!query) {
    res.status(400).json({ error: 'Search query required' });
    return;
  }

  try {
    const searchPattern = `%${query}%`;
    const results: { songs: unknown[]; creators: unknown[]; playlists: unknown[] } = {
      songs: [],
      creators: [],
      playlists: [],
    };

    if (!type || type === 'all' || type === 'songs') {
      const songsResult = await pool.query(
        `SELECT s.id, s.title, s.lyrics, s.style, s.caption, s.cover_url, s.audio_url,
                s.duration, s.tags, s.like_count, s.view_count, s.is_public, s.created_at,
                u.username as creator, u.avatar_url as creator_avatar
         FROM songs s
         LEFT JOIN users u ON s.user_id = u.id
         WHERE s.is_public = 1
           AND (s.title LIKE ? COLLATE NOCASE OR s.style LIKE ? COLLATE NOCASE)
         ORDER BY s.like_count DESC
         LIMIT 20`,
        [searchPattern, searchPattern]
      );
      results.songs = songsResult.rows;
    }

    if (!type || type === 'all' || type === 'creators') {
      const creatorsResult = await pool.query(
        `SELECT u.id, u.username, u.bio, u.avatar_url, u.created_at,
                (SELECT COUNT(*) FROM followers WHERE following_id = u.id) as follower_count
         FROM users u
         WHERE u.username LIKE ? COLLATE NOCASE
         ORDER BY (SELECT COUNT(*) FROM followers WHERE following_id = u.id) DESC
         LIMIT 20`,
        [searchPattern]
      );
      results.creators = creatorsResult.rows;
    }

    if (!type || type === 'all' || type === 'playlists') {
      const playlistsResult = await pool.query(
        `SELECT p.id, p.name, p.description, p.cover_url, p.created_at,
                u.username as creator, u.avatar_url as creator_avatar,
                (SELECT COUNT(*) FROM playlist_songs ps WHERE ps.playlist_id = p.id) as song_count
         FROM playlists p
         JOIN users u ON p.user_id = u.id
         WHERE p.is_public = 1 AND p.name LIKE ? COLLATE NOCASE
         ORDER BY (SELECT COUNT(*) FROM playlist_songs ps WHERE ps.playlist_id = p.id) DESC
         LIMIT 20`,
        [searchPattern]
      );
      results.playlists = playlistsResult.rows;
    }

    res.json(results);
  } catch (error) {
    console.error('Search error:', error);
    res.status(500).json({ error: 'Search failed' });
  }
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/songs', songsRoutes);
app.use('/api/generate', generateRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/playlists', playlistsRoutes);
app.use('/api/contact', contactRoutes);
app.use('/api/reference-tracks', referenceTrackRoutes);
app.use('/api/lora', loraRoutes);
app.use('/api/models', modelsRoutes);

// Serve built frontend (production / single-server mode)
// Falls back gracefully when dist/ hasn't been built yet.
const DIST_DIR = path.join(__dirname, '../../dist');
if (existsSync(DIST_DIR)) {
  // COOP + COEP for SharedArrayBuffer (needed by ffmpeg.wasm in the video generator).
  // Using "credentialless" instead of "require-corp" so cross-origin images (cover art,
  // picsum placeholders, etc.) are still loadable without CORP headers.
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/') && !req.path.startsWith('/audio/')) {
      if (forceHttps) res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    }
    next();
  });
  app.use(express.static(DIST_DIR));
  // Pre-load index.html once so the SPA fallback doesn't hit the disk per-request
  const indexHtml = readFileSync(path.join(DIST_DIR, 'index.html'), 'utf-8');
  // SPA fallback: serve index.html for all unmatched non-API routes.
  // Skip requests that look like static asset files (have a file extension) so that
  // missing assets get a proper 404 instead of the HTML shell with the wrong MIME type.
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/audio/') ||
        req.path.startsWith('/editor/') || req.path.startsWith('/demucs-web/') ||
        req.path === '/health') {
      return next();
    }
    if (path.extname(req.path) !== '') {
      return next();
    }
    res.type('html').send(indexHtml);
  });
}

// Error handler
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Schedule cleanup job to run daily at 3 AM
cron.schedule('0 3 * * *', async () => {
  console.log('Running scheduled cleanup job...');
  try {
    await runCleanupJob();
    await cleanupDeletedSongs();
  } catch (error) {
    console.error('Cleanup job failed:', error);
  }
});

/**
 * A published default secret is not a secret. If the server is reachable from
 * anything but this machine, refuse to start until a real one is set — the
 * alternative is an instance where any visitor can forge a token for any
 * account. Loopback-only runs are left alone so `npm run dev` stays friction-free.
 */
function resolveBindHost(): string {
  const host = process.env.HOST || '0.0.0.0';
  const loopbackOnly = host === '127.0.0.1' || host === 'localhost' || host === '::1';

  if (config.jwt.secret === DEFAULT_JWT_SECRET && !loopbackOnly) {
    console.error(
      '\nRefusing to start: JWT_SECRET is still the built-in default.\n' +
      'That value ships in this repository, so anyone who can reach this server\n' +
      'could sign a token for any account.\n\n' +
      'Fix it with either:\n' +
      "  ./setup.sh                       (generates one and writes .env)\n" +
      '  JWT_SECRET=$(openssl rand -hex 32) …\n\n' +
      'Or bind to loopback only if this really is a single-machine dev run:\n' +
      '  HOST=127.0.0.1 …\n'
    );
    process.exit(1);
  }
  return host;
}

const BIND_HOST = resolveBindHost();

// Say up front if the engine cannot run, rather than letting the first
// generation fail minutes later with the real reason buried in a job error.
void checkEngineReadiness().then((engine) => {
  if (engine.ready) {
    console.log(`[engine] ready — ${engine.gpu ?? engine.backend} · models at ${engine.modelDir}`);
    return;
  }
  console.error('\n[engine] NOT READY — generation will fail until this is fixed:');
  for (const problem of engine.problems) console.error(`  · ${problem}`);
  // Only suggest setup.sh for the problems it actually solves; it does nothing
  // about a container that cannot see the GPU.
  if (engine.problems.some((p) => /Model (directory|file)|binary/.test(p))) {
    console.error('  Run ./setup.sh to download the weights and build the engine.');
  }
  console.error('');
});

// Any job still marked in-flight belongs to a process that no longer exists.
void failInterruptedJobs().catch((err) => {
  console.error('Could not reconcile interrupted jobs:', err);
});

// Start server on all interfaces for LAN access
app.listen(config.port, BIND_HOST, () => {
  console.log(`MiniMax Music UI server running on http://localhost:${config.port}`);
  console.log(`Environment: ${config.nodeEnv}`);
  console.log(`legacy HTTP fallback: ${config.acestep.apiUrl}`);

  // Show LAN access info
  import('os').then(os => {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family === 'IPv4' && !net.internal) {
          console.log(`LAN access: http://${net.address}:${config.port}`);
        }
      }
    }
  });
});
