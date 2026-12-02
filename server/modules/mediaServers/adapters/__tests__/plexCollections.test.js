// Tributary: playlists become Plex collections (design 5.8). Every case is a
// recorded sequence of Plex API calls: answers queued in call order per method.
jest.mock('axios');
jest.mock('../../../../logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));
jest.mock('../../../plexModule', () => ({
  refreshLibrariesForSubfolders: jest.fn(),
  refreshLibrary: jest.fn(),
}));

const axios = require('axios');
const PlexAdapter = require('../plexAdapter');
const plexCollections = require('../plexCollections');

const URL = 'http://plex:32400';
const LABEL = 'tributary-playlist-pl1';
const SORT = 'originallyAvailableAt:desc,addedAt:desc';
const LIB = 'server://MACHINE/com.plexapp.plugins.library/library';
const answer = (container) => ({ data: { MediaContainer: container } });
const token = { 'X-Plex-Token': 'TOKEN' };

function adapterFor({ show = true } = {}) {
  const adapter = new PlexAdapter({ plexUrl: URL, plexApiKey: 'TOKEN', plexYoutubeLibraryId: '2', plexPlaylistToken: 'USER' });
  // Section enumeration is the adapter's own (tested there); seeded here so the
  // recorded sequence starts at the collection work.
  adapter._sectionIds = { admin: { video: ['2'], music: [], shows: show ? ['2'] : [] } };
  return adapter;
}

const getCalls = () => axios.get.mock.calls.map(([url, opts]) => [url.replace(URL, ''), opts.params]);
const putCalls = () => axios.put.mock.calls.map(([url, , opts]) => [url.replace(URL, ''), opts.params]);
const episode = (key, extra = {}) => ({ ratingKey: key, librarySectionID: 2, ...extra });
const labelled = (key, day) => episode(key, { Label: [{ tag: 'Tributary-playlist-pl1' }], originallyAvailableAt: day });

describe('plexCollections', () => {
  beforeEach(() => jest.resetAllMocks());

  test('labelFor names the label after the playlist, lower case', () => {
    expect(plexCollections.labelFor('PLabC')).toBe('tributary-playlist-plabc');
  });

  test('first sync labels two episodes with their dates and creates the smart collection', async () => {
    axios.get
      .mockResolvedValueOnce(answer({ Directory: [] }))
      .mockResolvedValueOnce(answer({ Metadata: [episode('11', { Label: [{ tag: 'Kids' }] }), episode('12')] }))
      .mockResolvedValueOnce(answer({ Directory: [{ key: 77, title: 'Tributary-playlist-pl1' }] }))
      .mockResolvedValueOnce(answer({ machineIdentifier: 'MACHINE' }));
    axios.put.mockResolvedValue({});
    axios.post.mockResolvedValueOnce(answer({ Metadata: [{ ratingKey: 900 }] }));

    const result = await plexCollections.sync(adapterFor(), {
      title: 'YT: Mix', label: LABEL, storedKey: null, order: 'newest',
      items: [{ ratingKey: '11', day: '20260105' }, { ratingKey: '12', day: '20251231' }],
    });

    expect(result).toEqual({ id: '900', smart: true });
    expect(getCalls()).toEqual([
      ['/library/sections/2/label', { type: 4, ...token }],
      ['/library/metadata/11,12', token],
      ['/library/sections/2/label', { type: 4, ...token }],
      ['/identity', token],
    ]);
    expect(putCalls()).toEqual([
      ['/library/sections/2/all', {
        type: 4, id: '11', 'label[0].tag.tag': 'Kids', 'label[1].tag.tag': LABEL,
        'originallyAvailableAt.value': '2026-01-05', 'originallyAvailableAt.locked': 1, ...token,
      }],
      ['/library/sections/2/all', {
        type: 4, id: '12', 'label[0].tag.tag': LABEL,
        'originallyAvailableAt.value': '2025-12-31', 'originallyAvailableAt.locked': 1, ...token,
      }],
    ]);
    expect(axios.post).toHaveBeenCalledWith(`${URL}/library/collections`, null, expect.objectContaining({
      params: {
        type: 4, title: 'YT: Mix', smart: 1, sectionId: '2', ...token,
        uri: `${LIB}/sections/2/all?type=4&label=77&sort=${SORT}`,
      },
    }));
  });

  test('a second sync with the same members makes no edits and keeps the key', async () => {
    axios.get
      .mockResolvedValueOnce(answer({ Directory: [{ key: 77, title: 'tributary-playlist-pl1' }] }))
      .mockResolvedValueOnce(answer({ Metadata: [episode('11'), episode('12')] }))
      .mockResolvedValueOnce(answer({ Metadata: [labelled('11', '2026-01-05'), labelled('12', '2025-12-31')] }))
      .mockResolvedValueOnce(answer({ Metadata: [{ title: 'YT: Mix', content: `/library/sections/2/all?type=4&label=77&sort=${encodeURIComponent(SORT)}` }] }));

    const result = await plexCollections.sync(adapterFor(), {
      title: 'YT: Mix', label: LABEL, storedKey: '900', order: 'newest',
      items: [{ ratingKey: '11', day: '20260105' }, { ratingKey: '12', day: '20251231' }],
    });

    expect(result).toEqual({ id: '900', smart: true });
    expect(getCalls().map(([url]) => url)).toEqual([
      '/library/sections/2/label', '/library/sections/2/all', '/library/metadata/11,12', '/library/collections/900',
    ]);
    expect(getCalls()[1][1]).toEqual({ type: 4, label: '77', ...token });
    expect(axios.put).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
    expect(axios.delete).not.toHaveBeenCalled();
  });

  test('changing the order from newest to playlist deletes the smart one and makes a regular one in position order', async () => {
    axios.get
      .mockResolvedValueOnce(answer({ Directory: [{ key: 77, title: LABEL }] }))
      .mockResolvedValueOnce(answer({ Metadata: [episode('11'), episode('12')] }))
      .mockResolvedValueOnce(answer({ Metadata: [labelled('12', '2025-12-31'), labelled('11', '2026-01-05')] }))
      .mockResolvedValueOnce(answer({ Metadata: [{ title: 'YT: Mix', content: '/library/sections/2/all?type=4&label=77' }] }))
      .mockResolvedValueOnce(answer({ machineIdentifier: 'MACHINE' }))
      .mockResolvedValueOnce(answer({ Metadata: [{ ratingKey: 12 }, { ratingKey: 11 }] }));
    axios.delete.mockResolvedValue({});
    axios.put.mockResolvedValue({});
    axios.post.mockResolvedValueOnce(answer({ Metadata: [{ ratingKey: 901 }] }));

    const result = await plexCollections.sync(adapterFor(), {
      title: 'YT: Mix', label: LABEL, storedKey: '900', order: 'playlist',
      items: [{ ratingKey: '12', day: '20251231' }, { ratingKey: '11', day: '20260105' }],
    });

    expect(result).toEqual({ id: '901', smart: false });
    expect(axios.delete).toHaveBeenCalledWith(`${URL}/library/collections/900`, expect.objectContaining({ params: token }));
    expect(axios.post.mock.calls[0][2].params).toEqual({
      type: 4, title: 'YT: Mix', smart: 0, sectionId: '2', uri: `${LIB}/metadata/12,11`, ...token,
    });
    expect(putCalls()).toEqual([['/library/metadata/901/prefs', { collectionSort: 2, ...token }]]);
    expect(getCalls()[5][0]).toBe('/library/collections/901/children');
  });

  test('a regular collection whose children are out of order gets its items moved', async () => {
    axios.get
      .mockResolvedValueOnce(answer({ Directory: [{ key: 77, title: LABEL }] }))
      .mockResolvedValueOnce(answer({ Metadata: [episode('11'), episode('12')] }))
      .mockResolvedValueOnce(answer({ Metadata: [labelled('12', '2025-12-31'), labelled('11', '2026-01-05')] }))
      .mockResolvedValueOnce(answer({ Metadata: [{ title: 'YT: Mix', collectionSort: 2 }] }))
      .mockResolvedValueOnce(answer({ Metadata: [{ ratingKey: 11 }, { ratingKey: 12 }] }));
    axios.put.mockResolvedValue({});

    const result = await plexCollections.sync(adapterFor(), {
      title: 'YT: Mix', label: LABEL, storedKey: '901', order: 'playlist',
      items: [{ ratingKey: '12', day: '20251231' }, { ratingKey: '11', day: '20260105' }],
    });

    expect(result).toEqual({ id: '901', smart: false });
    expect(putCalls()).toEqual([
      ['/library/collections/901/items/12/move', token],
      ['/library/collections/901/items/11/move', { after: '12', ...token }],
    ]);
    expect(axios.post).not.toHaveBeenCalled();
  });

  test('an item that left the playlist loses its label and leaves the regular collection', async () => {
    axios.get
      .mockResolvedValueOnce(answer({ Directory: [{ key: 77, title: LABEL }] }))
      .mockResolvedValueOnce(answer({ Metadata: [episode('11'), episode('13')] }))
      .mockResolvedValueOnce(answer({ Metadata: [labelled('11', '2026-01-05')] }))
      .mockResolvedValueOnce(answer({ Metadata: [{ title: 'YT: Mix', collectionSort: '2' }] }))
      .mockResolvedValueOnce(answer({ Metadata: [{ ratingKey: 11 }, { ratingKey: 13 }] }));
    axios.put.mockResolvedValue({});
    axios.delete.mockResolvedValue({});

    await plexCollections.sync(adapterFor(), {
      title: 'YT: Mix', label: LABEL, storedKey: '901', order: 'playlist',
      items: [{ ratingKey: '11', day: '20260105' }],
    });

    expect(putCalls()[0]).toEqual(['/library/sections/2/all', { type: 4, id: '13', 'label[].tag.tag-': LABEL, ...token }]);
    expect(axios.delete).toHaveBeenCalledWith(`${URL}/library/collections/901/items/13`, expect.anything());
    expect(putCalls().slice(1)).toEqual([['/library/collections/901/items/11/move', token]]);
  });

  test('a stored key answering 404 is replaced by a new smart collection', async () => {
    const gone = Object.assign(new Error('Not Found'), { response: { status: 404 } });
    axios.get
      .mockResolvedValueOnce(answer({ Directory: [{ key: 77, title: LABEL }] }))
      .mockResolvedValueOnce(answer({ Metadata: [episode('11')] }))
      .mockResolvedValueOnce(answer({ Metadata: [labelled('11', '2026-01-05')] }))
      .mockRejectedValueOnce(gone)
      .mockResolvedValueOnce(answer({ machineIdentifier: 'MACHINE' }));
    axios.post.mockResolvedValueOnce(answer({ Metadata: [{ ratingKey: 950 }] }));

    const result = await plexCollections.sync(adapterFor(), {
      title: 'YT: Mix', label: LABEL, storedKey: '900', order: 'newest',
      items: [{ ratingKey: '11', day: '20260105' }],
    });

    expect(result).toEqual({ id: '950', smart: true });
    expect(axios.delete).not.toHaveBeenCalled();
    expect(axios.post.mock.calls[0][2].params.smart).toBe(1);
  });

  test('a non-show library uses type 1', async () => {
    axios.get
      .mockResolvedValueOnce(answer({ Directory: [{ key: 5, title: LABEL }] }))
      .mockResolvedValueOnce(answer({ Metadata: [] }))
      .mockResolvedValueOnce(answer({ Metadata: [episode('21')] }))
      .mockResolvedValueOnce(answer({ machineIdentifier: 'MACHINE' }));
    axios.put.mockResolvedValue({});
    axios.post.mockResolvedValueOnce(answer({ Metadata: [{ ratingKey: 960 }] }));

    await plexCollections.sync(adapterFor({ show: false }), {
      title: 'YT: Mix', label: LABEL, storedKey: null, order: 'newest',
      items: [{ ratingKey: '21', day: null }],
    });

    expect(getCalls()[0]).toEqual(['/library/sections/2/label', { type: 1, ...token }]);
    expect(getCalls()[1]).toEqual(['/library/sections/2/all', { type: 1, label: '5', ...token }]);
    expect(putCalls()).toEqual([['/library/sections/2/all', { type: 1, id: '21', 'label[0].tag.tag': LABEL, ...token }]]);
    expect(axios.post.mock.calls[0][2].params).toEqual(expect.objectContaining({
      type: 1, uri: `${LIB}/sections/2/all?type=1&label=5&sort=${SORT}`,
    }));
  });

  test('with no items a regular collection is deleted and a smart one kept', async () => {
    axios.get.mockResolvedValue(answer({ Directory: [] }));
    axios.delete.mockResolvedValue({});
    const empty = { title: 'YT: Mix', label: LABEL, storedKey: '901', items: [] };

    expect(await plexCollections.sync(adapterFor(), { ...empty, order: 'playlist' })).toEqual({ id: null, smart: false });
    expect(axios.delete).toHaveBeenCalledWith(`${URL}/library/collections/901`, expect.anything());
    expect(await plexCollections.sync(adapterFor(), { ...empty, order: 'newest' })).toEqual({ id: '901', smart: true });
    expect(axios.delete).toHaveBeenCalledTimes(1);
  });
});
