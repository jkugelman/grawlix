'use strict';

// ─── Data assets ─────────────────────────────────────────────────────────────
// A large data file fetched once and kept in IndexedDB: read from the record when there
// is one, fetched and recorded when not. `recordOf` makes the record from the response;
// `valueOf` makes the value in use from a record, null for one in an older shape, which
// is fetched over, never misread. `autoUpdate` has the worker check for a newer copy.

// Injected so the engine never imports the data layer, and so a file Grawlix ships is
// found from wherever the worker sits.
let io = null;
export const configureAssetIO = deps => { io = deps; };

export function dataAsset({ key, url, shipped, autoUpdate = true, dataIdbKey, sizeIdbKey, recordOf, valueOf, onChange = () => {} }) {
  let value = null, loading = null;
  const set = next => {
    value = next;
    loading = null;
    onChange(value);
  };
  const urlOf = () => (shipped ? io.shippedUrl(shipped) : url);
  return {
    key, autoUpdate, dataIdbKey, sizeIdbKey, set,
    get url() { return urlOf(); },
    get: () => value,
    has: () => !!value,
    invalidate: () => set(null),
    async load() {
      if (value) return;
      loading ??= (async () => {
        const cached = valueOf(await io.idbGet(dataIdbKey));
        if (cached) { set(cached); return; }
        const resp = await fetch(urlOf());
        if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        const record = await recordOf(resp);
        set(valueOf(record));
        await io.idbPut(dataIdbKey, record);
        const size = resp.headers.get('content-length');
        if (size) await io.idbPut(sizeIdbKey, size);
      })();
      try {
        await loading;
      } finally {
        if (!value) loading = null;
      }
    },
  };
}
