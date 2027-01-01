import type { ExtractedInvoiceData } from './invoiceExtractionHelpers.ts';
import {
  extractItemsFromPositionedPdfRows,
  parseInvoiceOcrText,
} from './invoiceOcrParser.ts';
import type { CatalogPartLite, PositionedPdfRow } from './invoiceOcrParser.ts';

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx <= 0) {
    throw new Error('Malformed invoice attachment data URL.');
  }
  const header = dataUrl.slice(5, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  const binary = header.includes(';base64') ? window.atob(payload) : decodeURIComponent(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Light grayscale + contrast enhancement on an offscreen canvas to boost OCR sharpness
 * on phone photos of printed GST invoices.
 */
async function preprocessImageForOcr(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const minTargetWidth = 1400;
        const maxTargetWidth = 2200;
        let scale = 1;
        if (img.width < minTargetWidth) {
          scale = Math.min(2, minTargetWidth / Math.max(img.width, 1));
        } else if (img.width > maxTargetWidth) {
          scale = maxTargetWidth / img.width;
        }
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const imageData = ctx.getImageData(0, 0, width, height);
        const d = imageData.data;
        for (let i = 0; i < d.length; i += 4) {
          const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          // Mild contrast stretch keeping anti-aliased text edges readable
          const boosted = Math.max(0, Math.min(255, (gray - 128) * 1.35 + 132));
          d[i] = boosted;
          d[i + 1] = boosted;
          d[i + 2] = boosted;
        }
        ctx.putImageData(imageData, 0, 0);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function runTesseractOcr(
  input: string | HTMLCanvasElement,
  onProgress?: (label: string) => void
): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        onProgress?.(`OCR ${Math.round(m.progress * 100)}%`);
      } else if (m.status === 'loading language traineddata') {
        onProgress?.('Loading OCR engine...');
      }
    },
  });
  try {
    const result = await worker.recognize(input);
    return result.data?.text || '';
  } finally {
    await worker.terminate().catch(() => {});
  }
}

async function extractPdfTextOrRender(
  dataUrl: string,
  onProgress?: (label: string) => void
): Promise<{
  text: string;
  pageRows: PositionedPdfRow[][];
  mode: 'local_pdf' | 'local_ocr';
}> {
  onProgress?.('Reading PDF text...');
  const [pdfjsLib, workerUrlMod] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrlMod.default;

  const bytes = dataUrlToUint8Array(dataUrl);
  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;

  const pageLines: string[] = [];
  const allPageRows: PositionedPdfRow[][] = [];
  const maxPages = Math.min(pdf.numPages, 4);

  for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
    const page = await pdf.getPage(pageNo);
    const content = await page.getTextContent();

    // Group text items by visual Y coordinate keeping exact X & width for column alignment
    const rows: PositionedPdfRow[] = [];
    for (const rawItem of content.items) {
      if (!('str' in rawItem) || !rawItem.str || !rawItem.str.trim()) continue;
      const transform = rawItem.transform as number[];
      const x = transform?.[4] ?? 0;
      const y = transform?.[5] ?? 0;
      const w = typeof rawItem.width === 'number' && rawItem.width > 0 ? rawItem.width : undefined;
      const existingRow = rows.find((r) => Math.abs(r.y - y) <= 4);
      if (existingRow) {
        existingRow.items.push({ x, y, w, str: rawItem.str.trim() });
      } else {
        rows.push({ y, items: [{ x, y, w, str: rawItem.str.trim() }] });
      }
    }

    rows.sort((a, b) => b.y - a.y);
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      pageLines.push(row.items.map((it) => it.str).join(' '));
    }
    allPageRows.push(rows);
  }

  const combinedText = pageLines.join('\n').trim();
  if (combinedText.length >= 25) {
    return { text: combinedText, pageRows: allPageRows, mode: 'local_pdf' };
  }

  // Scanned image-only PDF fallback: render page 1 (and page 2 if present) to canvas and run OCR
  const ocrTexts: string[] = [];
  const ocrPages = Math.min(pdf.numPages, 2);
  for (let pageNo = 1; pageNo <= ocrPages; pageNo += 1) {
    onProgress?.(`OCR PDF page ${pageNo}/${ocrPages}...`);
    const page = await pdf.getPage(pageNo);
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    const text = await runTesseractOcr(canvas, onProgress);
    if (text.trim()) ocrTexts.push(text);
  }
  return { text: ocrTexts.join('\n'), pageRows: [], mode: 'local_ocr' };
}

/**
 * Zero-API-key client-side fallback extractor using pdfjs-dist (column-aligned PDF text)
 * and Tesseract.js (on-device image OCR). Lazy-loaded only when invoked.
 */
export async function extractInvoiceLocally(params: {
  dataUrl: string;
  fileType: 'image' | 'pdf';
  knownParts?: readonly CatalogPartLite[];
  onProgress?: (label: string) => void;
}): Promise<{ data: ExtractedInvoiceData; source: 'local_pdf' | 'local_ocr' }> {
  const knownParts = params.knownParts || [];

  if (params.fileType === 'pdf' || params.dataUrl.startsWith('data:application/pdf')) {
    const { text, pageRows, mode } = await extractPdfTextOrRender(params.dataUrl, params.onProgress);
    const parsed = parseInvoiceOcrText(text, knownParts);
    if (mode === 'local_pdf' && pageRows.length > 0) {
      const columnItems = extractItemsFromPositionedPdfRows(pageRows, knownParts);
      if (columnItems.length > 0) {
        parsed.items = columnItems;
      }
    }
    return {
      data: parsed,
      source: mode,
    };
  }

  params.onProgress?.('Preparing image for OCR...');
  const preparedUrl = await preprocessImageForOcr(params.dataUrl);
  const text = await runTesseractOcr(preparedUrl, params.onProgress);
  return {
    data: parseInvoiceOcrText(text, knownParts),
    source: 'local_ocr',
  };
}
