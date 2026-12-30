// Oikeeta Suomee — Eller serbest sesli çalışma & cep sözlüğü (sıfır bağımlılık, ES Module).

const DATA_URL = './data/';
const THEME_KEY = 'puhekieli.theme.v1';
const RECENT_KEY = 'puhekieli.recent.v1';
const TAG_FILTERS = ['Tümü', 'slg.', 'ark.', 'halv.', 'vulg.', 'murr.'];
const MAX_RESULTS = 100;
const MAX_RECENT = 10;

const state = {
  index: null,
  letterCache: new Map(),
  allEntriesPromise: null,
  tag: 'Tümü',
  query: '',
  results: [],
  totalMatches: 0,
  pool: [],
  entry: null,
  autoPlay: false,
  playToken: 0,
  voice: null,
  recent: [],
};

let searchSeq = 0;
let toastTimer = null;
let els = {};

function $(id) {
  return document.getElementById(id);
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '"') return '&quot;';
    return '&#39;';
  });
}

export function normalizeText(str) {
  return String(str ?? '')
    .toLowerCase()
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/å/g, 'a');
}

function showToast(message) {
  const el = $('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

/* ---------- Tema ---------- */

function loadTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'dark' || saved === 'light' ? saved : null;
  } catch {
    return null;
  }
}

function applyTheme(theme) {
  const value = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', value);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', value === 'dark' ? '#101513' : '#f4f1e8');
  if (els.themeToggle) {
    els.themeToggle.textContent = value === 'dark' ? '☀️ Açık' : '🌙 Koyu';
    els.themeToggle.setAttribute('aria-pressed', value === 'dark' ? 'true' : 'false');
  }
}

/* ---------- Son bakılanlar ---------- */

function loadRecent() {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item) =>
          item &&
          typeof item.id === 'string' &&
          typeof item.letter === 'string' &&
          typeof item.headword === 'string',
      )
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

function saveRecent() {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(state.recent.slice(0, MAX_RECENT)));
  } catch {
    // Depolama yoksa sessizce devam et.
  }
}

function pushRecent(entry) {
  const item = {
    id: entry.id,
    letter: String(entry.letter || (entry.id || '').split('_')[0] || '').toLowerCase(),
    headword: entry.headword,
  };
  state.recent = [item, ...state.recent.filter((x) => x.id !== item.id)].slice(0, MAX_RECENT);
  saveRecent();
  renderRecent();
}

function renderRecent() {
  if (!els.recentRow) return;
  els.recentRow.hidden = state.recent.length === 0;
  els.recentChips.innerHTML = state.recent
    .map(
      (item) =>
        `<button type="button" class="chip" data-id="${escapeHTML(item.id)}" data-letter="${escapeHTML(item.letter)}">${escapeHTML(item.headword)}</button>`,
    )
    .join('');
}

/* ---------- Veri yükleme ---------- */

async function loadIndex() {
  if (state.index) return state.index;
  const res = await fetch(DATA_URL + 'search_index.json');
  if (!res.ok) throw new Error('search_index.json yüklenemedi');
  state.index = await res.json();
  return state.index;
}

async function loadLetter(letter) {
  const key = String(letter || '').toLowerCase();
  if (!key) throw new Error('Harf bilgisi yok');
  if (!state.letterCache.has(key)) {
    const promise = fetch(DATA_URL + encodeURIComponent(key) + '.json').then((res) => {
      if (!res.ok) throw new Error(key + '.json yüklenemedi');
      return res.json();
    });
    state.letterCache.set(key, promise);
    promise.catch(() => state.letterCache.delete(key));
  }
  return state.letterCache.get(key);
}

async function loadAllEntries() {
  if (!state.allEntriesPromise) {
    state.allEntriesPromise = (async () => {
      const index = await loadIndex();
      const letters = [...new Set(index.map((it) => String(it.l || '').toLowerCase()).filter(Boolean))];
      const all = [];
      await Promise.all(
        letters.map(async (letter) => {
          try {
            const list = await loadLetter(letter);
            for (const entry of list) {
              all.push({ ...entry, letter: entry.letter || letter });
            }
          } catch {
            // Tek harf dosyası yüklenemezse diğerleriyle devam et.
          }
        }),
      );
      return all;
    })();
    state.allEntriesPromise.catch(() => {
      state.allEntriesPromise = null;
    });
  }
  return state.allEntriesPromise;
}

/* ---------- Arama ---------- */

function entryEnText(entry) {
  return (entry.senses || [])
    .map((s) => s.en_translation || '')
    .filter(Boolean)
    .join('; ');
}

