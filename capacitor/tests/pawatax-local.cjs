'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const core = require('../www/etims-core');
const pawatax = require('../pawatax-local');

// Tiny valid 1x1 PNG bytes for QR endpoint fixture
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

async function freePort() {
  const s = net.createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

function startMockPawaTax(expectedApiKey) {
  const seen = { invoices: [], headers: [], syncCalled: false };
  const server = http.createServer((req, res) => {
    const reply = (code, body, contentType = 'application/json') => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf8');
      res.writeHead(code, { 'Content-Type': contentType, 'Content-Length': String(buf.length) });
      res.end(buf);
    };

    // Enforce the real PawaTaxLocal http_api.py security rules!
    if (req.headers.origin) {
      return reply(403, { error: { code: 'LOCAL_ACCESS_ONLY', message: 'Use a native loopback client; browser origins are not enabled.' } });
    }
    if (req.headers['transfer-encoding']) {
      return reply(400, { error: { code: 'CONTENT_LENGTH_REQUIRED', message: 'Chunked bodies are not supported.' } });
    }
    if (req.headers['x-api-key'] !== expectedApiKey) {
      return reply(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid API key.' } });
    }

    const url = new URL(req.url, 'http://127.0.0.1');
    seen.headers.push({ path: url.pathname, method: req.method, idempotency: req.headers['idempotency-key'] || null });

    if (url.pathname === '/v1/sync') {
      seen.syncCalled = true;
      return reply(403, { error: { code: 'FORBIDDEN', message: 'POS must not call /v1/sync.' } });
    }

    if (req.method === 'GET' && url.pathname === '/v1/status') {
      return reply(200, {
        service: 'PawaTax Windows Local API',
        paired: true,
        signing_owner: 'local_sdk',
        release_version: '2026.12.15.1',
        pending_sync: 0,
      });
    }

    if (req.method === 'GET' && url.pathname === '/v1/branch') {
      return reply(200, {
        tenant_id: 'tenant-1',
        tin: 'P051234567Z',
        branch_id: '00',
        sdc_id: 'KRACU0100999999',
        serial_number: 'PTX-SN-001',
        environment: 'sandbox',
      });
    }

    if (req.method === 'GET' && url.pathname === '/v1/reference/tax-codes') {
      return reply(200, pawatax.FALLBACK_TAX_CODES);
    }

    if (req.method === 'GET' && url.pathname === '/v1/reference/item-classifications') {
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const rows = [
        { code: '50202306', name: 'Soft drinks' },
        { code: '31211500', name: 'Paints and primers' },
      ].filter((r) => !q || r.code.includes(q) || r.name.toLowerCase().includes(q));
      return reply(200, { data: rows });
    }

    if (req.method === 'POST' && url.pathname === '/v1/invoices') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        seen.invoices.push(payload);
        return reply(201, {
          request_id: 'req_test_1',
          replayed: false,
          data: {
            id: 'inv_local_42',
            invoice_number: 'KRACU0100999999/42',
            receipt_signature: 'ABCD-1234-EFGH-5678',
            status: 'signed',
            kra_status: 'pending_submission',
            environment: 'sandbox',
            tot_amt: 1160,
            tax_amt: 160,
            created_at: 1766150000,
          },
        });
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/invoices/inv_local_42/qr') {
      return reply(200, SAMPLE_PNG, 'image/png');
    }

    if (req.method === 'GET' && url.pathname === '/v1/invoices/inv_local_42/receipt') {
      return reply(200, {
        data: {
          id: 'inv_local_42',
          qr_url: 'https://etims.kra.go.ke/common/link/etims/receipt/indexEtimsReceiptData?Data=TEST',
          qr_available: true,
        },
      });
    }

    return reply(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  });

  return { server, seen };
}

test('etims-core supports all 5 KRA tax codes (A-E), 3 global default categories, discount allocation, and customer validation', () => {
  assert.deepEqual(core.TAX_CODES.map((c) => c.code), ['A', 'B', 'C', 'D', 'E']);
  assert.deepEqual(
    core.BROAD_CLASSIFICATION_DEFAULTS,
    [
      { code: '99010000', name: 'General Goods' },
      { code: '99020000', name: 'General Services' },
      { code: '99030000', name: 'Goods or Services' },
    ]
  );
  assert.equal(core.taxRateForCode('A'), 0);
  assert.equal(core.taxRateForCode('B'), 16);
  assert.equal(core.taxRateForCode('C'), 0);
  assert.equal(core.taxRateForCode('D'), 0);
  assert.equal(core.taxRateForCode('E'), 8);

  // Fixed discount allocation reconciles to exact cent across lines
  const shares = core.allocateFixedDiscountCents([30000, 20000], 501);
  assert.equal(shares[0] + shares[1], 501);

  const order = {
    id: 10,
    ticket_no: 'R123456-001',
    status: 'paid',
    subtotal_cents: 50000,
    discount_type: 'fixed',
    discount_value: 5.01,
    discount_cents: 501,
    total_cents: 49499,
    payment_method: 'mpesa',
    items: [
      { menu_item_id: 1, name: 'Cement', qty: 1, unit_price_cents: 30000, line_total_cents: 30000 },
      { menu_item_id: 2, name: 'Nails', qty: 2, unit_price_cents: 10000, line_total_cents: 20000 },
    ],
  };

  for (const code of ['A', 'B', 'C', 'D', 'E']) {
    const payload = core.buildPawaTaxInvoice(order, {}, {
      tax_code: code,
      classification_code: '31211500',
      products: [{ id: 1, sku: 'HDW-001' }, { id: 2, sku: 'HDW-002' }],
    });
    assert.equal(payload.external_id, 'R123456-001');
    assert.equal(payload.currency, 'KES');
    assert.equal(payload.payment_method, 'mobile_money');
    assert.equal(payload.customer.pin, 'NA');
    assert.equal(payload.customer.name, 'Walk-In Customer');
    assert.equal(payload.items[0].item_code, 'HDW-001');
    assert.equal(payload.items[0].tax_code, code);
    assert.equal(payload.items[0].classification_code, '31211500');
    const totalDisc = Math.round((payload.items[0].discount_amount + payload.items[1].discount_amount) * 100);
    assert.equal(totalDisc, 501);
  }

  assert.throws(() => core.customer({ name: 'Bad', pin: 'INVALID' }), /KRA PIN/);
});

test('dev-server /api/pawatax proxy signs invoices against PawaTax Local, fetches QR, and blocks /sync', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pos-pawatax-'));
  const posPort = await freePort();
  const sdkPort = await freePort();
  const apiKey = 'ptx_live_test_key_987654';
  const { server: mockSdk, seen } = startMockPawaTax(apiKey);
  mockSdk.listen(sdkPort, '127.0.0.1');
  await once(mockSdk, 'listening');

  const runtimeJson = path.join(dir, 'local-runtime.json');
  await fs.writeFile(runtimeJson, JSON.stringify({ port: sdkPort }));

  const serverPath = path.resolve(__dirname, '../dev-server.js');
  const env = {
    ...process.env,
    POS_DESKTOP: '1',
    PORT: String(posPort),
    POS_INSTANCE: 'pawatax-test',
    POS_BUILD: 'test-build',
    POS_DATA_DIR: dir,
    POS_BACKUP_DIR: path.join(dir, 'backups'),
    PAWATAX_RUNTIME_JSON: runtimeJson,
  };
  const posServer = spawn(process.execPath, [serverPath], { env, stdio: 'ignore' });
  const exited = once(posServer, 'exit');
  const base = `http://127.0.0.1:${posPort}`;

  try {
    let ready;
    for (let i = 0; i < 80; i++) {
      try { ready = await fetch(base + '/api/local/health'); if (ready.ok) break; } catch (_) {}
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(ready?.ok, 'POS server starts');

    // Cross-site Origin must be rejected
    const evil = await fetch(base + '/api/pawatax/config', { headers: { Origin: 'http://evil.example' } });
    assert.equal(evil.status, 403);

    // Unconfigured status auto-detects port from PawaTax local-runtime.json
    const uncfg = await (await fetch(base + '/api/pawatax/status')).json();
    assert.equal(uncfg.configured, false);
    assert.equal(uncfg.settings_complete, false);
    assert.equal(uncfg.port, sdkPort);

    // Full save without required default_tax_code / default_classification_code must be rejected (422)
    const missingRequired = await fetch(base + '/api/pawatax/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ api_key: apiKey }),
    });
    assert.equal(missingRequired.status, 422);

    // Connect API key first (connect_only) so Lookup & Test Connection work immediately, while blocking invoices until defaults are set
    const connectedOnly = await (await fetch(base + '/api/pawatax/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ api_key: apiKey, connect_only: true }),
    })).json();
    assert.equal(connectedOnly.configured, true);
    assert.equal(connectedOnly.settings_complete, false);
    assert.equal(connectedOnly.port, sdkPort);

    const blockedInv = await fetch(base + '/api/pawatax/invoices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({
        external_id: 'R000',
        currency: 'KES',
        customer: { pin: 'NA', name: 'Walk-In Customer', phone: '', email: '', address: '' },
        items: [{ item_code: 'SKU-1', name: 'Paint', quantity: 1, unit_price: 100, tax_code: 'B' }],
        payment_method: 'cash',
      }),
    });
    assert.equal(blockedInv.status, 422);

    // Save required default tax code (E) + default item classification code (no port passed — auto-detected!)
    const saved = await (await fetch(base + '/api/pawatax/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({
        default_tax_code: 'E',
        default_classification_code: '50202306',
      }),
    })).json();
    assert.equal(saved.configured, true);
    assert.equal(saved.settings_complete, true);
    assert.equal(saved.port, sdkPort);
    assert.equal(saved.default_tax_code, 'E');
    assert.equal(saved.default_classification_code, '50202306');
    assert.ok(!JSON.stringify(saved).includes(apiKey), 'Raw API key must never be returned to browser');

    // Status check succeeds and returns branch info + settings_complete: true
    const st = await (await fetch(base + '/api/pawatax/status')).json();
    assert.equal(st.reachable, true);
    assert.equal(st.paired, true);
    assert.equal(st.settings_complete, true);
    assert.equal(st.branch.sdc_id, 'KRACU0100999999');

    // Tax codes reference returns all 5 codes A-E
    const taxRef = await (await fetch(base + '/api/pawatax/reference/tax-codes')).json();
    assert.deepEqual(taxRef.codes.map((c) => c.code), ['A', 'B', 'C', 'D', 'E']);

    // Item classification search proxies cleanly
    const clsRef = await (await fetch(base + '/api/pawatax/reference/item-classifications?q=paint')).json();
    assert.equal(clsRef.data.length, 1);
    assert.equal(clsRef.data[0].code, '31211500');

    // Issue invoice -> strips Origin, sends Content-Length + X-API-Key + Idempotency-Key, applies default classification, returns QR data URI
    const invRes = await fetch(base + '/api/pawatax/invoices', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        'Idempotency-Key': 'pos-retail-1-R001',
      },
      body: JSON.stringify({
        external_id: 'R001',
        currency: 'KES',
        customer: { pin: 'NA', name: 'Walk-In Customer', phone: '', email: '', address: '' },
        items: [{ item_code: 'SKU-1', name: 'Paint', quantity: 1, unit_price: 1160, tax_code: 'B' }],
        payment_method: 'cash',
      }),
    });
    assert.equal(invRes.status, 201);
    const invBody = await invRes.json();
    assert.equal(invBody.ok, true);
    assert.equal(invBody.invoice.invoice_number, 'KRACU0100999999/42');
    assert.equal(invBody.branch.sdc_id, 'KRACU0100999999');
    assert.ok(invBody.qr_image.startsWith('data:image/png;base64,'));
    assert.equal(seen.invoices[0].items[0].classification_code, '50202306');
    assert.equal(seen.headers.find((h) => h.path === '/v1/invoices').idempotency, 'pos-retail-1-R001');

    // Sync to KRA is intentionally NOT exposed on the POS server
    const syncRes = await fetch(base + '/api/pawatax/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ confirm: true }),
    });
    assert.equal(syncRes.status, 404);
    assert.equal(seen.syncCalled, false);

    // Legacy /api/etims/* endpoint is gone
    const oldRes = await fetch(base + '/api/etims/health');
    assert.notEqual(oldRes.status, 200);
  } finally {
    if (posServer.exitCode === null) {
      posServer.kill();
      await exited;
    }
    await new Promise((r) => mockSdk.close(r));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
