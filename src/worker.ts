import firebaseConfig from '../firebase-applet-config.json';
import { handleD1ApiRequest } from './api/d1Router.mjs';
import { SECURITY_HEADERS, applySecurityHeaders } from './api/securityHeaders.mjs';

export interface WorkerAssetBinding {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS: WorkerAssetBinding;
  DB?: unknown;
  FIREBASE_PROJECT_ID?: string;
  GEMINI_API_KEY?: string;
}

const SEO_STATIC_CONTENT_TYPES: Record<string, string> = {
  '/sitemap.xml': 'application/xml; charset=utf-8',
  '/robots.txt': 'text/plain; charset=utf-8',
  '/llms.txt': 'text/plain; charset=utf-8',
};

async function serveStaticSeoAsset(
  request: Request,
  env: WorkerEnv,
  url: URL,
  contentType: string
): Promise<Response> {
  const assetResponse = await env.ASSETS.fetch(
    new Request(new URL(url.pathname, url.origin), {
      method: request.method,
      headers: request.headers,
    })
  );
  const headers = applySecurityHeaders(new Headers(assetResponse.headers));
  headers.set('Content-Type', contentType);
  headers.set('Cache-Control', 'public, max-age=3600');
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

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      return handleD1ApiRequest(request, env.DB, {
        projectId: env.FIREBASE_PROJECT_ID || firebaseConfig.projectId,
        geminiApiKey: env.GEMINI_API_KEY,
      });
    }

    if (url.pathname === '/sitemap.xml/') {
      return new Response(null, { status: 404, headers: SECURITY_HEADERS });
    }

    const seoContentType = SEO_STATIC_CONTENT_TYPES[url.pathname];
    if (seoContentType) {
      return serveStaticSeoAsset(request, env, url, seoContentType);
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

    const isStaticAssetPath =
      url.pathname.startsWith('/assets/') ||
      /\.(?:js|mjs|css|wasm|png|jpe?g|svg|ico|webp|woff2?|ttf)$/i.test(url.pathname);

    const assetResponse = await env.ASSETS.fetch(assetRequest);
    const contentType = assetResponse.headers.get('content-type') || '';

    if (
      isStaticAssetPath &&
      (assetResponse.status === 404 || contentType.includes('text/html'))
    ) {
      const headers = applySecurityHeaders(new Headers());
      headers.set('Content-Type', 'text/plain; charset=utf-8');
      headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      return new Response(request.method === 'HEAD' ? null : 'Not Found', {
        status: 404,
        headers,
      });
    }

    const isNoCacheEntry =
      url.pathname === '/' ||
      url.pathname === '/index.html' ||
      url.pathname === '/sw.js' ||
      url.pathname === '/registerSW.js' ||
      url.pathname === '/manifest.json' ||
      contentType.includes('text/html');

    if (isNoCacheEntry) {
      const headers = applySecurityHeaders(new Headers(assetResponse.headers));
      headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      headers.set('Pragma', 'no-cache');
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
