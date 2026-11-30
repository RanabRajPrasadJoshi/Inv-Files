/**
 * BACCABI'U WEBSITE — Google Apps Script backend (Woolly-and-Co-Product-Database file)
 * ==========================================================================================
 *  Baccabiu Main Inventory > Warehouse (top table)  ──►  Products tab (this file)  ──►  website
 *
 *  WAREHOUSE (read only - this script never writes to it)
 *    Baccabiu SKU | Image | Jasmine SKU | Mandarin | Description | Rate | ... | 2026 Stock
 *    - A product's COLOURS are the rows right under it whose SKU is the product SKU + "-something":
 *        F077-BM-CL         Felt Ball Mat | L20cm   (the product)
 *        F077-BM-CL-01      (colour 01)  stock 50
 *        F077-BM-CL-a1      (colour a1)  stock 50
 *      A colour row may have its own photo (Image cell), Description (used as the colour name),
 *      Rate (else the product's rate is used) and 2026 Stock.
 *    - Photos: put them INTO the Image cell (Insert > Image > Insert image in cell).
 *
 *  PRODUCTS TAB (written by this script, kept up to date automatically)
 *    Show on Web ☑ | Baccabiu SKU | English Name | Mandarin Name | Rate (NT$) | Stock QTY | Colour of
 *    - Only products whose "Show on Web" box is ticked appear on the website.
 *    - Colour rows are grouped under their product (click + / - at the left to expand).
 *    - A NEW product arrives UNticked, so nothing goes online until you tick it.
 *      New colours of a product arrive ticked. Untick a colour to hide just that colour.
 *    - Everything except the tick boxes is overwritten from the Warehouse - edit it there.
 *
 *  SETUP (once):  authorizeAll  ->  installTriggers  ->  formatProductsTable  ->  Deploy (new version)
 *  Prices are New Taiwan Dollars (NT$).
 * ==========================================================================================
 */

// ====== CONFIG ===========================================================================
const SHEET_ID = SpreadsheetApp.getActiveSpreadsheet().getId();
const PRODUCTS_SHEET_NAME = 'Products';
const ORDERS_SHEET_NAME = 'Orders';
const OWNER_EMAIL = 'ranabjoshi20@gmail.com';
const STORE_NAME = "Baccabi'u";
const CURRENCY = 'NT$';

// Baccabiu Main Inventory (the ID is in its address between /d/ and /edit)
const SOURCE_SPREADSHEET_ID = '1tPVxpzCpfuZewfreZvQre7-241GSN5-Z6LAME3rxtUQ';
const SOURCE_SHEET_NAME = 'Warehouse';
const SOURCE_CODE_HEADER = 'Baccabiu SKU';
const SOURCE_NAME_HEADER = 'Description';
const SOURCE_RATE_HEADER = 'Rate';
const SOURCE_STOCK_HEADER = '2026 Stock';
const SOURCE_IMPORT_HEADER = '2026 Import';   // > 0 marks a product "New"
const SOURCE_IMAGE_HEADER = 'Image';
const SOURCE_MAX_SCAN_ROWS = 2000;

// Speed: the website's product list is kept ready in memory and rebuilt at most this often.
// Edits in the Main Inventory clear it straight away (installTriggers), so changes still show at once.
const PRODUCTS_CACHE_SECONDS = 60;
// Orders with these statuses no longer hold stock back (compared case-insensitively)
const RELEASING_STATUSES = ['cancelled', 'delivered'];

const ORDER_COLS = [
  'Timestamp', 'OrderID', 'ProductID', 'ProductName', 'Quantity',
  'Price', 'Total', 'CustomerName', 'Email', 'Phone', 'Address',
  'Note', 'OrderStatus'
];

// Products tab columns (A..G)
const P_HEAD = ['Show on Web', 'Baccabiu SKU', 'English Name', 'Mandarin Name', 'Rate (NT$)', 'Stock QTY', 'Colour of'];

// ====== ENTRY POINTS =====================================================================
function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || '';
    if (action === 'products') return jsonText_(getProductsJson_(false));
    if (action === 'image') return jsonOut(getSheetImage_(e.parameter.code));
    if (action === 'imagecheck') return jsonOut(imageCheck_());
    if (action === 'sync') { syncNow_(); return jsonOut({ ok: true, synced: true }); }
    return jsonOut({ ok: false, error: 'Unknown action.' });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    // sent as text/plain JSON by the browser (Apps Script can't answer a CORS preflight)
    const body = JSON.parse(e.postData.contents || '{}');
    const action = body.action || e.parameter.action;
    if (action === 'createOrder') return jsonOut(createOrder(body));
    return jsonOut({ ok: false, error: 'Unknown action.' });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function jsonText_(text) {
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}

