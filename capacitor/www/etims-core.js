/* Shared PawaTax Local SDK fiscal contract.
 * Supports all 5 KRA/PawaTax tax codes (A, B, C, D, E) and item classification codes.
 * No fiscal identifiers or QR codes are fabricated here — all signing happens in PawaTaxLocal.exe.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OraforgeEtimsCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TAX_CODES = [
    { code: 'A', name: 'Exempt', rate: 0, label: 'A — Exempt (0%)', supported: true },
    { code: 'B', name: '16% VAT', rate: 16, label: 'B — 16% VAT (included)', supported: true },
    { code: 'C', name: 'Zero-rated', rate: 0, label: 'C — Zero-rated (0%)', supported: true },
    { code: 'D', name: 'Non-VAT', rate: 0, label: 'D — Non-VAT (0%)', supported: true },
    { code: 'E', name: '8% VAT', rate: 8, label: 'E — 8% VAT (included)', supported: true },
  ];

  const BROAD_CLASSIFICATION_DEFAULTS = [
    { code: '99010000', name: 'General Goods' },
    { code: '99020000', name: 'General Services' },
    { code: '99030000', name: 'Goods or Services' },
  ];

  const TAX_CODE_MAP = Object.fromEntries(TAX_CODES.map((entry) => [entry.code, entry]));

  const escape = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  function text(value, max = 240) {
    const result = String(value ?? '').trim();
    if (result.length > max || /[\u0000-\u001f]/.test(result)) {
      throw Error('Invalid invoice field.');
    }
    return result;
  }

  function cents(value) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw Error('Invoice amounts must be non-negative integer cents.');
    }
    return value;
  }

  function normalizeTaxCode(code, fallback = 'D') {
    const upper = String(code ?? '').trim().toUpperCase();
    if (TAX_CODE_MAP[upper]) return upper;
    if (code === undefined || code === null || code === '') {
      const fb = String(fallback ?? 'D').trim().toUpperCase();
      if (TAX_CODE_MAP[fb]) return fb;
    }
    throw Error('Select a valid KRA tax classification (A, B, C, D, or E).');
  }

  function taxInfo(code) {
    return TAX_CODE_MAP[normalizeTaxCode(code, 'D')];
  }

  function taxRateForCode(code) {
    return taxInfo(code).rate;
  }

  function taxCodeForRate(rate, fallback = 'D') {
    const n = Number(rate);
    if (n === 16) return 'B';
    if (n === 8) return 'E';
    if (n === 0) {
      const fb = String(fallback || 'D').trim().toUpperCase();
      return ['A', 'C', 'D'].includes(fb) ? fb : 'D';
    }
    return normalizeTaxCode(fallback, 'D');
  }

  function taxOptionsMarkup(selectedCode = 'D', codes = TAX_CODES) {
    const active = normalizeTaxCode(selectedCode, 'D');
    return (Array.isArray(codes) && codes.length ? codes : TAX_CODES)
      .filter((row) => row.supported !== false && TAX_CODE_MAP[String(row.code || '').toUpperCase()])
      .map((row) => {
        const code = String(row.code).toUpperCase();
        const fallback = TAX_CODE_MAP[code];
        const rate = Number.isFinite(Number(row.rate)) ? Number(row.rate) : fallback.rate;
        const name = row.name || fallback.name;
        const suffix = rate > 0 ? `${rate}% included` : '0%';
        return `<option value="${escape(code)}" ${active === code ? 'selected' : ''}>${escape(`${code} — ${name} (${suffix})`)}</option>`;
      })
      .join('');
  }

  function customer(input = {}) {
    const rawPin = text(input.pin || input.customer_kra_pin, 30).toUpperCase();
    const pin = rawPin || 'NA';
    if (pin !== 'NA' && !/^[A-Z]\d{9}[A-Z]$/.test(pin)) {
      throw Error('Enter a valid customer KRA PIN (e.g. A012345678Z) or choose Walk-In.');
    }
    const email = text(input.email || input.customer_email, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw Error('Enter a valid customer email.');
    }
    const name = text(input.name || input.customer_name, 100) || 'Walk-In Customer';
    const address = text(input.address || input.billing_address || input.customer_billing_address, 240);
    const phone = text(input.phone || input.customer_phone, 40);
    return {
      pin,
      name,
      phone,
      email,
      address,
      billing_address: address,
    };
  }

  function mapPaymentMethod(method) {
    const norm = String(method || 'cash').trim().toLowerCase();
    if (norm === 'cash') return 'cash';
    if (norm === 'mpesa' || norm === 'm-pesa' || norm === 'mobile_money') return 'mobile_money';
    if (norm === 'card' || norm === 'debit_card') return 'debit_card';
    if (norm === 'credit') return 'credit';
    if (norm === 'cash/credit') return 'cash/credit';
    if (norm === 'cheque' || norm === 'bank_check') return 'bank_check';
    return 'other';
  }

  function allocateFixedDiscountCents(lineTotals, totalDiscountCents) {
    const totalGross = lineTotals.reduce((s, v) => s + v, 0);
    if (!totalDiscountCents || totalGross <= 0) return lineTotals.map(() => 0);
    const capped = Math.min(totalDiscountCents, totalGross);
    const shares = lineTotals.map((gross) => Math.floor((capped * gross) / totalGross));
    let remainder = capped - shares.reduce((s, v) => s + v, 0);
    // Distribute rounding cents to lines with available headroom, largest first.
    const order = lineTotals
      .map((gross, idx) => ({ idx, gross }))
      .sort((a, b) => b.gross - a.gross);
    for (const entry of order) {
      if (remainder <= 0) break;
      const room = lineTotals[entry.idx] - shares[entry.idx];
      if (room > 0) {
        const give = Math.min(room, remainder);
        shares[entry.idx] += give;
        remainder -= give;
      }
    }
    return shares;
  }

  function sanitizeIdempotencyKey(raw) {
    return String(raw || '')
      .replace(/[^A-Za-z0-9_.:-]/g, '-')
      .slice(0, 128);
  }

  function buildPawaTaxInvoice(order, details = {}, options = {}) {
    if (!order || order.status !== 'paid' || order.is_quote || order.order_type === 'quote') {
      throw Error('Only completed paid sales can be invoiced.');
    }
    const receiptNo = text(order.ticket_no, 100);
    if (!receiptNo) throw Error('Missing POS receipt number.');

    const rawItems = Array.isArray(order.items) ? order.items : [];
    if (!rawItems.length) throw Error('The sale has no items.');
    if (rawItems.length > 500) throw Error('An invoice can contain at most 500 items.');

    const products = Array.isArray(options.products) ? options.products : [];
    const saleTaxCode = normalizeTaxCode(
      options.tax_code || order.tax_code || taxCodeForRate(order.tax_rate, options.default_tax_code || 'D'),
      options.default_tax_code || 'D'
    );
    const defaultClassCode = String(
      options.classification_code || order.etims_classification_code || ''
    ).trim();
    if (defaultClassCode && !/^[A-Za-z0-9]{1,10}$/.test(defaultClassCode)) {
      throw Error('KRA item classification code must be 1 to 10 letters or digits.');
    }

    const buyer = customer({
      name: details.name ?? order.etims_customer?.name ?? order.customer_name,
      pin: details.pin ?? order.etims_customer?.pin ?? order.customer_kra_pin,
      phone: details.phone ?? order.etims_customer?.phone ?? order.customer_phone,
      email: details.email ?? order.etims_customer?.email ?? order.customer_email,
      address: details.address ?? details.billing_address ?? order.etims_customer?.address ?? order.etims_customer?.billing_address ?? order.customer_billing_address,
    });

    const discountType = order.discount_type || 'fixed';
    const discountValue = Number(order.discount_value || 0);
    const discountCents = Math.max(0, Number(order.discount_cents || 0));
    const usePercentDiscount = discountType === 'percent' && Number.isFinite(discountValue) && discountValue > 0;

    const lineTotals = rawItems.map((item) => {
      const qty = Number(item.qty);
      const unitCents = cents(Number(item.unit_price_cents));
      const lineCents = cents(Number(item.line_total_cents));
      if (!Number.isFinite(qty) || qty <= 0 || !item.name || Math.round(qty * unitCents) !== lineCents) {
        throw Error('Sale line amounts do not reconcile.');
      }
      return lineCents;
    });

    const fixedAllocations = !usePercentDiscount && discountCents > 0
      ? allocateFixedDiscountCents(lineTotals, discountCents)
      : rawItems.map(() => 0);

    const items = rawItems.map((item, idx) => {
      const product = products.find((p) => Number(p.id) === Number(item.menu_item_id));
      const itemCode = text(
        item.item_code || item.sku || product?.sku || `ITEM-${item.menu_item_id || idx + 1}`,
        100
      );
      const itemName = text(
        item.variant_info ? `${item.name} (${item.variant_info})` : item.name,
        200
      );
      const qty = Number(Number(item.qty).toFixed(6));
      const unitPrice = Number((Number(item.unit_price_cents) / 100).toFixed(2));
      const itemTaxCode = normalizeTaxCode(item.tax_code || product?.tax_code || saleTaxCode, saleTaxCode);
      const line = {
        item_code: itemCode,
        name: itemName,
        quantity: qty,
        unit_price: unitPrice,
        tax_code: itemTaxCode,
      };
      const cls = String(item.classification_code || product?.classification_code || defaultClassCode).trim();
      if (cls) {
        if (!/^[A-Za-z0-9]{1,10}$/.test(cls)) {
          throw Error(`Invalid KRA classification code "${cls}" on ${itemName}.`);
        }
        line.classification_code = cls;
      }
      if (usePercentDiscount) {
        line.discount_rate = Number(Math.min(100, Math.max(0, discountValue)).toFixed(4));
      } else if (fixedAllocations[idx] > 0) {
        line.discount_amount = Number((fixedAllocations[idx] / 100).toFixed(2));
      }
      return line;
    });

    return {
      external_id: receiptNo,
      currency: 'KES',
      customer: {
        pin: buyer.pin,
        name: buyer.name,
        phone: buyer.phone,
        email: buyer.email,
        address: buyer.address,
      },
      items,
      payment_method: mapPaymentMethod(order.payment_method),
    };
  }

  function qr(value) {
    if (!value) return '';
    const str = String(value);
    if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(str) && str.length < 1_000_000) {
      return str;
    }
    try {
      const url = new URL(str);
      if (url.protocol === 'https:' && (url.hostname === 'kra.go.ke' || url.hostname.endsWith('.kra.go.ke'))) {
        return url.href;
      }
    } catch (_) {}
    return '';
  }

  function fiscalFromPawaTax(response, fallbackTaxCode = '') {
    const inv = response?.invoice || response?.data || response || {};
    const branch = response?.branch || {};
    const invoiceNo = text(inv.invoice_number || inv.cu_invoice_number || '', 160);
    if (!invoiceNo) throw Error('PawaTax Local did not return a fiscal invoice number.');

    const signature = text(inv.receipt_signature || '', 160);
    const sdcId = text(branch.sdc_id || inv.sdc_id || inv.scu_id || '', 160);
    const createdAt = inv.created_at
      ? (typeof inv.created_at === 'number'
        ? new Date(inv.created_at * 1000).toLocaleString('en-GB')
        : String(inv.created_at))
      : new Date().toLocaleString('en-GB');

    return {
      source: 'pawatax_local',
      pawatax_invoice_id: String(inv.id || ''),
      cu_invoice_number: invoiceNo,
      invoice_number: invoiceNo,
      scu_id: sdcId,
      sdc_id: sdcId,
      receipt_signature: signature,
      invoice_date: createdAt,
      qr_image: qr(response?.qr_image || ''),
      qr_url: String(response?.qr_url || inv.qr_url || ''),
      environment: String(inv.environment || branch.environment || ''),
      kra_status: String(inv.kra_status || 'pending_submission'),
      local_issuance_status: 'issued',
      tax_code: fallbackTaxCode || '',
      tot_amt: inv.tot_amt ?? null,
      tax_amt: inv.tax_amt ?? null,
      replayed: Boolean(response?.replayed),
    };
  }

  function receipt(record) {
    if (!record) return '';
    const f = record.fiscal;

    if (!f?.cu_invoice_number) {
      if (record.status === 'failed' || record.helper_error) {
        return `<section class="receipt-etims receipt-etims-error">
          <p><strong>KRA eTIMS (PawaTax Local)</strong></p>
          <p class="etims-error-text">${escape(record.helper_error || 'Invoice signing did not complete yet.')}</p>
          <small style="color:var(--muted,#64748b);font-size:11px;">Your POS payment is saved. Use Retry KRA Invoice below once PawaTax Local is ready.</small>
        </section>`;
      }
      const stateMsg = record.helper_state
        ? record.helper_state.replaceAll('_', ' ')
        : 'Signing locally with PawaTax Local…';
      return `<section class="receipt-etims">
        <div class="etims-progress-container">
          <div class="etims-progress-status">
            <span class="etims-spinner"></span>
            <span>Signing KRA invoice with PawaTax Local…</span>
          </div>
          <div class="etims-progress-bar">
            <div class="etims-progress-bar-fill"></div>
          </div>
          <small style="color:var(--muted,#64748b);font-size:11px;">${escape(stateMsg)}</small>
        </div>
      </section>`;
    }

    const taxCodeLabel = f.tax_code && TAX_CODE_MAP[f.tax_code] ? TAX_CODE_MAP[f.tax_code].label : f.tax_code;
    const rows = [
      ['CU / Fiscal Invoice', f.cu_invoice_number],
      ['SDC / SCU ID', f.scu_id || f.sdc_id],
      ['Receipt Signature', f.receipt_signature],
      ['Tax Classification', taxCodeLabel],
      ['Invoice Date', f.invoice_date],
    ];
    const envBadge = f.environment === 'sandbox' ? ' · Sandbox' : '';
    const qrSrc = qr(f.qr_image);
    const sourceLine = f.source === 'pawatax_local'
      ? '<p class="receipt-etims-foot">Signed by PawaTax Local · KRA upload handled by PawaTax Desktop</p>'
      : f.source === 'manual'
        ? '<p class="receipt-etims-foot">Manually recorded KRA invoice</p>'
        : '';

    return `<section class="receipt-etims">
      <p><strong>KRA eTIMS Tax Invoice</strong>${escape(envBadge)}</p>
      ${rows
        .filter(([, v]) => Boolean(v))
        .map(([k, v]) => `<div class="receipt-line"><span>${escape(k)}</span><span>${escape(v)}</span></div>`)
        .join('')}
      ${sourceLine}
      ${qrSrc
        ? `<img class="receipt-kra-qr" alt="Official KRA QR code" src="${escape(qrSrc)}">`
        : '<p class="receipt-etims-foot">Official QR image unavailable. View this invoice in PawaTax Desktop.</p>'}
    </section>`;
  }

  return {
    TAX_CODES,
    TAX_CODE_MAP,
    BROAD_CLASSIFICATION_DEFAULTS,
    escape,
    text,
    cents,
    normalizeTaxCode,
    taxInfo,
    taxRateForCode,
    taxCodeForRate,
    taxOptionsMarkup,
    customer,
    mapPaymentMethod,
    allocateFixedDiscountCents,
    sanitizeIdempotencyKey,
    buildPawaTaxInvoice,
    fiscalFromPawaTax,
    qr,
    receipt,
  };
});
