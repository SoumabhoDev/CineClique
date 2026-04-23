/* ═══════════════════════════════════════════════════════════
   CineClique — Vanilla JS frontend
   Poster strategy: localStorage cache → /api/poster (OMDB)
═══════════════════════════════════════════════════════════ */

const API = '';
const POSTER_CACHE_KEY = 'cineclique_posters_v9';
const POSTER_TTL_MS    = 30 * 24 * 60 * 60 * 1000; // 30 days

// In-flight dedup: prevent multiple simultaneous requests for same movie
const _posterInflight = new Map();

// ── LocalStorage poster cache ─────────────────────────────
function _readPosterCache() {
  try { return JSON.parse(localStorage.getItem(POSTER_CACHE_KEY) || '{}'); }
  catch(e) { return {}; }
}
function _writePosterCache(cache) {
  try { localStorage.setItem(POSTER_CACHE_KEY, JSON.stringify(cache)); }
  catch(e) {
    // Storage full — prune oldest 20% then retry
    try {
      const entries = Object.entries(cache).sort((a,b) => a[1].ts - b[1].ts);
      const pruned  = Object.fromEntries(entries.slice(Math.floor(entries.length * 0.2)));
      localStorage.setItem(POSTER_CACHE_KEY, JSON.stringify(pruned));
    } catch(_) { /* give up silently */ }
  }
}

/**
 * Get poster URL for a movie. Returns Promise<string|null>.
 * Cache hit → instant resolve.
 * Cache miss → calls /api/poster, caches result, resolves.
 * Deduplicates concurrent calls for the same movie.
 */
function getPosterUrl(movieId, title) {
  const cacheKey = String(movieId || ('title:' + title));
  const cache    = _readPosterCache();
  const now      = Date.now();

  // 1. Cache hit
  const hit = cache[cacheKey];
  if (hit && (now - hit.ts) < POSTER_TTL_MS) {
    return Promise.resolve(hit.url);
  }

  // 2. Dedup in-flight
  if (_posterInflight.has(cacheKey)) {
    return _posterInflight.get(cacheKey);
  }

  // 3. Fetch
  const params = new URLSearchParams();
  if (movieId) params.set('id', movieId);
  if (title)   params.set('title', title);

  const p = fetch(API + '/api/poster?' + params)
    .then(r => r.ok ? r.json() : { url: null })
    .then(data => {
      const url = data.url || null;
      const fresh = _readPosterCache();
      fresh[cacheKey] = { url, ts: now };
      _writePosterCache(fresh);
      _posterInflight.delete(cacheKey);
      return url;
    })
    .catch(() => { _posterInflight.delete(cacheKey); return null; });

  _posterInflight.set(cacheKey, p);
  return p;
}

/** Attach a poster image to a card's .card-poster element. */
function attachPoster(posterEl, movieId, title) {
  getPosterUrl(movieId, title).then(url => {
    if (!url) return;
    const img = posterEl.querySelector('img');
    if (!img) return;
    img.onload  = () => img.classList.add('loaded');
    img.onerror = () => {};
    img.src = url;
  });
}

// ── State ─────────────────────────────────────────────────
let debounceTimer = null;

// ── Init ──────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  loadStats();
  loadGenres();
  loadMovies();
  bindEvents();
});

// ── View Switching ────────────────────────────────────────
function showView(name) {
  document.querySelectorAll('.view').forEach(v => {
    v.classList.toggle('active', v.id === ('view-' + name));
    v.classList.toggle('hidden', v.id !== ('view-' + name));
  });
  document.querySelectorAll('.nav-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.view === name);
  });
}

// ── Stats ─────────────────────────────────────────────────
async function loadStats() {
  try {
    const data = await get('/api/stats');
    const el = document.getElementById('header-stats');
    el.innerHTML =
      '<div class="stat-chip"><span>' + (data.movies || '—') + '</span> films</div>' +
      '<div class="stat-chip"><span>' + (data.actors || '—') + '</span> actors</div>' +
      '<div class="stat-chip"><span>' + (data.crew   || '—') + '</span> crew</div>';
  } catch(e) {}
}

// ── Genres ────────────────────────────────────────────────
async function loadGenres() {
  try {
    const genres = await get('/api/genres');
    const sel = document.getElementById('genre-filter');
    genres.forEach(g => {
      const o = document.createElement('option');
      o.value = g; o.textContent = g;
      sel.appendChild(o);
    });
  } catch(e) {}
}

// ── Movies ────────────────────────────────────────────────
async function loadMovies() {
  const search = document.getElementById('search-input').value.trim();
  const genre  = document.getElementById('genre-filter').value;
  const sort   = document.getElementById('sort-select').value;

  setLoading(true);

  const params = new URLSearchParams({ sort: sort, limit: 40 });
  if (search) params.set('search', search);
  if (genre)  params.set('genre', genre);

  try {
    const movies = await get('/api/movies?' + params);
    renderMovies(movies);
  } catch(e) {
    showEmpty();
  } finally {
    setLoading(false);
  }
}

