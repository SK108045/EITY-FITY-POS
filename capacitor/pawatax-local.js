/* Same-origin local POS proxy to the PawaTax Windows Local SDK (auto-detected from PawaTax runtime settings, default 127.0.0.1:17500).
 * Keeps the PawaTax API key and required fiscal defaults (tax code A-E & item classification code) on disk outside the browser,
 * strips browser Origin headers, and sends explicit Content-Length as required by PawaTaxLocal.exe.
 * KRA transmission (sync) is intentionally not exposed here — PawaTax Desktop handles it.
 */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_PORT = 17500;
const VALID_TAX_CODES = new Set(['A', 'B', 'C', 'D', 'E']);

const FALLBACK_TAX_CODES = {
  version: 2,
  price_basis: 'tax_inclusive',
  codes: [
    { code: 'A', name: 'Exempt', rate: 0, supported: true },
    { code: 'B', name: '16% VAT', rate: 16, supported: true },
    { code: 'C', name: 'Zero-rated', rate: 0, supported: true },
    { code: 'D', name: 'Non-VAT', rate: 0, supported: true },
    { code: 'E', name: '8% VAT', rate: 8, supported: true },
  ],
};

function defaultDataDir() {
  if (process.env.POS_DATA_DIR) return path.resolve(process.env.POS_DATA_DIR);
  if (process.platform === 'win32') {
    return path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
      'OraforgePOS'
    );
  }
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'OraforgePOS');
}

function configPath() {
  return path.join(defaultDataDir(), 'pawatax-local.json');
}

function runtimeSettingsPath() {
  if (process.env.PAWATAX_RUNTIME_JSON) return path.resolve(process.env.PAWATAX_RUNTIME_JSON);
  if (process.platform === 'win32') {
    const programData = process.env.PROGRAMDATA || 'C:\\ProgramData';
    return path.join(programData, 'PawaTax', 'local-runtime.json');
  }
  return '';
}

function normalizePort(value, fallback = DEFAULT_PORT) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw Object.assign(new Error('PawaTax Local port must be a whole number between 1 and 65535.'), { status: 422 });
  }
  return parsed;
}

function detectPawaTaxPort(storedPort) {
  if (process.env.PAWATAX_LOCAL_PORT) {
    return normalizePort(process.env.PAWATAX_LOCAL_PORT, DEFAULT_PORT);
  }
  const rtPath = runtimeSettingsPath();
  if (rtPath) {
    try {
      const raw = fs.readFileSync(rtPath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.port !== undefined) {
        return normalizePort(parsed.port, DEFAULT_PORT);
      }
    } catch (_) {}
  }
  if (storedPort !== undefined && storedPort !== null && storedPort !== '') {
    try {
      return normalizePort(storedPort, DEFAULT_PORT);
    } catch (_) {}
  }
  return DEFAULT_PORT;
}

function normalizeTaxCode(value, { required = false } = {}) {
  const raw = value === undefined || value === null ? '' : String(value).trim().toUpperCase();
  if (!raw) {
    if (required) {
      throw Object.assign(new Error('Default KRA tax classification (A, B, C, D, or E) must be set.'), { status: 422 });
    }
    return '';
  }
  if (!VALID_TAX_CODES.has(raw)) {
    throw Object.assign(new Error('Default tax code must be one of A, B, C, D, or E.'), { status: 422 });
  }
  return raw;
}

function normalizeClassificationCode(value, { required = false } = {}) {
  const cleaned = value === undefined || value === null ? '' : String(value).trim();
  if (!cleaned) {
    if (required) {
      throw Object.assign(new Error('Default KRA item classification code must be set.'), { status: 422 });
    }
    return '';
  }
  if (!/^[A-Za-z0-9]{1,10}$/.test(cleaned)) {
    throw Object.assign(new Error('Item classification code must be 1 to 10 letters or digits.'), { status: 422 });
  }
  return cleaned;
}

