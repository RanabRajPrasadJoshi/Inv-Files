/* 子織 Baccabiu — website logic (browse only: no cart, no ordering)
 * Data comes from the Google Apps Script web app (Woolly-and-Co-Product-Database), which reads
 * Baccabiu Main Inventory > Warehouse. The page shows the last known list instantly
 * (saved copy / snapshot.js) and swaps in the live list as soon as it arrives.
 */
const CONFIG = {
  API_URL: 'https://script.google.com/macros/s/AKfycbz5yOMD8mvsn8j8guj56Tn-Iq5BKlpBIW9vao7N7hGIlsQCFU2n0i_g1QmjARu36c5r/exec',
  REFRESH_MS: 45000,
  CURRENCY: 'TWD',
  LOW_STOCK: 5,
  SNAPSHOT_KEY: 'baccabiu_site_products_v1',
  LANG_KEY: 'baccabiu_lang',
  PINKOI: 'https://www.pinkoi.com/store/baccabiu',
  INSTAGRAM: 'https://www.instagram.com/baccabiu/',
  EMAIL: 'baccabiu.tw@gmail.com'
};

// ====== STATE ======================================================================
const state = {
  lang: 'zh',
  products: [], byId: new Map(), catZh: {},
  fetchedAt: 0, signature: '', live: false,
  route: { view: 'home', id: null, params: {} },
  shop: { cat: 'all', q: '', inStock: false, sort: 'rec' },
  inv: { q: '', cat: 'all', status: 'all', sort: 'cat', dir: 1, open: new Set() },
  pd: { colour: {}, imageIndex: 0 }
};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ====== LANGUAGE ===================================================================
function t(key, vars) {
  const pack = window.I18N[state.lang] || window.I18N.en;
  let s = pack[key] != null ? pack[key] : (window.I18N.en[key] != null ? window.I18N.en[key] : key);
  if (vars && typeof s === 'string') Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(vars[k]); });
  return s;
}
function setLang(lang, rerender) {
  state.lang = lang === 'en' ? 'en' : 'zh';
  try { localStorage.setItem(CONFIG.LANG_KEY, state.lang); } catch (e) {}
  document.documentElement.lang = state.lang === 'zh' ? 'zh-Hant' : 'en';
  document.body.classList.toggle('lang-en', state.lang === 'en');
  $$('.lang-switch button').forEach(b => b.classList.toggle('active', b.dataset.lang === state.lang));
  $$('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  $$('[data-i18n-ph]').forEach(el => { el.placeholder = t(el.dataset.i18nPh); });
  buildMarquee();
  if (rerender !== false) renderAll();
}
function fmtNum(n) { return Number(n || 0).toLocaleString('en-US'); }
function fmtPrice(n) { return CONFIG.CURRENCY + ' ' + fmtNum(Math.round(n || 0)); }

/** product name in the chosen language (Chinese name when there is one) */
function nameOf(p) {
  if (state.lang === 'zh' && p.mandarin && !p.isVariant) return p.mandarin.replace(/\s*[|｜]\s*/, '｜');
  return p.name;
}
function altName(p) {
  if (p.isVariant) return '';
  if (state.lang === 'zh') return p.mandarin ? p.name : '';
  return p.mandarin || '';
}
function catOf(p) {
  const c = p.category || '';
  if (!c) return state.lang === 'zh' ? '手作' : 'Handmade';
  return state.lang === 'zh' && state.catZh[c] ? state.catZh[c] : c;
}
function colourName(v) {
  const m = /^Colour\s+(.+)$/i.exec(v.colour || '');
  if (m) return (state.lang === 'zh' ? '色號 ' : 'Colour ') + m[1];
  return v.colour || '';
}

// ====== DATA =======================================================================
function boot() {
  let lang = null;
  try { lang = localStorage.getItem(CONFIG.LANG_KEY); } catch (e) {}
  if (!lang) lang = /^zh/i.test(navigator.language || '') ? 'zh' : (navigator.language ? 'en' : 'zh');
  setLang(lang, false);

  // instant start: the newest saved copy (this browser) or the snapshot bundled with the site
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(CONFIG.SNAPSHOT_KEY) || 'null'); } catch (e) {}
  const bundled = window.BACCABIU_SNAPSHOT;
  if (saved && Array.isArray(saved.products) && saved.products.length) applyProducts(saved.products, saved.at);
  else if (bundled && Array.isArray(bundled.products)) applyProducts(bundled.products, Date.parse(bundled.builtAt) || 0);

  bindUI();
  watchSheetImages();
  route();
  window.addEventListener('hashchange', route);
  loadLive();
  setInterval(loadLive, CONFIG.REFRESH_MS);
  setTimeout(() => $('#loader').classList.add('done'), 350);
  $('#year').textContent = new Date().getFullYear();
}

