import { GoogleGenAI } from '@google/genai';

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
]);
const MAX_BASE64_LENGTH = 4 * 1024 * 1024; // ~3 MB binary
const DEFAULT_MODEL = 'gemini-helium';

const INVOICE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    supplierName: {
      type: 'string',
      description: 'Seller, vendor, or supplier company name printed on the invoice header.',
    },
    billNumber: {
      type: 'string',
      description: 'Tax Invoice number or Bill number.',
    },
    billDate: {
      type: 'string',
      description: 'Invoice or bill date normalized to YYYY-MM-DD format, or empty string if missing.',
    },
    poNumber: {
      type: 'string',
      description: 'Purchase Order (PO) number if present on the invoice, otherwise empty string.',
    },
    orderNumber: {
      type: 'string',
      description: 'Order number / Buyer Order No. / Sales Order No. if distinct from PO number, otherwise empty string.',
    },
    items: {
      type: 'array',
      description: 'Line items / spare parts billed on the invoice.',
      items: {
        type: 'object',
        properties: {
          partNumber: {
            type: 'string',
            description: 'Exact alphanumeric spare part number / item code printed in the row. Do NOT confuse HSN/SAC code with part number.',
          },
          description: {
            type: 'string',
            description: 'Short part name or item description.',
          },
          quantity: {
            type: 'number',
            description: 'Billed quantity (positive number).',
          },
          unit: {
            type: 'string',
            description: 'Unit such as PCS, NOS, SET, LTR, KG, MTR.',
          },
          unitRate: {
            type: 'number',
            description: 'Unit rate / price per unit before or after tax (0 if unreadable).',
          },
        },
        required: ['partNumber', 'description', 'quantity', 'unit', 'unitRate'],
      },
    },
  },
  required: ['supplierName', 'billNumber', 'billDate', 'poNumber', 'orderNumber', 'items'],
};

const INVOICE_SYSTEM_INSTRUCTION = `You are an expert OCR extractor for Indian automotive spare-parts purchase invoices (GST Tax Invoices, bills, challans, Tata Motors DMS invoices, and OEM packing lists).
Extract only facts clearly printed on the document.
Rules:
1. supplierName: The seller/vendor/dealer name printed directly above "Authorized signatory" / "Authorized signature" (often starting with "For ..."), or under "Account Name :" on the Gate Pass page (e.g. "2089354-Sv&Pa-Indore-IndMot"). NEVER pick the buyer/customer "Customer Name" / "Bill To" workshop name.
2. billNumber: The "Invoice No" / "Bill No" / "Invoice Ref.".
3. billDate: From "Invoice Date" / "Bill Date", converted to YYYY-MM-DD (Indian invoices usually use DD/MM/YYYY or DD-MM-YYYY or DD-MMM-YYYY). Leave "" if unclear.
4. poNumber: Look for "Customer P.O. No", "PO No", "P.O. No", "Purchase Order" (e.g. "CPPUR-..."). Leave "" if absent.
5. orderNumber: Look for "Job Card/Sales Order No", "Job Card / Order ref", "Order No", "Buyer's Order No", "Ord No" (e.g. "CPOTC-..."). Leave "" if absent. If only one order/PO reference exists, put it in the matching label.
6. items: Extract every spare part / oil / consumable row from the invoice table columns:
   - partNumber: Exact code from the "Part#" / "Part/Job Code" / "Part No" column (strip extra spaces). NEVER put HSN/SAC codes like 8708.99.00, 8708.40.00, 8421, 2710 in partNumber!
   - description: Clean text from the "Particulars" / "Description" column only (omit trailing table columns like "Paid", "N", "Y", "Warranty").
   - quantity: Numeric value from the "Qty" column.
   - unit: Uppercase short unit from "UoM"/"Unit" (PCS, NOS, SET, LTR, KG, etc.; default "PCS" if blank or unclear).
   - unitRate: Numeric price from the item "Rate" / "Unit Price" column (NOT the CGST/SGST tax "Rate %" column; 0 if unreadable).
7. Do NOT invent or guess missing items. Return empty string "" for unknown text fields and empty array [] if no line items are visible.`;

/**
 * Normalizes a data URL (image or PDF) into { mimeType, base64Data, isPdf }.
 */