// ====== SMALL HELPERS ====================================================================
function normalizeHeader_(h) { return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function str_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function num_(v) { const n = Number(v); return isFinite(n) ? n : 0; }
function round2_(n) { return Math.round(n * 100) / 100; }
function truthy_(v) { const s = String(v).trim().toLowerCase(); return v === true || s === 'true' || s === 'yes' || s === '1' || s === 'y'; }
function isMainConfigured_() { return !!SOURCE_SPREADSHEET_ID && SOURCE_SPREADSHEET_ID.indexOf('PASTE') === -1; }
function isCellPicture_(v) { return !!v && typeof v.getContentUrl === 'function'; }
function columnLetter_(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
function columnNumber_(letters) {
  return String(letters).toUpperCase().split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
}

/** "Felt Brooch | Mr. Crocodile" -> { category, item }  (the wide bar ｜ counts too) */
function parseCategoryAndItem_(raw) {
  const s = str_(raw).replace(/｜/g, '|');
  const i = s.indexOf('|');
  if (i === -1) return { category: '', item: s };
  return { category: s.slice(0, i).trim(), item: s.slice(i + 1).trim() };
}
function displayName_(raw, fallback) {
  const p = parseCategoryAndItem_(raw);
  return p.category && p.item ? p.category + ' — ' + p.item : (p.item || p.category || fallback || 'Untitled product');
}

/** Google Drive share link -> direct picture link; other links unchanged. */
function extractImageUrl_(v) {
  const s = str_(v);
  if (!s) return '';
  const m1 = s.match(/drive\.google\.com\/(?:file\/)?d\/([\w-]+)/);
  if (m1) return 'https://lh3.googleusercontent.com/d/' + m1[1];
  const m2 = s.match(/drive\.google\.com\/.*[?&]id=([\w-]+)/);
  if (m2) return 'https://lh3.googleusercontent.com/d/' + m2[1];
  return /^https?:/i.test(s) ? s : '';
}

// ====== READ THE WAREHOUSE ===============================================================
/**
 * Reads the TOP table of the Warehouse (it ends at the first completely empty row or at the
 * next heading row). Returns { items:[...], imageColumnLetter, headerRowNumber, fileName }.
 * Each item: { code, name, mandarin, rate, stock, importQty, hasPicture, link, row, parent }
 * where parent is the product SKU for a colour row ('' for a product).
 */
function readMainTable_() {
  if (!isMainConfigured_()) throw new Error('SOURCE_SPREADSHEET_ID is not set in Code.gs.');
  let ss;
  try { ss = SpreadsheetApp.openById(SOURCE_SPREADSHEET_ID); }
  catch (err) { throw new Error('Could not open Baccabiu Main Inventory (check the ID / your access): ' + err); }
  const sh = ss.getSheetByName(SOURCE_SHEET_NAME);
  if (!sh) throw new Error('Baccabiu Main Inventory has no tab named "' + SOURCE_SHEET_NAME + '".');

  const lastRow = Math.min(sh.getLastRow(), SOURCE_MAX_SCAN_ROWS);
  const lastCol = sh.getLastColumn();
  if (lastRow < 2) throw new Error('The "' + SOURCE_SHEET_NAME + '" tab is empty.');
  const values = sh.getRange(1, 1, lastRow, lastCol).getValues();   // in-cell photos come back as objects

  const want = {
    code: normalizeHeader_(SOURCE_CODE_HEADER), name: normalizeHeader_(SOURCE_NAME_HEADER),
    rate: normalizeHeader_(SOURCE_RATE_HEADER), stock: normalizeHeader_(SOURCE_STOCK_HEADER),
    imp: normalizeHeader_(SOURCE_IMPORT_HEADER), image: normalizeHeader_(SOURCE_IMAGE_HEADER)
  };
  let headerIdx = -1;
  for (let i = 0; i < Math.min(values.length, 20); i++) {
    const keys = values[i].map(normalizeHeader_);
    if (keys.indexOf(want.code) !== -1 && keys.indexOf(want.stock) !== -1) { headerIdx = i; break; }
  }
  if (headerIdx === -1) throw new Error('No heading row with "' + SOURCE_CODE_HEADER + '" and "' + SOURCE_STOCK_HEADER + '" in the Warehouse.');

  const keys = values[headerIdx].map(normalizeHeader_);
  const col = {};
  Object.keys(want).forEach(k => { col[k] = keys.indexOf(want[k]); });
  ['code', 'name', 'rate', 'stock'].forEach(k => {
    if (col[k] === -1) throw new Error('The Warehouse has no "' + ({ code: SOURCE_CODE_HEADER, name: SOURCE_NAME_HEADER, rate: SOURCE_RATE_HEADER, stock: SOURCE_STOCK_HEADER })[k] + '" column.');
  });
  if (col.image === -1) col.image = keys.findIndex(k => /^(image|photo|picture|img)/.test(k) && !/url|link/.test(k));
  col.man = keys.findIndex(k => /^(mandarin|chinese)(name)?$/.test(k));
  col.url = keys.findIndex(k => /^(image|photo|picture|img)(url|link)$/.test(k));

  const items = [];
  for (let i = headerIdx + 1; i < values.length; i++) {
    const row = values[i];
    const sku = str_(row[col.code]);
    const nameRaw = str_(row[col.name]);
    if (!row.some(v => str_(v) !== '' || isCellPicture_(v))) break;   // empty row = end of the top table
    if (normalizeHeader_(sku) === want.code || /^baccabiu(code|sku)$/.test(normalizeHeader_(sku))) break; // next table's heading
    if (!sku) continue;                                              // no SKU: can't be sold
    const img = col.image === -1 ? '' : row[col.image];
    items.push({
      code: sku,
      name: nameRaw,
      mandarin: col.man === -1 ? '' : str_(row[col.man]),
      rate: num_(row[col.rate]),
      stock: Math.floor(num_(row[col.stock])),
      importQty: col.imp === -1 ? 0 : Math.floor(num_(row[col.imp])),
      hasPicture: isCellPicture_(img),
      link: col.url === -1 ? '' : extractImageUrl_(row[col.url]),
      row: i + 1,
      parent: ''
    });
  }

  // colour rows: SKU = an earlier product's SKU + "-something"  (F077-BM-CL-01 -> F077-BM-CL)
  const byCode = {};
  items.forEach(it => {
    let probe = it.code, parent = '';
    while (!parent && probe.lastIndexOf('-') > 0) {
      probe = probe.slice(0, probe.lastIndexOf('-'));
      if (byCode[probe] && !byCode[probe].parent) parent = probe;
    }
    it.parent = parent;
    if (!byCode[it.code]) byCode[it.code] = it;
  });

  return {
    items: items, headerRowNumber: headerIdx + 1, fileName: ss.getName(),
    imageColumnLetter: col.image === -1 ? '' : columnLetter_(col.image + 1)
  };
}

// ====== PRODUCTS TAB (this file) =========================================================
function getProductsSheet_() { return SpreadsheetApp.openById(SHEET_ID).getSheetByName(PRODUCTS_SHEET_NAME); }
function getOrdersSheet_() { return SpreadsheetApp.openById(SHEET_ID).getSheetByName(ORDERS_SHEET_NAME); }

/** { SKU: true/false } from the "Show on Web" boxes; firstTime = the column doesn't exist yet. */
function readShowBoxes_(sh) {
  const out = { map: {}, firstTime: true };
  if (!sh || sh.getLastRow() < 1) return out;
  const head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(normalizeHeader_);
  const cShow = head.indexOf(normalizeHeader_(P_HEAD[0]));
  const cSku = head.indexOf(normalizeHeader_(P_HEAD[1]));
  if (cShow === -1 || cSku === -1) return out;
  out.firstTime = false;
  if (sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(cShow, cSku) + 1).getValues().forEach(r => {
    const sku = str_(r[cSku]);
    if (sku) out.map[sku] = r[cShow] === true || truthy_(r[cShow]);
  });
  return out;
}

/**
 * Writes the Warehouse top table into the Products tab (only when something changed),
 * keeping every "Show on Web" tick. Returns the show map { SKU: bool } used by the website.
 */
function syncProductsTab_(main) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName(PRODUCTS_SHEET_NAME);
  if (!sh) sh = ss.insertSheet(PRODUCTS_SHEET_NAME, 0);

  // the old IMPORTRANGE / QUERY formula in A1 would fight with the script: remove it once
  if (sh.getRange(1, 1).getFormula()) {
    sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).clearContent().clearDataValidations();
  }

  const boxes = readShowBoxes_(sh);
  const byCode = {};
  main.items.forEach(it => { byCode[it.code] = it; });

  const show = {};
  const rows = main.items.map(it => {
    let tick;
    if (Object.prototype.hasOwnProperty.call(boxes.map, it.code)) tick = boxes.map[it.code];
    else tick = boxes.firstTime ? true : !!it.parent;   // new product: off until ticked; new colour: on
    show[it.code] = tick;
    const parent = it.parent ? byCode[it.parent] : null;
    const rate = it.rate || (parent ? parent.rate : 0);
    return [tick, it.code, it.parent ? (it.name || 'Colour ' + colourSuffix_(it)) : it.name, it.mandarin, rate, it.stock, it.parent];
  });

  const table = [P_HEAD].concat(rows);
  const props = PropertiesService.getScriptProperties();
  const sig = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(table)));
  const lastRows = sh.getLastRow();
  if (props.getProperty('productsTabSig') !== sig || lastRows !== table.length) {
    sh.getRange(1, 1, table.length, P_HEAD.length).setValues(table);
    if (lastRows > table.length) sh.getRange(table.length + 1, 1, lastRows - table.length, P_HEAD.length).clearContent().clearDataValidations();
    if (rows.length) sh.getRange(2, 1, rows.length, 1).insertCheckboxes();
    props.setProperty('productsTabSig', sig);
  }

  // colour rows grouped under their product (rebuilt only when the list of colours changes)
  const groups = [];
  main.items.forEach((it, i) => {
    if (!it.parent) return;
    const r = i + 2;
    const g = groups[groups.length - 1];
    if (g && g.parent === it.parent && g.end === r - 1) g.end = r; else groups.push({ parent: it.parent, start: r, end: r });
  });
  const gsig = JSON.stringify(groups);
  if (props.getProperty('productsGroupSig') !== gsig) {
    try {
      const old = JSON.parse(props.getProperty('productsGroups') || '[]');
      old.forEach(g => { try { sh.getRange(g.start, 1, g.end - g.start + 1, 1).shiftRowGroupDepth(-1); } catch (ignore) {} });
      sh.setRowGroupControlPosition(SpreadsheetApp.GroupControlTogglePosition.BEFORE);
      groups.forEach(g => {
        sh.getRange(g.start, 1, g.end - g.start + 1, 1).shiftRowGroupDepth(1);
        try { sh.getRowGroup(g.start, 1).collapse(); } catch (ignore) {}
      });
      props.setProperty('productsGroups', JSON.stringify(groups));
      props.setProperty('productsGroupSig', gsig);
    } catch (err) {
      Logger.log('Row groups not updated: ' + err);
    }
  }
  return show;
}