async function loadLive() {
  try {
    const res = await fetch(CONFIG.API_URL + '?action=products', { cache: 'no-store' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'error');
    const products = (data.products || []).filter(p => p && p.id);
    try { localStorage.setItem(CONFIG.SNAPSHOT_KEY, JSON.stringify({ at: Date.now(), products })); } catch (e) {}
    state.live = true;
    applyProducts(products, Date.now());
  } catch (err) {
    console.warn('Live products not loaded:', err);
    if (!state.products.length) toast(t('loadError'));
  }
}

function applyProducts(products, at) {
  const sig = JSON.stringify(products);
  state.fetchedAt = at || Date.now();
  if (sig === state.signature) { renderInvStamp(); return; }
  state.signature = sig;
  products.forEach(p => {
    p.variants = Array.isArray(p.variants) ? p.variants : [];
    p.variants.forEach(v => { v.isVariant = true; v.category = p.category; v.parentObj = p; });
  });
  state.products = products;
  prefetchSheetImages();
  state.byId = new Map();
  products.forEach(p => { state.byId.set(String(p.id), p); p.variants.forEach(v => state.byId.set(String(v.id), v)); });
  // Chinese category names, learnt from the Mandarin names ("溫蛋｜蘑菇" -> Felt Eggwarmer = 溫蛋)
  const votes = {};
  products.forEach(p => {
    const m = /^(.+?)\s*[|｜]/.exec(p.mandarin || '');
    if (!m || !p.category) return;
    votes[p.category] = votes[p.category] || {};
    votes[p.category][m[1].trim()] = (votes[p.category][m[1].trim()] || 0) + 1;
  });
  state.catZh = {};
  Object.keys(votes).forEach(c => { state.catZh[c] = Object.keys(votes[c]).sort((a, b) => votes[c][b] - votes[c][a])[0]; });
  renderAll();
}

function stockOf(p) { return Number.isFinite(p.stock) ? p.stock : (p.quantity || 0); }
function statusOf(p) { const q = p.quantity; return q <= 0 ? 'out' : (q <= CONFIG.LOW_STOCK ? 'low' : 'in'); }
function statusLabel(p) {
  const s = statusOf(p);
  return s === 'out' ? t('stock.out') : s === 'low' ? t('stock.low', { n: p.quantity }) : t('stock.in');
}
function categories() { return Array.from(new Set(state.products.map(p => p.category).filter(Boolean))).sort(); }
function hasPhoto(p) { return !!(p.image || p.sheetImage); }

// ====== PICTURES ===================================================================
/** felt-ball placeholder in the category's colour, with the item's initials */
const FELT = ['#A68478', '#B3AEA4', '#C9ABA2', '#C7B49E', '#9C8B80', '#BFA79B', '#A9A096', '#B8A9A0'];
function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
function placeholder(p) {
  const base = p.parentObj || p;
  const col = FELT[hashStr(base.category || base.sku || 'x') % FELT.length];
  const item = String((base.name || '').split('—').pop() || base.sku).replace(/[^A-Za-z0-9 ]/g, ' ').trim();
  const initials = (item.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('') || '子').toUpperCase();
  const label = p.isVariant ? String(p.colour || '').replace(/^Colour\s*/i, '') : initials;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><radialGradient id="g" cx="38%" cy="34%" r="70%"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".55" stop-color="${col}"/><stop offset="1" stop-color="${col}" stop-opacity=".9"/></radialGradient><filter id="f"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="3" seed="${hashStr(p.sku || 'a') % 50}"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .22 0"/><feComposite in2="SourceGraphic" operator="in"/></filter></defs><rect width="400" height="400" fill="#F3EFEA"/><circle cx="200" cy="196" r="118" fill="url(#g)"/><circle cx="200" cy="196" r="118" fill="#000" filter="url(#f)"/><text x="200" y="214" text-anchor="middle" font-family="Georgia,serif" font-size="${label.length > 3 ? 42 : 58}" fill="#fff" fill-opacity=".92">${esc(label)}</text><text x="200" y="360" text-anchor="middle" font-family="Georgia,serif" font-size="20" fill="#A89A90" letter-spacing="6">BACCABIU</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/** pictures uploaded INTO the Warehouse Image cells come from the Apps Script (?action=image) */
const SHEET_IMG = { urls: new Map(), pending: new Map() };
function sheetKey(p) { return String(p.sku || p.id) + '|' + (p.imgv || ''); }
function srcOf(p) {
  if (p.image) return p.image;
  if (p.sheetImage) return SHEET_IMG.urls.get(sheetKey(p)) || placeholder(p);
  return placeholder(p);
}
function imgAttrs(p) {
  if (!p.sheetImage || p.image || SHEET_IMG.urls.has(sheetKey(p))) return '';
  return `data-sheet-code="${esc(p.sku || p.id)}" data-sheet-ver="${esc(p.imgv || '')}"`;
}
/** <img> for a product (a colour without its own photo uses its product's photo) */
function imgHtml(p, cls, alt, eager) {
  const owner = p.isVariant && !hasPhoto(p) && p.parentObj && hasPhoto(p.parentObj) ? p.parentObj : p;
  return `<img class="${cls || ''}" src="${esc(srcOf(owner))}" ${imgAttrs(owner)} alt="${esc(alt || nameOf(p))}" ${eager ? '' : 'loading="lazy"'} decoding="async" onerror="this.onerror=null;this.src='${placeholder(p).replace(/'/g, '%27')}'">`;
}
// Photos are asked for in batches (one request brings up to 8), every photo is preloaded in the
// background, and a smaller copy is kept in the browser so the next visit shows them at once.
const IMG_CACHE = 'baccabiu-img-v2';
const BATCH = { urgent: [], wait: [], timer: null, active: 0, MAX_ACTIVE: 4, SIZE: 8, single: false };
function cacheKey(code, ver) { return 'img/' + encodeURIComponent(code) + '/' + encodeURIComponent(ver || ''); }
async function fromBrowserCache(code, ver) {
  if (typeof caches === 'undefined' || !ver) return null;
  try { const c = await caches.open(IMG_CACHE); const hit = await c.match(cacheKey(code, ver)); return hit ? await hit.blob() : null; } catch (e) { return null; }
}
async function toBrowserCache(code, ver, blob) {
  if (typeof caches === 'undefined' || !ver) return;
  try { const c = await caches.open(IMG_CACHE); await c.put(cacheKey(code, ver), new Response(blob, { headers: { 'Content-Type': blob.type } })); } catch (e) {}
}
function b64ToBlob(data, mime) {
  const bin = atob(data), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'image/png' });
}
/** big phone photos are made smaller (max 1400 px) before they are kept: quicker to show, still sharp when zoomed */
async function shrink(blob) {
  try {
    if (blob.size < 300000 || typeof createImageBitmap !== 'function') return blob;
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
    if (k === 1 && blob.size < 900000) return blob;
    const cv = document.createElement('canvas');
    cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const out = await new Promise(r => cv.toBlob(r, 'image/webp', 0.86));
    return out && out.type === 'image/webp' && out.size < blob.size ? out : blob;
  } catch (e) { return blob; }
}
function flushBatch() {
  clearTimeout(BATCH.timer); BATCH.timer = null;
  const size = BATCH.single ? 1 : BATCH.SIZE;
  while (BATCH.active < BATCH.MAX_ACTIVE && (BATCH.urgent.length || BATCH.wait.length)) {
    const jobs = BATCH.urgent.splice(0, size);
    if (jobs.length < size) jobs.push(...BATCH.wait.splice(0, size - jobs.length));
    BATCH.active++;
    runBatch(jobs).finally(() => { BATCH.active--; if (BATCH.urgent.length || BATCH.wait.length) flushBatch(); });
  }
}
async function runBatch(jobs) {
  try {
    let images = null;
    if (!BATCH.single) {
      const res = await fetch(CONFIG.API_URL + '?action=images&codes=' + encodeURIComponent(jobs.map(j => j.code).join(',')), { cache: 'no-store' });
      const data = await res.json();
      if (data.ok && data.images) images = data.images;
      else if (/unknown action/i.test(data.error || '')) BATCH.single = true;   // older Apps Script: one photo per request
    }
    if (!images) {
      images = {};
      await Promise.all(jobs.map(async j => {
        const res = await fetch(`${CONFIG.API_URL}?action=image&code=${encodeURIComponent(j.code)}&v=${encodeURIComponent(j.ver || '')}`, { cache: 'no-store' });
        const d = await res.json(); images[j.code] = d.ok ? d : null;
      }));
    }
    // show each photo straight away; the smaller copy for next time is made afterwards, when the browser is idle
    jobs.forEach(j => {
      const d = images[j.code];
      if (!d || !d.data) return j.no(new Error('no photo'));
      const blob = b64ToBlob(d.data, d.mime);
      j.ok(URL.createObjectURL(blob));
      toBrowserCache(j.code, j.ver, blob);                                   // kept at once…
      idle(() => shrink(blob).then(small => { if (small !== blob) toBrowserCache(j.code, j.ver, small); }));   // …then swapped for a lighter copy
    });
  } catch (err) { jobs.forEach(j => j.no(err)); }
}
function requestFromServer(code, ver, urgent) {
  return new Promise((ok, no) => {
    const job = { code, ver, ok, no };
    (urgent ? BATCH.urgent : BATCH.wait).push(job);
    if (BATCH.urgent.length + BATCH.wait.length >= BATCH.SIZE) flushBatch();
    else if (!BATCH.timer) BATCH.timer = setTimeout(flushBatch, 25);
  });
}
function idle(fn) { (window.requestIdleCallback || (f => setTimeout(f, 200)))(fn); }
async function fetchSheetImage(code, ver, urgent) {
  const kept = await fromBrowserCache(code, ver);
  if (kept) return URL.createObjectURL(kept);
  return requestFromServer(code, ver, urgent);
}
function sheetUrl(code, ver, urgent) {
  const key = code + '|' + (ver || '');
  if (SHEET_IMG.urls.has(key)) return Promise.resolve(SHEET_IMG.urls.get(key));
  if (urgent) { const i = BATCH.wait.findIndex(j => j.code === code && j.ver === ver); if (i >= 0) BATCH.urgent.push(...BATCH.wait.splice(i, 1)); }
  let pr = SHEET_IMG.pending.get(key);
  if (!pr) {
    pr = fetchSheetImage(code, ver, urgent).then(u => { SHEET_IMG.urls.set(key, u); return u; }).finally(() => SHEET_IMG.pending.delete(key));
    SHEET_IMG.pending.set(key, pr);
  }
  return pr;
}
/** after the page is up, quietly load every photo from the sheet so later pages show them at once */
let prefetchTimer = null;
function prefetchSheetImages() {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    const all = [];
    state.products.forEach(p => { all.push(p); p.variants.forEach(v => all.push(v)); });
    all.filter(p => p.sheetImage && !p.image).forEach(p => sheetUrl(String(p.sku || p.id), p.imgv || '', false).catch(() => {}));
  }, 600);
}
function fillSheetImg(img) {
  const code = img.dataset.sheetCode, ver = img.dataset.sheetVer || '';
  if (!code || img.dataset.loading) return;
  img.dataset.loading = '1';
  img.classList.add('sheet-wait');
  const r = img.getBoundingClientRect();
  const nearScreen = r.bottom > -200 && r.top < window.innerHeight * 1.6 && r.right > -200 && r.left < window.innerWidth + 400;
  sheetUrl(code, ver, nearScreen || img.id === 'pdImg')
    .then(u => { img.src = u; img.classList.add('loaded'); if (img.id === 'pdImg') syncZoomSource(); })
    .catch(() => {}).finally(() => { img.removeAttribute('data-sheet-code'); img.classList.remove('sheet-wait'); });
}
function watchSheetImages() {
  const scan = n => {
    if (n.nodeType !== 1) return;
    if (n.matches && n.matches('img[data-sheet-code]')) fillSheetImg(n);
    if (n.querySelectorAll) n.querySelectorAll('img[data-sheet-code]').forEach(fillSheetImg);
  };
  new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(scan))).observe(document.body, { childList: true, subtree: true });
  scan(document.body);
}

