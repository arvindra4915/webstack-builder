import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleD1ApiRequest } from './src/api/d1Router.mjs';
import { createNodeSqliteAdapter } from './src/api/nodeSqliteAdapter.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const distDir = path.resolve(__dirname, 'dist');
const indexHtmlPath = path.join(distDir, 'index.html');

let sqliteDb = null;
function getNodeDb() {
  if (!sqliteDb) {
    sqliteDb = createNodeSqliteAdapter(
      process.env.SQLITE_DB_PATH || path.resolve(__dirname, '.data/rackstock.sqlite')
    );
  }
  return sqliteDb;
}

function getFirebaseProjectId() {
  if (process.env.FIREBASE_PROJECT_ID) return process.env.FIREBASE_PROJECT_ID;
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    return String(parsed.projectId || 'instant-badge-94cnq');
  } catch {
    return 'instant-badge-94cnq';
  }
}

app.disable('x-powered-by');
app.set('trust proxy', 1);

// Lightweight health check for Cloud Run startup/liveness probes
app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true });
});

app.use('/api', express.raw({ type: '*/*', limit: '6mb' }), async (req, res) => {
  try {
    const method = (req.method || 'GET').toUpperCase();
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else {
        headers.set(k, v);
      }
    }
    const origin = `http://${req.headers.host || `127.0.0.1:${PORT}`}`;
    const hasBody = method !== 'GET' && method !== 'HEAD' && Buffer.isBuffer(req.body) && req.body.length > 0;
    const webReq = new Request(`${origin}${req.originalUrl}`, {
      method,
      headers,
      ...(hasBody ? { body: new Uint8Array(req.body) } : {}),
    });
    const apiRes = await handleD1ApiRequest(webReq, getNodeDb(), {
      projectId: getFirebaseProjectId(),
      geminiApiKey: process.env.GEMINI_API_KEY,
    });
    res.status(apiRes.status);
    apiRes.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    res.send(Buffer.from(await apiRes.arrayBuffer()));
  } catch (err) {
    console.error('[Node D1 API Error]', err);
    if (!res.headersSent) {
      res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', message: 'Internal API error.' });
    }
  }
});

// Serve sitemap.xml explicitly BEFORE static middleware with correct XML content type
app.get('/sitemap.xml', (_req, res) => {
  const sitemapPath = path.join(distDir, 'sitemap.xml');
  const publicSitemapPath = path.resolve(__dirname, 'public', 'sitemap.xml');
  const targetPath = fs.existsSync(sitemapPath) ? sitemapPath : publicSitemapPath;

  if (fs.existsSync(targetPath)) {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(targetPath);
  } else {
    res.status(404).send('Sitemap not found');
  }
});

// Serve robots.txt explicitly BEFORE static middleware with correct plain-text content type
app.get('/robots.txt', (_req, res) => {
  const robotsPath = path.join(distDir, 'robots.txt');
  const publicRobotsPath = path.resolve(__dirname, 'public', 'robots.txt');
  const targetPath = fs.existsSync(robotsPath) ? robotsPath : publicRobotsPath;

  if (fs.existsSync(targetPath)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(targetPath);
  } else {
    res.status(404).send('Robots.txt not found');
  }
});

// Serve static assets built by `vite build`
app.use(
  express.static(distDir, {
    index: false,
    setHeaders: (res, filePath) => {
      const base = path.basename(filePath);
      if (
        base === 'index.html' ||
        base === 'sw.js' ||
        base === 'registerSW.js' ||
        base === 'manifest.webmanifest' ||
        base.startsWith('workbox-')
      ) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  })
);

// SPA fallback for client-side routes
app.get('*', (req, res) => {
  if (
    req.path.startsWith('/api/') ||
    req.path.startsWith('/__/') ||
    req.path === '/sitemap.xml' ||
    req.path === '/robots.txt'
  ) {
    res.status(404).end();
    return;
  }
  if (!fs.existsSync(indexHtmlPath)) {
    res.status(503).send('Application build not found.');
    return;
  }
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(indexHtmlPath);
});

const server = app.listen(PORT, HOST, () => {
  console.log(`RackStock server listening on http://${HOST}:${PORT}`);
});

const shutdown = () => {
  server.close(() => {
    process.exit(0);
  });
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
