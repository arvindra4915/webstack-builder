import { auth } from './firebase.ts';
import type { ExtractedInvoiceData } from './invoiceExtractionHelpers.ts';
import type { CatalogPartLite } from './invoiceOcrParser.ts';

export { buildGrnItemsFromExtraction } from './invoiceExtractionHelpers.ts';
export type { ExtractedInvoiceData, ExtractedInvoiceItem } from './invoiceExtractionHelpers.ts';

export type InvoiceExtractionSource = 'ai' | 'local_pdf' | 'local_ocr';

export interface InvoiceExtractionResult {
  data: ExtractedInvoiceData;
  source: InvoiceExtractionSource;
}

/**
 * Extracts invoice fields & billed parts.
 * 1) Primary: Server-side Gemini AI (/api/extract-invoice) for maximum accuracy on Indian GST bills.
 * 2) Automatic Fallback: Free in-browser PDF text extraction (pdfjs-dist) / OCR (Tesseract.js)
 *    when GEMINI_API_KEY is not configured or the server scanner is unavailable.
 */
export async function requestInvoiceExtraction(params: {
  dataUrl: string;
  fileName?: string;
  fileType?: 'image' | 'pdf';
  knownParts?: readonly CatalogPartLite[];
  onProgress?: (label: string) => void;
}): Promise<InvoiceExtractionResult> {
  const inferredType: 'image' | 'pdf' =
    params.fileType ??
    (params.dataUrl.startsWith('data:application/pdf') ? 'pdf' : 'image');

  await auth.authStateReady().catch(() => {});
  const token = await auth.currentUser?.getIdToken().catch(() => null);

  let serverErrorMessage = '';
  let shouldFallback = false;

  if (token) {
    try {
      params.onProgress?.('Scanning invoice with AI...');
      const response = await fetch('/api/extract-invoice', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          dataUrl: params.dataUrl,
          fileName: params.fileName || '',
        }),
      });

      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        code?: string;
        message?: string;
        data?: ExtractedInvoiceData;
      };

      if (response.ok && json.ok && json.data) {
        return { data: json.data, source: 'ai' };
      }

      serverErrorMessage = json.message || `HTTP ${response.status}`;
      // Fall back automatically when API key isn't configured, route unavailable, quota hit, or transient server error
      shouldFallback =
        response.status === 503 ||
        response.status === 502 ||
        response.status === 500 ||
        response.status === 404 ||
        response.status === 429 ||
        json.code === 'MISSING_GEMINI_API_KEY';
    } catch (err) {
      serverErrorMessage = err instanceof Error ? err.message : 'Network error';
      shouldFallback = true;
    }
  } else {
    shouldFallback = true;
  }

  if (shouldFallback) {
    const { extractInvoiceLocally } = await import('./localInvoiceOcr.ts');
    const localResult = await extractInvoiceLocally({
      dataUrl: params.dataUrl,
      fileType: inferredType,
      knownParts: params.knownParts,
      onProgress: params.onProgress,
    });
    return {
      data: localResult.data,
      source: localResult.source,
    };
  }

  throw new Error(
    serverErrorMessage || 'Invoice scan failed. You can enter details manually.'
  );
}
