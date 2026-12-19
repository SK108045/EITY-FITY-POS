/* POS frontend integration for the PawaTax Windows Local SDK (127.0.0.1:17500 via /api/pawatax/*).
 * Handles:
 *  - POS Sale box inline KRA invoice toggle + tax classification (A-E) + Walk-In/Registered buyer fields
 *  - Checkout modal prefill & post-payment local offline signing + QR retrieval
 *  - Safe idempotent retries & recovery for interrupted signing operations
 *  - Settings card for API key, port, default tax classification, and optional default KRA item classification code
 * KRA transmission (Sync to KRA) is intentionally NOT exposed here — handled exclusively by PawaTax Desktop.
 */
(() => {
  'use strict';

  const core = window.OraforgeEtimsCore;
  const ledgerKey = 'oraforge:etims:v1';
  const scope = () =>
    window.OraforgeShops?.activeShopId() ||
    localStorage.getItem('pos_active_business_type') ||
    'retail';
  const identity = (order, shop = scope()) =>
    JSON.stringify([shop, Number(order.id), String(order.ticket_no)]);
  const now = () => new Date().toISOString();

  let cachedStatus = null;
  let statusFetchedAt = 0;
  let cachedTaxCodes = core.TAX_CODES;
  const STATUS_CACHE_MS = 12000;

  async function db() {
    await window.OraforgeDBReady;
    if (!window.OraforgeDB?.update) {
      throw Error('POS database bridge is unavailable for saving KRA invoice records.');
    }
    return window.OraforgeDB;
  }

  async function ledger() {
    return (await db()).get(ledgerKey, {});
  }

  async function updateLedger(fn) {
    const value = await (await db()).update(ledgerKey, fn, {});
    window.dispatchEvent(new CustomEvent('oraforge-etims-changed'));
    window.OraforgeAutoBackup?.check?.();
    return value;
  }

  async function request(route, options = {}) {
    const { method = 'GET', body, idempotencyKey } = options;
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    const response = await fetch('/api/pawatax' + route, {
      method,
      headers,
      cache: 'no-store',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(result.error || `PawaTax Local request failed (${response.status}).`);
      err.status = response.status;
      err.code = result.code || `HTTP_${response.status}`;
      err.request_id = result.request_id || null;
      throw err;
    }
    return result;
  }

  async function getConfig() {
    return request('/config');
  }

  async function saveConfig(patch) {
    const saved = await request('/config', { method: 'POST', body: patch });
    cachedStatus = null;
    statusFetchedAt = 0;
    return saved;
  }

  async function getStatus(force = false) {
    const age = Date.now() - statusFetchedAt;
    if (!force && cachedStatus && age < STATUS_CACHE_MS) {
      return cachedStatus;
    }
    try {
      cachedStatus = await request('/status');
      statusFetchedAt = Date.now();
    } catch (err) {
      cachedStatus = {
        configured: false,
        reachable: false,
        paired: false,
        port: 17500,
        default_tax_code: 'B',
        default_classification_code: '',
        error: err.message,
      };
      statusFetchedAt = Date.now();
    }
    return cachedStatus;
  }

  async function getTaxCodes(force = false) {
    if (!force && Array.isArray(cachedTaxCodes) && cachedTaxCodes.length >= 5) {
      return cachedTaxCodes;
    }
    try {
      const ref = await request('/reference/tax-codes');
      if (Array.isArray(ref?.codes) && ref.codes.length) {
        cachedTaxCodes = ref.codes;
      }
    } catch (_) {}
    return cachedTaxCodes;
  }

  async function searchClassifications(q = '', limit = 40) {
    const qs = new URLSearchParams({ q: String(q || ''), limit: String(limit) }).toString();
    return request('/reference/item-classifications?' + qs);
  }

  function defaultDraft(order = null, settings = {}, status = cachedStatus) {
    const fallbackCode =
      order?.tax_code ||
      status?.default_tax_code ||
      core.taxCodeForRate(
        settings?.tax_rate_confirmed === true ? Number(settings.tax_rate) : 0,
        'D'
      );
    const savedCustomer = order?.etims_customer || {};
    const existingPin = String(savedCustomer.pin || order?.customer_kra_pin || '').trim().toUpperCase();
    const isRegistered = Boolean(existingPin && existingPin !== 'NA');
    return {
      enabled: Boolean(order?.etims_requested),
      customerType: isRegistered ? 'registered' : 'walkin',
      taxCode: core.normalizeTaxCode(fallbackCode, 'D'),
      classificationCode: String(order?.etims_classification_code || status?.default_classification_code || ''),
      name: isRegistered ? (savedCustomer.name || order?.customer_name || '') : '',
      pin: isRegistered ? existingPin : '',
      phone: savedCustomer.phone || order?.customer_phone || '',
      email: savedCustomer.email || order?.customer_email || '',
      address: savedCustomer.address || savedCustomer.billing_address || order?.customer_billing_address || '',
    };
  }

  function statusBadgeHtml(status) {
    if (!status) {
      return '<span class="ptx-pill ptx-pill-muted">Checking SDK…</span>';
    }
    if (!status.configured) {
      return '<span class="ptx-pill ptx-pill-warn" title="Open Settings to connect PawaTax Desktop">Connect SDK</span>';
    }
    if (!status.reachable) {
      return `<span class="ptx-pill ptx-pill-err" title="${core.escape(status.error || 'PawaTaxLocal.exe is not running')}">SDK Offline</span>`;
    }
    if (!status.paired) {
      return '<span class="ptx-pill ptx-pill-warn" title="Activate PawaTaxLocal.exe first">Not Activated</span>';
    }
    if (!status.settings_complete) {
      return '<span class="ptx-pill ptx-pill-warn" title="Set Default Tax Code and Item Classification Code in Settings">Set Tax & Class</span>';
    }
    const env = status.branch?.environment === 'sandbox' ? 'Sandbox' : 'Live';
    return `<span class="ptx-pill ptx-pill-ok" title="PawaTax Local connected on port ${core.escape(status.port)}">SDK Ready · ${env}</span>`;
  }

  function saleBoxMarkup(draft, status = cachedStatus) {
    const e = core.escape;
    const isReg = draft.customerType === 'registered';
    return `
      <div class="ptx-sale-box" id="ptxSaleBox">
        <div class="ptx-sale-box-head">
          <label class="ptx-sale-toggle">
            <input type="checkbox" id="saleGenerateKra" ${draft.enabled ? 'checked' : ''}>
            <span>KRA Invoice (PawaTax)</span>
          </label>
          <span class="ptx-status-slot" id="ptxSaleStatus">${statusBadgeHtml(status)}</span>
        </div>
        <div class="ptx-sale-fields" id="ptxSaleFields" ${draft.enabled ? '' : 'hidden'}>
          <div class="ptx-sale-row">
            <label for="saleKraTaxCode">Tax Classification</label>
            <select id="saleKraTaxCode" class="field ptx-compact-field">
              ${core.taxOptionsMarkup(draft.taxCode, cachedTaxCodes)}
            </select>
          </div>
          <div class="ptx-buyer-switch">
            <label><input type="radio" name="saleKraBuyerType" value="walkin" ${!isReg ? 'checked' : ''}> Walk-In (NA)</label>
            <label><input type="radio" name="saleKraBuyerType" value="registered" ${isReg ? 'checked' : ''}> Registered PIN</label>
          </div>
          <div class="ptx-reg-inputs" id="ptxSaleRegFields" ${isReg ? '' : 'hidden'}>
            <input type="text" id="saleKraBuyerName" class="field ptx-compact-field" maxlength="100" placeholder="Buyer / business name *" value="${e(draft.name)}">
            <input type="text" id="saleKraBuyerPin" class="field ptx-compact-field" maxlength="11" autocapitalize="characters" placeholder="Buyer KRA PIN * (e.g. A012345678Z)" value="${e(draft.pin)}">
          </div>
          ${status && !status.configured
            ? '<p class="ptx-sale-hint">Connect your PawaTax Desktop API key in <a href="/settings" data-ptx-settings-link>Settings</a> to issue KRA invoices.</p>'
            : status && status.reachable && status.paired && !status.settings_complete
              ? '<p class="ptx-sale-hint">Set your required Default Tax Code and Default Item Classification in <a href="/settings" data-ptx-settings-link>Settings</a>.</p>'
              : status && !status.reachable
                ? `<p class="ptx-sale-hint ptx-sale-hint-err">${e(status.error || 'Start PawaTaxLocal.exe to sign KRA invoices.')}</p>`
                : ''}
        </div>
      </div>
    `;
  }

  function checkoutMarkup(draft = null) {
    const e = core.escape;
    const state = draft || defaultDraft();
    const isReg = state.customerType === 'registered';
    return `<fieldset class="etims-checkout">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <label style="display:flex;align-items:center;gap:8px;font-weight:700;cursor:pointer;margin:0;">
          <input type="checkbox" id="generateEtims" ${state.enabled ? 'checked' : ''}> Generate KRA Invoice (PawaTax Local)
        </label>
        <span id="checkoutPtxStatus">${statusBadgeHtml(cachedStatus)}</span>
      </div>
      <div id="etimsCustomerOptions" ${state.enabled ? '' : 'hidden'} style="margin-top:12px;">
        <label style="display:block;margin-bottom:6px;font-weight:600;font-size:12px;">Customer Option</label>
        <div class="etims-cust-type-group" style="display:flex;gap:16px;margin-bottom:10px;">
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:600;margin:0;">
            <input type="radio" name="etimsCustomerType" id="etimsTypeWalkIn" value="walkin" ${!isReg ? 'checked' : ''}> Walk-In
          </label>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-weight:600;margin:0;">
            <input type="radio" name="etimsCustomerType" id="etimsTypeRegistered" value="registered" ${isReg ? 'checked' : ''}> Registered
          </label>
        </div>
        <div id="etimsWalkInNotice" ${isReg ? 'hidden' : ''} style="padding:8px 12px;background:var(--card,#f3f4f6);border:1px solid var(--line,#e5e7eb);border-radius:6px;margin-bottom:10px;font-size:12px;color:var(--muted,#4b5563);">
          ⚡ Customer: <strong>Walk-In Customer</strong> · PIN: <strong>NA</strong>
        </div>
        <div id="etimsCustomerFields" ${isReg ? '' : 'hidden'}>
          <label>Buyer name *<input id="etimsName" class="field" type="text" maxlength="100" autocomplete="name" placeholder="Customer or business name" value="${e(state.name)}"></label>
          <label>Buyer KRA PIN *<input id="etimsPin" class="field" maxlength="11" autocapitalize="characters" placeholder="e.g. A012345678Z" value="${e(state.pin)}"></label>
          <details style="margin-top:8px;">
            <summary style="cursor:pointer;font-size:12px;">Optional buyer details</summary>
            <label>Phone<input id="etimsPhone" class="field" type="tel" maxlength="40" autocomplete="tel" value="${e(state.phone)}"></label>
            <label>Email<input id="etimsEmail" class="field" type="email" maxlength="120" autocomplete="email" value="${e(state.email)}"></label>
            <label>Address<input id="etimsAddress" class="field" maxlength="240" value="${e(state.address)}"></label>
          </details>
        </div>
        <details style="margin-top:8px;">
          <summary style="cursor:pointer;font-size:12px;">Item Classification override (uses Settings default if blank)</summary>
          <label>Classification code
            <input id="etimsClassCode" class="field" maxlength="10" placeholder="e.g. 50202306" value="${e(state.classificationCode)}">
          </label>
        </details>
      </div>
    </fieldset>`;
  }

  async function beforePayment(order, settings, buyer, paymentMethod, products, taxCode) {
    // Validate buyer and tax classification locally first.
    const validBuyer = core.customer(buyer || {});
    const validTaxCode = core.normalizeTaxCode(taxCode || order?.tax_code || 'D', 'D');
    const st = await getStatus(true);
    if (!st.configured) {
      throw Error('PawaTax Desktop API key is not connected. Open Settings -> PawaTax Local SDK.');
    }
    if (!st.reachable) {
      throw Error(st.error || `PawaTax Local service is not running on 127.0.0.1:${st.port || 17500}.`);
    }
    if (!st.paired) {
      throw Error('PawaTax Local is not activated yet. Activate it in PawaTax Desktop before issuing KRA invoices.');
    }
    if (!st.settings_complete) {
      throw Error('Set your Default Tax Code (A-E) and Default Item Classification Code in Settings -> PawaTax Local SDK first.');
    }
    return {
      buyer: validBuyer,
      tax_code: validTaxCode,
      branch: st.branch || null,
    };
  }

  async function get(order) {
    return (await ledger())[identity(order)] || null;
  }

  async function list() {
    return Object.values(await ledger())
      .filter((r) => r.shop_id === scope())
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  }

  async function attach(orders) {
    try {
      const records = await ledger();
      return orders.map((order) =>
        records[identity(order)] ? { ...order, etims: records[identity(order)] } : order
      );
    } catch (error) {
      console.warn('KRA invoice details unavailable:', error.message);
      return orders;
    }
  }

  async function issueForOrder(order, options = {}) {
    const shop = order.etims_shop_id || scope();
    const id = identity(order, shop);
    const existing = (await ledger())[id];
    if (existing?.status === 'generated' && existing?.fiscal?.cu_invoice_number) {
      return existing;
    }

    const products = options.products || (await (await db()).get(`shop:${shop}:items`, []));
    const status = await getStatus(false);
    const taxCode = core.normalizeTaxCode(
      options.tax_code || order.tax_code || core.taxCodeForRate(order.tax_rate, status?.default_tax_code || 'D'),
      status?.default_tax_code || 'D'
    );
    const classCode = options.classification_code ?? order.etims_classification_code ?? status?.default_classification_code ?? '';
    const payload = core.buildPawaTaxInvoice(order, options.customer || order.etims_customer || {}, {
      products,
      tax_code: taxCode,
      classification_code: classCode,
      default_tax_code: status?.default_tax_code || 'D',
    });

    const idemKey = core.sanitizeIdempotencyKey(`pos-${shop}-${order.id}-${order.ticket_no}`);

    // Persist pending ledger entry before hitting PawaTax Local so crashes/reloads retain intent.
    await updateLedger((rows) => {
      rows[id] = {
        ...(rows[id] || {}),
        id,
        shop_id: shop,
        sale_id: Number(order.id),
        receipt_no: String(order.ticket_no),
        provider: 'pawatax_local',
        tax_code: taxCode,
        idempotency_key: idemKey,
        payload,
        snapshot: {
          total_cents: Number(order.total_cents || 0),
          tax_code: taxCode,
          customer: payload.customer,
        },
        status: 'pending',
        helper_state: 'signing',
        helper_error: '',
        created_at: rows[id]?.created_at || now(),
        updated_at: now(),
      };
      return rows;
    });

    try {
      const response = await request('/invoices', {
        method: 'POST',
        body: payload,
        idempotencyKey: idemKey,
      });
      const fiscal = core.fiscalFromPawaTax(response, taxCode);
      const updated = await updateLedger((rows) => {
        rows[id] = {
          ...(rows[id] || {}),
          status: 'generated',
          helper_state: 'signed',
          helper_error: '',
          request_id: response.request_id || null,
          fiscal,
          updated_at: now(),
        };
        return rows;
      });
      return updated[id];
    } catch (err) {
      await updateLedger((rows) => {
        rows[id] = {
          ...(rows[id] || {}),
          status: 'failed',
          helper_state: 'failed',
          helper_error: err.message,
          helper_error_code: err.code || 'PAWATAX_ERROR',
          request_id: err.request_id || rows[id]?.request_id || null,
          updated_at: now(),
        };
        return rows;
      });
      throw err;
    }
  }

  async function recoverOrder(order) {
    const shop = order.etims_shop_id || scope();
    const id = identity(order, shop);
    const existing = (await ledger())[id];

    // Check by external_id first to see if PawaTax Local already signed or has a recoverable request.
    try {
      const found = await request(
        `/invoices/by-reference?external_id=${encodeURIComponent(order.ticket_no)}&include_qr=1`
      );
      if (found?.invoice?.invoice_number) {
        const fiscal = core.fiscalFromPawaTax(found, existing?.tax_code || order.tax_code || '');
        const rows = await updateLedger((all) => {
          all[id] = {
            ...(all[id] || { id, shop_id: shop, sale_id: Number(order.id), receipt_no: String(order.ticket_no), created_at: now() }),
            status: 'generated',
            helper_state: 'signed',
            helper_error: '',
            fiscal,
            updated_at: now(),
          };
          return all;
        });
        return rows[id];
      }
      const reqId = found?.data?.request_id || found?.request_id || existing?.request_id;
      if (reqId && found?.data?.state === 'processing') {
        const recovered = await request(`/requests/${encodeURIComponent(reqId)}/recover`, { method: 'POST', body: {} });
        if (recovered?.invoice?.invoice_number) {
          const fiscal = core.fiscalFromPawaTax(recovered, existing?.tax_code || order.tax_code || '');
          const rows = await updateLedger((all) => {
            all[id] = {
              ...(all[id] || { id, shop_id: shop, sale_id: Number(order.id), receipt_no: String(order.ticket_no), created_at: now() }),
              status: 'generated',
              helper_state: 'signed',
              helper_error: '',
              fiscal,
              updated_at: now(),
            };
            return all;
          });
          return rows[id];
        }
      }
    } catch (_) {
      // Not found in PawaTax Local yet -> safe to issue with the same idempotency key.
    }

    return issueForOrder(order);
  }

  async function afterPayment(order, settings = {}, products = null) {
    if (!order?.etims_requested) return null;
    try {
      return await issueForOrder(order, {
        products,
        tax_code: order.tax_code,
        classification_code: order.etims_classification_code,
        customer: order.etims_customer,
      });
    } catch (error) {
      console.warn('PawaTax Local signing error after payment:', error.message);
      return null;
    }
  }

  async function refreshReceipt() {
    const overlay = document.getElementById('receiptModal');
    if (!overlay?.dataset.etimsId) return;
    const record = (await ledger())[overlay.dataset.etimsId];
    const target = overlay.querySelector('[data-etims-receipt]');
    if (target) target.innerHTML = core.receipt(record);

    const requested = overlay.dataset.etimsRequested === 'true' || Boolean(record);
    if (!requested) return;

    const fiscal = record?.fiscal;
    const signed = Boolean(record?.status === 'generated' && fiscal?.cu_invoice_number);
    const failed = Boolean(record?.status === 'failed');

    overlay.dataset.etimsConfirmed = String(signed);
    overlay.dataset.etimsFailed = String(failed);

    const printBtn = overlay.querySelector('#receiptPrintBtn');
    if (printBtn) {
      if (signed) {
        printBtn.disabled = false;
        printBtn.textContent = 'Print final KRA receipt';
        printBtn.title = 'Official KRA fiscal invoice signed by PawaTax Local.';
        if (overlay.dataset.etimsAutoPrint === 'true') {
          overlay.dataset.etimsAutoPrint = 'done';
          setTimeout(() => { if (overlay.isConnected) printBtn.click(); }, 0);
        }
      } else if (failed) {
        printBtn.disabled = false;
        printBtn.textContent = 'Print POS Receipt (No KRA yet)';
        printBtn.title = 'KRA signing failed. You can retry KRA Invoice or print the standard POS receipt.';
      } else {
        printBtn.disabled = true;
        printBtn.textContent = 'Signing KRA invoice…';
      }
    }

    const manageBtn = overlay.querySelector('.etims-manage-receipt');
    if (manageBtn) {
      manageBtn.textContent = signed
        ? 'KRA Invoice Details'
        : failed
          ? 'Retry KRA Invoice'
          : 'Generate KRA Invoice';
    }
  }

  function mountReceipt(overlay, order) {
    overlay.dataset.etimsId = identity(order);
    overlay.dataset.etimsRequested = String(Boolean(order.etims_requested || order.etims?.status));
    if (overlay.dataset.etimsRequested === 'true') {
      const button = overlay.querySelector('#receiptPrintBtn');
      if (button) {
        button.disabled = true;
        button.textContent = 'Signing KRA invoice…';
      }
    }
    overlay.etimsReady = refreshReceipt().catch((error) => {
      const target = overlay.querySelector('[data-etims-receipt]');
      if (order.etims_requested && target) {
        target.textContent = 'KRA invoice details unavailable.';
      }
      console.warn(error);
    });
    if (order.status === 'paid') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'etims-manage-receipt';
      button.textContent = order.etims_requested ? 'KRA Invoice Status' : 'Generate KRA Invoice';
      button.onclick = () => manage(order).catch((error) => window.alert(error.message));
      overlay.querySelector('.receipt-modal')?.append(button);
    }
  }

  async function manage(order) {
    const existing = await get(order);
    const e = core.escape;
    const status = await getStatus(true);
    await getTaxCodes();

    if (existing?.status === 'generated' && existing?.fiscal?.cu_invoice_number) {
      const f = existing.fiscal;
      const overlay = document.createElement('div');
      overlay.className = 'qty-popup-overlay etims-dialog-overlay';
      overlay.innerHTML = `<section class="qty-popup etims-dialog">
        <h3>KRA Invoice · ${e(existing.receipt_no)}</h3>
        <div class="ptx-kv-list">
          <div><span>Fiscal Invoice</span><strong>${e(f.cu_invoice_number)}</strong></div>
          ${f.scu_id ? `<div><span>SDC ID</span><strong>${e(f.scu_id)}</strong></div>` : ''}
          ${f.receipt_signature ? `<div><span>Signature</span><strong>${e(f.receipt_signature)}</strong></div>` : ''}
          ${f.tax_code ? `<div><span>Tax Code</span><strong>${e(core.taxInfo(f.tax_code).label)}</strong></div>` : ''}
          ${f.environment ? `<div><span>Environment</span><strong>${e(f.environment)}</strong></div>` : ''}
        </div>
        <p style="margin-top:10px;">Signed locally by PawaTax Local. Upload to KRA is handled by PawaTax Desktop.</p>
        <div class="qty-popup-actions"><button type="button" class="primary" data-close>Close</button></div>
      </section>`;
      document.body.append(overlay);
      overlay.querySelector('[data-close]').onclick = () => overlay.remove();
      return;
    }

    if (existing && (existing.status === 'failed' || existing.status === 'pending')) {
      const overlay = document.createElement('div');
      overlay.className = 'qty-popup-overlay etims-dialog-overlay';
      overlay.innerHTML = `<section class="qty-popup etims-dialog">
        <h3>Retry KRA Invoice · ${e(existing.receipt_no)}</h3>
        <p>${e(existing.helper_error || 'This sale has not received its KRA fiscal signature yet.')}</p>
        <p>Retrying uses the exact same sale reference (<strong>${e(order.ticket_no)}</strong>) so PawaTax Local will never duplicate fiscal numbers.</p>
        <p data-msg role="status" style="color:var(--danger,#dc2626);font-weight:600;"></p>
        <div class="qty-popup-actions">
          <button type="button" class="ghost" data-close>Close</button>
          <button type="button" class="primary" data-retry>Retry with PawaTax Local</button>
        </div>
      </section>`;
      document.body.append(overlay);
      overlay.querySelector('[data-close]').onclick = () => overlay.remove();
      const retryBtn = overlay.querySelector('[data-retry]');
      retryBtn.onclick = async () => {
        retryBtn.disabled = true;
        retryBtn.textContent = 'Signing…';
        try {
          await recoverOrder(order);
          overlay.remove();
        } catch (err) {
          overlay.querySelector('[data-msg]').textContent = err.message;
          retryBtn.disabled = false;
          retryBtn.textContent = 'Retry with PawaTax Local';
        }
      };
      return;
    }

    // Paid sale not yet invoiced -> prompt for tax code & buyer details, then sign via PawaTax Local.
    const draft = defaultDraft(order, {}, status);
    draft.enabled = true;
    const overlay = document.createElement('div');
    overlay.className = 'qty-popup-overlay etims-dialog-overlay';
    overlay.innerHTML = `<form class="qty-popup etims-dialog">
      <h3>Generate KRA Invoice</h3>
      <p>POS Receipt <strong>${e(order.ticket_no)}</strong> · KES ${(Number(order.total_cents || 0) / 100).toFixed(2)}</p>
      <label>Tax Classification
        <select id="retroTaxCode" class="field">${core.taxOptionsMarkup(draft.taxCode, cachedTaxCodes)}</select>
      </label>
      ${checkoutMarkup(draft)}
      <p data-msg role="status" style="color:var(--danger,#dc2626);font-weight:600;"></p>
      <div class="qty-popup-actions">
        <button type="button" class="ghost" data-cancel>Cancel</button>
        <button type="submit" class="primary">Sign with PawaTax Local</button>
      </div>
    </form>`;
    document.body.append(overlay);
    // Always enabled in this dialog.
    const toggle = overlay.querySelector('#generateEtims');
    if (toggle) { toggle.checked = true; toggle.disabled = true; }
    overlay.querySelector('#etimsCustomerOptions').hidden = false;

    const walkInRadio = overlay.querySelector('#etimsTypeWalkIn');
    const regRadio = overlay.querySelector('#etimsTypeRegistered');
    const walkInNotice = overlay.querySelector('#etimsWalkInNotice');
    const custFields = overlay.querySelector('#etimsCustomerFields');
    const syncBuyerMode = () => {
      const isWalkIn = walkInRadio.checked;
      walkInNotice.hidden = !isWalkIn;
      custFields.hidden = isWalkIn;
    };
    walkInRadio.onchange = syncBuyerMode;
    regRadio.onchange = syncBuyerMode;
    syncBuyerMode();

    overlay.querySelector('[data-cancel]').onclick = () => overlay.remove();
    overlay.querySelector('form').onsubmit = async (event) => {
      event.preventDefault();
      const submitBtn = event.target.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Signing…';
      try {
        const isWalkIn = walkInRadio.checked;
        const buyer = core.customer({
          name: isWalkIn ? 'Walk-In Customer' : overlay.querySelector('#etimsName').value.trim(),
          pin: isWalkIn ? 'NA' : overlay.querySelector('#etimsPin').value.trim().toUpperCase(),
          phone: isWalkIn ? '' : overlay.querySelector('#etimsPhone').value.trim(),
          email: isWalkIn ? '' : overlay.querySelector('#etimsEmail').value.trim(),
          address: isWalkIn ? '' : overlay.querySelector('#etimsAddress').value.trim(),
        });
        if (!isWalkIn && (!overlay.querySelector('#etimsName').value.trim() || !overlay.querySelector('#etimsPin').value.trim())) {
          throw Error('Enter the buyer name and KRA PIN for a registered customer.');
        }
        const taxCode = overlay.querySelector('#retroTaxCode').value;
        const classCode = overlay.querySelector('#etimsClassCode')?.value.trim() || '';
        const shop = scope();
        const products = await (await db()).get(`shop:${shop}:items`, []);
        await beforePayment(order, {}, buyer, order.payment_method, products, taxCode);
        await issueForOrder({ ...order, etims_shop_id: shop }, {
          customer: buyer,
          tax_code: taxCode,
          classification_code: classCode,
          products,
        });
        overlay.remove();
      } catch (err) {
        overlay.querySelector('[data-msg]').textContent = err.message;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign with PawaTax Local';
      }
    };
  }

  async function mountSettingsCard(container) {
    if (!container) return;
    const e = core.escape;
    const card = document.createElement('section');
    card.className = 'settings-section ptx-settings-card';
    card.style.cssText = 'background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:24px; margin-bottom:24px;';
    card.innerHTML = `<div class="section-title" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:14px;">
        <div style="display:flex;align-items:center;gap:10px;">
          <span style="font-size:22px;">🧾</span>
          <div>
            <h3 style="margin:0;font-size:18px;color:var(--ink);font-weight:700;">PawaTax Local SDK (KRA eTIMS)</h3>
            <span style="font-size:13px;color:var(--muted);">Connect to your already-configured PawaTax Desktop app (port auto-detected) and set your required default tax & item classification.</span>
          </div>
        </div>
        <span id="ptxSettingsBadge">${statusBadgeHtml(cachedStatus)}</span>
      </div>
      <form id="ptxSettingsForm">
        <div class="form-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;">
          <div class="form-group">
            <label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;color:var(--muted);">PawaTax Desktop API Key *</label>
            <input class="field" id="ptxApiKey" type="password" autocomplete="off" placeholder="Paste branch API key from PawaTax Desktop" style="width:100%;">
            <small id="ptxApiKeyHint" style="display:block;margin-top:4px;font-size:12px;color:var(--muted);">Loading…</small>
          </div>
          <div class="form-group">
            <label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;color:var(--muted);">Default KRA Tax Code (A–E) *</label>
            <select class="field" id="ptxDefaultTaxCode" required style="width:100%;">
              <option value="">Select default tax code…</option>
              ${core.taxOptionsMarkup('', cachedTaxCodes)}
            </select>
            <small style="display:block;margin-top:4px;font-size:12px;color:var(--muted);">Required. All 5 tax codes (A, B, C, D, E) can still be switched per sale.</small>
          </div>
          <div class="form-group" style="grid-column: 1 / -1;">
            <label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;color:var(--muted);">Default KRA Item Classification (Default category) *</label>
            <div class="ptx-quick-class-grid" id="ptxQuickClassGrid" role="group" aria-label="Global default KRA categories">
              ${(core.BROAD_CLASSIFICATION_DEFAULTS || [
                { code: '99010000', name: 'General Goods' },
                { code: '99020000', name: 'General Services' },
                { code: '99030000', name: 'Goods or Services' },
              ]).map((item) => `
                <button type="button" class="ptx-quick-class-card" data-quick-class="${e(item.code)}" aria-pressed="false">
                  <span class="ptx-quick-class-name">${e(item.name)}</span>
                  <span class="ptx-quick-class-code">${e(item.code)}</span>
                </button>
              `).join('')}
            </div>
            <div style="display:flex;gap:6px;margin-top:8px;">
              <input class="field" id="ptxDefaultClassCode" maxlength="10" required placeholder="Select a default category above or enter/search a specific KRA code" style="flex:1;">
              <button type="button" class="secondary" id="ptxSearchClassBtn" style="white-space:nowrap;">Lookup</button>
            </div>
            <small style="display:block;margin-top:4px;font-size:12px;color:var(--muted);">Required. Pick one of the 3 global defaults above (just like PawaTax web), or click Lookup to search specific KRA categories.</small>
          </div>
        </div>
        <div id="ptxClassLookupBox" hidden style="margin-top:14px;padding:12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);">
          <div style="display:flex;gap:8px;margin-bottom:8px;">
            <input class="field" id="ptxClassQuery" placeholder="Search KRA item classification by name or code (e.g. bread, paint, cement)…" style="flex:1;">
            <button type="button" class="secondary" id="ptxClassSearchGo">Search</button>
            <button type="button" class="ghost" id="ptxClassSearchClose">Close</button>
          </div>
          <div id="ptxClassResults" style="max-height:180px;overflow:auto;font-size:12px;"></div>
        </div>
        <div id="ptxConnectionDetails" style="margin-top:14px;font-size:13px;color:var(--muted);"></div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:18px;padding-top:16px;border-top:1px solid var(--line);">
          <button type="button" class="secondary" id="ptxTestBtn" style="padding:10px 16px;font-weight:600;">Test Connection</button>
          <button type="submit" class="primary" id="ptxSaveBtn" style="padding:10px 20px;font-weight:700;">Save PawaTax Settings</button>
          <button type="button" class="ghost" id="ptxClearKeyBtn" style="padding:10px 14px;color:var(--danger,#dc2626);">Disconnect</button>
        </div>
        <p style="margin:12px 0 0;font-size:12px;color:var(--muted);">Port is auto-detected from PawaTax Local (default 17500). Uploading signed invoices to KRA is handled directly inside the PawaTax Desktop app.</p>
      </form>`;
    container.append(card);

    const badge = card.querySelector('#ptxSettingsBadge');
    const details = card.querySelector('#ptxConnectionDetails');
    const apiKeyInput = card.querySelector('#ptxApiKey');
    const apiKeyHint = card.querySelector('#ptxApiKeyHint');
    const taxSelect = card.querySelector('#ptxDefaultTaxCode');
    const classInput = card.querySelector('#ptxDefaultClassCode');
    const quickCards = [...card.querySelectorAll('[data-quick-class]')];

    const syncQuickClassHighlight = () => {
      const current = classInput.value.trim();
      quickCards.forEach((btn) => {
        const active = btn.dataset.quickClass === current;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    };

    quickCards.forEach((btn) => {
      btn.onclick = () => {
        classInput.value = btn.dataset.quickClass;
        syncQuickClassHighlight();
      };
    });
    classInput.addEventListener('input', syncQuickClassHighlight);

    const renderStatusDetails = (st) => {
      badge.innerHTML = statusBadgeHtml(st);
      if (!st) return;
      if (st.reachable && st.paired) {
        const b = st.branch || {};
        const missingNote = st.settings_complete
          ? ''
          : '<br><span style="color:#92400e;font-weight:600;">Action required: set Default KRA Tax Code and Default Item Classification Code above, then click Save.</span>';
        details.innerHTML = `<div class="ptx-status-panel ${st.settings_complete ? 'ptx-status-ok' : 'ptx-status-warn'}">
          <strong>Connected to PawaTax Desktop</strong> (auto-detected port ${e(st.port)})<br>
          ${b.tin ? `TIN: <strong>${e(b.tin)}</strong>` : ''}
          ${b.branch_id ? ` · Branch: <strong>${e(b.branch_id)}</strong>` : ''}
          ${b.sdc_id ? ` · SDC: <strong>${e(b.sdc_id)}</strong>` : ''}
          ${b.environment ? ` · Mode: <strong>${e(b.environment.toUpperCase())}</strong>` : ''}
          ${st.status?.release_version ? ` · v${e(st.status.release_version)}` : ''}
          ${missingNote}
        </div>`;
      } else if (st.reachable && !st.paired) {
        details.innerHTML = `<div class="ptx-status-panel ptx-status-warn">PawaTax Desktop is running on port ${e(st.port)}, but it is not activated yet. Activate it in PawaTax Desktop first.</div>`;
      } else if (!st.configured) {
        details.innerHTML = `<div class="ptx-status-panel">Paste your PawaTax API key and click <strong>Test Connection</strong> to connect to PawaTax Desktop.</div>`;
      } else {
        details.innerHTML = `<div class="ptx-status-panel ptx-status-err">${e(st.error || 'Could not reach PawaTax Desktop.')}</div>`;
      }
    };

    const connectTypedKeyIfPresent = async () => {
      const typed = apiKeyInput.value.trim();
      if (!typed) return;
      const saved = await saveConfig({ api_key: typed, connect_only: true });
      apiKeyInput.value = '';
      apiKeyHint.textContent = saved.configured
        ? `Connected key: ${saved.api_key_masked} (auto-port ${saved.port})`
        : 'No API key connected yet.';
    };

    const load = async () => {
      try {
        const [cfg, codes] = await Promise.all([getConfig(), getTaxCodes(true)]);
        const currentTax = cfg.default_tax_code || '';
        taxSelect.innerHTML =
          `<option value="" ${!currentTax ? 'selected' : ''}>Select default tax code…</option>` +
          (currentTax
            ? core.taxOptionsMarkup(currentTax, codes)
            : codes.map((c) => {
                const suffix = Number(c.rate) > 0 ? `${c.rate}% included` : '0%';
                return `<option value="${e(c.code)}">${e(`${c.code} — ${c.name} (${suffix})`)}</option>`;
              }).join(''));
        classInput.value = cfg.default_classification_code || '';
        syncQuickClassHighlight();
        apiKeyHint.textContent = cfg.configured
          ? `Connected key: ${cfg.api_key_masked} (auto-port ${cfg.port})${cfg.env_override ? ' · env override' : ''}`
          : `Not connected yet (auto-port ${cfg.port}).`;
        const st = await getStatus(true);
        renderStatusDetails(st);
      } catch (err) {
        apiKeyHint.textContent = err.message;
      }
    };

    card.querySelector('#ptxSettingsForm').onsubmit = async (ev) => {
      ev.preventDefault();
      const btn = card.querySelector('#ptxSaveBtn');
      btn.disabled = true;
      btn.textContent = 'Saving…';
      try {
        if (!taxSelect.value) {
          throw Error('Please select a Default KRA Tax Code (A–E).');
        }
        if (!classInput.value.trim()) {
          throw Error('Please select a default category or enter a KRA Item Classification Code.');
        }
        const patch = {
          default_tax_code: taxSelect.value,
          default_classification_code: classInput.value.trim(),
        };
        if (apiKeyInput.value.trim()) patch.api_key = apiKeyInput.value.trim();
        const saved = await saveConfig(patch);
        apiKeyInput.value = '';
        apiKeyHint.textContent = saved.configured
          ? `Connected key: ${saved.api_key_masked} (auto-port ${saved.port})`
          : 'Not connected yet.';
        const st = await getStatus(true);
        renderStatusDetails(st);
        if (typeof window.toast === 'function') window.toast('PawaTax Local settings saved.', 'success');
      } catch (err) {
        details.innerHTML = `<div class="ptx-status-panel ptx-status-err">${e(err.message)}</div>`;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save PawaTax Settings';
      }
    };

    card.querySelector('#ptxTestBtn').onclick = async () => {
      const btn = card.querySelector('#ptxTestBtn');
      btn.disabled = true;
      btn.textContent = 'Testing…';
      try {
        await connectTypedKeyIfPresent();
        const st = await getStatus(true);
        renderStatusDetails(st);
      } catch (err) {
        details.innerHTML = `<div class="ptx-status-panel ptx-status-err">${e(err.message)}</div>`;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Test Connection';
      }
    };

    card.querySelector('#ptxClearKeyBtn').onclick = async () => {
      if (!window.confirm('Disconnect PawaTax Desktop API key from this POS?')) return;
      await saveConfig({ clear_api_key: true });
      apiKeyInput.value = '';
      await load();
    };

    // Live KRA Item Classification search
    const lookupBox = card.querySelector('#ptxClassLookupBox');
    const classQuery = card.querySelector('#ptxClassQuery');
    const classResults = card.querySelector('#ptxClassResults');
    const runClassSearch = async () => {
      classResults.textContent = 'Searching PawaTax Desktop classifications…';
      try {
        await connectTypedKeyIfPresent();
        const res = await searchClassifications(classQuery.value.trim(), 40);
        const rows = res?.data || res?.items || res?.results || [];
        if (!rows.length) {
          classResults.textContent = 'No matching classifications found.';
          return;
        }
        classResults.innerHTML = rows
          .map((row) => {
            const code = row.code || row.ITEM_CLS_CD || '';
            const name = row.name || row.ITEM_CLS_NM || '';
            return `<button type="button" class="ptx-class-option" data-code="${e(code)}"><strong>${e(code)}</strong> — ${e(name)}</button>`;
          })
          .join('');
        classResults.querySelectorAll('.ptx-class-option').forEach((btn) => {
          btn.onclick = () => {
            classInput.value = btn.dataset.code;
            syncQuickClassHighlight();
            lookupBox.hidden = true;
          };
        });
      } catch (err) {
        classResults.textContent = err.message;
      }
    };
    card.querySelector('#ptxSearchClassBtn').onclick = async () => {
      lookupBox.hidden = !lookupBox.hidden;
      if (!lookupBox.hidden) {
        classQuery.focus();
        runClassSearch();
      }
    };
    card.querySelector('#ptxClassSearchClose').onclick = () => { lookupBox.hidden = true; };
    card.querySelector('#ptxClassSearchGo').onclick = runClassSearch;
    classQuery.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); runClassSearch(); }
    });

    await load();
  }

  window.addEventListener('oraforge-etims-changed', () => {
    refreshReceipt().catch(console.warn);
  });

  const api = {
    scope,
    identity,
    getConfig,
    saveConfig,
    getStatus,
    getTaxCodes,
    searchClassifications,
    defaultDraft,
    statusBadgeHtml,
    saleBoxMarkup,
    checkoutMarkup,
    beforePayment,
    afterPayment,
    issueForOrder,
    recoverOrder,
    get,
    list,
    attach,
    mountReceipt,
    manage,
    mountSettingsCard,
  };

  window.OraforgeEtims = api;
  window.PawaTaxPOS = api;
})();
