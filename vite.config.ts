import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { handleD1ApiRequest } from './src/api/d1Router.mjs';
import { createNodeSqliteAdapter } from './src/api/nodeSqliteAdapter.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let devDb: ReturnType<typeof createNodeSqliteAdapter> | null = null;
let cachedProjectId = '';

function getDevDb() {
  if (!devDb) {
    devDb = createNodeSqliteAdapter(path.resolve(__dirname, '.data/rackstock.sqlite'));
  }
  return devDb;
}

function getFirebaseProjectId(): string {
  if (cachedProjectId) return cachedProjectId;
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { projectId?: string };
    cachedProjectId = String(parsed.projectId || 'instant-badge-94cnq');
  } catch {
    cachedProjectId = 'instant-badge-94cnq';
  }
  return cachedProjectId;
}

export default defineConfig(({ mode }) => {
  const serverEnv = loadEnv(mode, __dirname, '');
  const devGeminiApiKey = serverEnv.GEMINI_API_KEY || process.env.GEMINI_API_KEY || '';
  return {
    plugins: [
      {
        name: 'safe-pwa-dev-entry-noop',
        apply: 'serve',
        enforce: 'pre',
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const url = req.url?.split('?')[0];
            if (url?.startsWith('/api/')) {
              try {
                const method = (req.method || 'GET').toUpperCase();
                const chunks: Buffer[] = [];
                if (method !== 'GET' && method !== 'HEAD') {
                  for await (const chunk of req) {
                    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                  }
                }
                const headers = new Headers();
                for (const [k, v] of Object.entries(req.headers)) {
                  if (v === undefined) continue;
                  if (Array.isArray(v)) {
                    for (const item of v) headers.append(k, item);
                  } else {
                    headers.set(k, v);
                  }
                }
                const origin = `http://${req.headers.host || 'localhost:3000'}`;
                const webReq = new Request(`${origin}${req.url}`, {
                  method,
                  headers,
                  ...(method !== 'GET' && method !== 'HEAD' && chunks.length > 0
                    ? { body: new Uint8Array(Buffer.concat(chunks)) }
                    : {}),
                });
                const apiRes = await handleD1ApiRequest(webReq, getDevDb(), {
                  projectId: getFirebaseProjectId(),
                  geminiApiKey: devGeminiApiKey,
                });
                res.statusCode = apiRes.status;
                apiRes.headers.forEach((value, key) => {
                  res.setHeader(key, value);
                });
                const buf = Buffer.from(await apiRes.arrayBuffer());
                res.end(buf);
              } catch (err) {
                console.error('[Vite D1 Dev API Error]', err);
                if (!res.headersSent) {
                  res.statusCode = 500;
                  res.setHeader('Content-Type', 'application/json; charset=utf-8');
                }
                res.end(JSON.stringify({ ok: false, code: 'INTERNAL_ERROR', message: 'Dev API error.' }));
              }
              return;
            }
            if (url === '/@vite-plugin-pwa/pwa-entry-point-loaded') {
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
              res.setHeader('Cache-Control', 'no-store');
              res.end('export default function registerDevSW() {}\n');
              return;
            }
            if (url === '/sitemap.xml') {
              const sitemapPath = path.resolve(__dirname, 'public/sitemap.xml');
              if (fs.existsSync(sitemapPath)) {
                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/xml; charset=utf-8');
                res.setHeader('Cache-Control', 'public, max-age=3600');
                res.end(fs.readFileSync(sitemapPath, 'utf-8'));
                return;
              }
            }
            if (url === '/robots.txt') {
              const robotsPath = path.resolve(__dirname, 'public/robots.txt');
              if (fs.existsSync(robotsPath)) {
                res.statusCode = 200;
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.setHeader('Cache-Control', 'public, max-age=3600');
                res.end(fs.readFileSync(robotsPath, 'utf-8'));
                return;
              }
            }
            if (url === '/llms.txt') {
              const llmsPath = path.resolve(__dirname, 'public/llms.txt');
              if (fs.existsSync(llmsPath)) {
                res.statusCode = 200;
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.setHeader('Cache-Control', 'public, max-age=3600');
                res.end(fs.readFileSync(llmsPath, 'utf-8'));
                return;
              }
            }
            next();
          });
        },
      },
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        manifest: false,
        includeAssets: ['manifest.json'],
        workbox: {
          skipWaiting: true,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2,wasm}'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          navigateFallbackDenylist: [
            /^\/__\//,
            /^\/api\//,
            /^\/sitemap\.xml$/,
            /^\/robots\.txt$/,
            /^\/llms\.txt$/,
            /\.xml$/i,
            /\.txt$/i,
            /^\/manifest\.json$/i,
          ],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /\/fonts\/.*\.ttf$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'rackstock-pdf-fonts-cache',
                expiration: {
                  maxEntries: 6,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks(id: string): string | undefined {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/firebase/') || id.includes('/@firebase/')) return 'vendor-firebase';
            if (id.includes('/xlsx/')) return 'vendor-xlsx';
            if (id.includes('/jspdf/')) return 'vendor-jspdf';
            if (id.includes('/barcode-detector/')) return 'vendor-scanner';
            if (id.includes('/lucide-react/') || id.includes('/motion/')) return 'vendor-ui';
            return 'vendor-core';
          },
        },
      },
    },
    server: {
      allowedHosts: true as const,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    preview: {
      host: '0.0.0.0',
      port: Number(process.env.PORT) || 3000,
      allowedHosts: true as const,
    },
  };
});
