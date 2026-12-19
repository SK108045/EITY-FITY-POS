(() => {
  'use strict';

  const db = window.OraforgeDB;
  if (!db || window.OraforgeNative || typeof fetch !== 'function') return;

  async function request(url, options = {}) {
    const init = { cache: 'no-store', ...options };
    if (init.body !== undefined) {
      init.headers = { 'Content-Type': 'application/json', ...(init.headers || {}) };
      init.body = JSON.stringify(init.body);
    }
    const response = await fetch(url, init);
    let payload = {};
    try { payload = await response.json(); } catch (_) {}
    if (!response.ok) {
      const error = new Error(payload.error || 'The local SQLite database is unavailable.');
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  const original = {
    get: db.get.bind(db),
    set: db.set.bind(db),
    update: db.update.bind(db),
    exportRecords: db.exportRecords.bind(db),
    replaceRecords: db.replaceRecords.bind(db)
  };

  async function enableDesktopSQLite() {
    let health;
    try {
      const response = await fetch('/api/local/health', { cache: 'no-store' });
      if (!response.ok) return;
      health = await response.json();
    } catch (_) {
      return;
    }

    if (health.app !== 'oraforge-pos' || health.storage !== 'sqlite') return;

    // Set this before the first database request. Any SQLite error must stop
    // the POS rather than silently writing into a second browser-only store.
    db.desktop = true;
    const stats = await request('/api/local/db/stats');

    // Import browser records only when the new file is empty. This operation
    // is atomic in SQLite, so opening two cashier tabs cannot overwrite data.
    if (Number(stats.record_count) === 0) {
      const legacy = await original.exportRecords();
      const keys = new Set(legacy.map(row => row[0]));
      try {
        for (const key of Object.keys(localStorage)) {
          if (!key.startsWith('fallback_')) continue;
          const recordKey = key.slice('fallback_'.length);
          if (keys.has(recordKey)) continue;
          try {
            legacy.push([recordKey, JSON.parse(localStorage.getItem(key))]);
            keys.add(recordKey);
          } catch (_) {}
        }
      } catch (_) {}

      if (legacy.length) {
        const result = await request('/api/local/db/import-if-empty', {
          method: 'POST',
          body: { records: legacy }
        });
        if (result.imported) {
          console.info('Imported existing browser POS records into SQLite:', result.record_count);
        }
      }
    }

    db.get = async (key, fallback) => {
      const row = await request('/api/local/db/record?key=' + encodeURIComponent(key));
      return row.found ? row.value : fallback;
    };

    db.set = async (key, value) => {
      await request('/api/local/db/record?key=' + encodeURIComponent(key), {
        method: 'PUT',
        body: { value }
      });
    };

    db.update = async (key, transform, fallback = {}) => {
      for (let attempt = 0; attempt < 20; attempt++) {
        const current = await request('/api/local/db/record?key=' + encodeURIComponent(key));
        const next = transform(current.found ? current.value : fallback);
        try {
          const result = await request('/api/local/db/compare-and-set', {
            method: 'POST',
            body: {
              key,
              expected_revision: Number(current.revision || 0),
              value: next
            }
          });
          if (result.ok) return next;
        } catch (error) {
          if (error.status !== 409) throw error;
        }
      }
      throw new Error('The POS database is busy. No data was overwritten; retry the operation.');
    };

    db.exportRecords = async () => {
      const result = await request('/api/local/db/records');
      return Array.isArray(result.records) ? result.records : [];
    };

    db.replaceRecords = async rows => {
      return request('/api/local/db/replace', {
        method: 'POST',
        body: { records: rows }
      });
    };

    console.info('Oraforge POS desktop storage: SQLite', health.database || '');
  }

  const initialReady = window.OraforgeDBReady || Promise.resolve(db);
  window.OraforgeDBReady = Promise.resolve(initialReady).then(async () => {
    await enableDesktopSQLite();
    return db;
  });
})();