function renderMovies(movies) {
  const grid  = document.getElementById('movies-grid');
  const empty = document.getElementById('empty-state');

  if (!movies.length) { grid.innerHTML = ''; showEmpty(); return; }
  empty.classList.add('hidden');

  grid.innerHTML = movies.map(function(m, i) {
    const genres    = (m.genres || []).slice(0, 2);
    const budgetFmt = m.budget > 0 ? ('$' + (m.budget / 1e6).toFixed(1) + 'M') : null;
    return (
      '<div class="movie-card" onclick="openModal(' + m.id + ')" style="animation-delay:' + (i * 0.03) + 's" data-id="' + m.id + '">' +
        '<div class="card-rank">#' + (i + 1) + '</div>' +
        '<div class="card-poster" id="poster-' + m.id + '">' +
          '<img alt="' + esc(m.title) + ' poster" loading="lazy" />' +
          '<div class="poster-placeholder">' +
            '<span class="ph-icon">🎬</span>' +
            '<span class="ph-title">' + esc(m.title) + '</span>' +
          '</div>' +
          (m.rating != null ? '<div class="poster-rating">' + m.rating.toFixed(1) + '</div>' : '') +
        '</div>' +
        '<div class="card-body">' +
          '<div class="card-title">' + esc(m.title) + '</div>' +
          '<div class="card-rating">' +
            '<span class="rating-star">★</span>' +
            '<span class="rating-val">' + (m.rating != null ? m.rating.toFixed(1) : '—') + '</span>' +
            '<span class="rating-count">(' + fmtNum(m.rating_count) + ')</span>' +
          '</div>' +
          '<div class="card-genres">' +
            genres.map(function(g){ return '<span class="genre-tag">' + esc(g) + '</span>'; }).join('') +
            (m.genres && m.genres.length > 2 ? '<span class="genre-tag muted">+' + (m.genres.length - 2) + '</span>' : '') +
          '</div>' +
          (budgetFmt ? '<div class="card-budget">Budget: <span>' + budgetFmt + '</span></div>' : '') +
        '</div>' +
      '</div>'
    );
  }).join('');

  // Lazily attach posters
  movies.forEach(function(m) {
    const posterEl = document.getElementById('poster-' + m.id);
    if (posterEl) attachPoster(posterEl, m.id, m.title);
  });
}

// ── Movie Detail Modal ────────────────────────────────────
async function openModal(movieId) {
  const overlay = document.getElementById('modal-overlay');
  const content = document.getElementById('modal-content');
  overlay.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  content.innerHTML = '<div style="padding:60px;text-align:center;color:var(--text-dim)"><span class="spinner"></span></div>';

  try {
    const [movie, recs, posterUrl] = await Promise.all([
      get('/api/movies/' + movieId),
      get('/api/recommend?id=' + movieId),
      getPosterUrl(movieId, ''),
    ]);
    content.innerHTML = buildModalHTML(movie, recs, posterUrl);
  } catch(e) {
    content.innerHTML = '<div style="padding:40px;color:var(--text-dim)">Failed to load movie details.</div>';
  }
}

function buildModalHTML(m, recs, posterUrl) {
  const budgetFmt = m.budget > 0 ? ('$' + (m.budget / 1e6).toFixed(1) + 'M') : null;
  const budgetPct = m.budget > 0 ? Math.min((m.budget / 1e6) / 300 * 100, 100) : 0;
  const maxScore  = recs.length ? Math.max.apply(null, recs.map(function(r){ return r.score; })) : 1;

  const bannerHTML = posterUrl
    ? '<div class="modal-poster-banner">' +
        '<img src="' + posterUrl + '" alt="' + esc(m.title) + ' poster" />' +
        '<div class="modal-title-overlay">' +
          '<div class="modal-title">' + esc(m.title) + '</div>' +
        '</div>' +
      '</div>'
    : '';

  let html = bannerHTML;

  html += '<div class="modal-hero' + (posterUrl ? ' has-banner' : '') + '">';
  if (!posterUrl) html += '<div class="modal-title">' + esc(m.title) + '</div>';
  html += '<div class="modal-meta">';
  html += '<div class="meta-rating"><span class="rating-star">★</span><span class="rating-val">' + (m.rating != null ? m.rating.toFixed(1) : '—') + '</span><span class="rating-count">/10 · ' + fmtNum(m.rating_count) + ' ratings</span></div>';
  if (m.language) html += '<span class="meta-pill lang">' + m.language.toUpperCase() + '</span>';
  if (budgetFmt)  html += '<span class="meta-pill">💰 ' + budgetFmt + '</span>';
  html += '</div>';
  if (m.genres && m.genres.length) {
    html += '<div class="card-genres">' + m.genres.map(function(g){ return '<span class="genre-tag">' + esc(g) + '</span>'; }).join('') + '</div>';
  }
  html += '</div>';

  html += '<div class="modal-body">';

  if (budgetFmt) {
    html += '<p class="section-label">Budget</p>' +
      '<div class="budget-bar-wrap">' +
        '<div class="budget-label">' + budgetFmt + '</div>' +
        '<div class="budget-bar"><div class="budget-fill" style="width:' + budgetPct.toFixed(0) + '%"></div></div>' +
      '</div>';
  }

  if (m.actors && m.actors.length) {
    html += '<p class="section-label">Cast</p><div class="pill-list">' + m.actors.map(function(a){ return '<span class="pill">' + esc(a) + '</span>'; }).join('') + '</div>';
  }
  if (m.crew && m.crew.length) {
    html += '<p class="section-label">Crew</p><div class="pill-list">' + m.crew.map(function(c){ return '<span class="pill">' + esc(c) + '</span>'; }).join('') + '</div>';
  }
  if (m.production_companies && m.production_companies.length) {
    html += '<p class="section-label">Production Companies</p><div class="pill-list">' + m.production_companies.map(function(p){ return '<span class="pill">' + esc(p) + '</span>'; }).join('') + '</div>';
  }

  if (recs && recs.length) {
    html += '<p class="section-label">Graph Recommendations</p><div class="recommend-grid">';
    recs.forEach(function(r) {
      const pct = (r.score / maxScore * 100).toFixed(0);
      html += '<div class="rec-card" onclick="openModal(' + r.id + ')">' +
        '<div class="rec-score-bar"><div class="rec-score-fill" style="width:' + pct + '%"></div></div>' +
        '<div class="rec-title">' + esc(r.title) + '</div>' +
        '<div class="rec-rating">' + (r.rating != null ? r.rating.toFixed(1) : '—') + '</div>' +
        (r.genres && r.genres.length ? '<div class="rec-genres">' + r.genres.slice(0,2).map(function(g){ return '<span class="genre-tag">' + esc(g) + '</span>'; }).join('') + '</div>' : '') +
        '</div>';
    });
    html += '</div>';
  }

  if (m.similar && m.similar.length) {
    html += '<p class="section-label">Same Community Cluster</p><div class="similar-grid">';
    m.similar.forEach(function(s) {
      html += '<div class="similar-card" onclick="openModal(' + s.id + ')">' +
        '<div class="similar-title">' + esc(s.title) + '</div>' +
        '<div class="similar-rating">' + (s.rating != null ? s.rating.toFixed(1) : '—') + '</div>' +
        '</div>';
    });
    html += '</div>';
  }

  html += '</div>';
  return html;
}

