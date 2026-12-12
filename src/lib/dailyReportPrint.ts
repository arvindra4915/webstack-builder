import { getIstDateIso } from './dateUtils.ts';

export interface DailyReportPrintRow {
  date: string;
  vehicleNumber: string;
  jobCardNumber: string;
  paid: number;
  warranty: number;
  amc: number;
  fms: number;
  grandTotal: number;
}

export interface DailyReportPrintTotals {
  paid: number;
  warranty: number;
  amc: number;
  fms: number;
  grandTotal: number;
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInr(amount: number): string {
  return `₹${(Number(amount) || 0).toLocaleString('en-IN')}`;
}

export function buildDailyReportPrintableHtml(params: {
  reportDate: string;
  rows: DailyReportPrintRow[];
  totals: DailyReportPrintTotals;
  language?: 'en' | 'hi';
}): string {
  const { reportDate, rows, totals, language = 'en' } = params;
  const isHi = language === 'hi';
  const safeDate = escapeHtml(reportDate || getIstDateIso());
  const generatedAt = escapeHtml(new Date().toLocaleString(isHi ? 'hi-IN' : undefined));

  const bodyRows =
    rows.length === 0
      ? `<tr><td colspan="8" style="text-align:center;padding:24px;color:#64748b;">${
          isHi
            ? `दिनांक ${safeDate} के लिए कोई वाहन पार्ट एंट्री दर्ज नहीं है।`
            : `No vehicle part issues recorded for date ${safeDate}.`
        }</td></tr>`
      : rows
          .map(
            (r) => `
        <tr>
          <td class="mono">${escapeHtml(r.date)}</td>
          <td class="mono bold">${escapeHtml(r.vehicleNumber)}</td>
          <td class="mono accent">${escapeHtml(r.jobCardNumber)}</td>
          <td class="mono num paid">${formatInr(r.paid)}</td>
          <td class="mono num">${formatInr(r.warranty)}</td>
          <td class="mono num">${formatInr(r.amc)}</td>
          <td class="mono num">${formatInr(r.fms)}</td>
          <td class="mono num bold accent-dark">${formatInr(r.grandTotal)}</td>
        </tr>`
          )
          .join('');

  return `<!doctype html>
<html lang="${isHi ? 'hi' : 'en'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${isHi ? 'रैकस्टॉक दैनिक वाहन रिपोर्ट' : 'RackStock Daily Vehicle Report'} - ${safeDate}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      background: #ffffff;
    }
    .header {
      text-align: center;
      border-bottom: 2px solid #cbd5e1;
      padding-bottom: 12px;
      margin-bottom: 16px;
    }
    .header h1 {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      color: #0f172a;
    }
    .header p {
      margin: 4px 0 0;
      font-size: 13px;
      color: #475569;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 8px 10px;
      text-align: left;
    }
    th {
      background: #f1f5f9;
      color: #334155;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    tfoot td {
      background: #f1f5f9;
      font-weight: 700;
      border-top: 2px solid #94a3b8;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .num { text-align: right; white-space: nowrap; }
    .bold { font-weight: 700; }
    .paid { color: #047857; }
    .accent { color: #1d4ed8; font-weight: 600; }
    .accent-dark { color: #1e3a8a; }
    .footer-meta {
      margin-top: 14px;
      font-size: 11px;
      color: #64748b;
      display: flex;
      justify-content: space-between;
    }
    .no-print {
      margin-bottom: 14px;
      display: flex;
      justify-content: flex-end;
    }
    .print-btn {
      padding: 8px 16px;
      background: #1d4ed8;
      color: #fff;
      border: 0;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    @media print {
      body { padding: 0; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="no-print">
    <button class="print-btn" onclick="window.print()">${isHi ? 'प्रिंट / PDF सहेजें' : 'Print / Save PDF'}</button>
  </div>
  <div class="header">
    <h1>${isHi ? 'रैकस्टॉक दैनिक वाहन रिपोर्ट' : 'RackStock Daily Vehicle Report'}</h1>
    <p>${isHi ? 'दिनांक:' : 'Date:'} ${safeDate} &bull; ${isHi ? 'वाहन:' : 'Vehicles:'} ${rows.length}</p>
  </div>
  <table>
    <thead>
      <tr>
        <th>${isHi ? 'दिनांक' : 'Date'}</th>
        <th>${isHi ? 'वाहन नंबर' : 'Vehicle Number'}</th>
        <th>${isHi ? 'जॉब कार्ड नंबर' : 'Job Card Number'}</th>
        <th class="num">${isHi ? 'पेड' : 'Paid'}</th>
        <th class="num">${isHi ? 'वारंटी' : 'Warranty'}</th>
        <th class="num">${isHi ? 'एएमसी' : 'AMC'}</th>
        <th class="num">${isHi ? 'एफएमएस' : 'FMS'}</th>
        <th class="num">${isHi ? 'कुल योग' : 'Grand Total'}</th>
      </tr>
    </thead>
    <tbody>
      ${bodyRows}
    </tbody>
    ${
      rows.length > 0
        ? `<tfoot>
      <tr>
        <td colspan="3" class="num">${isHi ? 'कुल' : 'TOTAL'}</td>
        <td class="mono num paid">${formatInr(totals.paid)}</td>
        <td class="mono num">${formatInr(totals.warranty)}</td>
        <td class="mono num">${formatInr(totals.amc)}</td>
        <td class="mono num">${formatInr(totals.fms)}</td>
        <td class="mono num accent-dark">${formatInr(totals.grandTotal)}</td>
      </tr>
    </tfoot>`
        : ''
    }
  </table>
  <div class="footer-meta">
    <span>${isHi ? 'रैकस्टॉक स्पेयर पार्ट्स इन्वेंटरी' : 'RackStock Spare Parts Inventory'}</span>
    <span>${isHi ? 'निर्मित:' : 'Generated:'} ${generatedAt}</span>
  </div>
</body>
</html>`;
}

export function isRunningInsideIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/**
 * Prints clean standalone HTML via a hidden same-origin iframe so ONLY the
 * Daily Report prints (no sidebar/nav/forms). Falls back to window.print().
 */
export function triggerPrintableIframePrint(html: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        window.setTimeout(() => {
          iframe.remove();
        }, 1000);
      };

      iframe.onload = () => {
        try {
          const win = iframe.contentWindow;
          if (!win) {
            cleanup();
            resolve(false);
            return;
          }
          let afterPrintFired = false;
          win.addEventListener(
            'afterprint',
            () => {
              afterPrintFired = true;
              cleanup();
            },
            { once: true }
          );

          const startedAt = Date.now();
          win.focus();
          win.print();
          const elapsed = Date.now() - startedAt;

          // If the host iframe sandbox blocks print(), win.print() returns in <15ms
          // and never fires afterprint.
          window.setTimeout(() => {
            cleanup();
            resolve(afterPrintFired || elapsed > 50 || !isRunningInsideIframe());
          }, 300);
        } catch {
          cleanup();
          resolve(false);
        }
      };

      document.body.appendChild(iframe);
      const doc = iframe.contentDocument;
      if (doc) {
        doc.open();
        doc.write(html);
        doc.close();
      } else {
        iframe.srcdoc = html;
      }
    } catch {
      try {
        window.print();
        resolve(true);
      } catch {
        resolve(false);
      }
    }
  });
}

export function downloadPrintableReportHtml(html: string, reportDate: string): void {
  const safeDate = (reportDate || getIstDateIso()).replace(/[^0-9-]/g, '');
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `RackStock_Daily_Report_${safeDate}.html`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