function readStoredConfig() {
  let stored = {};
  try {
    const raw = fs.readFileSync(configPath(), 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') stored = parsed;
  } catch (_) {}

  const port = detectPawaTaxPort(stored.port);

  let defaultTaxCode = '';
  try {
    defaultTaxCode = normalizeTaxCode(stored.default_tax_code);
  } catch (_) {
    defaultTaxCode = '';
  }

  let defaultClassification = '';
  try {
    defaultClassification = normalizeClassificationCode(stored.default_classification_code);
  } catch (_) {
    defaultClassification = '';
  }

  const apiKey = String(process.env.PAWATAX_LOCAL_API_KEY ?? stored.api_key ?? '').trim();

  return {
    api_key: apiKey,
    port,
    default_tax_code: defaultTaxCode,
    default_classification_code: defaultClassification,
    env_override: Boolean(process.env.PAWATAX_LOCAL_API_KEY || process.env.PAWATAX_LOCAL_PORT),
  };
}

function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '••••' + key.slice(-2);
  return key.slice(0, 4) + '••••••' + key.slice(-4);
}

function isSettingsComplete(cfg) {
  return Boolean(cfg.api_key && cfg.default_tax_code && cfg.default_classification_code);
}

function publicConfig(cfg = readStoredConfig()) {
  return {
    configured: Boolean(cfg.api_key),
    settings_complete: isSettingsComplete(cfg),
    api_key_masked: maskKey(cfg.api_key),
    port: cfg.port,
    default_tax_code: cfg.default_tax_code,
    default_classification_code: cfg.default_classification_code,
    env_override: Boolean(cfg.env_override),
  };
}

function writeStoredConfig(patch = {}) {
  const current = readStoredConfig();
  const next = {
    api_key: current.api_key,
    default_tax_code: current.default_tax_code,
    default_classification_code: current.default_classification_code,
  };

  if (patch.clear_api_key === true) {
    next.api_key = '';
  } else if (typeof patch.api_key === 'string' && patch.api_key.trim()) {
    const trimmed = patch.api_key.trim();
    if (trimmed.length > 512 || /[\r\n\u0000-\u001f]/.test(trimmed)) {
      throw Object.assign(new Error('Invalid PawaTax API key format.'), { status: 422 });
    }
    next.api_key = trimmed;
  }

  // Allow connecting the API key first so live classification lookup works before final save.
  const connectOnly = patch.connect_only === true || patch.clear_api_key === true;

  if (patch.default_tax_code !== undefined) {
    next.default_tax_code = normalizeTaxCode(patch.default_tax_code, { required: !connectOnly });
  } else if (!connectOnly) {
    next.default_tax_code = normalizeTaxCode(next.default_tax_code, { required: true });
  }

  if (patch.default_classification_code !== undefined) {
    next.default_classification_code = normalizeClassificationCode(
      patch.default_classification_code,
      { required: !connectOnly }
    );
  } else if (!connectOnly) {
    next.default_classification_code = normalizeClassificationCode(
      next.default_classification_code,
      { required: true }
    );
  }

  if (!connectOnly && !next.api_key) {
    throw Object.assign(new Error('PawaTax Branch API key is required.'), { status: 422 });
  }

  if (patch.port !== undefined && patch.port !== null && patch.port !== '') {
    next.port = normalizePort(patch.port, DEFAULT_PORT);
  }

  const target = configPath();
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, target);
  try { fs.chmodSync(target, 0o600); } catch (_) {}

  return publicConfig(readStoredConfig());
}

function isLocalRequest(req) {
  const remote = req.socket?.remoteAddress || '';
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) return false;
  const host = String(req.headers.host || '').toLowerCase();
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (req.headers.origin) {
    try {
      const origin = new URL(req.headers.origin);
      if (origin.protocol !== 'http:' || origin.host.toLowerCase() !== host) return false;
    } catch (_) {
      return false;
    }
  }
  return true;
}