function closeModal(e) {
  if (e && e.target !== document.getElementById('modal-overlay') && !e.target.classList.contains('modal-close')) return;
  document.getElementById('modal-overlay').classList.add('hidden');
  document.body.style.overflow = '';
}

// ── Actor Search ──────────────────────────────────────────
async function searchActors(name) {
  const results = document.getElementById('actor-results');
  if (!name) { results.innerHTML = ''; return; }
  results.innerHTML = '<div class="loading"><span class="spinner"></span> Searching…</div>';
  try {
    const actors = await get('/api/actors?name=' + encodeURIComponent(name));
    if (!actors.length) {
      results.innerHTML = '<div class="empty-state"><span>🎭</span><p>No actors found.</p></div>';
      return;
    }
    results.innerHTML = actors.map(function(a) {
      return '<div class="actor-block">' +
        '<div class="actor-name">' + esc(a.actor) + '</div>' +
        '<div class="actor-movies">' +
        (a.movies || []).map(function(m) {
          return '<span class="actor-movie-pill" onclick="openModal(' + m.id + ')">' +
            esc(m.title) + (m.rating != null ? ' · ★' + m.rating.toFixed(1) : '') +
            '</span>';
        }).join('') +
        '</div></div>';
    }).join('');
  } catch(e) {
    results.innerHTML = '<div class="empty-state"><span>⚠️</span><p>Search failed.</p></div>';
  }
}

// ── Event Bindings ────────────────────────────────────────
function bindEvents() {
  const searchInput = document.getElementById('search-input');
  const clearBtn    = document.getElementById('clear-search');
  const genreFilter = document.getElementById('genre-filter');
  const sortSelect  = document.getElementById('sort-select');
  const actorInput  = document.getElementById('actor-input');

  searchInput.addEventListener('input', function() {
    clearBtn.style.opacity = searchInput.value ? '1' : '0';
    debounce(loadMovies, 350);
  });
  clearBtn.addEventListener('click', function() {
    searchInput.value = '';
    clearBtn.style.opacity = '0';
    loadMovies();
  });
  genreFilter.addEventListener('change', loadMovies);
  sortSelect.addEventListener('change', loadMovies);
  actorInput.addEventListener('input', function() { debounce(function(){ searchActors(actorInput.value.trim()); }, 400); });

  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') closeModal({ target: document.getElementById('modal-overlay') });
  });

  clearBtn.style.opacity = '0';
}

// ── Utilities ─────────────────────────────────────────────
async function get(url) {
  const r = await fetch(API + url);
  if (!r.ok) throw new Error(r.statusText);
  return r.json();
}

function debounce(fn, delay) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(fn, delay);
}

function setLoading(on) {
  document.getElementById('loading').classList.toggle('hidden', !on);
  if (on) document.getElementById('movies-grid').innerHTML = '';
}

function showEmpty() {
  document.getElementById('empty-state').classList.remove('hidden');
}

function esc(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;');
}

function fmtNum(n) {
  if (!n) return '0';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}