function colourSuffix_(it) { return it.parent ? it.code.slice(it.parent.length + 1) : ''; }

// ====== WEBSITE PRODUCT LIST (fast: kept ready in memory) ===============================
/** The JSON text the website downloads. Built at most every PRODUCTS_CACHE_SECONDS. */
function getProductsJson_(force) {
  const cache = CacheService.getScriptCache();
  if (!force) {
    const hit = cache.get('productsJson') || getBig_('productsJson');
    if (hit) return hit;
  }
  const lock = LockService.getScriptLock();
  lock.tryLock(20000);
  try {
    if (!force) { const hit = cache.get('productsJson') || getBig_('productsJson'); if (hit) return hit; }
    return buildAndCache_();
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}
// CacheService values are limited to 100 KB: bigger text is split over several keys
function putBig_(key, text, secs) {
  const cache = CacheService.getScriptCache();
  const parts = {};
  let n = 0;
  for (let i = 0; i < text.length; i += 90000) parts[key + '_' + (n++)] = text.slice(i, i + 90000);
  cache.putAll(parts, secs);
  cache.put(key + '_n', String(n), secs);
}

/** Products the website shows (ticked in the Products tab), each with its colours. */
function buildProducts_() {
  const main = readMainTable_();
  const show = syncProductsTab_(main);
  const reserved = reservedByCode_();
  let photoVer = {};
  try { photoVer = JSON.parse(CacheService.getScriptCache().get('whPicVer') || '{}'); } catch (ignore) {}

  const byCode = {};
  main.items.forEach(it => { byCode[it.code] = it; });
  const toSite = it => {
    const parent = it.parent ? byCode[it.parent] : null;
    const price = it.rate || (parent ? parent.rate : 0);
    const stock = Math.max(0, it.stock);
    const o = {
      id: it.code, sku: it.code,
      price: price,
      stock: stock,
      quantity: Math.max(0, stock - (reserved[it.code] || 0)),
      image: it.link || '',
      sheetImage: !it.link && it.hasPicture,
      imgv: photoVer[it.code] || ''
    };
    if (parent) {
      o.colour = it.name || 'Colour ' + colourSuffix_(it);
      o.name = displayName_(parent.name, parent.code) + ' — ' + o.colour;
      o.mandarin = it.mandarin || parent.mandarin;
      o.parent = parent.code;
    } else {
      const p = parseCategoryAndItem_(it.name);
      o.name = displayName_(it.name, it.code);
      o.category = p.category;
      o.mandarin = it.mandarin;
      o.isNew = it.importQty > 0;
      o.featured = false;
      o.description = '';
      o.variants = [];
    }
    return o;
  };

  const out = [], index = {};
  main.items.forEach(it => {
    if (!show[it.code]) return;
    if (!it.parent) { const p = toSite(it); index[it.code] = p; out.push(p); }
    else if (index[it.parent]) index[it.parent].variants.push(toSite(it));   // parent must be shown too
  });
  return out;
}

/** Live (uncached) product or colour, used when an order is placed. */
function findProductLive_(code) {
  const main = readMainTable_();
  const it = main.items.filter(x => x.code === code)[0];
  if (!it) return null;
  const parent = it.parent ? main.items.filter(x => x.code === it.parent)[0] : null;
  return {
    code: it.code,
    rate: it.rate || (parent ? parent.rate : 0),
    stock: it.stock,
    name: parent ? displayName_(parent.name, parent.code) + ' — ' + (it.name || 'Colour ' + colourSuffix_(it)) : displayName_(it.name, it.code)
  };
}

/** Clears the ready-made product list and rebuilds it (and the Products tab) right now. */
function syncNow_() {
  clearProductsCache_();
  getProductsJson_(true);
}

/** Menu / editor: update the Products tab and the website now. */
function syncProductsNow() {
  syncNow_();
  const msg = 'Products tab and website updated from the Warehouse.';
  Logger.log(msg);
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, STORE_NAME, 4); } catch (e) {}
}