// ====== ROUTER =====================================================================
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query] = h.split('?');
  const parts = path.split('/').filter(Boolean);
  const view = parts[0] === 'p' ? 'product' : (parts[0] || 'home');
  state.route = { view: ['home', 'shop', 'product', 'inventory'].indexOf(view) >= 0 ? view : 'home', id: parts[1] ? decodeURIComponent(parts[1]) : null, params: Object.fromEntries(new URLSearchParams(query || '')) };
  if (state.route.view === 'shop') {
    if (state.route.params.cat) state.shop.cat = state.route.params.cat;
    if (state.route.params.sort) state.shop.sort = state.route.params.sort;
    if (state.route.params.q !== undefined) state.shop.q = state.route.params.q;
  }
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + state.route.view));
  $$('.main-nav a[data-route]').forEach(a => a.classList.toggle('active', a.dataset.route === state.route.view));
  closeMenus();
  closeLightbox();
  window.scrollTo(0, 0);
  renderView();
  requestAnimationFrame(observeReveals);
}
function renderAll() { renderView(); }
function renderView() {
  switch (state.route.view) {
    case 'home': renderHome(); break;
    case 'shop': renderShop(); break;
    case 'product': renderProduct(); break;
    case 'inventory': renderInventory(); break;
  }
  requestAnimationFrame(observeReveals);
}

// ====== CARDS ======================================================================
function cardHtml(p, i) {
  const st = statusOf(p);
  const cols = p.variants || [];
  const inCols = cols.filter(v => v.quantity > 0).length;
  const swatches = cols.length ? `<div class="card-swatches">${cols.slice(0, 6).map(v => `<span style="--sw:${FELT[hashStr(v.sku) % FELT.length]}"></span>`).join('')}${cols.length > 6 ? `<em>+${cols.length - 6}</em>` : ''}</div>` : '';
  return `
  <a class="card reveal" style="--d:${(i % 8) * 50}ms" href="#/p/${encodeURIComponent(p.id)}">
    <div class="card-media">
      ${imgHtml(p, 'card-img')}
      <span class="badge ${st}">${esc(statusLabel(p))}</span>
      ${p.isNew ? `<span class="badge new">${esc(t('badge.new'))}</span>` : ''}
    </div>
    <div class="card-body">
      <span class="card-cat">${esc(catOf(p))}</span>
      <h3 class="card-name">${esc(nameOf(p))}</h3>
      ${altName(p) ? `<p class="card-alt">${esc(altName(p))}</p>` : ''}
      <div class="card-foot">
        <span class="price">${esc(fmtPrice(p.price))}</span>
        ${cols.length ? `<span class="card-cols">${esc(t('coloursInStock', { n: cols.length, m: inCols }))}</span>` : ''}
      </div>
      ${swatches}
    </div>
  </a>`;
}