function rankItems(items, query, getHead, getEn) {
  const raw = String(query || '').trim().toLowerCase();
  const q = normalizeText(raw);
  if (!q) return items;
  const starts = [];
  const contains = [];
  const english = [];
  const seen = new Set();
  const add = (list, item) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    list.push(item);
  };
  for (const item of items) {
    const h = String(getHead(item) || '').toLowerCase();
    const nh = normalizeText(h);
    const en = String(getEn(item) || '').toLowerCase();
    const nen = normalizeText(en);
    if (h.startsWith(raw) || nh.startsWith(q)) add(starts, item);
    else if (h.includes(raw) || nh.includes(q)) add(contains, item);
    else if (en.includes(raw) || nen.includes(q)) add(english, item);
  }
  return [...starts, ...contains, ...english];
}

async function runSearch() {
  const seq = ++searchSeq;
  const query = state.query;
  try {
    if (state.tag !== 'Tümü') {
      const all = await loadAllEntries();
      if (seq !== searchSeq) return;
      const tagLower = state.tag.toLowerCase();
      const tagList = all.filter((e) =>
        (e.tags || []).some((t) => String(t).toLowerCase() === tagLower),
      );
      const matches = query.trim()
        ? rankItems(tagList, query, (e) => e.headword, entryEnText)
        : tagList;
      state.pool = matches.map((e) => ({
        id: e.id,
        letter: String(e.letter || '').toLowerCase(),
        headword: e.headword,
      }));
      state.results = matches.slice(0, MAX_RESULTS).map((e) => ({
        id: e.id,
        letter: String(e.letter || '').toLowerCase(),
        headword: e.headword,
        en: entryEnText(e),
      }));
      state.totalMatches = matches.length;
    } else if (query.trim()) {
      const index = await loadIndex();
      if (seq !== searchSeq) return;
      const matches = rankItems(index, query, (it) => it.h, (it) => it.en || '');
      state.pool = matches.map((it) => ({
        id: it.id,
        letter: String(it.l || '').toLowerCase(),
        headword: it.h,
      }));
      state.results = matches.slice(0, MAX_RESULTS).map((it) => ({
        id: it.id,
        letter: String(it.l || '').toLowerCase(),
        headword: it.h,
        en: it.en || '',
      }));
      state.totalMatches = matches.length;
    } else {
      state.pool = [];
      state.results = [];
      state.totalMatches = 0;
    }
  } catch (err) {
    if (seq === searchSeq) showToast('Arama yapılamadı: ' + err.message);
    return;
  }
  renderResults();
}

function renderResults() {
  if (!els.resultsPanel) return;
  const show = state.results.length > 0 || state.tag !== 'Tümü';
  els.resultsPanel.hidden = !show;
  if (!show) return;
  els.resultsInfo.textContent =
    state.results.length === 0
      ? 'Sonuç bulunamadı.'
      : `${state.totalMatches} kelime bulundu`;
  els.resultsList.innerHTML = state.results
    .map(
      (item) => `
      <button type="button" class="result-item" data-id="${escapeHTML(item.id)}" data-letter="${escapeHTML(item.letter)}">
        <span class="result-head">${escapeHTML(item.headword)}</span>
        <span class="result-en">${escapeHTML(item.en || '')}</span>
      </button>`,
    )
    .join('');
}

/* ---------- Sesli okuma ---------- */

const speechSupported =
  typeof window !== 'undefined' &&
  'speechSynthesis' in window &&
  typeof SpeechSynthesisUtterance !== 'undefined';

function pickVoice() {
  if (!speechSupported) return null;
  let voices = [];
  try {
    voices = speechSynthesis.getVoices() || [];
  } catch {
    voices = [];
  }
  if (!voices.length) return null;
  if (state.voice && voices.includes(state.voice)) return state.voice;
  state.voice = voices.find((v) => /^fi/i.test(v.lang)) || null;
  return state.voice;
}

if (speechSupported) {
  try {
    speechSynthesis.addEventListener('voiceschanged', () => {
      state.voice = null;
    });
  } catch {
    // Bazı tarayıcılar olayı desteklemez; sessizce geç.
  }
}

function speakText(text) {
  return new Promise((resolve) => {
    if (!speechSupported || !text) {
      resolve();
      return;
    }
    try {
      if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(String(text));
      utterance.lang = 'fi-FI';
      utterance.rate = 0.92;
      const voice = pickVoice();
      if (voice) utterance.voice = voice;
      let finished = false;
      let timer = null;
      const done = () => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        resolve();
      };
      utterance.onend = done;
      utterance.onerror = done;
      timer = setTimeout(done, Math.max(5000, String(text).length * 280));
      speechSynthesis.speak(utterance);
    } catch {
      resolve();
    }
  });
}