export function parseInvoiceDataUrl(rawDataUrl) {
  if (typeof rawDataUrl !== 'string' || !rawDataUrl.startsWith('data:')) {
    throw new Error('Invalid invoice attachment format. Expected a base64 data URL.');
  }
  const commaIdx = rawDataUrl.indexOf(',');
  if (commaIdx <= 5) {
    throw new Error('Malformed invoice attachment data URL.');
  }
  const header = rawDataUrl.slice(5, commaIdx).toLowerCase();
  if (!header.includes(';base64')) {
    throw new Error('Invoice attachment must be base64 encoded.');
  }
  const rawMime = header.split(';')[0].trim();
  const base64Data = rawDataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!base64Data) {
    throw new Error('Invoice attachment is empty.');
  }
  if (base64Data.length > MAX_BASE64_LENGTH) {
    throw new Error('Invoice file is too large for automatic scanning (max ~3 MB).');
  }
  if (rawMime === 'application/pdf') {
    return { mimeType: 'application/pdf', base64Data, isPdf: true };
  }
  if (ALLOWED_IMAGE_MIMES.has(rawMime)) {
    const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    return { mimeType: normalizedMime, base64Data, isPdf: false };
  }
  throw new Error('Unsupported invoice format. Upload JPG, PNG, WebP, or PDF.');
}

function cleanText(val, maxLen = 120) {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function normalizeIsoDate(raw) {
  const s = cleanText(raw, 30);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    const yyyy = dmy[3];
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `${yyyy}-${mm}-${dd}`;
    }
  }
  return '';
}

export function sanitizeExtractedInvoice(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items = [];

  for (const row of rawItems.slice(0, 200)) {
    if (!row || typeof row !== 'object') continue;
    const partNumber = cleanText(row.partNumber, 80).toUpperCase();
    const description = cleanText(row.description, 160);
    const rawQty = Number(row.quantity);
    const quantity = Number.isFinite(rawQty) && rawQty > 0 ? Math.round(rawQty * 1000) / 1000 : 1;
    const unit = cleanText(row.unit, 16).toUpperCase() || 'PCS';
    const rawRate = Number(row.unitRate);
    const unitRate =
      Number.isFinite(rawRate) && rawRate > 0 ? Math.round(rawRate * 100) / 100 : undefined;

    if (!partNumber && !description) continue;
    items.push({
      partNumber,
      description: description || partNumber,
      quantity,
      unit,
      unitRate,
    });
  }

  return {
    supplierName: cleanText(obj.supplierName, 140),
    billNumber: cleanText(obj.billNumber, 80),
    billDate: normalizeIsoDate(obj.billDate),
    poNumber: cleanText(obj.poNumber, 80),
    orderNumber: cleanText(obj.orderNumber, 80),
    items,
  };
}

/**
 * Extracts structured invoice header and line items using Gemini Interactions API.
 */
export async function extractInvoiceFromDataUrl({ dataUrl, apiKey }) {
  const trimmedKey = String(apiKey || '').trim();
  if (!trimmedKey) {
    const err = new Error(
      'Invoice auto-scan is unavailable because GEMINI_API_KEY is not configured in server secrets.'
    );
    err.status = 503;
    err.code = 'MISSING_GEMINI_API_KEY';
    throw err;
  }

  const parsed = parseInvoiceDataUrl(dataUrl);
  const ai = new GoogleGenAI({
    apiKey: trimmedKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const mediaBlock = parsed.isPdf
    ? {
        type: 'document',
        mime_type: 'application/pdf',
        data: parsed.base64Data,
      }
    : {
        type: 'image',
        mime_type: parsed.mimeType,
        data: parsed.base64Data,
      };

  const interaction = await ai.interactions.create({
    model: DEFAULT_MODEL,
    system_instruction: INVOICE_SYSTEM_INSTRUCTION,
    input: [
      mediaBlock,
      {
        type: 'text',
        text: 'Read this purchase invoice carefully and return the structured JSON with supplierName, billNumber, billDate, poNumber, orderNumber, and all billed items (partNumber, description, quantity, unit, unitRate).',
      },
    ],
    generation_config: {
      thinking_level: 'low',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: INVOICE_RESPONSE_SCHEMA,
    },
    store: false,
  });

  const jsonText = (interaction.output_text || '').trim();
  if (!jsonText) {
    const err = new Error('Could not read text from this invoice. Please try a clearer photo or PDF.');
    err.status = 422;
    err.code = 'EMPTY_EXTRACTION';
    throw err;
  }

  let parsedJson;
  try {
    parsedJson = JSON.parse(jsonText);
  } catch {
    const err = new Error('Invoice scanner returned an unreadable response. Please retry.');
    err.status = 502;
    err.code = 'INVALID_MODEL_JSON';
    throw err;
  }

  return sanitizeExtractedInvoice(parsedJson);
}