// ====== HOME =======================================================================
function buildMarquee() {
  const words = t('marquee');
  const track = $('#marqueeTrack');
  if (!track || !Array.isArray(words)) return;
  const one = words.map(w => `<span>${esc(w)}</span><i class="m-ball"></i>`).join('');
  track.innerHTML = one + one + one;
}
function featuredList() {
  const ps = state.products.slice();
  // photos first, then products with colours, then best stocked
  return ps.sort((a, b) => (hasPhoto(b) - hasPhoto(a)) || ((b.variants.length > 0) - (a.variants.length > 0)) || (b.quantity - a.quantity)).slice(0, 12);
}
function renderHome() {
  const ps = state.products;
  $('#featuredRail').innerHTML = featuredList().map((p, i) => cardHtml(p, i)).join('');
  const news = ps.filter(p => p.isNew);
  $('#newGrid').innerHTML = (news.length ? news : ps.slice(-8)).slice(0, 8).map((p, i) => cardHtml(p, i)).join('');
  // categories with a representative product
  $('#catGrid').innerHTML = categories().map((c, i) => {
    const items = ps.filter(p => p.category === c);
    const rep = items.find(hasPhoto) || items[0];
    return `<a class="cat-card reveal" style="--d:${(i % 6) * 60}ms" href="#/shop?cat=${encodeURIComponent(c)}">
      <span class="cat-img">${imgHtml(rep, '', c)}</span>
      <span class="cat-name">${esc(state.lang === 'zh' && state.catZh[c] ? state.catZh[c] : c)}</span>
      <span class="cat-count">${esc(t('cats.count', { n: items.length }))}</span>
    </a>`;
  }).join('');
  const colours = ps.reduce((n, p) => n + p.variants.length, 0);
  $$('[data-count]').forEach(el => { el.dataset.target = el.dataset.count === 'products' ? ps.length : colours; if (el.dataset.done) el.textContent = el.dataset.target; });
}

// ====== SHOP =======================================================================
function renderShop() {
  const f = state.shop;
  $('#shopChips').innerHTML = [['all', t('shop.all')]].concat(categories().map(c => [c, state.lang === 'zh' && state.catZh[c] ? state.catZh[c] : c]))
    .map(([v, label]) => `<button class="chip${f.cat === v ? ' active' : ''}" data-cat="${esc(v)}">${esc(label)}</button>`).join('');
  $('#shopSearch').value = f.q;
  $('#shopInStock').checked = f.inStock;
  $('#shopSort').value = f.sort;
  let list = state.products.slice();
  if (f.cat !== 'all') list = list.filter(p => p.category === f.cat);
  if (f.inStock) list = list.filter(p => p.quantity > 0);
  if (f.q) {
    const q = f.q.toLowerCase();
    list = list.filter(p => [p.name, p.mandarin, p.sku, p.category, state.catZh[p.category]].concat(p.variants.map(v => v.sku + ' ' + v.colour))
      .some(x => String(x || '').toLowerCase().includes(q)));
  }
  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), state.lang === 'zh' ? 'zh-Hant' : 'en');
  if (f.sort === 'priceAsc') list.sort((a, b) => a.price - b.price);
  else if (f.sort === 'priceDesc') list.sort((a, b) => b.price - a.price);
  else if (f.sort === 'name') list.sort(byName);
  else if (f.sort === 'new') list.sort((a, b) => (b.isNew - a.isNew) || (hasPhoto(b) - hasPhoto(a)));
  else list.sort((a, b) => ((b.quantity > 0) - (a.quantity > 0)) || (hasPhoto(b) - hasPhoto(a)) || (b.isNew - a.isNew));
  $('#shopGrid').innerHTML = list.map((p, i) => cardHtml(p, i)).join('');
  $('#shopEmpty').hidden = list.length > 0;
  $('#shopCount').textContent = t('shop.count', { n: list.length });
}