function readJsonBody(req, limit = 1_048_576) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request payload exceeds 1 MiB limit.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(Object.assign(new Error('Expected a JSON object.'), { status: 400 }));
        }
        resolve(parsed);
      } catch (_) {
        reject(Object.assign(new Error('Invalid JSON payload.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function callUpstream(cfg, route, options = {}) {
  const {
    method = 'GET',
    body,
    idempotencyKey,
    binary = false,
    timeout = 30000,
  } = options;

  return new Promise((resolve, reject) => {
    if (!cfg.api_key) {
      return reject(Object.assign(
        new Error('PawaTax API key is not configured. Open Settings -> PawaTax Local SDK to connect.'),
        { status: 400, code: 'PAWATAX_NOT_CONFIGURED' }
      ));
    }

    const raw = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = {
      Host: `127.0.0.1:${cfg.port}`,
      'X-API-Key': cfg.api_key,
      Accept: binary ? 'image/png' : 'application/json',
      Connection: 'close',
    };
    if (raw !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(raw.length);
    }
    if (idempotencyKey) {
      headers['Idempotency-Key'] = String(idempotencyKey);
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: cfg.port,
        path: route,
        method,
        headers,
        timeout,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        const maxBytes = 4 * 1024 * 1024;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy(Object.assign(new Error('PawaTax Local response exceeded size limit.'), { status: 502 }));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const statusCode = res.statusCode || 500;
          if (binary) {
            if (statusCode >= 400) {
              let message = `PawaTax Local returned HTTP ${statusCode}.`;
              let code = `PAWATAX_HTTP_${statusCode}`;
              try {
                const parsed = JSON.parse(buf.toString('utf8'));
                if (parsed?.error?.message) message = parsed.error.message;
                if (parsed?.error?.code) code = parsed.error.code;
              } catch (_) {}
              return reject(Object.assign(new Error(message), { status: statusCode, code }));
            }
            return resolve({ status: statusCode, buffer: buf, contentType: res.headers['content-type'] || 'image/png' });
          }

          let parsed = null;
          try {
            parsed = buf.length ? JSON.parse(buf.toString('utf8')) : {};
          } catch (_) {
            if (statusCode >= 400) {
              return reject(Object.assign(new Error(`PawaTax Local returned HTTP ${statusCode}.`), { status: statusCode, code: `PAWATAX_HTTP_${statusCode}` }));
            }
            return reject(Object.assign(new Error('PawaTax Local returned invalid JSON.'), { status: 502, code: 'PAWATAX_INVALID_RESPONSE' }));
          }

          if (statusCode >= 400) {
            const errObj = parsed?.error || {};
            const err = new Error(errObj.message || parsed?.message || `PawaTax Local request failed (${statusCode}).`);
            err.status = statusCode;
            err.code = errObj.code || `PAWATAX_HTTP_${statusCode}`;
            err.request_id = parsed?.request_id || res.headers['x-request-id'] || null;
            return reject(err);
          }

          resolve({
            status: statusCode,
            data: parsed,
            requestId: res.headers['x-request-id'] || parsed?.request_id || null,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(Object.assign(
        new Error(`PawaTax Local on 127.0.0.1:${cfg.port} timed out. Check the sale before retrying.`),
        { status: 504, code: 'PAWATAX_TIMEOUT' }
      ));
    });

    req.on('error', (err) => {
      if (err.code === 'ECONNREFUSED' || err.code === 'EHOSTUNREACH' || err.code === 'ECONNRESET') {
        return reject(Object.assign(
          new Error(`PawaTax Local service is not reachable on 127.0.0.1:${cfg.port}. Make sure PawaTaxLocal.exe is running.`),
          { status: 503, code: 'PAWATAX_UNREACHABLE' }
        ));
      }
      reject(Object.assign(err, { status: err.status || 503, code: err.code || 'PAWATAX_ERROR' }));
    });

    if (raw !== null) req.write(raw);
    req.end();
  });
}

async function fetchInvoiceExtras(cfg, invoiceId) {
  let qrImage = '';
  let qrUrl = '';
  let branch = null;

  if (invoiceId) {
    try {
      const qrRes = await callUpstream(cfg, `/v1/invoices/${encodeURIComponent(invoiceId)}/qr`, {
        method: 'GET',
        binary: true,
        timeout: 8000,
      });
      if (qrRes.buffer && qrRes.buffer.length > 0) {
        const mime = (qrRes.contentType || 'image/png').split(';')[0].trim();
        qrImage = `data:${mime};base64,${qrRes.buffer.toString('base64')}`;
      }
    } catch (_) {}

    try {
      const recRes = await callUpstream(cfg, `/v1/invoices/${encodeURIComponent(invoiceId)}/receipt`, {
        method: 'GET',
        timeout: 5000,
      });
      qrUrl = recRes.data?.data?.qr_url || '';
    } catch (_) {}
  }

  try {
    const branchRes = await callUpstream(cfg, '/v1/branch', { method: 'GET', timeout: 5000 });
    branch = branchRes.data?.data || branchRes.data || null;
  } catch (_) {}

  return { qr_image: qrImage, qr_url: qrUrl, branch };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function handle(req, res) {
  if (!isLocalRequest(req)) {
    return sendJson(res, 403, { error: 'PawaTax Local requests must come from this local POS window.' });
  }

  const parsedUrl = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const route = parsedUrl.pathname.replace(/^\/api\/pawatax/, '') || '/';

  try {
    // 1. Config read/write
    if (route === '/config') {
      if (req.method === 'GET') {
        return sendJson(res, 200, publicConfig());
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, writeStoredConfig(body));
      }
      return sendJson(res, 405, { error: 'Method not allowed.' });
    }

    const cfg = readStoredConfig();

    // 2. Live status & branch check
    if (route === '/status' && req.method === 'GET') {
      if (!cfg.api_key) {
        return sendJson(res, 200, {
          configured: false,
          settings_complete: false,
          reachable: false,
          paired: false,
          port: cfg.port,
          default_tax_code: cfg.default_tax_code,
          default_classification_code: cfg.default_classification_code,
          error: 'Connect your PawaTax Desktop API key in Settings -> PawaTax Local SDK.',
        });
      }
      try {
        const statusRes = await callUpstream(cfg, '/v1/status', { method: 'GET', timeout: 4000 });
        const statusData = statusRes.data?.data || statusRes.data || {};
        let branch = null;
        if (statusData.paired) {
          try {
            const branchRes = await callUpstream(cfg, '/v1/branch', { method: 'GET', timeout: 4000 });
            branch = branchRes.data?.data || branchRes.data || null;
          } catch (_) {}
        }
        return sendJson(res, 200, {
          configured: true,
          settings_complete: isSettingsComplete(cfg),
          reachable: true,
          paired: Boolean(statusData.paired),
          port: cfg.port,
          default_tax_code: cfg.default_tax_code,
          default_classification_code: cfg.default_classification_code,
          status: statusData,
          branch,
        });
      } catch (err) {
        return sendJson(res, 200, {
          configured: true,
          settings_complete: isSettingsComplete(cfg),
          reachable: false,
          paired: false,
          port: cfg.port,
          default_tax_code: cfg.default_tax_code,
          default_classification_code: cfg.default_classification_code,
          error: err.message,
          code: err.code || 'PAWATAX_UNREACHABLE',
        });
      }
    }

    // 3. Tax codes reference (always returns all 5 KRA tax codes A-E, live when connected)
    if (route === '/reference/tax-codes' && req.method === 'GET') {
      if (cfg.api_key) {
        try {
          const refRes = await callUpstream(cfg, '/v1/reference/tax-codes', { method: 'GET', timeout: 4000 });
          if (refRes.data && Array.isArray(refRes.data.codes) && refRes.data.codes.length) {
            return sendJson(res, 200, refRes.data);
          }
        } catch (_) {}
      }
      return sendJson(res, 200, FALLBACK_TAX_CODES);
    }

    // 4. Item classifications reference search
    if (route === '/reference/item-classifications' && req.method === 'GET') {
      const q = parsedUrl.searchParams.get('q') || '';
      const limit = parsedUrl.searchParams.get('limit') || '50';
      const offset = parsedUrl.searchParams.get('offset') || '0';
      const qs = new URLSearchParams({ q, limit, offset }).toString();
      const refRes = await callUpstream(cfg, `/v1/reference/item-classifications?${qs}`, {
        method: 'GET',
        timeout: 6000,
      });
      return sendJson(res, 200, refRes.data);
    }

    // 5. Issue a local fiscal invoice (offline-capable) and fetch QR + branch metadata
    if (route === '/invoices' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const idempotencyKey = req.headers['idempotency-key'] || undefined;

      if (!cfg.default_tax_code || !cfg.default_classification_code) {
        return sendJson(res, 422, {
          error: 'Set your Default Tax Code (A-E) and Default Item Classification Code in Settings -> PawaTax Local SDK before issuing KRA invoices.',
          code: 'PAWATAX_SETTINGS_INCOMPLETE',
        });
      }

      // Apply required defaults to any item missing tax_code or classification_code.
      if (Array.isArray(body.items)) {
        body.items = body.items.map((item) => {
          if (!item || typeof item !== 'object') return item;
          return {
            ...item,
            tax_code: item.tax_code || cfg.default_tax_code,
            classification_code: item.classification_code || cfg.default_classification_code,
          };
        });
      }

      const created = await callUpstream(cfg, '/v1/invoices', {
        method: 'POST',
        body,
        idempotencyKey,
        timeout: 30000,
      });

      const payload = created.data || {};
      const invoice = payload.data || payload;
      const extras = await fetchInvoiceExtras(cfg, invoice?.id);

      return sendJson(res, created.status || 201, {
        ok: true,
        invoice,
        qr_image: extras.qr_image,
        qr_url: extras.qr_url || invoice?.qr_url || '',
        branch: extras.branch,
        request_id: payload.request_id || created.requestId || null,
        replayed: Boolean(payload.replayed),
      });
    }

    // 6. Lookup an invoice operation by POS external_id (for safe recovery)
    if (route === '/invoices/by-reference' && req.method === 'GET') {
      const externalId = parsedUrl.searchParams.get('external_id') || '';
      if (!externalId.trim()) {
        return sendJson(res, 400, { error: 'external_id query parameter is required.' });
      }
      const lookup = await callUpstream(
        cfg,
        `/v1/invoices/by-reference?external_id=${encodeURIComponent(externalId.trim())}`,
        { method: 'GET', timeout: 8000 }
      );
      const data = lookup.data || {};
      const invoice = data.data?.invoice || data.invoice || (data.data?.id ? data.data : null);
      if (parsedUrl.searchParams.get('include_qr') === '1' && invoice?.id) {
        const extras = await fetchInvoiceExtras(cfg, invoice.id);
        return sendJson(res, 200, { ...data, invoice, ...extras });
      }
      return sendJson(res, 200, data);
    }

    // 7. Recover an interrupted local signing request
    const recoverMatch = /^\/requests\/([^/]+)\/recover$/.exec(route);
    if (recoverMatch && req.method === 'POST') {
      const requestId = decodeURIComponent(recoverMatch[1]);
      const recovered = await callUpstream(
        cfg,
        `/v1/requests/${encodeURIComponent(requestId)}/recover`,
        { method: 'POST', body: { confirm: true }, timeout: 30000 }
      );
      const data = recovered.data || {};
      const invoice = data.data || data.invoice || null;
      const extras = invoice?.id ? await fetchInvoiceExtras(cfg, invoice.id) : { qr_image: '', qr_url: '', branch: null };
      return sendJson(res, 200, {
        ok: true,
        invoice,
        qr_image: extras.qr_image,
        qr_url: extras.qr_url || invoice?.qr_url || '',
        branch: extras.branch,
        request_id: data.request_id || recovered.requestId || requestId,
        replayed: Boolean(data.replayed),
      });
    }

    // Note: /v1/sync is intentionally NOT proxied here. KRA transmission is handled by PawaTax Desktop.
    return sendJson(res, 404, { error: 'Unknown PawaTax Local endpoint.' });
  } catch (err) {
    return sendJson(res, err.status || 503, {
      error: err.message || 'PawaTax Local request failed.',
      code: err.code || 'PAWATAX_ERROR',
      request_id: err.request_id || null,
    });
  }
}

module.exports = {
  DEFAULT_PORT,
  FALLBACK_TAX_CODES,
  VALID_TAX_CODES,
  configPath,
  runtimeSettingsPath,
  detectPawaTaxPort,
  readStoredConfig,
  publicConfig,
  writeStoredConfig,
  isLocalRequest,
  callUpstream,
  handle,
};
