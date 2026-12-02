// Tributary: a followed playlist becomes a Plex collection instead of a Plex
// playlist (design 5.8). Each wanted item carries a label named after the
// playlist; a smart collection holds the library's items with that label,
// newest first by release date, which Tributary sets from the upload day.
// Plex cannot sort a smart collection in the playlist's own order, so that
// order uses a regular collection in custom order that each sync puts right.
// Library edits always use the admin token: they are not playlist-scoped.
const axios = require('axios');
const { REQUEST_TIMEOUT_MS } = require('./baseAdapter');

const SMART_SORT = 'originallyAvailableAt:desc,addedAt:desc';
const CHUNK = 100;
const COLLECTION_TYPE = 18;

// Plex shows labels capitalised and matches them ignoring case.
const labelFor = (playlistId) => `tributary-playlist-${playlistId}`.toLowerCase();

// Plex metadata type of the configured library's items: episodes in a TV
// Shows library, movies (Other Videos) otherwise.
async function itemType(adapter) {
  const sections = await adapter._getSectionIds('admin');
  return sections.shows.includes(String(adapter.libraryId)) ? 4 : 1;
}

const isoDay = (day) => (/^\d{8}$/.test(day || '') ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}` : null);
const isMissing = (err) => err?.response?.status === 404;

function client(adapter) {
  const base = adapter.url;
  const opts = (params) => ({ params: { ...params, 'X-Plex-Token': adapter.token }, timeout: REQUEST_TIMEOUT_MS });
  const container = (res) => res?.data?.MediaContainer || {};
  return {
    get: async (path, params = {}) => container(await axios.get(`${base}${path}`, opts(params))),
    put: (path, params = {}) => axios.put(`${base}${path}`, null, opts(params)),
    post: async (path, params) => container(await axios.post(`${base}${path}`, null, opts(params))),
    // A collection already gone is what a delete wants.
    del: (path) => axios.delete(`${base}${path}`, opts()).catch((err) => { if (!isMissing(err)) throw err; }),
  };
}

async function labelId(plex, section, type, label) {
  const labels = (await plex.get(`/library/sections/${section}/label`, { type })).Directory || [];
  const found = labels.find((item) => String(item.title || '').toLowerCase() === label);
  return found ? String(found.key) : null;
}

async function details(plex, keys) {
  const found = new Map();
  for (let i = 0; i < keys.length; i += CHUNK) {
    const meta = (await plex.get(`/library/metadata/${keys.slice(i, i + CHUNK).join(',')}`)).Metadata || [];
    for (const item of meta) found.set(String(item.ratingKey), item);
  }
  return found;
}

// The stored collection's details, renamed when the title differs; null when there is none.
async function current(plex, section, key, title) {
  if (!key) return null;
  let meta;
  try {
    meta = ((await plex.get(`/library/collections/${key}`)).Metadata || [])[0];
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  if (!meta) return null;
  if (meta.title !== title) {
    await plex.put(`/library/sections/${section}/all`, {
      type: COLLECTION_TYPE, id: key, 'title.value': title, 'title.locked': 1,
    });
  }
  return meta;
}

async function make(plex, ctx, smart, uri) {
  const made = await plex.post('/library/collections', {
    type: ctx.type, title: ctx.title, smart, sectionId: ctx.section, uri,
  });
  return String(made.Metadata[0].ratingKey);
}

async function smartCollection(plex, ctx, storedKey, label) {
  const filter = `label=${label}&sort=${SMART_SORT}`;
  const meta = await current(plex, ctx.section, storedKey, ctx.title);
  if (meta) {
    // Plex may hand the filter back URL-encoded.
    if (decodeURIComponent(String(meta.content || '')).endsWith(filter)) return storedKey;
    await plex.del(`/library/collections/${storedKey}`);
  }
  return make(plex, ctx, 1, `${await ctx.libraryUri()}/sections/${ctx.section}/all?type=${ctx.type}&${filter}`);
}

async function regularCollection(plex, ctx, storedKey, keys) {
  let key = storedKey;
  let meta = await current(plex, ctx.section, key, ctx.title);
  if (meta && meta.content) {
    // A smart one, from before the order changed
    await plex.del(`/library/collections/${key}`);
    meta = null;
  }
  if (!meta) key = await make(plex, ctx, 0, `${await ctx.libraryUri()}/metadata/${keys.join(',')}`);
  if (!meta || String(meta.collectionSort) !== '2') {
    await plex.put(`/library/metadata/${key}/prefs`, { collectionSort: 2 });
  }

  const have = ((await plex.get(`/library/collections/${key}/children`)).Metadata || []).map((item) => String(item.ratingKey));
  const extra = have.filter((item) => !keys.includes(item));
  const missing = keys.filter((item) => !have.includes(item));
  for (const item of extra) await plex.del(`/library/collections/${key}/items/${item}`);
  if (missing.length) {
    await plex.put(`/library/collections/${key}/items`, { uri: `${await ctx.libraryUri()}/metadata/${missing.join(',')}` });
  }
  if (missing.length || extra.length || have.join(',') !== keys.join(',')) {
    for (let i = 0; i < keys.length; i += 1) {
      await plex.put(`/library/collections/${key}/items/${keys[i]}/move`, i ? { after: keys[i - 1] } : {});
    }
  }
  return key;
}

// Makes the collection hold exactly these items. items: [{ ratingKey, day
// (YYYYMMDD or null) }] in the wanted order; order: 'newest' (smart) or
// 'playlist' (regular, custom order). Returns { id: key or null, smart }.
async function sync(adapter, { title, label, storedKey, items, order }) {
  const section = String(adapter.libraryId || '');
  if (!section) throw new Error('Select a Plex library in Settings so Tributary can make collections.');
  const plex = client(adapter);
  const type = await itemType(adapter);
  let machine = null;
  const ctx = {
    section, type, title,
    libraryUri: async () => {
      machine = machine || await adapter._getMachineId();
      return `server://${machine}/com.plexapp.plugins.library/library`;
    },
  };

  let labelKey = await labelId(plex, section, type, label);
  const members = labelKey
    ? ((await plex.get(`/library/sections/${section}/all`, { type, label: labelKey })).Metadata || []).map((item) => String(item.ratingKey))
    : [];

  // Labels and dates: one read for all, a write only where they differ.
  const wanted = new Map();
  for (const item of items) {
    const key = String(item.ratingKey);
    if (!wanted.has(key)) wanted.set(key, isoDay(item.day));
  }
  const found = await details(plex, [...wanted.keys()]);
  const keys = [];
  for (const [key, day] of wanted) {
    const meta = found.get(key);
    // shortcut: an item from another library cannot join this library's collection; it is left out.
    if (!meta || (meta.librarySectionID != null && String(meta.librarySectionID) !== section)) continue;
    keys.push(key);
    const tags = (meta.Label || []).map((item) => item.tag);
    const changes = {};
    if (!tags.some((tag) => String(tag).toLowerCase() === label)) {
      // Every label is sent so the edit adds one instead of replacing the rest.
      [...tags, label].forEach((tag, i) => { changes[`label[${i}].tag.tag`] = tag; });
    }
    if (day && meta.originallyAvailableAt !== day) {
      changes['originallyAvailableAt.value'] = day;
      changes['originallyAvailableAt.locked'] = 1;
    }
    if (Object.keys(changes).length) {
      await plex.put(`/library/sections/${section}/all`, { type, id: key, ...changes });
    }
  }
  for (const key of members) {
    if (!keys.includes(key)) {
      await plex.put(`/library/sections/${section}/all`, { type, id: key, 'label[].tag.tag-': label });
    }
  }

  const smart = order !== 'playlist';
  if (!keys.length) {
    // A smart collection empties itself; a regular one does not.
    if (smart) return { id: storedKey || null, smart };
    if (storedKey) await plex.del(`/library/collections/${storedKey}`);
    return { id: null, smart };
  }
  if (smart) {
    labelKey = labelKey || await labelId(plex, section, type, label);
    if (!labelKey) throw new Error(`Plex did not list the label ${label} after tagging the playlist's items.`);
    return { id: await smartCollection(plex, ctx, storedKey, labelKey), smart };
  }
  return { id: await regularCollection(plex, ctx, storedKey, keys), smart };
}

module.exports = { labelFor, itemType, sync, SMART_SORT };
