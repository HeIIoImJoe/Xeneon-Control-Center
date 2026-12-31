// Runs inside the hidden YouTube Music page (YtmWeb.cs puts it there). It reads YouTube Music's own player, queue and pages
// and tells the companion when something changes, so nothing has to ask over and over. It never touches cookies or storage.
// Queue commands follow Pear Desktop (MIT, see THIRD-PARTY-NOTICES.md).
(() => {
  if (window !== top || location.host !== 'music.youtube.com' || window.td) return;
  const $ = (s) => document.querySelector(s), app = () => $('ytmusic-app'), P = () => $('#movie_player'), Q = () => $('#queue') || $('ytmusic-player-queue');
  const store = () => Q().getState(), ask = (path, body) => app().networkManager.fetch(path, body);
  const words = (t) => (!t ? '' : t.simpleText || (t.runs || []).map((r) => r.text).join('') || t.content || '');
  const all = (o, key, out = []) => { if (o && typeof o === 'object') for (const k in o) { if (k === key) out.push(o[k]); else all(o[k], key, out); } return out; };
  const first = (o, key) => { if (o && typeof o === 'object') { if (o[key] !== undefined) return o[key]; for (const k in o) { const x = first(o[k], key); if (x !== undefined) return x; } } };

  /* ---------- What is playing ---------- */

  const inner = (i) => i.playlistPanelVideoRenderer || (i.playlistPanelVideoWrapperRenderer && first(i.playlistPanelVideoWrapperRenderer.primaryRenderer, 'playlistPanelVideoRenderer'));
  const watch = (r) => (r.navigationEndpoint && r.navigationEndpoint.watchEndpoint) || {};
  const isVideo = (r) => /_(OMV|UGC|OFFICIAL_SOURCE_MUSIC)$/.test(first(watch(r), 'musicVideoType') || '');
  const entry = (r) => ({ videoId: r.videoId || watch(r).videoId, title: words(r.title), author: words(r.longBylineText).split(' • ')[0], artist: ((((r.longBylineText || {}).runs || []).map((x) => PAGE(x.navigationEndpoint)).find((x) => x && x.kind === 'ARTIST')) || {}).id, thumbnails: (r.thumbnail || {}).thumbnails || [], duration: words(r.lengthText), isVideo: isVideo(r) });
  const line = (i) => { const r = inner(i); return r && { ...entry(r), counterparts: ((i.playlistPanelVideoWrapperRenderer || {}).counterpart || []).map((c) => entry(first(c, 'playlistPanelVideoRenderer') || {})) }; };
  const lines = () => { const q = store().queue; return [...q.items, ...(q.automixItems || [])]; };

  // Where the song is, by the sound's own clock: getCurrentTime() sticks when a song is played again. When one song runs
  // straight into the next that clock runs on, so the new song counts from where it was then.
  let from0 = 0, last = { id: '', end: 0 };
  function time() {
    const v = P() && P().querySelector('video'), t = (v && v.currentTime) || 0, id = P() && P().getVideoData().video_id;
    if (id !== last.id) { from0 = last.end && t - from0 > last.end - 3 ? t : 0; last = { id, end: 0 }; }
    if (t < from0) from0 = 0; // loaded afresh
    last.end = (P() && P().getDuration()) || last.end;
    return t - from0;
  }
  function now() {
    const p = P(), s = store(), d = (p && p.getVideoData && p.getVideoData()) || {}, m = navigator.mediaSession && navigator.mediaSession.metadata;
    const id = d.video_id, is = (x) => x && (x.videoId || watch(x).videoId) === id,
      // Playing its video, the queue's own entry is still the song: the video is that entry's other version.
      r = all(lines()[store().queue.selectedItemIndex], 'playlistPanelVideoRenderer').find(is) || lines().map(inner).find(is), said = id && ((s.likeStatus || {}).videos || {})[id];
    const button = $('ytmusic-miniplayer like-button-view-model button, ytmusic-player-page like-button-view-model button'), old = $('ytmusic-player-bar #like-button-renderer');
    const like = said || (old ? old.getAttribute('like-status') : button && button.getAttribute('aria-pressed') === 'true' ? 'LIKE' : '');
    const ad = !!(s.player || {}).adPlaying, art = m && m.title === d.title ? [...m.artwork].map((a) => ({ url: a.src, width: parseInt(a.sizes, 10) || 0 })) : [];
    return { signedIn: !!(window.ytcfg && window.ytcfg.get('LOGGED_IN')), playlistId: d.list || '',
      video: !id ? null : { id, title: ad ? 'Advert' : d.title, author: ad ? 'YouTube Music carries on after it' : d.author, durationSeconds: p.getDuration(), likeStatus: like === 'LIKE' ? 2 : like === 'DISLIKE' ? 0 : 1, videoType: r && isVideo(r) ? '1' : '0',
        thumbnails: art.length ? art : r && r.thumbnail ? r.thumbnail.thumbnails : [{ url: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg', width: 480 }] },
      player: { trackState: { 1: 1, 3: 2 }[p && p.getPlayerState && p.getPlayerState()] || 0, videoProgress: p && p.getVideoData ? time() : 0,
        volume: p && p.getVolume ? p.getVolume() : 100, muted: !!(p && p.isMuted && p.isMuted()), rate: p && p.getPlaybackRate ? p.getPlaybackRate() : 1 } };
  }
  function queue() {
    const q = store().queue;
    return { selectedItemIndex: q.selectedItemIndex, shuffleEnabled: !!q.shuffleEnabled, repeatMode: Math.max(0, ['NONE', 'ALL', 'ONE'].indexOf(q.repeatMode)), items: lines().slice(0, 200).map(line).filter(Boolean) };
  }

  /* ---------- Told, not asked ---------- */

  // Loading the page brings back YouTube's last song, and it may start. Until something is pressed nothing sounds and that
  // song is not told: the tiles show the one kept by YtmWeb.cs, which the first press plays.
  let asked = false;
  document.addEventListener('play', (e) => { if (!asked) e.target.pause(); }, true);
  let queued = false, sentQueue = '', seen = null;
  const tell = () => {
    queued = false;
    if (!asked) return;
    try {
      const q = store().queue, same = seen && ['items', 'automixItems', 'selectedItemIndex', 'shuffleEnabled', 'repeatMode'].every((k) => seen[k] === q[k]);
      const out = { now: now() };
      if (!same) { seen = q; const text = JSON.stringify(queue()); if (text !== sentQueue) { sentQueue = text; out.queue = JSON.parse(text); } }
      window.chrome.webview.postMessage(out);
    } catch (e) { /* the page is still building itself */ }
  };
  const soon = () => { if (!queued) { queued = true; Promise.resolve().then(tell); } };
  // Now and then a new song loads but stays paused, or says it plays while its clock stands still. Within its first
  // seconds it is given a push, unless the person paused it.
  let nudging = 0, song = '';
  // It pauses only for the person: a press here, or Windows' own controls (a media key, a headset). Any other pause is
  // undone once; if it comes straight back, or YouTube is asking something, it is left alone. The PC logs which it was.
  let wanted = false, undone = 0;
  const note = (why) => window.chrome.webview.postMessage({ why });
  const mine = (why) => { nudging++; if (wanted) note(why); wanted = false; };
  const media = navigator.mediaSession, setHandler = media.setActionHandler.bind(media);
  const held = (f) => (x) => { mine('paused by a media key, a headset or another program'); if (f) f(x); else P().pauseVideo(); };
  media.setActionHandler = (name, f) => setHandler(name, name === 'pause' || name === 'stop' ? held(f) : name === 'play' && f ? (x) => { asked = true; f(x); } : f);
  setHandler('pause', held());
  const asking = () => [...document.querySelectorAll('tp-yt-paper-dialog')].some((n) => n.opened);
  async function keepOn() {
    const id = P().getVideoData().video_id;
    await new Promise((r) => setTimeout(r, 700)); // a seek, a new song and the end of one also pause for a moment
    if (!asked || !wanted || P().getPlayerState() !== 2 || P().getVideoData().video_id !== id || (store().player || {}).adPlaying) return;
    const again = Date.now() - undone < 10000;
    if (asking() || again) { wanted = false; return note(again ? 'paused again by itself, left paused' : 'paused by YouTube with a question'); }
    undone = Date.now();
    note('paused by itself, playing again');
    P().playVideo();
  }
  async function nudge() {
    const id = P().getVideoData().video_id;
    if (!asked || !id || id === song) return;
    song = id;
    const mine = ++nudging, v = P().querySelector('video');
    for (let i = 0, before = -1; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 700));
      if (mine !== nudging || (store().player || {}).adPlaying) return;
      const t = v.currentTime;
      if (v.readyState >= 3 && v.paused) P().playVideo();
      else if (v.readyState >= 3 && t === before) { P().pauseVideo(); P().seekTo(t, true); P().playVideo(); }
      else if (before >= 0 && t > before) return;
      before = t;
    }
  }
  const ready = new Promise((done) => {
    const timer = setInterval(() => {
      if (!app() || !app().networkManager || !Q() || !Q().getState || !P() || !P().getVideoData) return;
      clearInterval(timer);
      P().addEventListener('onStateChange', () => { soon(); nudge(); });
      const watchVideo = () => { const v = P().querySelector('video'); if (!v || v.td) return; v.td = true; sound().catch(() => {}); for (const e of ['seeked', 'ratechange', 'volumechange', 'playing', 'pause']) v.addEventListener(e, soon); v.addEventListener('loadedmetadata', soon); v.addEventListener('playing', () => { wanted = true; }); v.addEventListener('pause', () => { if (wanted && !v.ended) keepOn(); }); };
      P().addEventListener('onStateChange', watchVideo);
      watchVideo();
      // Nobody sees this page, so none of it is laid out or drawn: 50 MB less, and no spinner turning while a song loads.
      // YouTube then fetches a video's smallest picture by itself. Asking for it made it load songs twice, and videos stick.
      document.head.append(Object.assign(document.createElement('style'), { textContent: 'ytmusic-app { display: none !important; }' }));
      Q().queue.store.store.subscribe(soon);
      done('ok');
      // YtmWeb.cs waits for this first word, so it is sent although no song is told yet.
      window.chrome.webview.postMessage({ now: { signedIn: now().signedIn } });
    }, 100);
  });

  /* ---------- Buttons ---------- */

  const go = (endpoint) => app().handleNavigationEndpoint(endpoint);
  const fetched = async (ids, end) => {
    const r = await ask('/music/get_queue', { queueContextParams: store().queue.queueContextParams, queueInsertPosition: end ? 'INSERT_AT_END' : 'INSERT_AFTER_CURRENT_VIDEO', ...ids });
    return (r.queueDatas || []).map((x) => x.content).filter(Boolean);
  };
  const put = (items, index) => Q().dispatch({ type: 'ADD_ITEMS', payload: { nextQueueItemId: store().queue.nextQueueItemId, index, items, shuffleEnabled: false, shouldAssignIds: true } });
  const at = () => Math.max(0, store().queue.selectedItemIndex);
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (test, ms) => { for (const end = Date.now() + ms; Date.now() < end; await pause(50)) if (test()) return true; return false; };
  let swapping = Promise.resolve();
  async function swapTo(a) {
    const id = () => P().getVideoData().video_id, was = id(), v = () => P().querySelector('video');
    if (was === a.id) return;
    // Only 2 is paused: a song that is still loading is meant to play.
    const playing = P().getPlayerState() !== 2, from = time(), i = lines()[at()], bar = $('ytmusic-av-toggle');
    const r = i && all(i, 'playlistPanelVideoRenderer').find((x) => (x.videoId || watch(x).videoId) === a.id);
    if (!r || !bar) throw new Error('This song has no other version.');
    bar[isVideo(r) ? 'onVideoAvToggleTap' : 'onSongAvToggleTap'](new Event('tap'));
    if (!(await until(() => id() !== was, 4000))) throw new Error('YouTube Music did not switch.');
    song = id(); nudging++; // this looks after the new version itself
    // About one switch in ten sits loading for good; asking for the same place again frees it at once.
    for (let n = 0; n < 5 && !(await until(() => v().readyState >= 2 || id() === was, 1500)); n++) { const t = Math.max(v().currentTime, P().getCurrentTime()); P().seekTo(t > 3 ? t : from, true); }
    if (id() === was) return; // the person moved on meanwhile
    // Now and then it forgets the place and starts over.
    if (from > 8 && v().currentTime < 3 && v().duration > from + 3) P().seekTo(from, true);
    if (!playing) { wanted = false; return P().pauseVideo(); }
    P().playVideo();
    if (!(await until(() => P().getPlayerState() === 1, 1500)) && P().getPlayerState() === 2) P().playVideo();
  }
  // Which speaker the music plays through, by its name in Windows ('' is the PC's own choice). One that is not there
  // (earbuds in their case) leaves it on the PC's choice until it is back.
  let speaker = '';
  const outputs = async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.label && !['default', 'communications'].includes(d.deviceId));
  async function sound() {
    const d = speaker && (await outputs()).find((x) => x.label === speaker), v = P().querySelector('video'), to = d ? d.deviceId : '';
    if (v && v.sinkId !== to) await v.setSinkId(to);
    return !speaker || !!d;
  }
  navigator.mediaDevices.addEventListener('devicechange', () => sound().catch(() => {}));
  const does = {
    speaker: async (a) => {
      const was = speaker;
      speaker = a.name || '';
      if (await sound()) return;
      if (!a.keep) { speaker = was; await sound(); }
      throw new Error('That speaker is not connected just now.');
    },
    toggle: () => { nudging++; if ([1, 3].includes(P().getPlayerState())) { mine('paused in TileDock'); P().pauseVideo(); } else P().playVideo(); },
    pause: () => { nudging++; mine('paused in TileDock'); P().pauseVideo(); },
    next: () => P().nextVideo(),
    previous: () => P().previousVideo(),
    seek: (a) => P().seekTo(a.value, true),
    volume: (a) => { P().unMute(); P().setVolume(a.value); },
    speed: (a) => P().setPlaybackRate(a.value),
    shuffle: () => Q().queue.shuffle(),
    repeat: (a) => Q().dispatch({ type: 'SET_REPEAT', payload: ['NONE', 'ALL', 'ONE'][a.value] || 'NONE' }),
    // YouTube Music's own command, so its page, its queue and the account agree.
    like: (a) => app().handleServiceEndpoint({ likeEndpoint: { status: now().video.likeStatus === (a.down ? 0 : 2) ? 'INDIFFERENT' : a.down ? 'DISLIKE' : 'LIKE', target: { videoId: now().video.id } } }),
    queue: (a) => { const n = store().queue.items.length, i = lines()[a.value]; if (a.value < n) Q().dispatch({ type: 'SET_INDEX', payload: a.value }); else if (i) go({ watchEndpoint: watch(inner(i)) }); },
    move: (a) => Q().dispatch({ type: 'MOVE_ITEM', payload: { fromIndex: a.value, toIndex: a.to } }),
    remove: (a) => Q().dispatch({ type: 'REMOVE_ITEM', payload: a.value }),
    add: async (a) => { const items = await fetched(a.list ? { playlistId: a.list } : { videoIds: [a.id] }, a.end); if (!items.length) throw new Error('YouTube Music did not give that song.'); put(items, a.end ? store().queue.items.length : at() + 1); },
    // kept: the song the tiles show. When the page has it loaded already it starts at once.
    play: (a) => a.kept && P().getVideoData().video_id === a.id && store().queue.items.length ? (P().seekTo(a.at || 0, true), P().playVideo()) : go(a.id ? { watchEndpoint: { videoId: a.id, ...(a.list && { playlistId: a.list }), ...(a.at > 5 && { startTimeSeconds: Math.floor(a.at) }), ...(a.params && { params: a.params }) } } : { watchPlaylistEndpoint: { playlistId: a.list, ...(a.params && { params: a.params }) } }),
    // The song's other version (its music video, or back): YouTube Music's own Song/Video switch, which keeps the place.
    // One at a time: two screens may ask for the same video, and the second then finds it done.
    swap: (a) => (swapping = swapping.catch(() => {}).then(() => swapTo(a))),
    save: async (a) => { const r = await ask('/browse/edit_playlist', { playlistId: a.list, actions: [{ action: 'ACTION_ADD_VIDEO', addedVideoId: a.id }] }); if (r.status !== 'STATUS_SUCCEEDED') throw new Error('YouTube Music did not save it.'); }
  };

  /* ---------- Pages: one reader for all of them ---------- */

  const PAGE = (e) => { const b = e && e.browseEndpoint; return b ? { id: b.browseId, params: b.params, kind: (/_(ARTIST|ALBUM|PLAYLIST|AUDIOBOOK|USER_CHANNEL|PODCAST_SHOW_DETAIL_PAGE)$/.exec(first(b, 'pageType') || '') || [])[1] } : undefined; };
  const plays = (e) => { const w = e && (e.watchEndpoint || e.watchPlaylistEndpoint); return w ? { id: w.videoId, list: w.playlistId, params: w.params } : undefined; };
  const picture = (r) => { const t = all({ a: r.thumbnail, b: r.thumbnailRenderer, c: r.foregroundThumbnail }, 'thumbnails')[0] || []; return t.length ? t[t.length - 1].url : ''; };
  function item(x) {
    const l = x.musicResponsiveListItemRenderer, r = l || x.musicTwoRowItemRenderer || x.musicMultiRowListItemRenderer || x.musicCardShelfRenderer, n = x.musicNavigationButtonRenderer;
    if (n) return { title: words(n.buttonText), kind: 'MOOD', open: PAGE(n.clickCommand), color: first(n, 'leftStripeColor') };
    if (!r || r.musicItemRendererDisplayPolicy === 'MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT') return null;
    const cols = l ? l.flexColumns.map((c) => c.musicResponsiveListItemFlexColumnRenderer.text || {}) : [r.title || {}, r.subtitle || {}];
    const runs = cols.flatMap((c) => c.runs || []), links = runs.map((q) => PAGE(q.navigationEndpoint)).filter(Boolean), over = first({ a: r.overlay, b: r.thumbnailOverlay }, 'playNavigationEndpoint');
    const own = r.navigationEndpoint || r.onTap || ((cols[0].runs || [])[0] || {}).navigationEndpoint, play = plays(own) || plays(over) || (l && l.playlistItemData && { id: l.playlistItemData.videoId });
    const open = PAGE(own), title = words(cols[0]);
    return title ? { title, sub: cols.slice(1).map(words).filter(Boolean).join(' • '), time: l && l.fixedColumns ? words(first(l.fixedColumns, 'text')) : '', art: picture(r), kind: open ? open.kind : 'SONG', play, open,
      artist: (links.find((k) => k.kind === 'ARTIST') || {}).id, album: (links.find((k) => k.kind === 'ALBUM') || {}).id } : null;
  }
  const more = (o) => { const c = first(o, 'continuationItemRenderer') || first(o, 'nextContinuationData'); return c ? first(c, 'token') || c.continuation : undefined; };
  function read(r) {
    const sections = [], loose = [];
    const add = (title, contents, s, extra) => { const items = (contents || []).map(item).filter(Boolean); if (items.length) sections.push({ title, items, ...extra, next: more(contents) || more(s && s.continuations) }); };
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      for (const k in o) {
        const s = o[k];
        if (k === 'musicCarouselShelfRenderer') add(words(first(s.header, 'title')), s.contents, s, { more: PAGE((first(s.header, 'moreContentButton') || { buttonRenderer: {} }).buttonRenderer.navigationEndpoint) });
        else if (k === 'musicShelfRenderer') add(words(s.title), s.contents, s, { more: PAGE(s.bottomEndpoint) });
        else if (k === 'musicPlaylistShelfRenderer') add('', s.contents, s);
        else if (k === 'gridRenderer') add(words(first(s.header, 'title')), s.items, s);
        else if (k === 'musicCardShelfRenderer') add('Top result', [{ musicCardShelfRenderer: s }, ...(s.contents || [])], s);
        else if (k === 'continuationItems') add('', s, null);
        else if (k === 'musicPlaylistShelfContinuation' || k === 'musicShelfContinuation' || k === 'gridContinuation') add('', s.contents || s.items, s);
        else if (k === 'musicResponsiveListItemRenderer') { const i = item({ [k]: s }); if (i) loose.push(i); } // search gives its results one by one
        else if (!/[hH]eader$|^header$|menu|playerOverlays/.test(k)) walk(s);
      }
    };
    walk(r);
    if (loose.length) sections.push({ title: '', items: loose });
    const H = ['musicResponsiveHeaderRenderer', 'musicImmersiveHeaderRenderer', 'musicDetailHeaderRenderer', 'musicVisualHeaderRenderer', 'musicEditablePlaylistDetailHeaderRenderer'].map((k) => first(r, k)).find(Boolean);
    const h = H && H.header ? Object.values(H.header)[0] : H, button = h && (first(h, 'playNavigationEndpoint') || first(h.playButton, 'navigationEndpoint'));
    const message = first(r, 'messageRenderer');
    return { sections, next: more((first(r, 'sectionListRenderer') || {}).continuations) || more((first(r, 'sectionListContinuation') || {}).continuations), chips: all(r, 'chipCloudChipRenderer').map((c) => ({ title: words(c.text), on: !!c.isSelected, open: PAGE(c.navigationEndpoint), search: ((c.navigationEndpoint || {}).searchEndpoint || {}).params })).filter((c) => c.title && (c.open || c.search)),
      head: h && { title: words(h.title), sub: [h.straplineTextOne, h.subtitle, h.secondSubtitle].map(words).filter(Boolean).join(' • '), art: picture(h), about: words(first(h.description, 'description') || h.description), play: plays(button), shuffle: plays(first(h.startRadioButton ? h.playButton : null, 'navigationEndpoint')) },
      message: message ? words(message.text) : '' };
  }
  const tabs = async (id, kind) => { const t = all(await ask('/next', { videoId: id }), 'tabRenderer').map((x) => PAGE(x.endpoint)).find((x) => x && x.id.startsWith(kind)); return t && ask('/browse', { browseId: t.id }); };
  const pages = {
    queue: async () => queue(),
    speakers: async () => (await outputs()).map((d) => d.label),
    browse: async (a) => read(await ask('/browse', { browseId: a.id, ...(a.params && { params: a.params }) })),
    next: async (a) => read(await ask(a.search ? '/search' : '/browse', { continuation: a.token })),
    search: async (a) => read(await ask('/search', { query: a.q, ...(a.params && { params: a.params }) })),
    suggest: async (a) => all(await ask('/music/get_search_suggestions', { input: a.q }), 'searchSuggestionRenderer').map((s) => words(s.suggestion)),
    related: async (a) => read((await tabs(a.id, 'MPTR')) || {}),
    lyrics: async (a) => { const s = first(await tabs(a.id, 'MPLY'), 'musicDescriptionShelfRenderer') || {}; return { text: words(s.description), from: words(s.footer) }; },
    lists: async (a) => all(await ask('/playlist/get_add_to_playlist', { videoIds: [a.id] }), 'playlistAddToOptionRenderer').map((x) => ({ id: x.playlistId, title: words(x.title), has: x.containsSelectedVideos === 'ALL' }))
  };

  window.td = { ready, now, queue, read, tell: () => { seen = null; sentQueue = ''; tell(); },
    // YtmWeb.cs asks with a number and hears back under it.
    answer: async (n, work) => { let r; try { r = { n, ok: await work() }; } catch (e) { r = { n, error: String((e && e.message) || e) }; } window.chrome.webview.postMessage(r); },
    do: async (action, a) => { await ready; if (!['speaker', 'volume', 'speed'].includes(action)) asked = true; await does[action](a || {}); return now(); },
    page: async (kind, a) => { await ready; return pages[kind](a || {}); } };
})();