// ====== PRODUCT PAGE ===============================================================
function renderProduct() {
  const wrap = $('#productPage');
  let p = state.byId.get(String(state.route.id));
  if (!p) { wrap.innerHTML = `<div class="pd-missing"><p>${esc(t('pd.notFound'))}</p><a class="btn btn-ghost" href="#/shop">${esc(t('pd.back'))}</a></div>`; return; }
  if (p.isVariant) { state.pd.colour[p.parentObj.id] = p.id; p = p.parentObj; }
  const cols = p.variants || [];
  let chosen = cols.length ? state.byId.get(String(state.pd.colour[p.id] || '')) : null;
  if (chosen && chosen.parentObj !== p) chosen = null;
  const cur = chosen || p;

  // gallery: the product photo + every colour that has its own photo
  const gallery = [p].concat(cols.filter(hasPhoto));
  let idx = chosen && hasPhoto(chosen) ? gallery.indexOf(chosen) : 0;
  if (idx < 0) idx = 0;
  state.pd.gallery = gallery; state.pd.imageIndex = idx;
  const shown = gallery[idx];
  const st = statusOf(cur);
  const inCols = cols.filter(v => v.quantity > 0).length;
  const subject = encodeURIComponent('Baccabiu – ' + (cur.sku || '') + ' ' + (p.name || ''));
  const related = state.products.filter(x => x !== p && x.category === p.category).slice(0, 10);
  const relatedFill = related.length < 6 ? related.concat(state.products.filter(x => x !== p && x.category !== p.category && hasPhoto(x)).slice(0, 6 - related.length)) : related;

  wrap.innerHTML = `
  <nav class="crumbs"><a href="#/shop">${esc(t('nav.shop'))}</a><span>›</span><a href="#/shop?cat=${encodeURIComponent(p.category || '')}">${esc(catOf(p))}</a><span>›</span><b>${esc(nameOf(p))}</b></nav>
  <div class="pd">
    <div class="pd-gallery">
      <div class="pd-thumbs" id="pdThumbs">
        ${gallery.map((g, i) => `<button class="pd-thumb${i === idx ? ' active' : ''}" data-img="${i}" aria-label="${esc(t('pd.photo', { n: i + 1 }))}">${imgHtml(g, '', g.isVariant ? colourName(g) : nameOf(g))}</button>`).join('')}
      </div>
      <div class="pd-main" id="pdMain">
        ${imgHtml(shown, 'pd-img', nameOf(p), true).replace('<img ', '<img id="pdImg" ')}
        <span class="zoom-lens" id="zoomLens"></span>
        <span class="zoom-hint">${esc(window.matchMedia('(pointer: fine)').matches ? t('pd.hoverZoom') : t('pd.tapZoom'))}</span>
      </div>
    </div>

    <div class="pd-info" id="pdInfo">
      <div class="zoom-pane" id="zoomPane"></div>
      <span class="pd-cat">${esc(catOf(p))}</span>
      <h1 class="pd-title">${esc(nameOf(p))}</h1>
      ${altName(p) ? `<p class="pd-alt">${esc(altName(p))}</p>` : ''}
      <p class="pd-sku">${esc(t('pd.sku'))}: <b>${esc(cur.sku)}</b></p>
      <div class="pd-price-row">
        <span class="pd-price">${esc(fmtPrice(cur.price))}</span>
        <span class="badge ${st}">${esc(statusLabel(cur))}</span>
        ${p.isNew ? `<span class="badge new">${esc(t('badge.new'))}</span>` : ''}
      </div>

      ${cols.length ? `
      <div class="pd-colours">
        <div class="pd-colours-head">
          <h3>${esc(t('pd.colour'))} <small>${esc(t('pd.coloursInStock', { m: inCols, n: cols.length }))}</small></h3>
          <span class="${chosen ? '' : 'muted'}">${esc(chosen ? t('pd.chosen', { c: colourName(chosen) }) : t('pd.chooseColour'))}</span>
        </div>
        <div class="swatch-grid">
          ${cols.map(v => {
            const out = v.quantity <= 0;
            return `<button class="swatch${chosen === v ? ' selected' : ''}${out ? ' sold' : ''}" data-colour="${esc(v.id)}" title="${esc(v.sku)}">
              <span class="sw-img">${imgHtml(v, '', colourName(v))}${hasPhoto(v) || !hasPhoto(p) ? "" : `<em>${esc(String(v.colour || '').replace(/^Colour\s*/i, ''))}</em>`}</span>
              <span class="sw-name">${esc(colourName(v))}</span>
              <span class="sw-qty ${statusOf(v)}">${esc(out ? t('pd.soldOut') : t('pd.left', { n: fmtNum(v.quantity) }))}</span>
            </button>`;
          }).join('')}
        </div>
      </div>` : ''}

      <div class="pd-stockline">
        <span>${esc(t('pd.availability'))}</span>
        <b>${cols.length && !chosen ? esc(t('pd.coloursInStock', { m: inCols, n: cols.length })) : esc(cur.quantity > 0 ? t('pd.available', { n: fmtNum(cur.quantity) }) : t('pd.soldOut'))}</b>
      </div>

      <div class="pd-buy">
        <h3>${esc(t('pd.howToBuy'))}</h3>
        <p class="muted">${esc(t('pd.noOrder'))}</p>
        <div class="pd-buy-btns">
          <a class="btn btn-felt" href="${CONFIG.PINKOI}" target="_blank" rel="noopener">${esc(t('buy.pinkoi'))}</a>
          <a class="btn btn-ghost" href="${CONFIG.INSTAGRAM}" target="_blank" rel="noopener">${esc(t('buy.instagram'))}</a>
          <a class="btn btn-ghost" href="mailto:${CONFIG.EMAIL}?subject=${subject}">${esc(t('buy.email'))}</a>
        </div>
      </div>

      <div class="tabs" id="pdTabs">
        <div class="tab-btns">
          <button class="active" data-tab="d">${esc(t('pd.details'))}</button>
          <button data-tab="s">${esc(t('pd.specs'))}</button>
          <button data-tab="c">${esc(t('pd.care'))}</button>
        </div>
        <div class="tab-panel active" data-panel="d"><p>${esc(t('pd.desc'))}</p></div>
        <div class="tab-panel" data-panel="s">
          <table class="spec">
            <tr><th>${esc(t('pd.sku'))}</th><td>${esc(cur.sku)}</td></tr>
            <tr><th>${esc(t('pd.spec.category'))}</th><td>${esc(catOf(p))}</td></tr>
            <tr><th>${esc(t('pd.spec.material'))}</th><td>${esc(t('pd.spec.materialV'))}</td></tr>
            <tr><th>${esc(t('pd.spec.made'))}</th><td>${esc(t('pd.spec.madeV'))}</td></tr>
            <tr><th>${esc(t('pd.spec.design'))}</th><td>${esc(t('pd.spec.designV'))}</td></tr>
            ${cols.length ? `<tr><th>${esc(t('pd.spec.colours'))}</th><td>${cols.length}</td></tr>` : ''}
          </table>
        </div>
        <div class="tab-panel" data-panel="c"><p>${esc(t('pd.careText'))}</p></div>
      </div>
    </div>
  </div>

  ${relatedFill.length ? `
  <section class="related">
    <div class="section-head row"><h2>${esc(t('pd.related'))}</h2>
      <div class="rail-arrows"><button class="round-btn" data-rail-rel="-1">‹</button><button class="round-btn" data-rail-rel="1">›</button></div>
    </div>
    <div class="rail rail-tight" id="relatedRail">${relatedFill.map((x, i) => cardHtml(x, i)).join('')}</div>
  </section>` : ''}
  <p class="pd-backline"><a class="text-link" href="#/shop">${esc(t('pd.back'))}</a></p>`;

  // events
  $$('[data-colour]', wrap).forEach(b => b.addEventListener('click', () => {
    state.pd.colour[p.id] = state.pd.colour[p.id] === b.dataset.colour ? '' : b.dataset.colour;
    const keep = window.scrollY; renderProduct(); window.scrollTo(0, keep);
  }));
  $$('[data-img]', wrap).forEach(b => b.addEventListener('mouseenter', () => showImage(Number(b.dataset.img))));
  $$('[data-img]', wrap).forEach(b => b.addEventListener('click', () => showImage(Number(b.dataset.img))));
  $$('.tab-btns button', wrap).forEach(b => b.addEventListener('click', () => {
    $$('.tab-btns button', wrap).forEach(x => x.classList.toggle('active', x === b));
    $$('.tab-panel', wrap).forEach(x => x.classList.toggle('active', x.dataset.panel === b.dataset.tab));
  }));
  $$('[data-rail-rel]', wrap).forEach(b => b.addEventListener('click', () => { const r = $('#relatedRail'); r.scrollBy({ left: Number(b.dataset.railRel) * r.clientWidth * 0.8, behavior: 'smooth' }); }));
  setupZoom();
}

function showImage(i) {
  const g = state.pd.gallery || [];
  if (!g[i]) return;
  state.pd.imageIndex = i;
  const img = $('#pdImg');
  const tmp = document.createElement('div');
  tmp.innerHTML = imgHtml(g[i], 'pd-img', nameOf(g[i]), true);
  const fresh = tmp.firstElementChild;
  fresh.id = 'pdImg';
  img.replaceWith(fresh);
  $$('.pd-thumb').forEach((b, k) => b.classList.toggle('active', k === i));
  syncZoomSource();
}

