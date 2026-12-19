/* Admin KRA eTIMS workspace backed by PawaTax Windows Local SDK.
 * KRA transmission (sync) is handled directly in the PawaTax Desktop app.
 */
(() => {
  'use strict';

  let filter = 'all';
  let rendering = false;

  async function populate() {
    const host = document.querySelector('#sec-etims [data-invoice-workspace]');
    if (!host || rendering) return;
    rendering = true;
    const e = window.OraforgeEtimsCore.escape;
    try {
      const orders = await LocalAdmin.get('orders', []);
      const all = await window.OraforgeEtims.list();
      const rows = all.filter((r) => filter === 'all' || r.status === filter);
      host.innerHTML = `
        <h2>PawaTax Local KRA Invoices</h2>
        <p>${all.filter((r) => r.status === 'generated').length} signed · ${all.filter((r) => r.status === 'failed').length} failed · ${all.filter((r) => r.status === 'pending').length} pending</p>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px;">
          <label>Show
            <select data-filter>
              <option value="all">All invoices</option>
              <option value="generated">Signed</option>
              <option value="failed">Failed</option>
              <option value="pending">Pending</option>
            </select>
          </label>
          <button type="button" data-check-sdk>Check PawaTax Local SDK</button>
        </div>
        <p role="status" data-status></p>
        <table>
          <thead>
            <tr>
              <th>POS Receipt</th>
              <th>Total</th>
              <th>Tax Code</th>
              <th>Status</th>
              <th>CU / Fiscal Invoice</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r) => `<tr>
              <td>${e(r.receipt_no)}</td>
              <td>KES ${((Number(r.snapshot?.total_cents || 0)) / 100).toFixed(2)}</td>
              <td>${e(r.fiscal?.tax_code || r.tax_code || '—')}</td>
              <td>${e(r.status)}${r.helper_error ? `<br><small style="color:var(--danger,#dc2626)">${e(r.helper_error)}</small>` : ''}</td>
              <td>${e(r.fiscal?.cu_invoice_number || '—')}</td>
              <td>
                ${r.status !== 'generated' ? `<button type="button" data-action="retry" data-id="${e(r.id)}">Retry signing</button>` : ''}
                <button type="button" data-action="reprint" data-id="${e(r.id)}">View receipt</button>
              </td>
            </tr>`).join('') || '<tr><td colspan="6">No KRA invoices recorded yet. Enable KRA Invoice in the POS Sale box or Checkout.</td></tr>'}
          </tbody>
        </table>
      `;
      host.querySelector('[data-filter]').value = filter;
      host.querySelector('[data-filter]').onchange = (ev) => { filter = ev.target.value; populate(); };
      host.querySelector('[data-check-sdk]').onclick = async () => {
        const statusEl = host.querySelector('[data-status]');
        statusEl.textContent = 'Checking PawaTax Local…';
        const st = await window.OraforgeEtims.getStatus(true);
        statusEl.textContent = st.reachable && st.paired
          ? `Connected to PawaTax Local on port ${st.port} (${st.branch?.environment || 'local'}).`
          : (st.error || 'PawaTax Local is not ready.');
      };
      host.querySelectorAll('[data-action]').forEach((btn) => {
        btn.onclick = async () => {
          btn.disabled = true;
          const record = all.find((x) => x.id === btn.dataset.id);
          try {
            const order = orders.find((o) => Number(o.id) === Number(record.sale_id) && o.ticket_no === record.receipt_no);
            if (!order) throw Error('Original sale not found in this shop.');
            if (btn.dataset.action === 'retry') {
              await window.OraforgeEtims.recoverOrder(order);
              await populate();
            } else if (btn.dataset.action === 'reprint') {
              showAdminSalesReceipt(order);
            }
          } catch (err) {
            host.querySelector('[data-status]').textContent = err.message;
          } finally {
            btn.disabled = false;
          }
        };
      });
    } catch (err) {
      host.textContent = err.message;
    } finally {
      rendering = false;
    }
  }

  window.renderEtims = function () {
    const root = document.getElementById('sec-etims');
    if (!root) return;
    root.innerHTML = '<section class="etims-workspace" data-invoice-workspace></section>';
    populate();
  };

  window.addEventListener('oraforge-etims-changed', () => {
    setTimeout(populate, 0);
  });
})();
