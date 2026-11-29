// ===== eHub Real Full-Stack API Client =====
const LS = (() => {
  const m = {};
  return {
    getItem: k => { try { return localStorage.getItem(k); } catch (e) { return m[k] ?? null; } },
    setItem: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { m[k] = v; } },
    removeItem: k => { try { localStorage.removeItem(k); } catch (e) { delete m[k]; } }
  };
})();
const SS = (() => {
  const x = {};
  return {
    getItem: k => { try { return sessionStorage.getItem(k); } catch (e) { return x[k] ?? null; } },
    setItem: (k, v) => { try { sessionStorage.setItem(k, v); } catch (e) { x[k] = v; } },
    removeItem: k => { try { sessionStorage.removeItem(k); } catch (e) { delete x[k]; } }
  };
})();

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const MODES = {
  short: { label: 'Short Mode', n: 20, d: 15, i: false },
  medium: { label: 'Medium Mode', n: 30, d: 20, i: false },
  long: { label: 'Long Mode', n: 50, d: 45, i: false },
  instant: { label: 'Instant Mode', n: 15, d: null, i: true }
};

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read uploaded file.'));
    reader.readAsDataURL(file);
  });
}

async function serializeFormBody(fd) {
  const obj = {};
  for (const [k, v] of fd.entries()) {
    if (typeof File !== 'undefined' && v instanceof File) {
      if (!v.size) continue;
      const dataUrl = await readFileAsDataUrl(v);
      if (k === 'file') {
        obj.fileUrl = dataUrl;
        obj.fileName = v.name || 'material.pdf';
        obj.mime = v.type || 'application/octet-stream';
        obj.fileSizeKB = Math.max(1, Math.round(v.size / 1024));
      } else {
        obj[k] = dataUrl;
      }
    } else if (typeof Blob !== 'undefined' && v instanceof Blob) {
      if (!v.size) continue;
      obj[k] = await readFileAsDataUrl(v);
    } else if (k === 'options' && typeof v === 'string') {
      try { obj.options = JSON.parse(v); } catch { obj.options = v; }
    } else {
      obj[k] = v;
    }
  }
  return obj;
}

async function syncLegacyLocalDb() {
  try {
    const raw = LS.getItem('cbt_db');
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    await fetch('/api/system/sync-local', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-requested-with': 'eHub' },
      body: JSON.stringify({ db: parsed })
    });
    LS.removeItem('cbt_db');
    LS.removeItem('cbt_v');
  } catch (e) { /* non-fatal */ }
}

async function api(path, { method = 'GET', body = null, isForm = false } = {}) {
  const m = String(method || 'GET').toUpperCase();
  const headers = {
    'x-requested-with': 'eHub'
  };
  if (typeof state !== 'undefined' && state.token) {
    headers['authorization'] = 'Bearer ' + state.token;
  }

  let payload = undefined;
  if (body !== null && body !== undefined && m !== 'GET' && m !== 'HEAD') {
    headers['content-type'] = 'application/json';
    if (isForm && typeof FormData !== 'undefined' && body instanceof FormData) {
      payload = JSON.stringify(await serializeFormBody(body));
    } else {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
  }

  const cacheKey = 'ehub_cache_' + ((typeof state !== 'undefined' && state.user && state.user.id) || 'anon') + '_' + path;

  let res;
  try {
    res = await fetch('/api' + path, {
      method: m,
      credentials: 'same-origin',
      headers,
      body: payload
    });
  } catch (networkErr) {
    if (m === 'GET') {
      try {
        const cached = LS.getItem(cacheKey);
        if (cached) return JSON.parse(cached);
      } catch (e) { /* ignore */ }
    }
    throw new Error('Could not reach the eHub server. Please check your connection and try again.');
  }

  const data = await res.json().catch(() => ({}));
  if (data && data.offline && m === 'GET') {
    try {
      const cached = LS.getItem(cacheKey);
      if (cached) return JSON.parse(cached);
    } catch (e) { /* ignore */ }
  }

  if (!res.ok) {
    const err = new Error((data && (data.error || data.message)) || ('Request failed (' + res.status + ')'));
    if (data && data.schools) err.schools = data.schools;
    throw err;
  }

  if (m === 'GET' && data && !data.offline) {
    try {
      const s = JSON.stringify(data);
      if (s.length < 300000) LS.setItem(cacheKey, s);
    } catch (e) { /* ignore quota */ }
  }

  return data;
}
