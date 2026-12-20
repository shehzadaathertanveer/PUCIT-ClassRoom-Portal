/**
 * Lightweight stale-while-revalidate cache for portal data.
 *
 * Keeps a short-lived in-memory copy for instant SPA navigation and mirrors it
 * to sessionStorage so a refresh in the same tab still paints immediately.
 * Every entry is scoped by the caller (include the user id in the key) and all
 * storage access is wrapped so private mode / full quota can never break a page.
 */

const PREFIX = 'lm-cache:v1:';
const memory = new Map();

const getStorage = () => {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
};

const storageKey = (key) => `${PREFIX}${key}`;

export function readCache(key) {
  if (!key) return null;
  const now = Date.now();

  const mem = memory.get(key);
  if (mem) {
    return {
      data: mem.data,
      updatedAt: mem.updatedAt,
      stale: now - mem.updatedAt > mem.ttl,
    };
  }

  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(storageKey(key));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !('data' in parsed)) return null;
    const entry = {
      data: parsed.data,
      updatedAt: Number(parsed.updatedAt) || 0,
      ttl: Number(parsed.ttl) || 0,
    };
    memory.set(key, entry);
    return {
      data: entry.data,
      updatedAt: entry.updatedAt,
      stale: now - entry.updatedAt > entry.ttl,
    };
  } catch {
    return null;
  }
}

const pruneExpired = (storage) => {
  try {
    const now = Date.now();
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const k = storage.key(i);
      if (!k || !k.startsWith(PREFIX)) continue;
      try {
        const parsed = JSON.parse(storage.getItem(k) || 'null');
        if (!parsed || now - Number(parsed.updatedAt || 0) > Number(parsed.ttl || 0)) {
          storage.removeItem(k);
        }
      } catch {
        storage.removeItem(k);
      }
    }
  } catch {
    // Storage inspection is best effort only.
  }
};

export function writeCache(key, data, { ttl = 60_000 } = {}) {
  if (!key) return;
  const entry = { data, updatedAt: Date.now(), ttl };
  memory.set(key, entry);

  const storage = getStorage();
  if (!storage) return;
  const serialized = JSON.stringify(entry);
  try {
    storage.setItem(storageKey(key), serialized);
  } catch {
    // Quota exceeded: drop expired entries and try once more. If it still does
    // not fit, the in-memory copy above still keeps SPA navigation instant.
    pruneExpired(storage);
    try {
      storage.setItem(storageKey(key), serialized);
    } catch {
      // Ignore — memory cache remains available.
    }
  }
}

/** Update an already-cached entry in place (used after optimistic mutations). */
export function mutateCache(key, updater, options) {
  if (!key || typeof updater !== 'function') return;
  const existing = readCache(key);
  if (!existing) return;
  const next = updater(existing.data);
  if (next === undefined) return;
  writeCache(key, next, options);
}

export function removeCache(key) {
  if (!key) return;
  memory.delete(key);
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(storageKey(key));
  } catch {
    // Ignore storage access errors.
  }
}

/** Remove all entries whose key starts with `prefix`. */
export function clearCacheByPrefix(prefix = '') {
  const match = (key) => String(key).startsWith(prefix);
  for (const key of [...memory.keys()]) {
    if (match(key)) memory.delete(key);
  }
  const storage = getStorage();
  if (!storage) return;
  try {
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const k = storage.key(i);
      if (!k || !k.startsWith(PREFIX)) continue;
      const key = k.slice(PREFIX.length);
      if (match(key)) storage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors.
  }
}