// ---- Amazon-style hover zoom (computer) + full-screen viewer (all devices) ----
let zoomCleanup = null;
function syncZoomSource() {
  const pane = $('#zoomPane'), img = $('#pdImg');
  if (pane && img) pane.style.backgroundImage = `url("${img.currentSrc || img.src}")`;
}
function setupZoom() {
  if (zoomCleanup) zoomCleanup();
  const main = $('#pdMain'), lens = $('#zoomLens'), pane = $('#zoomPane');
  if (!main) return;
  const FACTOR = 2.6;
  const fine = window.matchMedia('(pointer: fine)').matches;
  const imgRect = () => {
    const img = $('#pdImg'), box = main.getBoundingClientRect();
    const nw = img.naturalWidth || 1, nh = img.naturalHeight || 1;
    const s = Math.min(box.width / nw, box.height / nh);
    const w = nw * s, h = nh * s;
    return { left: box.left + (box.width - w) / 2, top: box.top + (box.height - h) / 2, width: w, height: h, box };
  };
  const move = e => {
    if (!fine || window.innerWidth < 980) return;
    const r = imgRect();
    const lw = r.width / FACTOR, lh = r.height / FACTOR;
    let x = e.clientX - r.left - lw / 2, y = e.clientY - r.top - lh / 2;
    x = Math.max(0, Math.min(r.width - lw, x)); y = Math.max(0, Math.min(r.height - lh, y));
    lens.style.width = lw + 'px'; lens.style.height = lh + 'px';
    lens.style.transform = `translate(${r.left - r.box.left + x}px, ${r.top - r.box.top + y}px)`;
    pane.style.backgroundSize = `${r.width * FACTOR}px ${r.height * FACTOR}px`;
    pane.style.backgroundPosition = `${-x * FACTOR}px ${-y * FACTOR}px`;
    main.classList.add('zooming'); pane.classList.add('show');
  };
  const leave = () => { main.classList.remove('zooming'); pane.classList.remove('show'); };
  const enter = () => syncZoomSource();
  const click = () => openLightbox(state.pd.imageIndex);
  main.addEventListener('mouseenter', enter);
  main.addEventListener('mousemove', move);
  main.addEventListener('mouseleave', leave);
  main.addEventListener('click', click);
  syncZoomSource();
  zoomCleanup = () => { main.removeEventListener('mousemove', move); main.removeEventListener('mouseleave', leave); main.removeEventListener('click', click); main.removeEventListener('mouseenter', enter); };
}

const LB = { scale: 1, x: 0, y: 0, pointers: new Map(), startDist: 0, startScale: 1, last: null, index: 0 };
function openLightbox(i) {
  const g = state.pd.gallery || [];
  if (!g.length) return;
  LB.index = i;
  const img = $('#lbImg');
  const src = $('#pdImg') && state.pd.imageIndex === i ? ($('#pdImg').currentSrc || $('#pdImg').src) : srcOf(g[i]);
  img.src = src;
  resetLB();
  $('#lightbox').classList.add('open');
  $('#lightbox').setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  $('#lbPrev').hidden = $('#lbNext').hidden = g.length < 2;
}
function closeLightbox() {
  const lb = $('#lightbox');
  if (!lb || !lb.classList.contains('open')) return;
  lb.classList.remove('open'); lb.setAttribute('aria-hidden', 'true'); document.body.style.overflow = '';
}
function stepLightbox(d) {
  const g = state.pd.gallery || [];
  if (g.length < 2) return;
  const i = (LB.index + d + g.length) % g.length;
  showImage(i);
  LB.index = i; $('#lbImg').src = srcOf(g[i]); resetLB();
}
function resetLB() { LB.scale = 1; LB.x = 0; LB.y = 0; applyLB(); }
function applyLB() { $('#lbImg').style.transform = `translate(${LB.x}px, ${LB.y}px) scale(${LB.scale})`; }
function zoomAt(newScale, cx, cy) {
  const stage = $('#lbStage').getBoundingClientRect();
  const ox = cx - stage.left - stage.width / 2, oy = cy - stage.top - stage.height / 2;
  newScale = Math.max(1, Math.min(5, newScale));
  const k = newScale / LB.scale;
  LB.x = ox - (ox - LB.x) * k; LB.y = oy - (oy - LB.y) * k; LB.scale = newScale;
  if (LB.scale === 1) { LB.x = 0; LB.y = 0; }
  applyLB();
}
function bindLightbox() {
  const stage = $('#lbStage');
  stage.addEventListener('wheel', e => { e.preventDefault(); zoomAt(LB.scale * (e.deltaY < 0 ? 1.18 : 1 / 1.18), e.clientX, e.clientY); }, { passive: false });
  stage.addEventListener('dblclick', e => zoomAt(LB.scale > 1 ? 1 : 2.6, e.clientX, e.clientY));
  stage.addEventListener('pointerdown', e => { stage.setPointerCapture(e.pointerId); LB.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); LB.last = { x: e.clientX, y: e.clientY };
    if (LB.pointers.size === 2) { const [a, b] = [...LB.pointers.values()]; LB.startDist = Math.hypot(a.x - b.x, a.y - b.y); LB.startScale = LB.scale; } });
  stage.addEventListener('pointermove', e => {
    if (!LB.pointers.has(e.pointerId)) return;
    LB.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (LB.pointers.size === 2) {
      const [a, b] = [...LB.pointers.values()];
      zoomAt(LB.startScale * Math.hypot(a.x - b.x, a.y - b.y) / (LB.startDist || 1), (a.x + b.x) / 2, (a.y + b.y) / 2);
    } else if (LB.scale > 1 && LB.last) {
      LB.x += e.clientX - LB.last.x; LB.y += e.clientY - LB.last.y; applyLB();
    }
    LB.last = { x: e.clientX, y: e.clientY };
  });
  const up = e => { LB.pointers.delete(e.pointerId); LB.last = LB.pointers.size ? [...LB.pointers.values()][0] : null; };
  stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
  $('#lbClose').addEventListener('click', closeLightbox);
  $('#lbPrev').addEventListener('click', () => stepLightbox(-1));
  $('#lbNext').addEventListener('click', () => stepLightbox(1));
  $('#lightbox').addEventListener('click', e => { if (e.target.id === 'lightbox') closeLightbox(); });
  document.addEventListener('keydown', e => {
    if (!$('#lightbox').classList.contains('open')) return;
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowLeft') stepLightbox(-1);
    if (e.key === 'ArrowRight') stepLightbox(1);
  });
}