function cancelSpeech() {
  if (!speechSupported) return;
  try {
    speechSynthesis.cancel();
  } catch {
    // yok say
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ---------- Kelime seçimi ve gezinme ---------- */

function renderCard() {
  if (!els.wordCard) return;
  const entry = state.entry;
  if (!entry) {
    els.wordCard.innerHTML = `
      <div class="card-empty">
        <p class="card-empty-title">Kelime seçin</p>
        <p class="muted">Yukarıdan arayın, etiket seçin veya ▶ Otomatik Oynat ile eller serbest dinleyin.</p>
      </div>`;
    return;
  }
  const s0 = (entry.senses || [])[0] || {};
  const tags = (entry.tags || [])
    .map((t) => `<span class="tag">${escapeHTML(t)}</span>`)
    .join('');
  const examples = (s0.examples || []).slice(0, 3);
  const letter = String(entry.letter || (entry.id || '').split('_')[0] || '').toUpperCase();
  els.wordCard.innerHTML = `
    <div class="card-head">
      <span class="card-letter" aria-hidden="true">${escapeHTML(letter)}</span>
      <div class="tags">${tags}</div>
    </div>
    <h2 class="headword" lang="fi">${escapeHTML(entry.headword)}</h2>
    ${s0.fi_explanation ? `<p class="explanation" lang="fi">${escapeHTML(s0.fi_explanation)}</p>` : ''}
    ${s0.en_translation ? `<p class="en"><span class="label">EN</span><br />${escapeHTML(s0.en_translation)}</p>` : ''}
    ${s0.tr_translation ? `<p class="tr"><span class="label">TR</span><br />${escapeHTML(s0.tr_translation)}</p>` : ''}
    ${
      examples.length
        ? `<div class="examples">
            <h3 class="label">Örnek cümleler</h3>
            <ul>${examples.map((ex) => `<li lang="fi">${escapeHTML(ex)}</li>`).join('')}</ul>
          </div>`
        : ''
    }`;
}

function updateAutoButton() {
  if (!els.autoBtn) return;
  els.autoBtn.textContent = state.autoPlay ? '⏸ Durdur' : '▶ Otomatik Oynat';
  els.autoBtn.setAttribute('aria-pressed', state.autoPlay ? 'true' : 'false');
}

function stopAutoPlay(cancel = true) {
  state.autoPlay = false;
  state.playToken += 1;
  if (cancel) cancelSpeech();
  updateAutoButton();
}

function nextPoolItem(direction) {
  const pool = state.pool;
  const curId = state.entry ? state.entry.id : null;
  if (pool && pool.length) {
    const idx = pool.findIndex((x) => x.id === curId);
    if (idx === -1) return pool[Math.floor(Math.random() * pool.length)];
    return pool[(idx + direction + pool.length) % pool.length];
  }
  const index = state.index || [];
  if (!index.length) return null;
  const curIdx = index.findIndex((x) => x.id === curId);
  if (curIdx !== -1) {
    const next = index[(curIdx + direction + index.length) % index.length];
    return { id: next.id, letter: String(next.l || '').toLowerCase(), headword: next.h };
  }
  const pick = index[Math.floor(Math.random() * index.length)];
  return { id: pick.id, letter: String(pick.l || '').toLowerCase(), headword: pick.h };
}

async function loadEntryForItem(item) {
  if (!item) return null;
  const list = await loadLetter(item.letter);
  const entry = list.find((e) => e.id === item.id) || null;
  if (entry && !entry.letter) entry.letter = item.letter;
  return entry;
}

async function selectItem(item, { speak = false } = {}) {
  if (!item) return;
  try {
    if (!state.index) {
      try {
        await loadIndex();
      } catch {
        // Dizin yoksa yine de harf dosyasıyla devam et.
      }
    }
    const entry = await loadEntryForItem(item);
    if (!entry) {
      showToast('Kelime bulunamadı.');
      return;
    }
    state.entry = entry;
    pushRecent(entry);
    renderCard();
    if (speak) {
      stopAutoPlay(true);
      await speakText(entry.headword);
    }
  } catch (err) {
    showToast('Kelime yüklenemedi: ' + err.message);
  }
}

async function navigate(direction, speak = true) {
  stopAutoPlay(true);
  if (!state.index) {
    try {
      await loadIndex();
    } catch {
      // devam et
    }
  }
  const item = nextPoolItem(direction);
  if (!item) {
    showToast('Kelime bulunamadı.');
    return;
  }
  await selectItem(item, { speak });
}

/* ---------- Otomatik oynat ---------- */

async function autoPlayLoop(token) {
  let first = true;
  while (state.autoPlay && token === state.playToken) {
    let entry = null;
    if (first && state.entry) {
      entry = state.entry;
    } else {
      const item = nextPoolItem(1);
      if (!item) {
        showToast('Çalınacak kelime yok.');
        break;
      }
      try {
        entry = await loadEntryForItem(item);
      } catch {
        entry = null;
      }
    }
    first = false;
    if (token !== state.playToken) break;
    if (!entry) continue;

    state.entry = entry;
    pushRecent(entry);
    renderCard();

    await speakText(entry.headword);
    if (token !== state.playToken) break;
    await sleep(1000);
    if (token !== state.playToken) break;

    const example = ((entry.senses || [])[0] || {}).examples?.[0];
    if (example) {
      await speakText(example);
      if (token !== state.playToken) break;
    }
    await sleep(2000);
  }
  if (token === state.playToken && state.autoPlay) {
    stopAutoPlay(false);
  }
}

async function startAutoPlay() {
  if (!state.index) {
    try {
      await loadIndex();
    } catch (err) {
      showToast('Sözlük verisi yüklenemedi: ' + err.message);
      return;
    }
  }
  if (state.autoPlay) return;
  state.autoPlay = true;
  state.playToken += 1;
  const token = state.playToken;
  updateAutoButton();
  autoPlayLoop(token);
}

function toggleAutoPlay() {
  if (state.autoPlay) stopAutoPlay(true);
  else startAutoPlay();
}

async function listenAgain() {
  if (!state.entry) {
    showToast('Önce bir kelime seçin.');
    return;
  }
  stopAutoPlay(true);
  await speakText(state.entry.headword);
}

/* ---------- Arayüz kurulumu ---------- */

function renderTagChips() {
  if (!els.tagChips) return;
  els.tagChips.innerHTML = TAG_FILTERS.map((tag) => {
    const active = tag === state.tag;
    return `<button type="button" class="chip${active ? ' active' : ''}" data-tag="${escapeHTML(tag)}" aria-pressed="${active ? 'true' : 'false'}">${escapeHTML(tag)}</button>`;
  }).join('');
}

function init() {
  els = {
    themeToggle: $('themeToggle'),
    searchInput: $('searchInput'),
    clearBtn: $('clearBtn'),
    tagChips: $('tagChips'),
    recentRow: $('recentRow'),
    recentChips: $('recentChips'),
    resultsPanel: $('resultsPanel'),
    resultsInfo: $('resultsInfo'),
    resultsList: $('resultsList'),
    wordCard: $('wordCard'),
    prevBtn: $('prevBtn'),
    autoBtn: $('autoBtn'),
    nextBtn: $('nextBtn'),
    listenBtn: $('listenBtn'),
  };

  state.recent = loadRecent();
  const prefersDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(loadTheme() || (prefersDark ? 'dark' : 'light'));

  renderTagChips();
  renderRecent();
  renderCard();
  renderResults();

  els.themeToggle.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // yok say
    }
  });

  let searchTimer = null;
  els.searchInput.addEventListener('input', () => {
    state.query = els.searchInput.value;
    els.clearBtn.hidden = !state.query;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      runSearch();
    }, 130);
  });
  els.clearBtn.addEventListener('click', () => {
    els.searchInput.value = '';
    state.query = '';
    els.clearBtn.hidden = true;
    els.searchInput.focus();
    runSearch();
  });

  els.tagChips.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tag]');
    if (!btn) return;
    state.tag = btn.dataset.tag;
    renderTagChips();
    runSearch();
  });

  els.resultsList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-id]');
    if (!btn) return;
    selectItem({ id: btn.dataset.id, letter: btn.dataset.letter }, { speak: true });
  });
  els.recentChips.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-id]');
    if (!btn) return;
    selectItem({ id: btn.dataset.id, letter: btn.dataset.letter }, { speak: true });
  });

  els.prevBtn.addEventListener('click', () => navigate(-1));
  els.nextBtn.addEventListener('click', () => navigate(1));
  els.autoBtn.addEventListener('click', toggleAutoPlay);
  els.listenBtn.addEventListener('click', listenAgain);

  if (!speechSupported) {
    els.listenBtn.disabled = true;
    els.autoBtn.disabled = true;
    els.listenBtn.title = 'Bu tarayıcı sesli okumayı desteklemiyor';
    showToast('Bu tarayıcı sesli okumayı desteklemiyor. Sözlük yine çalışır.');
  }

  loadIndex().catch((err) => {
    showToast('Sözlük verisi yüklenemedi: ' + err.message);
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

init();