function getBig_(key) {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get(key + '_n') || 0);
  if (!n) return null;
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(key + '_' + i);
  const parts = cache.getAll(keys);
  let text = '';
  for (let i = 0; i < n; i++) { if (parts[keys[i]] == null) return null; text += parts[keys[i]]; }
  return text;
}
function clearProductsCache_() {
  const cache = CacheService.getScriptCache();
  cache.remove('productsJson');
  cache.remove('productsJson_n');
}

// ====== AUTOMATIC UPDATES ================================================================
/**
 * Run ONCE (Extensions > Apps Script > installTriggers > Run).
 *  - any edit in Baccabiu Main Inventory -> Products tab + website update within seconds
 *    (a photo added / changed in the Warehouse Image column is picked up too);
 *  - a check every 5 minutes, for changes made by other scripts (they don't fire edit triggers).
 */
function installTriggers() {
  if (!isMainConfigured_()) throw new Error('SOURCE_SPREADSHEET_ID is not set.');
  const mine = ['onMainInventoryEdit', 'onWarehousePhotoEdit', 'onWarehouseEdit', 'pictureSyncTrigger',
    'mainSyncTrigger', 'fiveMinuteSync'];
  ScriptApp.getProjectTriggers().forEach(t => { if (mine.indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('onMainInventoryEdit').forSpreadsheet(SOURCE_SPREADSHEET_ID).onEdit().create();
  ScriptApp.newTrigger('fiveMinuteSync').timeBased().everyMinutes(5).create();
  syncNow_();
  loadWarehousePictures_(true);
  const msg = 'Done. Edits in Baccabiu Main Inventory now reach the Products tab and the website within seconds.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* run from the editor */ }
}
/** Old name, kept so earlier setups keep working. */
function installPhotoTrigger() { installTriggers(); }

/** Runs by itself on every edit in Baccabiu Main Inventory (installed by installTriggers). */
function onMainInventoryEdit(e) {
  const props = PropertiesService.getScriptProperties();
  try {
    let photo = false;
    if (e && e.range) {
      const sh = e.range.getSheet();
      if (sh.getName().trim().toLowerCase() === SOURCE_SHEET_NAME.trim().toLowerCase()) {
        const imgCol = Number(props.getProperty('picImageCol')) || 3;
        const first = e.range.getColumn(), last = first + e.range.getNumColumns() - 1;
        photo = imgCol >= first && imgCol <= last;
      }
    }
    if (photo) props.setProperty('pendingPhotos', '1');
    props.setProperty('pendingSync', '1');

    // one update at a time; edits that arrive meanwhile are picked up by the loop below
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(1000)) return;
    try {
      Utilities.sleep(2500);   // let the inventory's own script finish writing the stock numbers
      let guard = 0;
      while (props.getProperty('pendingSync') && guard++ < 5) {
        props.deleteProperty('pendingSync');
        const doPhotos = !!props.getProperty('pendingPhotos');
        props.deleteProperty('pendingPhotos');
        if (doPhotos) loadWarehousePicturesLocked_();
        clearProductsCache_();
        buildAndCache_();
        if (doPhotos) {
          try { e.source.toast('Photo sent to the website.', STORE_NAME, 4); } catch (ignore) {}
        }
      }
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    Logger.log('onMainInventoryEdit: ' + err);
  }
}
/** Old trigger name, kept so an already-installed trigger keeps working. */
function onWarehousePhotoEdit(e) { onMainInventoryEdit(e); }

function fiveMinuteSync() {
  try { clearProductsCache_(); getProductsJson_(true); } catch (err) { Logger.log('fiveMinuteSync: ' + err); }
}

/** Builds the product list and stores it (caller holds the lock). */
function buildAndCache_() {
  const json = JSON.stringify({ ok: true, currency: CURRENCY, builtAt: new Date().toISOString(), products: buildProducts_() });
  const cache = CacheService.getScriptCache();
  if (json.length < 95000) cache.put('productsJson', json, PRODUCTS_CACHE_SECONDS);
  else putBig_('productsJson', json, PRODUCTS_CACHE_SECONDS);
  return json;
}

/** Simple trigger in THIS file: ticking / unticking "Show on Web" updates the website at once. */
function onEdit(e) {
  try {
    if (!e || !e.range) return;
    if (e.range.getSheet().getName() !== PRODUCTS_SHEET_NAME) return;
    if (e.range.getColumn() > 1) return;   // only the Show on Web column matters
    clearProductsCache_();
  } catch (err) { /* never block typing */ }
}

// ====== ORDERS ===========================================================================
function buildOrderHeaderMap_(headerRow) {
  const normalized = headerRow.map(normalizeHeader_);
  const map = {};
  ORDER_COLS.forEach(name => { map[name] = normalized.indexOf(normalizeHeader_(name)); });
  return map;
}

/** Quantity held by open web orders, per SKU (Cancelled / Delivered no longer hold stock). */
function reservedByCode_() {
  const out = {};
  const sheet = getOrdersSheet_();
  if (!sheet || sheet.getLastRow() < 2) return out;
  const values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues();
  const h = buildOrderHeaderMap_(values[0]);
  if (h.ProductID === -1 || h.Quantity === -1) return out;
  for (let i = 1; i < values.length; i++) {
    const code = str_(values[i][h.ProductID]);
    if (!code) continue;
    const status = h.OrderStatus === -1 ? '' : str_(values[i][h.OrderStatus]).toLowerCase();
    if (RELEASING_STATUSES.indexOf(status) !== -1) continue;
    out[code] = (out[code] || 0) + (Math.floor(num_(values[i][h.Quantity])) || 0);
  }
  return out;
}

/**
 * Checks price and stock live in the Warehouse, writes the order (status Pending = holds the
 * stock until it is Cancelled or Delivered) and emails the owner. Works for colours too
 * (productId = the colour's SKU, e.g. F077-BM-CL-03).
 */
function createOrder(payload) {
  const productId = str_(payload.productId);
  const qty = Math.floor(Number(payload.quantity)) || 0;
  const customer = payload.customer || {};
  if (!productId) return { ok: false, error: 'Missing product.' };
  if (qty < 1) return { ok: false, error: 'Quantity must be at least 1.' };
  if (!customer.name || !customer.email || !customer.phone || !customer.address) {
    return { ok: false, error: 'Please fill in all required fields.' };
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'The store is busy right now. Please try again in a moment.' };
  try {
    let live;
    try { live = findProductLive_(productId); }
    catch (err) { return { ok: false, error: 'Could not check current stock right now. Please try again in a moment.' }; }
    if (!live) return { ok: false, error: 'That product could not be found.' };

    const price = num_(live.rate);
    const available = Math.max(0, Math.max(0, live.stock) - (reservedByCode_()[productId] || 0));
    if (available <= 0) return { ok: false, error: 'This product is now out of stock.' };
    if (qty > available) return { ok: false, error: 'Only ' + available + ' item(s) are available.' };

    const total = round2_(price * qty);
    const orderId = generateOrderId_();
    writeOrderRow_({
      Timestamp: new Date(), OrderID: orderId, ProductID: productId, ProductName: live.name,
      Quantity: qty, Price: price, Total: total, CustomerName: customer.name, Email: customer.email,
      Phone: customer.phone, Address: customer.address, Note: customer.note || '', OrderStatus: 'Pending'
    });
    clearProductsCache_();   // the website shows the lower stock straight away
    try {
      sendOwnerEmail_({ orderId, productId, productName: live.name, qty, price, total, remaining: available - qty, customer });
    } catch (mailErr) { Logger.log('Email failed: ' + mailErr); }
    return { ok: true, orderId: orderId, product: live.name, quantity: qty, price: price, total: total, remainingStock: available - qty };
  } finally {
    lock.releaseLock();
  }
}

function writeOrderRow_(valuesByCol) {
  const sheet = getOrdersSheet_();
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const map = buildOrderHeaderMap_(sheet.getRange(1, 1, 1, lastCol).getValues()[0]);
  const row = new Array(Math.max(lastCol, ORDER_COLS.length)).fill('');
  Object.keys(valuesByCol).forEach(k => { if (map[k] !== undefined && map[k] !== -1) row[map[k]] = valuesByCol[k]; });
  sheet.appendRow(row);
}

function generateOrderId_() {
  const d = new Date();
  return 'ORD-' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') +
    '-' + Math.floor(100 + Math.random() * 900);
}

function sendOwnerEmail_(o) {
  MailApp.sendEmail({
    to: OWNER_EMAIL,
    replyTo: o.customer.email,
    subject: 'New order ' + o.orderId + ' — ' + STORE_NAME,
    body: [
      'You have a new order on ' + STORE_NAME + '.', '',
      'Order ID: ' + o.orderId,
      'Product: ' + o.productName + ' (' + o.productId + ')',
      'Quantity: ' + o.qty,
      'Price: ' + CURRENCY + ' ' + o.price,
      'Total: ' + CURRENCY + ' ' + o.total,
      'Remaining stock: ' + o.remaining,
      'Order status: Pending', '',
      'Customer: ' + o.customer.name,
      'Email: ' + o.customer.email,
      'Phone: ' + o.customer.phone,
      'Address: ' + o.customer.address,
      'Note: ' + (o.customer.note || '(none)')
    ].join('\n')
  });
}

// ====== PHOTOS IN THE WAREHOUSE IMAGE CELLS ==============================================
/**
 * A photo placed INSIDE a Warehouse Image cell can't be read directly by a script, so the
 * script reads an in-memory Excel copy of the Main Inventory, takes the photos out of the
 * Image column, matches each to its row's SKU (colours included) and keeps them in memory.
 * Nothing is written to any sheet or to Drive.
 */
const IMAGE_CACHE_SECONDS = 21600;   // 6 hours (the longest CacheService allows)
const IMAGE_CHUNK = 90000;           // CacheService values are limited to 100 KB each
const IMAGE_MAX_CHUNKS = 60;
const PICTURE_REFRESH_SECONDS = 1800; // safety net; edits in the Image column refresh at once

function imgKey_(code) { return String(code).replace(/[^A-Za-z0-9_-]/g, '_'); }

function getSheetImage_(code) {
  code = str_(code);
  if (!code) return { ok: false, error: 'Missing product code.' };
  const hit = readImageCache_(code);
  if (hit) return hit;
  const idx = loadWarehousePictures_(false);
  if (idx.error) return { ok: false, error: idx.error };
  const again = readImageCache_(code);
  if (again) return again;
  if (idx.direct && idx.direct[code]) return idx.direct[code];
  return { ok: false, error: 'No photo in the Warehouse Image cell of ' + code + '.' };
}

function loadWarehousePictures_(force) {
  const cache = CacheService.getScriptCache();
  if (!force && cache.get('whPicFresh')) {
    try { return { codes: JSON.parse(cache.get('whPicCodes') || '[]') }; } catch (ignore) {}
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return { codes: [], error: 'Busy loading photos - try again in a moment.' };
  try {
    if (!force && cache.get('whPicFresh')) return { codes: JSON.parse(cache.get('whPicCodes') || '[]') };
    return loadWarehousePicturesLocked_();
  } finally {
    lock.releaseLock();
  }
}

/** Reads all Warehouse photos into memory (caller holds the lock). */
function loadWarehousePicturesLocked_() {
  const cache = CacheService.getScriptCache();
  const main = readMainTable_();
  if (!main.imageColumnLetter) return { codes: [], error: 'No "Image" column in the Warehouse heading row.' };
  PropertiesService.getScriptProperties().setProperty('picImageCol', String(columnNumber_(main.imageColumnLetter)));
  const ex = extractSheetPictures_(SOURCE_SPREADSHEET_ID, SOURCE_SHEET_NAME);
  if (ex.error) return { codes: [], error: ex.error };

  const codes = [], direct = {}, versions = {};
  main.items.forEach(it => {
    const blob = ex.pictures[main.imageColumnLetter + it.row];
    if (!blob) return;
    const ext = ((blob.getName().match(/\.(\w+)$/) || [, 'png'])[1] || 'png').toLowerCase();
    const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }[ext] || 'image/png';
    const bytes = blob.getBytes();
    const out = { ok: true, mime: mime, data: Utilities.base64Encode(bytes) };
    if (!writeImageCache_(it.code, out)) direct[it.code] = out;
    codes.push(it.code);
    versions[it.code] = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, bytes)).slice(0, 10);
  });
  cache.put('whPicCodes', JSON.stringify(codes), IMAGE_CACHE_SECONDS);
  cache.put('whPicVer', JSON.stringify(versions), IMAGE_CACHE_SECONDS);
  cache.put('whPicFresh', '1', PICTURE_REFRESH_SECONDS);
  return { codes: codes, direct: direct };
}

function readImageCache_(code) {
  try {
    const cache = CacheService.getScriptCache();
    const k = imgKey_(code);
    const metaRaw = cache.get('imgmeta_' + k);
    if (!metaRaw) return null;
    const meta = JSON.parse(metaRaw);
    const keys = [];
    for (let i = 0; i < meta.n; i++) keys.push('img_' + k + '_' + i);
    const parts = cache.getAll(keys);
    let data = '';
    for (let i = 0; i < meta.n; i++) {
      const part = parts['img_' + k + '_' + i];
      if (part === null || part === undefined) return null; // expired / evicted
      data += part;
    }
    return { ok: true, mime: meta.mime, data: data };
  } catch (err) {
    return null;
  }
}
function writeImageCache_(code, out) {
  try {
    const k = imgKey_(code);
    const put = {};
    let n = 0;
    for (let i = 0; i < out.data.length; i += IMAGE_CHUNK) {
      put['img_' + k + '_' + n] = out.data.slice(i, i + IMAGE_CHUNK);
      n++;
    }
    if (n > IMAGE_MAX_CHUNKS) return false; // too big to be worth caching
    put['imgmeta_' + k] = JSON.stringify({ mime: out.mime, n: n });
    CacheService.getScriptCache().putAll(put, IMAGE_CACHE_SECONDS);
    return true;
  } catch (err) {
    Logger.log('picture cache write skipped: ' + err);
    return false;
  }
}

// ====== READING PHOTOS OUT OF AN EXCEL COPY (in memory only) ==============================
function xmlAttr_(tag, name) {
  const m = tag.match(new RegExp('\\s' + name.replace(':', '\\:') + '="([^"]*)"'));
  return m ? m[1] : '';
}
function xmlDecode_(s) {
  return String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function extractSheetPictures_(spreadsheetId, sheetName) {
  const res = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + spreadsheetId + '/export?format=xlsx', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    return { error: 'Could not export the main inventory (HTTP ' + res.getResponseCode() + '). Run authorizeAll once.' };
  }
  const files = {};
  Utilities.unzip(res.getBlob().setContentType('application/zip')).forEach(b => { files[b.getName()] = b; });
  const names = Object.keys(files);
  const find = path => {
    if (files[path]) return files[path];
    const lower = path.toLowerCase();
    const k = names.filter(n => n.toLowerCase() === lower)[0];
    return k ? files[k] : null;
  };
  const text = path => { const b = find(path); return b ? b.getDataAsString('UTF-8') : ''; };
  const resolve = (base, target) => {
    if (target.charAt(0) === '/') return target.slice(1);
    const parts = base.split('/'); parts.pop();
    target.split('/').forEach(p => { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); });
    return parts.join('/');
  };
  const relsOf = path => {
    const dir = path.split('/'); const file = dir.pop();
    const map = {};
    text(dir.concat(['_rels', file + '.rels']).join('/')).replace(/<(?:\w+:)?Relationship\b[^>]*>/g, t => {
      map[xmlAttr_(t, 'Id')] = resolve(path, xmlDecode_(xmlAttr_(t, 'Target')));
    });
    return map;
  };
  const colName = n => { let s = ''; n++; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

  // which XML file is the tab
  let rid = '';
  text('xl/workbook.xml').replace(/<(?:\w+:)?sheet\b[^>]*>/g, t => {
    if (xmlDecode_(xmlAttr_(t, 'name')).trim().toLowerCase() === sheetName.trim().toLowerCase()) rid = xmlAttr_(t, 'r:id');
  });
  const sheetPath = relsOf('xl/workbook.xml')[rid];
  if (!sheetPath) return { error: 'Tab "' + sheetName + '" not found in the exported file.' };

  const pictures = {};

  // A) drawings anchored to cells (this is how Google exports pictures in cells)
  const sheetRels = relsOf(sheetPath);
  Object.keys(sheetRels).forEach(id => {
    const dPath = sheetRels[id];
    if (!/drawings\/drawing\d+\.xml$/i.test(dPath)) return;
    const dRels = relsOf(dPath);
    const xml = text(dPath);
    const re = /<(?:\w+:)?(oneCellAnchor|twoCellAnchor)\b[\s\S]*?<\/(?:\w+:)?\1>/g;
    let m;
    while ((m = re.exec(xml))) {
      const a = m[0];
      const from = (a.match(/<(?:\w+:)?from>([\s\S]*?)<\/(?:\w+:)?from>/) || [])[1] || '';
      const col = Number((from.match(/<(?:\w+:)?col>(\d+)</) || [])[1]);
      const row = Number((from.match(/<(?:\w+:)?row>(\d+)</) || [])[1]);
      const emb = (a.match(/r:embed="([^"]+)"/) || [])[1];
      if (isNaN(col) || isNaN(row) || !emb || !dRels[emb]) continue;
      const blob = find(dRels[emb]);
      const ref = colName(col) + (row + 1);
      if (blob && !pictures[ref]) pictures[ref] = blob;
    }
  });

  // B) Excel-style pictures in cells (rich values), in case the export uses them
  const cells = [];
  text(sheetPath).replace(/<(?:\w+:)?c\b[^>]*>/g, t => {
    const vm = xmlAttr_(t, 'vm');
    if (vm) cells.push({ ref: xmlAttr_(t, 'r').replace(/\$/g, ''), vm: Number(vm) });
  });
  if (cells.length) {
    const meta = text('xl/metadata.xml');
    const listBk = (xml, re) => { const out = []; xml.replace(/<(?:\w+:)?bk\b[^>]*>([\s\S]*?)<\/(?:\w+:)?bk>/g, (x, inner) => { const mm = inner.match(re); out.push(mm ? Number(mm[1]) : null); }); return out; };
    const fmBlock = (meta.match(/<(?:\w+:)?futureMetadata\b[^>]*name="XLRICHVALUE"[^>]*>([\s\S]*?)<\/(?:\w+:)?futureMetadata>/) || [])[1] || '';
    const vmBlock = (meta.match(/<(?:\w+:)?valueMetadata\b[^>]*>([\s\S]*?)<\/(?:\w+:)?valueMetadata>/) || [])[1] || '';
    const fmToRv = listBk(fmBlock, /rvb\b[^>]*\bi="(\d+)"/);
    const vmToFm = listBk(vmBlock, /<(?:\w+:)?rc\b[^>]*\bv="(\d+)"/);
    const structs = [];
    text('xl/richData/rdrichvaluestructure.xml').replace(/<(?:\w+:)?s\b[^>]*>([\s\S]*?)<\/(?:\w+:)?s>/g, (x, inner) => {
      const keys = []; inner.replace(/<(?:\w+:)?k\b[^>]*>/g, t => keys.push(xmlAttr_(t, 'n'))); structs.push(keys);
    });
    const rvRel = [];
    text('xl/richData/rdrichvalue.xml').replace(/<(?:\w+:)?rv\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?rv>/g, (x, attrs, inner) => {
      const st = Number((attrs.match(/\bs="(\d+)"/) || [])[1] || 0);
      const vals = []; inner.replace(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/g, (y, v) => vals.push(v));
      let k = (structs[st] || []).indexOf('_rvRel:LocalImageIdentifier');
      if (k < 0) k = 0;
      rvRel.push(Number(vals[k]));
    });
    const relPath = 'xl/richData/richValueRel.xml';
    const relIds = [];
    text(relPath).replace(/<(?:\w+:)?rel\b[^>]*>/g, t => relIds.push(xmlAttr_(t, 'r:id')));
    const relTargets = relsOf(relPath);
    cells.forEach(c => {
      const fm = vmToFm[c.vm - 1];
      let rv = (fm === null || fm === undefined) ? null : fmToRv[fm];
      if (rv === null || rv === undefined) rv = c.vm - 1;
      const media = relTargets[relIds[rvRel[rv]]];
      const blob = media ? find(media) : null;
      if (blob && !pictures[c.ref]) pictures[c.ref] = blob;
    });
  }
  return { pictures: pictures, entries: names };
}

/** Shows what the website sees: products, colours and which SKUs have a photo. Open <exec URL>?action=imagecheck */
function imageCheck_() {
  const pics = loadWarehousePictures_(true);
  clearProductsCache_();
  const products = JSON.parse(getProductsJson_(true)).products;
  const colours = products.reduce((n, p) => n + (p.variants || []).length, 0);
  return {
    ok: true,
    codeVersion: 'colours-v10',
    currency: CURRENCY,
    productsOnWebsite: products.length,
    coloursOnWebsite: colours,
    photosFoundInWarehouseImageCells: pics.error ? 'ERROR: ' + pics.error : pics.codes,
    productsWithoutPhoto: products.filter(p => !p.image && !p.sheetImage).map(p => p.sku),
    sample: products.slice(0, 2)
  };
}

// ====== PRODUCTS TAB LOOK ================================================================
/**
 * Run once (and again any time): makes the Products tab a clean table - dark heading row,
 * tick boxes, NT$ prices, zebra rows, colour rows in grey, stock warnings, filter buttons.
 * Only the look changes; values come from the Warehouse.
 */
function formatProductsTable() {
  syncNow_();   // make sure the tab has the latest rows first
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sh = ss.getSheetByName(PRODUCTS_SHEET_NAME);
  if (!sh) throw new Error('No "' + PRODUCTS_SHEET_NAME + '" tab found.');
  const COLS = P_HEAD.length;
  const lastData = Math.max(sh.getLastRow(), 2);
  const rows = Math.max(lastData + 100, 300);
  if (sh.getMaxRows() < rows) sh.insertRowsAfter(sh.getMaxRows(), rows - sh.getMaxRows());
  const table = sh.getRange(1, 1, rows, COLS);
  const body = sh.getRange(2, 1, rows - 1, COLS);

  if (sh.getFilter()) sh.getFilter().remove();
  sh.getBandings().forEach(b => b.remove());
  table.setBorder(false, false, false, false, false, false).setBackground(null).setFontFamily('Arial')
    .setFontSize(11).setFontColor('#2A2420').setFontWeight('normal').setVerticalAlignment('middle').setWrap(false);
  sh.setFrozenRows(1);
  sh.setFrozenColumns(2);
  sh.setHiddenGridlines(true);

  sh.getRange(1, 1, 1, COLS).setBackground('#2A2420').setFontColor('#FFFFFF').setFontWeight('bold')
    .setHorizontalAlignment('center').setWrap(true);
  sh.setRowHeight(1, 40);
  [95, 150, 360, 220, 110, 100, 140].forEach((w, i) => sh.setColumnWidth(i + 1, w));
  sh.getRange(2, 1, rows - 1, 1).setHorizontalAlignment('center');
  sh.getRange(2, 2, rows - 1, 1).setFontFamily('Roboto Mono').setFontWeight('bold');
  sh.getRange(2, 3, rows - 1, 2).setWrap(true);
  sh.getRange(2, 5, rows - 1, 1).setNumberFormat('"NT$ "#,##0').setHorizontalAlignment('right');
  sh.getRange(2, 6, rows - 1, 1).setNumberFormat('#,##0').setHorizontalAlignment('center').setFontWeight('bold');
  sh.getRange(2, 7, rows - 1, 1).setFontFamily('Roboto Mono').setFontColor('#8A7F6D');
  sh.setRowHeights(2, rows - 1, 28);

  body.setBorder(null, null, true, null, null, true, '#E6DCC5', SpreadsheetApp.BorderStyle.SOLID);
  sh.getRange(1, 1, rows, COLS).setBorder(true, true, true, true, null, null, '#2A2420', SpreadsheetApp.BorderStyle.SOLID);

  const all = sh.getRange('A2:G' + rows), stock = sh.getRange('F2:F' + rows);
  const rule = (f) => SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(f);
  sh.setConditionalFormatRules([
    rule('=AND($B2<>"",$F2<=0)').setBackground('#F7E4DD').setFontColor('#8F3D22').setRanges([stock]).build(),
    rule('=AND($B2<>"",$F2<=5)').setBackground('#FFF2CC').setFontColor('#8F3D22').setRanges([stock]).build(),
    rule('=AND($B2<>"",$G2<>"")').setBackground('#F4F1EA').setFontColor('#6B6155').setRanges([all]).build(),   // colour rows
    rule('=AND($B2<>"",$A2=FALSE)').setFontColor('#A59C8C').setRanges([all]).build(),                         // hidden from web
    rule('=AND($B2<>"",ISEVEN(ROW()))').setBackground('#FAF6EE').setRanges([all]).build()
  ]);
  sh.getRange(1, 1, lastData, COLS).createFilter();
  sh.setTabColor('#B4502F');
  const msg = 'Products tab formatted (' + (lastData - 1) + ' rows).';
  Logger.log(msg);
  try { ss.toast(msg, STORE_NAME, 5); } catch (e) {}
}

// ====== MENU / SETUP =====================================================================
function onOpen() {
  SpreadsheetApp.getUi().createMenu("Baccabi'u Website")
    .addItem('Update Products tab + website now', 'syncProductsNow')
    .addItem('Format Products tab as a table', 'formatProductsTable')
    .addSeparator()
    .addItem('Turn on automatic updates (run once)', 'installTriggers')
    .addItem('Reload photos from the Warehouse', 'clearPictureCache')
    .addToUi();
}

/** Forget the photos in memory and read them again from the Warehouse. */
function clearPictureCache() {
  const cache = CacheService.getScriptCache();
  cache.remove('whPicFresh');
  const r = loadWarehousePictures_(true);
  clearProductsCache_();
  const msg = r.error ? 'Photos not loaded: ' + r.error : r.codes.length + ' photo(s) loaded from the Warehouse.';
  Logger.log(msg);
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, STORE_NAME, 5); } catch (e) {}
}

/** Run once from the editor: one Google permission screen for everything this script uses. */
function authorizeAll() {
  UrlFetchApp.fetch('https://www.google.com', { muteHttpExceptions: true });
  MailApp.getRemainingDailyQuota();
  ScriptApp.getProjectTriggers();
  CacheService.getScriptCache();
  PropertiesService.getScriptProperties();
  SpreadsheetApp.getActiveSpreadsheet().getName();
  Logger.log('Main inventory opened OK: ' + SpreadsheetApp.openById(SOURCE_SPREADSHEET_ID).getName());
  Logger.log('All permissions are granted. Next: run installTriggers, then Deploy > Manage deployments > New version.');
}

/** Creates the Orders tab with its headings if it doesn't exist (the Products tab is made by the sync). */
function setupSheets() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  if (!ss.getSheetByName(ORDERS_SHEET_NAME)) {
    const o = ss.insertSheet(ORDERS_SHEET_NAME);
    o.appendRow(ORDER_COLS);
    o.setFrozenRows(1);
  }
  syncNow_();
}