// ====== INVENTORY ==================================================================
function renderInvStamp() {
  const el = $('#invStamp');
  if (el && state.fetchedAt) el.textContent = t('inv.updated', { t: new Date(state.fetchedAt).toLocaleString(state.lang === 'zh' ? 'zh-TW' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) });
}
function invRows() {
  const f = state.inv, q = f.q.toLowerCase();
  const hit = r => [r.sku, r.name, r.mandarin, r.category, state.catZh[r.category], r.colour].some(x => String(x || '').toLowerCase().includes(q));
  let rows = state.products.map(p => ({ p, stock: stockOf(p), value: p.price * stockOf(p), status: statusOf(p), hits: q ? p.variants.filter(hit).map(v => v.id) : [] }));
  if (q) rows = rows.filter(r => hit(r.p) || r.hits.length);
  if (f.cat !== 'all') rows = rows.filter(r => r.p.category === f.cat);
  if (f.status !== 'all') rows = rows.filter(r => r.status === f.status || r.p.variants.some(v => statusOf(v) === f.status));
  const order = { out: 0, low: 1, in: 2 };
  const key = { img: r => hasPhoto(r.p) ? 1 : 0, sku: r => r.p.sku, cat: r => catOf(r.p), name: r => nameOf(r.p), price: r => r.p.price, stock: r => r.stock, value: r => r.value, status: r => order[r.status] }[f.sort] || (r => r.p.sku);
  rows.sort((a, b) => {
    const A = key(a), B = key(b);
    const c = typeof A === 'string' ? A.localeCompare(B, undefined, { numeric: true }) : A - B;
    return c * f.dir || String(a.p.sku).localeCompare(String(b.p.sku), undefined, { numeric: true });
  });
  return rows;
}
function renderInventory() {
  renderInvStamp();
  const all = state.products, f = state.inv;
  const sel = $('#invCat');
  sel.innerHTML = `<option value="all">${esc(t('inv.allCats'))}</option>` + categories().map(c => `<option value="${esc(c)}">${esc(state.lang === 'zh' && state.catZh[c] ? state.catZh[c] : c)}</option>`).join('');
  sel.value = f.cat;
  const units = all.reduce((s, p) => s + stockOf(p), 0), value = all.reduce((s, p) => s + p.price * stockOf(p), 0);
  const colours = all.reduce((s, p) => s + p.variants.length, 0);
  const low = all.filter(p => statusOf(p) === 'low').length, out = all.filter(p => statusOf(p) === 'out').length;
  $('#invSummary').innerHTML = `
    <div class="sum-card"><b>${all.length}</b><span>${esc(t('inv.sum.products'))}${colours ? ' · ' + esc(t('inv.sum.colours', { n: colours })) : ''}</span></div>
    <div class="sum-card"><b>${fmtNum(units)}</b><span>${esc(t('inv.sum.units'))}</span></div>
    <div class="sum-card"><b>${esc(fmtPrice(value))}</b><span>${esc(t('inv.sum.value'))}</span></div>
    <div class="sum-card ${low ? 'warn' : ''}"><b>${low}</b><span>${esc(t('inv.sum.low', { n: CONFIG.LOW_STOCK }))}</span></div>
    <div class="sum-card ${out ? 'warn' : ''}"><b>${out}</b><span>${esc(t('inv.sum.out'))}</span></div>`;
  const rows = invRows();
  $('#invCount').textContent = rows.length === all.length ? t('inv.showingAll', { n: all.length }) : t('inv.showing', { n: rows.length, m: all.length });
  const withCols = all.filter(p => p.variants.length).map(p => String(p.id));
  const allOpen = withCols.length && withCols.every(id => f.open.has(id));
  $('#invExpandAll').hidden = !withCols.length;
  $('#invExpandAll').textContent = allOpen ? t('inv.collapseAll') : t('inv.expandAll');
  const stLabel = s => s === 'out' ? t('stock.out') : s === 'low' ? t('stock.lowShort') : t('stock.in');
  $('#invBody').innerHTML = rows.length ? rows.map(r => {
    const p = r.p, open = f.open.has(String(p.id)) || r.hits.length > 0, cols = p.variants;
    let html = `<tr class="inv-row${cols.length ? ' has-cols' : ''}${open ? ' open' : ''}">
      <td class="c-img"><a href="#/p/${encodeURIComponent(p.id)}">${imgHtml(p, '')}</a></td>
      <td class="c-sku">${cols.length ? `<button class="inv-toggle${open ? ' open' : ''}" data-toggle="${esc(p.id)}" aria-label="${esc(t('inv.showColours'))}">▸</button>` : '<span class="tog-space"></span>'}${esc(p.sku)}</td>
      <td>${esc(catOf(p))}</td>
      <td class="c-name"><a href="#/p/${encodeURIComponent(p.id)}">${esc(nameOf(p))}</a>${p.isNew ? ` <span class="mini new">${esc(t('badge.new'))}</span>` : ''}${cols.length ? ` <button class="mini cols" data-toggle="${esc(p.id)}">${esc(t('colours', { n: cols.length }))}</button>` : ''}${altName(p) ? `<small>${esc(altName(p))}</small>` : ''}</td>
      <td class="num">${esc(fmtPrice(p.price))}</td>
      <td class="num strong">${fmtNum(r.stock)}</td>
      <td class="num">${esc(fmtPrice(r.value))}</td>
      <td><span class="badge ${r.status}">${esc(stLabel(r.status))}</span></td>
    </tr>`;
    if (open) html += cols.filter(v => f.status === 'all' || statusOf(v) === f.status || r.status === f.status).map(v => `
      <tr class="inv-child${r.hits.indexOf(v.id) >= 0 ? ' hit' : ''}">
        <td class="c-img"><a href="#/p/${encodeURIComponent(v.id)}">${imgHtml(v, '')}</a></td>
        <td class="c-sku"><span class="branch">└</span>${esc(v.sku)}</td>
        <td></td>
        <td class="c-name">${esc(colourName(v))}</td>
        <td class="num">${esc(fmtPrice(v.price))}</td>
        <td class="num strong">${fmtNum(stockOf(v))}</td>
        <td class="num">${esc(fmtPrice(v.price * stockOf(v)))}</td>
        <td><span class="badge ${statusOf(v)}">${esc(stLabel(statusOf(v)))}</span></td>
      </tr>`).join('');
    return html;
  }).join('') : `<tr><td colspan="8" class="inv-empty">${esc(t('inv.none'))}</td></tr>`;
  const fu = rows.reduce((s, r) => s + r.stock, 0), fv = rows.reduce((s, r) => s + r.value, 0);
  $('#invFoot').innerHTML = rows.length ? `<tr><td colspan="5">${esc(rows.length === all.length ? t('inv.total') : t('inv.totalFiltered'))}</td><td class="num">${fmtNum(fu)}</td><td class="num">${esc(fmtPrice(fv))}</td><td></td></tr>` : '';
  $$('#invTable th').forEach(th => { th.classList.toggle('sorted', th.dataset.sort === f.sort); th.classList.toggle('desc', th.dataset.sort === f.sort && f.dir < 0); });
}
function exportCsv() {
  const head = ['SKU', 'Colour of', 'Category', 'Name', 'Mandarin', 'Rate (TWD)', 'Stock', 'Value (TWD)', 'Status'];
  const lines = [head];
  invRows().forEach(r => {
    const p = r.p;
    lines.push([p.sku, '', p.category, p.name, p.mandarin || '', p.price, r.stock, r.value, r.status]);
    p.variants.forEach(v => lines.push([v.sku, p.sku, p.category, v.colour, v.mandarin || '', v.price, stockOf(v), v.price * stockOf(v), statusOf(v)]));
  });
  const csv = '﻿' + lines.map(l => l.map(x => `"${String(x == null ? '' : x).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'baccabiu-inventory-' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ====== SCROLL EFFECTS =============================================================
let revealObs = null;
function observeReveals() {
  if (!revealObs) {
    revealObs = new IntersectionObserver(es => es.forEach(e => {
      if (!e.isIntersecting) return;
      e.target.classList.add('in');
      revealObs.unobserve(e.target);
      const c = e.target.querySelector && e.target.querySelector('[data-count]');
      if (c) countUp(c);
    }), { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  }
  $$('.view.active .reveal:not(.in)').forEach(el => revealObs.observe(el));
}
function countUp(el) {
  $$('[data-count]', el.closest('.story-stats') || document).forEach(n => {
    if (n.dataset.done) return;
    n.dataset.done = '1';
    const target = Number(n.dataset.target || 0), t0 = performance.now();
    const step = now => { const k = Math.min(1, (now - t0) / 1200); n.textContent = Math.round(target * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}
function onScroll() {
  const y = window.scrollY;
  $('#siteHeader').classList.toggle('scrolled', y > 20);
  if (state.route.view !== 'home') return;
  $$('[data-parallax]').forEach(el => {
    const r = el.getBoundingClientRect();
    const mid = r.top + r.height / 2 - window.innerHeight / 2;
    el.style.transform = `translate3d(0, ${(-mid * Number(el.dataset.parallax)).toFixed(1)}px, 0)`;
  });
  const steps = $('#processSteps');
  if (steps) {
    const r = steps.getBoundingClientRect();
    const k = Math.max(0, Math.min(1, (window.innerHeight * 0.85 - r.top) / (r.height + window.innerHeight * 0.4)));
    $('#processFill').style.width = (k * 100).toFixed(1) + '%';
  }
  const m = $('#marqueeTrack');
  if (m) m.style.transform = `translate3d(${-(y * 0.35) % (m.scrollWidth / 3 || 1)}px,0,0)`;
}

// ====== UI =========================================================================
function bindUI() {
  $$('.lang-switch button').forEach(b => b.addEventListener('click', () => setLang(b.dataset.lang)));
  $('#burger').addEventListener('click', () => {
    const open = !$('#mobileNav').classList.contains('open');
    $('#mobileNav').classList.toggle('open', open); $('#burger').setAttribute('aria-expanded', String(open)); $('#burger').classList.toggle('open', open);
  });
  $('#searchBtn').addEventListener('click', () => { $('#searchDrawer').classList.toggle('open'); if ($('#searchDrawer').classList.contains('open')) $('#globalSearch').focus(); });
  $('#globalSearch').addEventListener('input', debounce(e => {
    state.shop.q = e.target.value.trim();
    if (state.route.view !== 'shop') location.hash = '#/shop'; else renderShop();
  }, 220));
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href^="#/"]:not([data-scroll])');
    if (!a) return;
    if (a.getAttribute('href') === location.hash || (a.getAttribute('href') === '#/' && (location.hash === '' || location.hash === '#/'))) { e.preventDefault(); closeMenus(); route(); }
  });
  // smooth scroll to home sections
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-scroll]');
    if (!a) return;
    e.preventDefault();
    const go = () => { const el = document.getElementById(a.dataset.scroll); if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 100, behavior: 'smooth' }); };
    closeMenus();
    if (state.route.view !== 'home') { location.hash = '#/'; setTimeout(go, 80); } else go();
  });
  // featured rail arrows
  $$('[data-rail]').forEach(b => b.addEventListener('click', () => { const r = $('#featuredRail'); r.scrollBy({ left: Number(b.dataset.rail) * r.clientWidth * 0.8, behavior: 'smooth' }); }));
  dragScroll($('#featuredRail'));
  // shop
  $('#shopChips').addEventListener('click', e => { const c = e.target.closest('[data-cat]'); if (!c) return; state.shop.cat = c.dataset.cat; renderShop(); requestAnimationFrame(observeReveals); });
  $('#shopSearch').addEventListener('input', debounce(e => { state.shop.q = e.target.value.trim(); renderShop(); requestAnimationFrame(observeReveals); }, 200));
  $('#shopInStock').addEventListener('change', e => { state.shop.inStock = e.target.checked; renderShop(); requestAnimationFrame(observeReveals); });
  $('#shopSort').addEventListener('change', e => { state.shop.sort = e.target.value; renderShop(); requestAnimationFrame(observeReveals); });
  // inventory
  $('#invSearch').addEventListener('input', debounce(e => { state.inv.q = e.target.value.trim(); renderInventory(); }, 160));
  $('#invCat').addEventListener('change', e => { state.inv.cat = e.target.value; renderInventory(); });
  $('#invStatus').addEventListener('change', e => { state.inv.status = e.target.value; renderInventory(); });
  $('#invRefresh').addEventListener('click', async () => { toast(t('inv.refreshing')); await loadLive(); renderInventory(); });
  $('#invExport').addEventListener('click', exportCsv);
  $('#invExpandAll').addEventListener('click', () => {
    const ids = state.products.filter(p => p.variants.length).map(p => String(p.id));
    const allOpen = ids.every(id => state.inv.open.has(id));
    state.inv.open = new Set(allOpen ? [] : ids); renderInventory();
  });
  $('#invBody').addEventListener('click', e => {
    const b = e.target.closest('[data-toggle]'); if (!b) return;
    const id = String(b.dataset.toggle);
    if (state.inv.open.has(id)) state.inv.open.delete(id); else state.inv.open.add(id);
    renderInventory();
  });
  $$('#invTable th[data-sort]').forEach(th => th.addEventListener('click', () => {
    if (state.inv.sort === th.dataset.sort) state.inv.dir *= -1; else { state.inv.sort = th.dataset.sort; state.inv.dir = 1; }
    renderInventory();
  }));
  bindLightbox();
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  // gentle 3D tilt on product cards (computer only)
  if (window.matchMedia('(pointer: fine)').matches) {
    document.addEventListener('pointermove', e => {
      const c = e.target.closest && e.target.closest('.card');
      $$('.card.tilt').forEach(x => { if (x !== c) { x.classList.remove('tilt'); x.style.removeProperty('--rx'); x.style.removeProperty('--ry'); } });
      if (!c) return;
      const r = c.getBoundingClientRect();
      c.classList.add('tilt');
      c.style.setProperty('--ry', (((e.clientX - r.left) / r.width - 0.5) * 8).toFixed(2) + 'deg');
      c.style.setProperty('--rx', (-((e.clientY - r.top) / r.height - 0.5) * 8).toFixed(2) + 'deg');
    }, { passive: true });
  }
}
function closeMenus() {
  $('#mobileNav').classList.remove('open'); $('#burger').classList.remove('open'); $('#burger').setAttribute('aria-expanded', 'false');
}
function dragScroll(el) {
  if (!el) return;
  let down = false, sx = 0, sl = 0, moved = false;
  el.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') return; down = true; moved = false; sx = e.clientX; sl = el.scrollLeft; el.classList.add('dragging'); });
  window.addEventListener('pointermove', e => { if (!down) return; const dx = e.clientX - sx; if (Math.abs(dx) > 4) moved = true; el.scrollLeft = sl - dx; });
  window.addEventListener('pointerup', () => { down = false; el.classList.remove('dragging'); });
  el.addEventListener('click', e => { if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; } }, true);
}
function debounce(fn, ms) { let h; return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); }; }
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.remove('show'), 2600);
}

document.addEventListener('DOMContentLoaded', boot);
