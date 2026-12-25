import firebaseConfig from '../firebase-applet-config.json';
import { handleD1ApiRequest } from './api/d1Router.mjs';

export interface WorkerAssetBinding {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS: WorkerAssetBinding;
  DB?: unknown;
  FIREBASE_PROJECT_ID?: string;
}

const SITEMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://webstack-builder.arvindrasolanki4915.workers.dev/</loc>
    <lastmod>2026-12-10</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>
`;

const ROBOTS_TXT = `User-agent: *
Allow: /
Sitemap: https://webstack-builder.arvindrasolanki4915.workers.dev/sitemap.xml
`;

const LLMS_TXT = `# RackStock

URL: https://webstack-builder.arvindrasolanki4915.workers.dev/

RackStock is an offline-capable Progressive Web App (PWA) for automotive dealership and spare parts warehouse inventory management.

## Core Capabilities
- Multi-rack inventory tracking and minimum stock alerts
- Stock IN, Stock OUT, rack-to-rack transfer, and stock adjustment workflows
- Integrated barcode & QR scanner using local WebAssembly decoding
- Smart Reorder & Purchase Order (PO) Draft List with Excel (.xlsx) and print/PDF export
- Superseded & alternate part cross-reference linking across compatible vehicle models
- Lubricant & loose-litre drum inventory tracking with evaporation/handling reconciliation
- FSN Ageing & Dead Stock classification (Fast, Normal, Slow, Non-Moving)
- Vehicle Register, Job Card deduction, and GST Estimate PDF & print generation
- DMS Excel variance audit & inventory import/export
- Full bilingual localization (English and Hindi)
- Client-side IndexedDB bulk storage, SHA-256 PIN session lock, and JSON backup/restore
`;

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      return handleD1ApiRequest(request, env.DB, {
        projectId: env.FIREBASE_PROJECT_ID || firebaseConfig.projectId,
      });
    }

    if (url.pathname === '/sitemap.xml') {
      return new Response(request.method === 'HEAD' ? null : SITEMAP_XML, {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (url.pathname === '/sitemap.xml/') {
      return new Response(null, { status: 404 });
    }

    if (url.pathname === '/robots.txt') {
      return new Response(request.method === 'HEAD' ? null : ROBOTS_TXT, {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (url.pathname === '/llms.txt') {
      return new Response(request.method === 'HEAD' ? null : LLMS_TXT, {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    // With html_handling: "none", map "/" directly to "/index.html" so both "/" and "/index.html"
    // return HTTP 200 without Cloudflare's automatic 307 redirect.
    const assetRequest =
      url.pathname === '/' || url.pathname === '/index.html'
        ? new Request(new URL('/index.html', url.origin), {
            method: request.method,
            headers: request.headers,
          })
        : request;

    const assetResponse = await env.ASSETS.fetch(assetRequest);
    const contentType = assetResponse.headers.get('content-type') || '';
    const isNoCacheEntry =
      url.pathname === '/' ||
      url.pathname === '/index.html' ||
      url.pathname === '/sw.js' ||
      url.pathname === '/registerSW.js' ||
      url.pathname === '/manifest.json' ||
      contentType.includes('text/html');

    if (isNoCacheEntry) {
      const headers = new Headers(assetResponse.headers);
      headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      headers.set('Pragma', 'no-cache');
      headers.set('X-Content-Type-Options', 'nosniff');
      const hasNullBody =
        request.method === 'HEAD' ||
        assetResponse.status === 204 ||
        assetResponse.status === 304;
      return new Response(hasNullBody ? null : assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers,
      });
    }

    return assetResponse;
  },
};
