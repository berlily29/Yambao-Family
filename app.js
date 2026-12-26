/* ==========================================================================
   Family-Friendly Household Album, Portraits, Lineage Tree & Photo Gallery
   - Managed per Household (Portrait + Couple + Children + Generation)
   - Easy Newborn & Deceased tracking
   - Automatic Live Cloud Sync (Firebase Realtime Database) + JSON Backup
   ========================================================================== */

/* ==========================================================================
   LIVE FAMILY SYNC CONFIG (Paste your free Firebase Realtime Database URL below)
   Example: 'https://yambao-family-default-rtdb.asia-southeast1.firebasedatabase.app'
   Once pasted here and pushed to GitHub, EVERY relative opening your GitHub Pages
   link (including Incognito & phones) will automatically see & share live updates!
   ========================================================================== */
const FIREBASE_DATABASE_URL = 'https://yambao-family-web-app-default-rtdb.asia-southeast1.firebasedatabase.app';

const STORAGE_KEY = 'family_households_album_v6';
const CLOUD_URL_KEY = 'family_households_firebase_url_v1';
const PASSCODE_STORAGE_KEY = 'family_households_access_code_v1';
const MAX_HH_GALLERY = 8;

const FALLBACK_DATA = {
  meta: { version: 6, updatedAt: '2026-12-25T14:50:00.000Z', deletedIds: {} },
  origin: {
    familyName: 'Consolacion Jurado & Florencio Yambao Sr. Family Album',
    homeland: 'Prepared by Luise Yambao (2026)',
    summary: 'Our shared family album and lineage tree honoring the generations of Consolacion Jurado and Florencio Yambao Sr.',
    introHeading: 'Introduction & Family Dedication',
    introBody:
      'This family album is lovingly dedicated to the memory and legacy of Consolacion Jurado and Florencio Yambao Sr. Through these pages, we gather our households, generations, portraits, newborn blessings, and cherished memories so that every branch of our family remains connected across time and distance.\n\nMay future generations look back at these pages and always know where they came from, who walked before them, and the family love that binds us all together.',
    introSignoff: 'Prepared by Luise Yambao (2026)',
    updatedAt: ''
  },
  households: [],
  photos: []
};

const state = {
  data: null,
  accessCode: '',
  fileCloudUrl: '',
  cloudStatus: 'unconfigured',
  isSyncing: false,
  queuedSync: false,
  cloudDebounceTimer: null,
  pollTimer: null,
  activeView: 'album',
  scrapbookMode: 'spread',
  scrapbookSpreadIndex: 0,
  portraitMode: 'group',
  treeZoom: 1,
  pendingPortrait: '',
  pendingHeadPhoto: '',
  pendingHhGallery: [],
  lightboxIndex: 0,
  lightboxScope: { type: 'general', hhId: '' },
  undoStack: [],
  lastSaveAt: 0
};

/* ==================== HELPERS & SAFEGUARDS ==================== */
function escapeXml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  return d.innerHTML;
}

function normKey(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function hasSpam(...fields) {
  const joined = fields.map((f) => String(f || '')).join(' ');
  return /(https?:\/\/|www\.[a-z0-9-]+\.[a-z]{2,}|<script\b|\b(casino|viagra|airdrop|crypto\s*giveaway|telegram\s*channel)\b)/i.test(joined);
}

function checkAntiSpam(honeypotId, ...textFields) {
  if (honeypotId) {
    const hp = document.getElementById(honeypotId);
    if (hp && hp.value.trim() !== '') return false;
  }
  const now = Date.now();
  if (now - state.lastSaveAt < 1200) {
    showToast('Please wait a moment before saving again.');
    return false;
  }
  if (hasSpam(...textFields)) {
    showToast('Links and promotional spam are not allowed.');
    return false;
  }
  state.lastSaveAt = now;
  return true;
}

function photoFingerprint(src) {
  const s = String(src || '');
  if (!s) return '';
  const mid = Math.floor(s.length / 2);
  return `${s.length}:${s.slice(0, 40)}:${s.slice(mid, mid + 40)}:${s.slice(-40)}`;
}

function pushUndo() {
  state.undoStack.push(JSON.stringify(state.data));
  if (state.undoStack.length > 10) state.undoStack.shift();
  document.getElementById('undoBtn').classList.toggle('hidden', state.undoStack.length === 0);
}

function undoLast() {
  if (!state.undoStack.length) return;
  const restored = sanitizeAlbumDataset(JSON.parse(state.undoStack.pop()));
  const nowIso = new Date().toISOString();
  restored.origin.updatedAt = nowIso;
  restored.meta.deletedIds = { ...(state.data.meta?.deletedIds || {}), ...(restored.meta?.deletedIds || {}) };
  restored.households.forEach((h) => {
    h.updatedAt = nowIso;
    if (h.id) delete restored.meta.deletedIds[h.id];
  });
  restored.photos.forEach((p) => {
    if (p.id) delete restored.meta.deletedIds[p.id];
  });
  state.data = restored;
  saveLocal();
  renderAll();
  document.getElementById('undoBtn').classList.toggle('hidden', state.undoStack.length === 0);
  showToast('Undid last change.');
}

function markDeleted(id) {
  if (!id) return;
  state.data.meta = state.data.meta || {};
  state.data.meta.deletedIds = state.data.meta.deletedIds || {};
  state.data.meta.deletedIds[id] = Date.now();
}

/* Level 1 = Root (Founding Ancestors), Level 2 = 1st Generation, Level 3 = 2nd Generation, etc. */
function ordinalGen(level) {
  const lvl = Number(level) || 1;
  if (lvl <= 1) return 'Root';
  const genNum = lvl - 1;
  const s = ['th', 'st', 'nd', 'rd'];
  const v = genNum % 100;
  return genNum + (s[(v - 20) % 10] || s[v] || s[0]) + ' Generation';
}

function shortGenTag(level) {
  const lvl = Number(level) || 1;
  if (lvl <= 1) return 'Root';
  const genNum = lvl - 1;
  const s = ['th', 'st', 'nd', 'rd'];
  const v = genNum % 100;
  return genNum + (s[(v - 20) % 10] || s[v] || s[0]) + ' Gen';
}

function getHousehold(id) {
  return (state.data.households || []).find((h) => h.id === id) || null;
}

/* Normalize spouses array (supports 1st wife/husband, 2nd wife/husband, etc., plus individual photo) */
function getSpouses(hh) {
  if (!hh) return [];
  if (Array.isArray(hh.spouses)) {
    return hh.spouses.filter((s) => s && s.name);
  }
  if (hh.spouse?.name) {
    return [{ id: 'sp-1', name: hh.spouse.name, role: 'Partner', status: hh.spouse.status || 'living', photo: hh.spouse.photo || '' }];
  }
  return [];
}

/* Engraved monogram cameo avatar when an individual adult has no uploaded photo yet */
function getPersonCameoUri(name, status = 'living') {
  const parts = String(name || 'F').trim().split(/\s+/).filter(Boolean);
  const initials = (parts.length >= 2 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || 'F').slice(0, 2)).toUpperCase();
  const isDec = status === 'deceased';
  const bg1 = isDec ? '#efece8' : '#f8f1e3';
  const bg2 = isDec ? '#dfd9d2' : '#ead8b8';
  const ring = isDec ? '#8f867c' : '#b68642';
  const fg = isDec ? '#524c46' : '#5e421c';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
    <defs><linearGradient id="cg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs>
    <circle cx="60" cy="60" r="58" fill="url(#cg)"/>
    <circle cx="60" cy="60" r="50" fill="none" stroke="${ring}" stroke-width="1.2" stroke-dasharray="3 2" opacity="0.65"/>
    <text x="60" y="60" text-anchor="middle" dominant-baseline="central" font-family="Georgia, serif" font-size="34" font-weight="bold" fill="${fg}">${escapeXml(initials)}</text>
  </svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

/* Build the exact list of individual adult portraits for a household:
   1 (Head) + N (Spouses) -> e.g. 1 husband + 2 wives = 3 individual portraits!
   When there are 2 spouses (e.g. 1st Wife & 2nd Wife), places Head in the center flanked by 1st & 2nd Spouse for balanced symmetry! */
function getHouseholdAdultCameos(hh) {
  const spouses = getSpouses(hh);
  const headItem = {
    name: hh.head?.name || 'Head',
    role: spouses.length ? 'Head' : 'Head of Household',
    status: hh.head?.status || 'living',
    src: hh.head?.photo || getPersonCameoUri(hh.head?.name, hh.head?.status)
  };
  const spouseItems = spouses.map((sp, i) => ({
    name: sp.name,
    role: sp.role && sp.role !== 'Partner' ? sp.role : spouses.length > 1 ? `Spouse ${i + 1}` : 'Spouse',
    status: sp.status || 'living',
    src: sp.photo || getPersonCameoUri(sp.name, sp.status)
  }));

  if (spouseItems.length === 2) {
    return [spouseItems[0], headItem, spouseItems[1]];
  }
  return [headItem, ...spouseItems];
}

/* Group children by unionLabel (1st Wife / 2nd Wife) when present */
function groupChildrenByUnion(children = []) {
  const hasUnionTags = children.some((c) => c.unionLabel);
  if (!hasUnionTags) {
    return [{ label: '', items: children }];
  }
  const map = new Map();
  children.forEach((c) => {
    const key = c.unionLabel || 'Children';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(c);
  });
  return Array.from(map.entries()).map(([label, items]) => ({
    label: label === 'Children' ? 'Children' : `Children with ${label}`,
    items
  }));
}

function compressImage(file, maxDim = 920, quality = 0.8) {
  return new Promise((resolve, reject) => {
    if (!file.type?.startsWith('image/')) return reject(new Error('Not an image'));
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const r = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * r);
          height = Math.round(height * r);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = ev.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function findDuplicateHousehold({ householdName, headName, spouseNames = [], excludeId = '' }) {
  const nTitle = normKey(householdName);
  const nHead = normKey(headName);
  const incomingSpousesKey = spouseNames.map(normKey).filter(Boolean).sort().join('|');

  return (state.data.households || []).filter((h) => {
    if (excludeId && h.id === excludeId) return false;
    if (nTitle && normKey(h.householdName) === nTitle) return true;
    const existingSpousesKey = getSpouses(h).map((s) => normKey(s.name)).filter(Boolean).sort().join('|');
    if (nHead && normKey(h.head?.name) === nHead && incomingSpousesKey === existingSpousesKey) return true;
    return false;
  });
}

/* Prevent circular parent household loop */
function createsHouseholdCycle(hhId, parentHhId) {
  if (!hhId || !parentHhId) return false;
  if (hhId === parentHhId) return true;
  let cur = getHousehold(parentHhId);
  const guard = new Set();
  while (cur && !guard.has(cur.id)) {
    guard.add(cur.id);
    if (cur.parentHouseholdId === hhId) return true;
    cur = cur.parentHouseholdId ? getHousehold(cur.parentHouseholdId) : null;
  }
  return false;
}

/* ==================== INITIALIZE, PRIVATE FAMILY GATE & LIVE CLOUD SYNC ==================== */
document.addEventListener('DOMContentLoaded', async () => {
  await loadData();
  bindNavigation();
  bindHouseholdForm();
  bindQuickStatusTool();
  bindGalleryTool();
  bindOriginForm();
  bindTreeViewport();
  bindModals();
  bindFamilyGate();

  const savedCode = normalizePasscode(localStorage.getItem(PASSCODE_STORAGE_KEY));
  if (savedCode) {
    state.accessCode = savedCode;
    unlockAppShell();
    renderAll();
    initCloudSync();
  } else {
    lockAppShell();
  }
});

function normalizePasscode(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-');
  if (!cleaned || /[.#$\[\]\/]/.test(cleaned)) return '';
  return cleaned;
}

function getCloudVaultPath() {
  if (!state.accessCode) return '';
  return `familyVaults/${encodeURIComponent(state.accessCode)}`;
}

function lockAppShell(errorMsg = '') {
  document.body.classList.add('app-is-locked');
  document.getElementById('webAppShell').classList.add('is-locked');
  document.getElementById('familyGateOverlay').classList.remove('hidden');
  document.getElementById('keepsakePrintBook').innerHTML = '';

  const errEl = document.getElementById('familyGateError');
  if (errorMsg) {
    errEl.textContent = errorMsg;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
  setTimeout(() => document.getElementById('familyPasscodeInput')?.focus(), 60);
}

function unlockAppShell() {
  document.body.classList.remove('app-is-locked');
  document.getElementById('familyGateOverlay').classList.add('hidden');
  document.getElementById('webAppShell').classList.remove('is-locked');
}

function bindFamilyGate() {
  const form = document.getElementById('familyGateForm');
  const input = document.getElementById('familyPasscodeInput');
  const visBtn = document.getElementById('togglePasscodeVisBtn');
  const errEl = document.getElementById('familyGateError');
  const submitBtn = document.getElementById('unlockFamilyBtn');

  visBtn.onclick = () => {
    const isPwd = input.type === 'password';
    input.type = isPwd ? 'text' : 'password';
    visBtn.textContent = isPwd ? 'Hide' : 'Show';
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.classList.add('hidden');

    const code = normalizePasscode(input.value);
    if (!code) {
      errEl.textContent = 'Please enter letters, numbers, or hyphens (avoid . # $ / [ ]).';
      errEl.classList.remove('hidden');
      return;
    }

    const dbUrl = getActiveCloudUrl();
    if (!dbUrl) {
      state.accessCode = code;
      localStorage.setItem(PASSCODE_STORAGE_KEY, code);
      unlockAppShell();
      renderAll();
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Verifying Family Code…';

    try {
      const testRes = await fetch(`${dbUrl}/familyVaults/${encodeURIComponent(code)}.json`, { cache: 'no-store' });
      if (testRes.status === 401 || testRes.status === 403) {
        errEl.textContent = 'Incorrect Family Access Code. Please check our family group chat.';
        errEl.classList.remove('hidden');
        return;
      }
      if (!testRes.ok) throw new Error(`HTTP ${testRes.status}`);

      state.accessCode = code;
      localStorage.setItem(PASSCODE_STORAGE_KEY, code);
      input.value = '';
      unlockAppShell();
      renderAll();
      initCloudSync();
      showToast('Welcome to the Yambao Family Album!');
    } catch (_) {
      errEl.textContent = 'Could not reach database right now. Please check your internet connection and try again.';
      errEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '&#128274; Unlock Family Album';
    }
  });
}

function toArraySafe(val) {
  if (Array.isArray(val)) return val.filter(Boolean);
  if (val && typeof val === 'object') return Object.values(val).filter(Boolean);
  return [];
}

function sanitizeAlbumDataset(raw) {
  const base = structuredClone(FALLBACK_DATA);
  if (!raw || typeof raw !== 'object') return base;

  const deletedIds =
    raw.meta?.deletedIds && typeof raw.meta.deletedIds === 'object' ? { ...raw.meta.deletedIds } : {};

  const households = toArraySafe(raw.households)
    .filter((h) => h && h.householdName && !deletedIds[h.id])
    .map((h) => ({
      ...h,
      id: h.id || 'hh-' + Math.random().toString(36).slice(2, 9),
      head: { name: '', status: 'living', photo: '', ...(h.head || {}) },
      spouses: toArraySafe(h.spouses).length ? toArraySafe(h.spouses) : getSpouses(h),
      children: toArraySafe(h.children),
      gallery: toArraySafe(h.gallery)
        .filter((p) => p && p.src)
        .slice(0, MAX_HH_GALLERY)
        .map((p) => ({
          id: p.id || 'hph-' + Math.random().toString(36).slice(2, 8),
          src: p.src,
          caption: p.caption || '',
          year: p.year || ''
        })),
      updatedAt: h.updatedAt || ''
    }));

  const photos = toArraySafe(raw.photos)
    .filter((p) => p && p.src && !deletedIds[p.id])
    .map((p) => ({
      ...p,
      id: p.id || 'ph-' + Math.random().toString(36).slice(2, 9),
      updatedAt: p.updatedAt || ''
    }));

  return {
    meta: {
      version: 6,
      updatedAt: raw.meta?.updatedAt || base.meta.updatedAt,
      cloudUrl: raw.meta?.cloudUrl || '',
      photosOrderUpdatedAt: raw.meta?.photosOrderUpdatedAt || '',
      deletedIds
    },
    origin: {
      ...base.origin,
      ...(raw.origin || {}),
      updatedAt: raw.origin?.updatedAt || ''
    },
    households,
    photos
  };
}

function normalizeFirebaseUrl(rawInput) {
  let str = String(rawInput || '').trim();
  if (!str) return '';

  // Support pasting full firebaseConfig snippet if user copied the whole block
  const configMatch = str.match(/databaseURL\s*:\s*['"]([^'"]+)['"]/i);
  if (configMatch) str = configMatch[1].trim();

  str = str.replace(/^['"]+|['"]+$/g, '').trim();
  try {
    const u = new URL(str);
    if (u.protocol !== 'https:') return '';
    const host = u.hostname.toLowerCase();
    if (!host.endsWith('.firebaseio.com') && !host.endsWith('.firebasedatabase.app')) return '';
    return `https://${host}`;
  } catch (_) {
    return '';
  }
}

function getRepoCloudUrl() {
  return normalizeFirebaseUrl(FIREBASE_DATABASE_URL) || normalizeFirebaseUrl(state.fileCloudUrl);
}

function getActiveCloudUrl() {
  return getRepoCloudUrl() || normalizeFirebaseUrl(localStorage.getItem(CLOUD_URL_KEY));
}

function updateCloudUiStatus(status, detailMsg = '') {
  state.cloudStatus = status;
  const dot = document.getElementById('syncStatusDot');
  const fullLbl = document.getElementById('syncStatusLabelFull');
  const compactLbl = document.getElementById('syncStatusLabelCompact');
  const banner = document.getElementById('cloudStatusBanner');
  const bannerTitle = document.getElementById('cloudBannerTitle');
  const bannerSub = document.getElementById('cloudBannerSub');
  const syncNowBtn = document.getElementById('syncNowBtn');

  if (!dot) return;

  dot.className = 'sync-dot';
  banner?.classList.remove('is-connected', 'is-error');

  if (status === 'live') {
    dot.classList.add('is-live');
    fullLbl.textContent = 'Live Shared';
    compactLbl.textContent = 'Live';
    banner?.classList.add('is-connected');
    if (bannerTitle) {
      bannerTitle.textContent = 'Live Family Sync Active (Shared Across Everyone)';
    }
    if (bannerSub) {
      bannerSub.textContent =
        detailMsg ||
        'Any household, newborn, deceased update, or photo added here automatically updates for all relatives.';
    }
    syncNowBtn?.classList.remove('hidden');
  } else if (status === 'syncing') {
    dot.classList.add('is-syncing');
    fullLbl.textContent = 'Syncing…';
    compactLbl.textContent = 'Syncing…';
    syncNowBtn?.classList.remove('hidden');
  } else if (status === 'error') {
    dot.classList.add('is-offline');
    fullLbl.textContent = 'Sync Issue';
    compactLbl.textContent = 'Offline';
    banner?.classList.add('is-error');
    if (bannerTitle) bannerTitle.textContent = 'Could Not Reach Firebase Database';
    if (bannerSub) {
      bannerSub.textContent =
        detailMsg || 'Check your internet connection or verify that Firebase Realtime Database Rules allow read/write.';
    }
    syncNowBtn?.classList.remove('hidden');
  } else {
    dot.classList.add('is-unconfigured');
    fullLbl.textContent = 'Setup Live Sync';
    compactLbl.textContent = 'Live Sync';
    if (bannerTitle) bannerTitle.textContent = 'Live Cloud Sync Not Connected Yet';
    if (bannerSub) {
      bannerSub.textContent =
        'Paste your free Firebase Realtime Database URL below so everyone opening your GitHub link sees updates automatically.';
    }
    syncNowBtn?.classList.add('hidden');
  }
}

/* Conflict-free merge between Firebase Cloud and Browser LocalStorage */
function reconcileCloudAndLocal(remoteRaw, localRaw) {
  const hasRemote = Boolean(remoteRaw && typeof remoteRaw === 'object');
  const remote = sanitizeAlbumDataset(remoteRaw);
  const local = sanitizeAlbumDataset(localRaw);

  const deletedIds = { ...(remote.meta.deletedIds || {}), ...(local.meta.deletedIds || {}) };
  let localHadNewer = false;

  Object.keys(local.meta.deletedIds || {}).forEach((k) => {
    if (!remote.meta.deletedIds?.[k]) localHadNewer = true;
  });

  // Origin: newer updatedAt wins
  let origin = hasRemote ? { ...remote.origin } : { ...local.origin };
  if (hasRemote && (local.origin.updatedAt || '') > (remote.origin.updatedAt || '')) {
    origin = { ...local.origin };
    localHadNewer = true;
  } else if (!hasRemote) {
    localHadNewer = local.households.length > 0 || local.photos.length > 0 || Boolean(local.origin.updatedAt);
  }

  // Households
  const byId = new Map();
  const idRemap = new Map();

  remote.households.forEach((rh) => {
    if (!deletedIds[rh.id]) byId.set(rh.id, structuredClone(rh));
  });

  local.households.forEach((lh) => {
    if (!lh?.householdName || deletedIds[lh.id]) return;
    if (hasSpam(lh.householdName, lh.head?.name, lh.note)) return;

    if (byId.has(lh.id)) {
      const rh = byId.get(lh.id);
      if ((lh.updatedAt || '') > (rh.updatedAt || '')) {
        byId.set(lh.id, structuredClone(lh));
        localHadNewer = true;
      }
      return;
    }

    // Check semantic duplicate against current cloud set
    const lhSpouses = getSpouses(lh);
    const nTitle = normKey(lh.householdName);
    const nHead = normKey(lh.head?.name);
    const lhSpKey = lhSpouses.map((s) => normKey(s.name)).filter(Boolean).sort().join('|');

    const dup = Array.from(byId.values()).find((cand) => {
      if (nTitle && normKey(cand.householdName) === nTitle) return true;
      const cSpKey = getSpouses(cand).map((s) => normKey(s.name)).filter(Boolean).sort().join('|');
      return Boolean(nHead && normKey(cand.head?.name) === nHead && lhSpKey === cSpKey);
    });

    if (dup) {
      idRemap.set(lh.id, dup.id);
      if ((lh.updatedAt || '') > (dup.updatedAt || '')) {
        const mergedDup = { ...dup, ...structuredClone(lh), id: dup.id };
        byId.set(dup.id, mergedDup);
        localHadNewer = true;
      }
    } else {
      byId.set(lh.id, structuredClone(lh));
      localHadNewer = true;
    }
  });

  const households = Array.from(byId.values());
  if (idRemap.size) {
    households.forEach((h) => {
      if (h.parentHouseholdId && idRemap.has(h.parentHouseholdId)) {
        h.parentHouseholdId = idRemap.get(h.parentHouseholdId);
      }
    });
  }

  // Photos (supports editing caption/year & reordering across cloud sync)
  const localOrderNewer =
    (local.meta.photosOrderUpdatedAt || '') > (remote.meta.photosOrderUpdatedAt || '');
  if (localOrderNewer) localHadNewer = true;

  const primaryPhotos = localOrderNewer ? local.photos : remote.photos;
  const secondaryPhotos = localOrderNewer ? remote.photos : local.photos;

  const photoMapById = new Map();
  const photoIdByFp = new Map();
  const orderedIds = [];

  const upsertPhoto = (p, isFromLocal) => {
    if (!p?.src || deletedIds[p.id]) return;
    const fp = photoFingerprint(p.src);
    const existingId = photoMapById.has(p.id) ? p.id : photoIdByFp.get(fp);

    if (existingId) {
      const cur = photoMapById.get(existingId);
      if ((p.updatedAt || '') > (cur.updatedAt || '')) {
        photoMapById.set(existingId, { ...cur, ...p, id: existingId });
        if (isFromLocal) localHadNewer = true;
      }
      return;
    }

    photoMapById.set(p.id, { ...p });
    photoIdByFp.set(fp, p.id);
    orderedIds.push(p.id);
    if (isFromLocal) localHadNewer = true;
  };

  primaryPhotos.forEach((p) => upsertPhoto(p, localOrderNewer));
  secondaryPhotos.forEach((p) => upsertPhoto(p, !localOrderNewer));

  const photos = orderedIds.map((id) => photoMapById.get(id)).filter(Boolean);

  return {
    merged: {
      meta: {
        version: 6,
        updatedAt: hasRemote ? remote.meta.updatedAt : local.meta.updatedAt,
        cloudUrl: getRepoCloudUrl() || '',
        photosOrderUpdatedAt: localOrderNewer
          ? local.meta.photosOrderUpdatedAt
          : remote.meta.photosOrderUpdatedAt || '',
        deletedIds
      },
      origin,
      households,
      photos
    },
    localHadNewer
  };
}

function writeLocalCache() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.data));
  } catch (_) {
    showToast('Browser storage is full — live cloud sync is still active, or download family-data.json backup.');
  }
}

async function syncWithCloud({ forcePush = false, showToastOnSuccess = false } = {}) {
  const dbUrl = getActiveCloudUrl();
  const vaultPath = getCloudVaultPath();
  if (!dbUrl || !vaultPath) {
    updateCloudUiStatus(dbUrl ? 'live' : 'unconfigured');
    return false;
  }

  if (state.isSyncing) {
    state.queuedSync = state.queuedSync || forcePush;
    return false;
  }

  state.isSyncing = true;
  updateCloudUiStatus('syncing');

  try {
    const getRes = await fetch(`${dbUrl}/${vaultPath}.json`, { cache: 'no-store' });
    if (getRes.status === 401 || getRes.status === 403) {
      localStorage.removeItem(PASSCODE_STORAGE_KEY);
      state.accessCode = '';
      lockAppShell('Family Access Code is required (or was recently updated). Please enter the current code.');
      return false;
    }
    if (!getRes.ok) throw new Error(`HTTP ${getRes.status}`);
    const remoteRaw = await getRes.json();

    const { merged, localHadNewer } = reconcileCloudAndLocal(remoteRaw, state.data);
    state.data = merged;

    if (forcePush || remoteRaw === null || localHadNewer) {
      state.data.meta.updatedAt = new Date().toISOString();
      const putRes = await fetch(`${dbUrl}/${vaultPath}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state.data)
      });
      if (!putRes.ok) throw new Error(`Write HTTP ${putRes.status}`);
    }

    writeLocalCache();
    renderAll();
    updateCloudUiStatus('live');
    if (showToastOnSuccess) showToast('Synced live with private family cloud!');
    return true;
  } catch (err) {
    updateCloudUiStatus(
      'error',
      `Sync error (${err?.message || 'network'}). Make sure your Firebase Rules use "familyVaults" and are Published.`
    );
    if (showToastOnSuccess) showToast('Sync issue — verify Firebase Rules are published.');
    return false;
  } finally {
    state.isSyncing = false;
    if (state.queuedSync) {
      const nextForce = state.queuedSync;
      state.queuedSync = false;
      syncWithCloud({ forcePush: nextForce });
    }
  }
}

function scheduleCloudSync(delayMs = 250) {
  if (!getActiveCloudUrl() || !getCloudVaultPath()) return;
  clearTimeout(state.cloudDebounceTimer);
  state.cloudDebounceTimer = setTimeout(() => {
    syncWithCloud({ forcePush: true });
  }, delayMs);
}

async function checkRemoteUpdatesLightly() {
  const dbUrl = getActiveCloudUrl();
  const vaultPath = getCloudVaultPath();
  if (!dbUrl || !vaultPath || state.isSyncing || document.visibilityState === 'hidden') return;
  try {
    const res = await fetch(`${dbUrl}/${vaultPath}/meta/updatedAt.json`, { cache: 'no-store' });
    if (res.status === 401 || res.status === 403) {
      localStorage.removeItem(PASSCODE_STORAGE_KEY);
      state.accessCode = '';
      lockAppShell('Family Access Code was updated — please enter the current code.');
      return;
    }
    if (!res.ok) return;
    const remoteUpdatedAt = await res.json();
    if (remoteUpdatedAt && remoteUpdatedAt !== state.data.meta?.updatedAt) {
      await syncWithCloud({ forcePush: false });
    } else if (state.cloudStatus !== 'live') {
      updateCloudUiStatus('live');
    }
  } catch (_) {}
}

function initCloudSync() {
  const dbUrl = getActiveCloudUrl();
  if (dbUrl) {
    syncWithCloud({ forcePush: false });
  } else {
    updateCloudUiStatus('unconfigured');
  }

  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(checkRemoteUpdatesLightly, 15000);
  window.addEventListener('focus', checkRemoteUpdatesLightly);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkRemoteUpdatesLightly();
  });
}

async function loadData() {
  let fileData = null;
  try {
    const res = await fetch('./data/family-data.json', { cache: 'no-store' });
    if (res.ok) fileData = await res.json();
  } catch (_) {}

  if (fileData?.meta?.cloudUrl) {
    state.fileCloudUrl = fileData.meta.cloudUrl;
  }

  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try {
      state.data = sanitizeAlbumDataset(JSON.parse(saved));
    } catch (_) {
      state.data = null;
    }
  }

  if (!state.data) {
    state.data = fileData ? sanitizeAlbumDataset(fileData) : structuredClone(FALLBACK_DATA);
    writeLocalCache();
  } else if (fileData && (toArraySafe(fileData.households).length || toArraySafe(fileData.photos).length)) {
    mergeIncomingJson(fileData, false);
    writeLocalCache();
  }
}

function saveLocal(syncCloud = true, debounceMs = 150) {
  state.data.meta = state.data.meta || {};
  state.data.meta.updatedAt = new Date().toISOString();
  writeLocalCache();
  if (syncCloud) {
    scheduleCloudSync(debounceMs);
  }
}

/* ==================== RENDER EVERYTHING ==================== */
function renderAll() {
  renderSummaryAndOrigin();
  renderAlbumHouseholds();
  renderGallery();
  renderTree();
  populateDropdowns();
  renderQuickStatusPeople();
  renderManagePhotosList();
}

function renderSummaryAndOrigin() {
  const { origin, households, photos } = state.data;
  document.getElementById('headerFamilyName').textContent = origin.familyName || 'Family Album';
  document.getElementById('headerHomeland').textContent = origin.homeland || '';
  document.getElementById('albumTitle').textContent = origin.familyName || 'Family Album';
  document.getElementById('albumHomeland').textContent = origin.homeland || '';
  document.getElementById('albumSummary').textContent = origin.summary || '';

  const descendantGens = new Set(
    households
      .filter((h) => (Number(h.generation) || 1) >= 2)
      .map((h) => (Number(h.generation) || 1) - 1)
  );
  let newbornCount = 0;
  let deceasedCount = 0;

  households.forEach((h) => {
    if (h.head?.name && h.head.status === 'deceased') deceasedCount++;
    getSpouses(h).forEach((s) => {
      if (s.status === 'deceased') deceasedCount++;
    });
    (h.children || []).forEach((c) => {
      if (c.status === 'newborn') newbornCount++;
      if (c.status === 'deceased') deceasedCount++;
    });
  });

  const hhPhotosTotal = households.reduce((sum, h) => sum + (h.gallery?.length || 0), 0);
  document.getElementById('statHouseholds').textContent = households.length;
  document.getElementById('statGenerations').textContent = descendantGens.size;
  document.getElementById('statNewborns').textContent = newbornCount;
  document.getElementById('statDeceased').textContent = deceasedCount;
  document.getElementById('statPhotos').textContent = (photos || []).length + hhPhotosTotal;
}

function statusBadgeHtml(status) {
  if (status === 'newborn') return `<span class="badge badge-newborn">&#10024; Newborn</span>`;
  if (status === 'deceased') return `<span class="badge badge-deceased">Deceased</span>`;
  return `<span class="badge badge-living">Living</span>`;
}

/* ==================== LINEAGE BIRTH-ORDER & DIRECT-DESCENDANT SORTING ==================== */
function cleanPersonBaseKey(name) {
  return normKey(name)
    .replace(/\b(jr|sr|ii|iii|iv)\b$/g, '')
    .trim();
}

function getChildBirthRank(parentHh, childHh) {
  const pKids = parentHh?.children || [];
  if (!pKids.length || !childHh) return 9999;

  const adultNames = [childHh.head?.name, ...getSpouses(childHh).map((s) => s.name)].filter(Boolean);
  const adultExact = adultNames.map(normKey);
  const adultBase = adultNames.map(cleanPersonBaseKey);

  // 1. Exact normalized match on Head or Spouse name
  for (let i = 0; i < pKids.length; i++) {
    const ck = normKey(pKids[i].name);
    if (ck && adultExact.includes(ck)) return i;
  }

  // 2. Base match ignoring Jr/Sr suffix or prefix match (e.g. "Florencio Jurado Yambao" <-> "Florencio Jurado Yambao Jr")
  for (let i = 0; i < pKids.length; i++) {
    const cb = cleanPersonBaseKey(pKids[i].name);
    if (!cb) continue;
    if (adultBase.some((ab) => ab === cb || ab.startsWith(cb + ' ') || cb.startsWith(ab + ' '))) {
      return i;
    }
  }

  // 3. First + Last name match (handles married surname changes for daughters!)
  for (let i = 0; i < pKids.length; i++) {
    const parts = cleanPersonBaseKey(pKids[i].name).split(' ').filter(Boolean);
    if (parts.length >= 2) {
      const firstToken = parts[0];
      const maidenToken = parts[parts.length - 1];
      if (
        adultBase.some((ab) => {
          const aParts = ab.split(' ').filter(Boolean);
          return aParts[0] === firstToken && aParts.includes(maidenToken);
        })
      ) {
        return i;
      }
    }
  }

  return 9999;
}

function sortHouseholdsByLineage(households = []) {
  const list = [...households];
  const byId = new Map(list.map((h) => [h.id, h]));
  const indexMap = new Map(list.map((h, idx) => [h.id, idx]));
  const pathMemo = new Map();

  const getPath = (hh, visited = new Set()) => {
    if (!hh) return [9999];
    if (pathMemo.has(hh.id)) return pathMemo.get(hh.id);
    if (visited.has(hh.id)) return [indexMap.get(hh.id) ?? 9999];

    const nextVisited = new Set(visited);
    nextVisited.add(hh.id);

    const parent = hh.parentHouseholdId ? byId.get(hh.parentHouseholdId) : null;
    let path;
    if (!parent) {
      path = [0, indexMap.get(hh.id) ?? 0];
    } else {
      const rank = getChildBirthRank(parent, hh);
      path = [...getPath(parent, nextVisited), rank, indexMap.get(hh.id) ?? 0];
    }
    pathMemo.set(hh.id, path);
    return path;
  };

  return list.sort((a, b) => {
    const genDiff = (Number(a.generation) || 1) - (Number(b.generation) || 1);
    if (genDiff !== 0) return genDiff;
    const pa = getPath(a);
    const pb = getPath(b);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const va = pa[i] ?? -1;
      const vb = pb[i] ?? -1;
      if (va !== vb) return va - vb;
    }
    return 0;
  });
}

function renderHouseholdAlbumCard(h) {
  const parentHh = h.parentHouseholdId ? getHousehold(h.parentHouseholdId) : null;
  const kids = h.children || [];
  const cameos = getHouseholdAdultCameos(h);
  const unionGroups = groupChildrenByUnion(kids);

  const topVisualHtml = h.familyPortrait
    ? `<div class="hh-portrait-wrap">
        <img src="${h.familyPortrait}" alt="${escapeHtml(h.householdName)}" loading="lazy" />
        <span class="hh-gen-tag">${ordinalGen(Number(h.generation) || 1)}</span>
      </div>`
    : `<div class="hh-cameos-banner">
        <span class="hh-gen-tag">${ordinalGen(Number(h.generation) || 1)}</span>
        <div class="hh-cameos-row">
          ${cameos
            .map(
              (c) => `<div class="cameo-item ${c.status === 'deceased' ? 'is-deceased' : ''}">
                <img class="cameo-avatar" src="${c.src}" alt="${escapeHtml(c.name)}" loading="lazy" />
                <span class="cameo-name">${escapeHtml(c.name)}</span>
                <span class="cameo-role">${escapeHtml(c.role)}${c.status === 'deceased' ? ' · †' : ''}</span>
              </div>`
            )
            .join('')}
        </div>
      </div>`;

  return `<div class="hh-card" data-hh-id="${escapeHtml(h.id)}">
    ${topVisualHtml}
    <div class="hh-body">
      <div>
        <div class="hh-title">${escapeHtml(h.householdName)}</div>
        ${parentHh ? `<div class="hh-parent-link">From: ${escapeHtml(parentHh.householdName)}</div>` : ''}
      </div>

      ${
        h.address || h.phone
          ? `<div class="hh-contact-meta">
              ${h.address ? `<span>&#128205; ${escapeHtml(h.address)}</span>` : ''}
              ${h.phone ? `<span>&#128222; ${escapeHtml(h.phone)}</span>` : ''}
            </div>`
          : ''
      }

      <div class="hh-parents-box">
        <div class="person-line ${h.head?.status === 'deceased' ? 'is-deceased' : ''}">
          <span>${escapeHtml(h.head?.name || '')}</span>
          ${statusBadgeHtml(h.head?.status || 'living')}
        </div>
        ${getSpouses(h)
          .map(
            (sp) => `<div class="person-line ${sp.status === 'deceased' ? 'is-deceased' : ''}">
              <span>${escapeHtml(sp.name)}${sp.role && sp.role !== 'Partner' ? ` <small class="muted">(${escapeHtml(sp.role)})</small>` : ''}</span>
              ${statusBadgeHtml(sp.status || 'living')}
            </div>`
          )
          .join('')}
      </div>

      <div class="hh-children-section">
        <span class="hh-children-label">Children (${kids.length})</span>
        ${
          kids.length
            ? unionGroups
                .map(
                  (grp) => `<div class="union-subblock">
                    ${grp.label ? `<div class="union-subtitle">${escapeHtml(grp.label)}</div>` : ''}
                    <div class="children-chips">
                      ${grp.items
                        .map(
                          (c) => `<span class="child-chip status-${escapeHtml(c.status || 'living')}">
                            <span class="child-chip-name">${escapeHtml(c.name)}</span>
                            <span>${c.status === 'newborn' ? '&#10024;' : c.status === 'deceased' ? '&dagger;' : ''}</span>
                          </span>`
                        )
                        .join('')}
                    </div>
                  </div>`
                )
                .join('')
            : `<span class="muted" style="font-size:0.78rem;">No children listed</span>`
        }
      </div>
      ${
        (h.gallery || []).length
          ? `<div class="hh-mini-gallery-strip">
              <div class="hh-mini-thumbs">
                ${h.gallery
                  .slice(0, 4)
                  .map((gp) => `<img src="${gp.src}" alt="${escapeHtml(gp.caption || 'Household memory')}" loading="lazy" />`)
                  .join('')}
                ${h.gallery.length > 4 ? `<span class="hh-mini-more">+${h.gallery.length - 4}</span>` : ''}
              </div>
              <span class="hh-mini-gallery-label">&#128247; ${h.gallery.length} ${h.gallery.length === 1 ? 'Photo' : 'Photos'}</span>
            </div>`
          : ''
      }
    </div>
  </div>`;
}

function renderAlbumHouseholds() {
  const q = (document.getElementById('householdSearchInput').value || '').trim().toLowerCase();
  const filter = document.getElementById('householdFilterSelect').value;
  const container = document.getElementById('householdsByGenContainer');

  const lineageSorted = sortHouseholdsByLineage(state.data.households || []);

  const filtered = lineageSorted.filter((h) => {
    const spouses = getSpouses(h);
    const hasNb = (h.children || []).some((c) => c.status === 'newborn');
    const hasDec =
      h.head?.status === 'deceased' ||
      spouses.some((s) => s.status === 'deceased') ||
      (h.children || []).some((c) => c.status === 'deceased');

    if (filter === 'newborn' && !hasNb) return false;
    if (filter === 'deceased' && !hasDec) return false;
    if (filter.startsWith('gen:')) {
      const targetGen = Number(filter.split(':')[1]);
      if ((Number(h.generation) || 1) !== targetGen) return false;
    }

    if (q) {
      const hay = [
        h.householdName,
        h.address,
        h.phone,
        h.head?.name,
        ...spouses.map((s) => s.name),
        h.note,
        ...(h.children || []).map((c) => c.name)
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    container.innerHTML = `<div class="empty-state">No households match your filter yet. Click <strong>+ Add Household</strong> to add one!</div>`;
    return;
  }

  const grouped = new Map();
  filtered.forEach((h) => {
    const g = Number(h.generation) || 1;
    if (!grouped.has(g)) grouped.set(g, []);
    grouped.get(g).push(h);
  });

  container.innerHTML = Array.from(grouped.keys())
    .sort((a, b) => a - b)
    .map((gen) => {
      const list = grouped.get(gen);
      const sectionGenHeading = gen <= 1 ? 'Root (Founding Household)' : ordinalGen(gen);

      // Group consecutive cards inside this generation by their Parent Household (Direct Descendant Family Line!)
      const parentGroups = [];
      list.forEach((h) => {
        const pKey = h.parentHouseholdId || '__root__';
        const lastGrp = parentGroups[parentGroups.length - 1];
        if (lastGrp && lastGrp.parentId === pKey) {
          lastGrp.items.push(h);
        } else {
          parentGroups.push({ parentId: pKey, items: [h] });
        }
      });

      const showParentSubheaders = gen >= 3 || parentGroups.length > 1;

      const innerContentHtml = showParentSubheaders
        ? parentGroups
            .map((pg) => {
              const pHh = pg.parentId !== '__root__' ? getHousehold(pg.parentId) : null;
              return `<div class="parent-branch-group">
                ${
                  pHh
                    ? `<div class="parent-branch-header">
                        <span class="parent-branch-title">&#10022; Direct Descendants of <strong>${escapeHtml(pHh.householdName)}</strong></span>
                        <span class="parent-branch-count">${pg.items.length} ${pg.items.length === 1 ? 'Household' : 'Households'}</span>
                      </div>`
                    : ''
                }
                <div class="households-grid">
                  ${pg.items.map(renderHouseholdAlbumCard).join('')}
                </div>
              </div>`;
            })
            .join('')
        : `<div class="households-grid">${list.map(renderHouseholdAlbumCard).join('')}</div>`;

      return `<div class="gen-block">
        <div class="gen-title">${sectionGenHeading} &middot; ${list.length} ${list.length === 1 ? 'Household' : 'Households'}</div>
        ${innerContentHtml}
      </div>`;
    })
    .join('');
}

/* ==================== MODERN SCRAPBOOK PHOTO GALLERY ==================== */
function renderGallery() {
  const mount = document.getElementById('photoGalleryGrid');
  const pager = document.getElementById('scrapbookPager');
  const photos = state.data.photos || [];

  if (!photos.length) {
    pager.classList.add('hidden');
    mount.innerHTML = `<div class="scrapbook-board">
      <div class="empty-state" style="background:rgba(255,255,255,0.75);">
        No memories pinned to your scrapbook yet. Click <strong>+ Upload Photos</strong> above to add your first family snapshots!
      </div>
    </div>`;
    return;
  }

  const tapeClasses = ['tape-gold', 'tape-sage', 'tape-rose', 'tape-kraft'];
  const tiltClasses = ['tilt-1', 'tilt-2', 'tilt-3', 'tilt-4'];

  const buildPolaroidCard = (ph, globalIdx, isFeatured = false) => {
    const tape = tapeClasses[globalIdx % tapeClasses.length];
    const tilt = tiltClasses[globalIdx % tiltClasses.length];
    const numLabel = `#${String(globalIdx + 1).padStart(2, '0')}`;
    return `<figure class="sb-polaroid ${tilt} ${isFeatured ? 'is-featured' : ''}" data-photo-idx="${globalIdx}">
      <span class="sb-tape ${tape}" aria-hidden="true"></span>
      <div class="sb-photo-wrap">
        <img src="${ph.src}" alt="${escapeHtml(ph.caption || 'Family memory')}" loading="lazy" />
        ${ph.year ? `<span class="sb-date-stamp">${escapeHtml(ph.year)}</span>` : ''}
      </div>
      <figcaption class="sb-caption-area">
        <span class="sb-caption-text">${escapeHtml(ph.caption || '')}</span>
        <span class="sb-index-num">${numLabel}</span>
      </figcaption>
    </figure>`;
  };

  if (state.scrapbookMode === 'wall') {
    pager.classList.add('hidden');
    mount.innerHTML = `<div class="scrapbook-board">
      <div class="scrapbook-wall-grid">
        ${photos.map((ph, i) => buildPolaroidCard(ph, i, false)).join('')}
      </div>
    </div>`;
    return;
  }

  // Interactive Spread Mode (4 photos per open 2-page spread)
  const perSpread = 4;
  const totalSpreads = Math.max(1, Math.ceil(photos.length / perSpread));
  if (state.scrapbookSpreadIndex >= totalSpreads) state.scrapbookSpreadIndex = totalSpreads - 1;
  if (state.scrapbookSpreadIndex < 0) state.scrapbookSpreadIndex = 0;

  const start = state.scrapbookSpreadIndex * perSpread;
  const slice = photos.slice(start, start + perSpread);

  mount.innerHTML = `<div class="scrapbook-board is-spread">
    <div class="scrapbook-spread-grid">
      ${slice.map((ph, localIdx) => buildPolaroidCard(ph, start + localIdx, slice.length === 1)).join('')}
    </div>
  </div>`;

  pager.classList.toggle('hidden', totalSpreads <= 1);
  document.getElementById('sbPageIndicator').textContent = `Spread ${state.scrapbookSpreadIndex + 1} of ${totalSpreads} (${photos.length} photos)`;
  document.getElementById('sbPrevPageBtn').disabled = state.scrapbookSpreadIndex === 0;
  document.getElementById('sbNextPageBtn').disabled = state.scrapbookSpreadIndex >= totalSpreads - 1;
}

function renderManagePhotosList(force = false) {
  const list = document.getElementById('managePhotosList');
  if (!list) return;
  if (!force && list.contains(document.activeElement)) return;

  const photos = state.data.photos || [];
  if (!photos.length) {
    list.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">No photos uploaded yet.</div>`;
    return;
  }

  list.innerHTML = photos
    .map(
      (ph, idx) => `<div class="manage-photo-card" data-manage-photo-card="${idx}">
        <div class="manage-photo-thumb-wrap" data-photo-idx="${idx}" title="Click to preview full photo">
          <img src="${ph.src}" alt="${escapeHtml(ph.caption || 'Photo')}" loading="lazy" />
          <span class="manage-photo-num">#${String(idx + 1).padStart(2, '0')}</span>
        </div>
        <div class="manage-photo-fields">
          <input type="text" class="input input-sm manage-caption-input" maxlength="120" placeholder="Caption (e.g. Family Reunion)" value="${escapeHtml(ph.caption || '')}" aria-label="Photo caption" />
          <input type="text" class="input input-sm manage-year-input" maxlength="25" placeholder="Year / Date (e.g. 2026)" value="${escapeHtml(ph.year || '')}" aria-label="Photo year" />
        </div>
        <div class="manage-photo-bar">
          <div class="manage-order-btns">
            <button type="button" class="btn btn-outline btn-sm" data-move-photo="${idx}" data-move-dir="-1" ${idx === 0 ? 'disabled' : ''} title="Move earlier">&larr;</button>
            <button type="button" class="btn btn-outline btn-sm" data-move-photo="${idx}" data-move-dir="1" ${idx === photos.length - 1 ? 'disabled' : ''} title="Move later">&rarr;</button>
          </div>
          <div style="display:inline-flex;gap:4px;">
            <button type="button" class="btn btn-primary btn-sm" data-save-photo="${idx}">Save</button>
            <button type="button" class="btn btn-ghost btn-sm danger" data-del-photo="${idx}">Delete</button>
          </div>
        </div>
      </div>`
    )
    .join('');

  list.querySelectorAll('.manage-caption-input, .manage-year-input').forEach((inp) => {
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        const card = inp.closest('[data-manage-photo-card]');
        card?.querySelector('[data-save-photo]')?.click();
      }
    });
  });
}

/* ==================== AESTHETIC HEIRLOOM FAMILY TREE ==================== */
function buildHeirloomTreeMarkup(households) {
  const ordered = sortHouseholdsByLineage(households);
  const byId = new Map(ordered.map((h) => [h.id, h]));
  const roots = ordered.filter((h) => !h.parentHouseholdId || !byId.has(h.parentHouseholdId));
  const visited = new Set();

  function buildSubtree(hh) {
    if (visited.has(hh.id)) return '';
    visited.add(hh.id);

    const childHouseholds = ordered.filter((c) => !visited.has(c.id) && c.parentHouseholdId === hh.id);
    const spouses = getSpouses(hh);
    const kids = hh.children || [];
    const cameos = getHouseholdAdultCameos(hh);
    const isWide = kids.length >= 7 || cameos.length >= 3;

    // Family Portrait if uploaded; otherwise Individual Cameo Medallions (1 + number of wives/husbands)
    const portraitAreaHtml = hh.familyPortrait
      ? `<div class="tree-matted-portrait">
          <img src="${hh.familyPortrait}" alt="${escapeHtml(hh.householdName)}" />
        </div>`
      : `<div class="tree-hh-cameos">
          ${cameos
            .map(
              (c) => `<div class="tree-cameo-unit ${c.status === 'deceased' ? 'is-deceased' : ''}">
                <div class="tree-cameo-ring"><img src="${c.src}" alt="${escapeHtml(c.name)}" /></div>
                <span class="tree-cameo-caption">${escapeHtml(c.role)}</span>
              </div>`
            )
            .join('')}
        </div>`;

    const coupleNames = [
      `${escapeHtml(hh.head?.name || '')}${hh.head?.status === 'deceased' ? ' †' : ''}`,
      ...spouses.map(
        (sp) =>
          `${escapeHtml(sp.name)}${sp.role && sp.role !== 'Partner' ? ` (${escapeHtml(sp.role)})` : ''}${sp.status === 'deceased' ? ' †' : ''}`
      )
    ].join(' &bull; ');

    return `<li class="tree-li">
      <div class="tree-hh-node ${isWide ? 'wide-node' : ''}" data-hh-id="${escapeHtml(hh.id)}" role="button" tabindex="0">
        <span class="tree-gen-ribbon">${ordinalGen(Number(hh.generation) || 1)}</span>
        ${portraitAreaHtml}
        <div class="tree-hh-title">${escapeHtml(hh.householdName)}</div>
        <div class="tree-hh-couple">${coupleNames}</div>
        ${
          kids.length
            ? `<div class="tree-divider-ornament">Children (${kids.length})</div>
               <div class="tree-hh-kids ${kids.length >= 9 ? 'cols-3' : ''}">
                 ${kids
                   .map(
                     (k) => `<span class="mini-kid status-${escapeHtml(k.status || 'living')}" title="${escapeHtml(k.name)}">
                       ${escapeHtml(k.name)}${k.status === 'newborn' ? ' &#10024;' : k.status === 'deceased' ? ' &dagger;' : ''}
                     </span>`
                   )
                   .join('')}
               </div>`
            : ''
        }
      </div>
      ${childHouseholds.length ? `<ul class="tree-ul">${childHouseholds.map(buildSubtree).join('')}</ul>` : ''}
    </li>`;
  }

  return roots.map((r) => `<ul class="tree-ul tree-root">${buildSubtree(r)}</ul>`).join('');
}

function renderTree() {
  const canvas = document.getElementById('treeCanvas');
  const stage = document.getElementById('treeStage');
  const households = state.data.households || [];
  if (!households.length) {
    if (stage) {
      stage.style.width = '100%';
      stage.style.height = 'auto';
    }
    canvas.style.transform = 'none';
    canvas.innerHTML = `<div class="empty-state" style="background:rgba(255,255,255,0.8);">No households yet. Click <strong>+ Add Household</strong> to start your family tree!</div>`;
    return;
  }
  canvas.innerHTML = buildHeirloomTreeMarkup(households);
  applyZoom();
}

function applyZoom() {
  const canvas = document.getElementById('treeCanvas');
  const stage = document.getElementById('treeStage');
  if (!canvas) return;

  const prevTransform = canvas.style.transform;
  canvas.style.transform = 'none';
  const natW = Math.max(1, canvas.scrollWidth);
  const natH = Math.max(1, canvas.scrollHeight);
  canvas.style.transform = prevTransform;

  const z = state.treeZoom;
  canvas.style.transform = `scale(${z})`;
  if (stage) {
    stage.style.width = `${Math.ceil(natW * z)}px`;
    stage.style.height = `${Math.ceil(natH * z)}px`;
  }
  document.getElementById('zoomReadout').textContent = `${Math.round(z * 100)}%`;
}

function fitTreeToViewport(centerHorizontally = true) {
  const vp = document.getElementById('treeViewport');
  const canvas = document.getElementById('treeCanvas');
  if (!vp || !canvas || !(state.data.households || []).length) return;

  canvas.style.transform = 'none';
  const natW = Math.max(1, canvas.scrollWidth);
  const avail = Math.max(240, vp.clientWidth - 40);
  state.treeZoom = natW > avail ? Math.max(0.28, Math.min(1, +(avail / natW).toFixed(2))) : 1;
  applyZoom();

  if (centerHorizontally) {
    requestAnimationFrame(() => {
      const maxScroll = Math.max(0, vp.scrollWidth - vp.clientWidth);
      vp.scrollLeft = Math.round(maxScroll / 2);
      vp.scrollTop = 0;
    });
  }
}

/* ==================== DROPDOWNS & NAVIGATION ==================== */
function populateDropdowns() {
  const sorted = sortHouseholdsByLineage(state.data.households || []);

  // Also update Web Album Generation filter options dynamically
  const webFilterSel = document.getElementById('householdFilterSelect');
  if (webFilterSel) {
    const prevFilter = webFilterSel.value || 'all';
    const distinctLevels = Array.from(new Set(sorted.map((h) => Number(h.generation) || 1))).sort((a, b) => a - b);
    webFilterSel.innerHTML =
      `<option value="all">All Households</option>` +
      `<option value="newborn">With Newborns</option>` +
      `<option value="deceased">With Deceased</option>` +
      (distinctLevels.length
        ? `<optgroup label="Filter by Generation">` +
          distinctLevels
            .map((lvl) => `<option value="gen:${lvl}">${escapeHtml(lvl <= 1 ? 'Root (Founding)' : ordinalGen(lvl))}</option>`)
            .join('') +
          `</optgroup>`
        : '');
    if (Array.from(webFilterSel.options).some((o) => o.value === prevFilter)) {
      webFilterSel.value = prevFilter;
    }
  }

  const parentSel = document.getElementById('hhParentSelect');
  const prevParent = parentSel.value;
  const editingId = document.getElementById('hhEditId').value;
  parentSel.innerHTML =
    `<option value="">— Founding Root (No Parent Household) —</option>` +
    sorted
      .filter((h) => h.id !== editingId)
      .map((h) => `<option value="${escapeHtml(h.id)}">[${shortGenTag(h.generation || 1)}] ${escapeHtml(h.householdName)}</option>`)
      .join('');
  if (prevParent && Array.from(parentSel.options).some((o) => o.value === prevParent)) parentSel.value = prevParent;

  const quickSel = document.getElementById('quickHhSelect');
  const prevQuick = quickSel.value;
  quickSel.innerHTML = sorted.length
    ? sorted.map((h) => `<option value="${escapeHtml(h.id)}">${escapeHtml(h.householdName)}</option>`).join('')
    : `<option value="">No households yet</option>`;
  if (prevQuick && Array.from(quickSel.options).some((o) => o.value === prevQuick)) quickSel.value = prevQuick;

  if (!document.getElementById('panel-origin')?.contains(document.activeElement)) {
    document.getElementById('origTitleInput').value = state.data.origin.familyName || '';
    document.getElementById('origHomeInput').value = state.data.origin.homeland || '';
    document.getElementById('origSummaryInput').value = state.data.origin.summary || '';
    document.getElementById('origIntroHeadingInput').value = state.data.origin.introHeading || 'Introduction & Family Dedication';
    document.getElementById('origIntroSignoffInput').value = state.data.origin.introSignoff || state.data.origin.homeland || '';
    document.getElementById('origIntroBodyInput').value = state.data.origin.introBody || '';
  }
}

function switchView(view) {
  state.activeView = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  document.querySelectorAll('.nav-btn, .mob-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (view === 'tree') {
    requestAnimationFrame(() => {
      if (!state.treeInitializedFit) {
        state.treeInitializedFit = true;
        fitTreeToViewport(true);
      } else {
        applyZoom();
      }
    });
  }
}

function openFillTool(toolKey) {
  switchView('fillout');
  document.querySelectorAll('.tool-card').forEach((c) => c.classList.toggle('active', c.dataset.tool === toolKey));
  document.querySelectorAll('.tool-panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${toolKey}`));
}

function bindNavigation() {
  document.getElementById('brandHomeBtn').onclick = () => switchView('album');
  document.getElementById('undoBtn').onclick = undoLast;

  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
  document.querySelectorAll('.tool-card').forEach((c) => c.addEventListener('click', () => openFillTool(c.dataset.tool)));

  document.getElementById('householdSearchInput').addEventListener('input', renderAlbumHouseholds);
  document.getElementById('householdFilterSelect').addEventListener('change', renderAlbumHouseholds);

  // Scrapbook gallery mode switcher & spread page turner
  document.querySelectorAll('[data-sb-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.scrapbookMode = btn.dataset.sbMode;
      document.querySelectorAll('[data-sb-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      renderGallery();
    });
  });

  document.getElementById('sbPrevPageBtn').addEventListener('click', () => {
    state.scrapbookSpreadIndex = Math.max(0, state.scrapbookSpreadIndex - 1);
    renderGallery();
  });

  document.getElementById('sbNextPageBtn').addEventListener('click', () => {
    state.scrapbookSpreadIndex += 1;
    renderGallery();
  });

  // Keyboard navigation when photo lightbox is open
  document.addEventListener('keydown', (e) => {
    const lb = document.getElementById('lightboxBackdrop');
    if (lb.classList.contains('hidden')) return;
    if (e.key === 'Escape') {
      lb.classList.add('hidden');
      return;
    }
    if (e.target && e.target.matches('input, textarea, select')) return;
    if (e.key === 'ArrowLeft') document.getElementById('lightboxPrevBtn').click();
    if (e.key === 'ArrowRight') document.getElementById('lightboxNextBtn').click();
  });

  document.addEventListener('click', (e) => {
    const goTool = e.target.closest('[data-go-tool]');
    if (goTool) {
      openFillTool(goTool.dataset.goTool);
      return;
    }

    const savePhotoBtn = e.target.closest('[data-save-photo]');
    if (savePhotoBtn) {
      const idx = Number(savePhotoBtn.dataset.savePhoto);
      const card = savePhotoBtn.closest('[data-manage-photo-card]');
      const ph = state.data.photos[idx];
      if (ph && card) {
        const newCap = card.querySelector('.manage-caption-input').value.trim();
        const newYear = card.querySelector('.manage-year-input').value.trim();
        if (!checkAntiSpam('', newCap, newYear)) return;
        pushUndo();
        ph.caption = newCap;
        ph.year = newYear;
        ph.updatedAt = new Date().toISOString();
        saveLocal();
        renderSummaryAndOrigin();
        renderGallery();
        renderManagePhotosList(true);
        showToast('Photo caption & year updated!');
      }
      return;
    }

    const movePhotoBtn = e.target.closest('[data-move-photo]');
    if (movePhotoBtn) {
      const idx = Number(movePhotoBtn.dataset.movePhoto);
      const dir = Number(movePhotoBtn.dataset.moveDir);
      const targetIdx = idx + dir;
      const photos = state.data.photos || [];
      if (targetIdx >= 0 && targetIdx < photos.length) {
        pushUndo();
        const [moved] = photos.splice(idx, 1);
        photos.splice(targetIdx, 0, moved);
        state.data.meta.photosOrderUpdatedAt = new Date().toISOString();
        saveLocal();
        renderGallery();
        renderManagePhotosList(true);
      }
      return;
    }

    const delPhotoBtn = e.target.closest('[data-del-photo]');
    if (delPhotoBtn) {
      const idx = Number(delPhotoBtn.dataset.delPhoto);
      if (confirm('Remove this photo from the gallery?')) {
        pushUndo();
        const removed = state.data.photos.splice(idx, 1)[0];
        if (removed?.id) markDeleted(removed.id);
        saveLocal();
        renderSummaryAndOrigin();
        renderGallery();
        renderManagePhotosList(true);
        showToast('Photo removed.');
      }
      return;
    }

    const hhPhotoEl = e.target.closest('[data-hh-photo-idx]');
    if (hhPhotoEl) {
      e.stopPropagation();
      openLightbox(Number(hhPhotoEl.dataset.hhPhotoIdx), {
        type: 'household',
        hhId: hhPhotoEl.dataset.hhPhotoOwner
      });
      return;
    }

    const photoCard = e.target.closest('[data-photo-idx]');
    if (photoCard) {
      openLightbox(Number(photoCard.dataset.photoIdx), { type: 'general', hhId: '' });
      return;
    }

    const hhEl = e.target.closest('[data-hh-id]');
    if (hhEl) {
      openHouseholdDrawer(hhEl.dataset.hhId);
    }
  });
}

/* ==================== TOOL 1: ADD / EDIT HOUSEHOLD (WITH MULTI-SPOUSE, EX-SPOUSE & CHILDREN) ==================== */
const EX_OR_SEPARATE_ROLES = new Set([
  'Ex-Wife',
  'Ex-Husband',
  'Ex-Partner',
  'Ex-Girlfriend',
  'Ex-Boyfriend',
  'Former Wife',
  'Former Husband',
  'Mother of Child',
  'Father of Child',
  'Co-Parent'
]);

function getFormSpouseEntries() {
  const list = [];
  document.querySelectorAll('#spousesRowsContainer .spouse-row').forEach((row) => {
    const name = row.querySelector('.spouse-name-input').value.trim();
    const role = row.querySelector('.spouse-role-select').value;
    const spouseId = row.dataset.spouseId || '';
    if (name) {
      const label = role && role !== 'Partner' ? `${name} (${role})` : name;
      list.push({ spouseId, name, role, label });
    }
  });
  return list;
}

function refreshChildUnionDropdowns() {
  const entries = getFormSpouseEntries();
  const hasSavedUnions = Array.from(
    document.querySelectorAll('#childrenRowsContainer .child-union-select')
  ).some((sel) => Boolean(sel.dataset.savedUnion || sel.value));

  const showUnion =
    entries.length >= 2 ||
    entries.some((e) => EX_OR_SEPARATE_ROLES.has(e.role)) ||
    hasSavedUnions;

  document.querySelectorAll('#childrenRowsContainer .child-row').forEach((row) => {
    row.classList.toggle('single-union', !showUnion);
    const sel = row.querySelector('.child-union-select');
    sel.classList.toggle('hidden', !showUnion);

    const prevText = sel.dataset.savedUnion || sel.value || '';
    let trackedSpouseId = sel.dataset.selectedSpouseId || '';

    // Match saved union string back to a spouse row ID (even if role changed later!)
    if (!trackedSpouseId && prevText) {
      const prevBaseName = normKey(prevText.replace(/\s*\([^)]*\)\s*$/, ''));
      const matched =
        entries.find((e) => e.label === prevText) ||
        entries.find((e) => normKey(e.name) === prevBaseName);
      if (matched) trackedSpouseId = matched.spouseId;
    }

    const otherSelected = prevText === 'Other / Previous Relationship';
    sel.innerHTML =
      `<option value="">— Select Parent / Union —</option>` +
      entries
        .map(
          (e) =>
            `<option value="${escapeHtml(e.label)}" data-spouse-id="${escapeHtml(e.spouseId)}">With ${escapeHtml(e.label)}</option>`
        )
        .join('') +
      `<option value="Other / Previous Relationship">With Other / Previous Relationship</option>`;

    if (trackedSpouseId) {
      const byIdEntry = entries.find((e) => e.spouseId === trackedSpouseId);
      if (byIdEntry) {
        sel.value = byIdEntry.label;
        sel.dataset.selectedSpouseId = trackedSpouseId;
      } else {
        delete sel.dataset.selectedSpouseId;
      }
    } else if (otherSelected) {
      sel.value = 'Other / Previous Relationship';
    } else if (prevText && Array.from(sel.options).some((o) => o.value === prevText)) {
      sel.value = prevText;
    }
    delete sel.dataset.savedUnion;
  });
}

function setPortraitMode(mode) {
  state.portraitMode = mode === 'individual' ? 'individual' : 'group';
  const isInd = state.portraitMode === 'individual';

  document.querySelectorAll('[data-portrait-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.portraitMode === state.portraitMode);
  });

  document.getElementById('groupPortraitUploadArea').classList.toggle('hidden', isInd);
  document.getElementById('individualPortraitHint').classList.toggle('hidden', !isInd);
  document.getElementById('headBuilderRow').classList.toggle('single-photo-hidden', !isInd);

  document.querySelectorAll('.individual-photo-slot').forEach((el) => {
    el.classList.toggle('hidden', !isInd);
  });
  document.querySelectorAll('#spousesRowsContainer .spouse-row').forEach((row) => {
    row.classList.toggle('single-photo-hidden', !isInd);
  });
}

function getSmartNextSpouseRole() {
  const rows = Array.from(document.querySelectorAll('#spousesRowsContainer .spouse-row'));
  if (!rows.length) return 'Partner';
  const lastRole = rows[rows.length - 1].querySelector('.spouse-role-select')?.value || 'Partner';
  if (lastRole === '1st Wife' || lastRole === 'Wife') return '2nd Wife';
  if (lastRole === '2nd Wife') return '3rd Wife';
  if (lastRole === '3rd Wife') return '4th Wife';
  if (lastRole === '1st Husband' || lastRole === 'Husband') return '2nd Husband';
  if (lastRole === '2nd Husband') return '3rd Husband';
  if (lastRole === 'Ex-Wife' || lastRole === 'Former Wife' || lastRole === 'Late Wife') return 'Wife';
  if (lastRole === 'Ex-Husband' || lastRole === 'Former Husband' || lastRole === 'Late Husband') return 'Husband';
  return '2nd Spouse';
}

function addSpouseRow(name = '', role = 'Partner', status = 'living', id = '', photo = '') {
  const container = document.getElementById('spousesRowsContainer');
  const existingCount = container.querySelectorAll('.spouse-row').length;
  const autoRole = role === 'Partner' && existingCount >= 1 ? getSmartNextSpouseRole() : role;
  const isInd = state.portraitMode === 'individual';

  const row = document.createElement('div');
  row.className = `spouse-row ${isInd ? '' : 'single-photo-hidden'}`;
  row.dataset.spouseId = id || 'sp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5);
  row.dataset.spousePhoto = photo || '';

  const previewSrc = photo || getPersonCameoUri(name || 'S', status);
  const opt = (val, text) =>
    `<option value="${escapeHtml(val)}" ${autoRole === val ? 'selected' : ''}>${escapeHtml(text)}</option>`;

  row.innerHTML = `
    <div class="mini-avatar-upload individual-photo-slot ${isInd ? '' : 'hidden'}">
      <img class="mini-avatar-img spouse-photo-preview" src="${previewSrc}" alt="Partner portrait" />
      <label class="btn btn-outline btn-sm file-upload-btn">
        &#128247; Photo
        <input type="file" class="spouse-photo-input" accept="image/*" hidden />
      </label>
      <button type="button" class="btn btn-ghost btn-sm danger clear-spouse-photo-btn ${photo ? '' : 'hidden'}" title="Remove photo">&times;</button>
    </div>
    <input type="text" class="input input-sm spouse-name-input" maxlength="70" placeholder="Spouse / Girlfriend / Boyfriend / Partner name" value="${escapeHtml(name)}" />
    <select class="input input-sm spouse-role-select" aria-label="Relationship role">
      <optgroup label="Married / Primary">
        ${opt('Partner', 'Spouse / Partner')}
        ${opt('Wife', 'Wife')}
        ${opt('Husband', 'Husband')}
      </optgroup>
      <optgroup label="Unmarried / Engaged / Dating">
        ${opt('Girlfriend', 'Girlfriend')}
        ${opt('Boyfriend', 'Boyfriend')}
        ${opt('Fiancée', 'Fiancée')}
        ${opt('Fiancé', 'Fiancé')}
        ${opt('Live-In Partner', 'Live-In Partner')}
      </optgroup>
      <optgroup label="1st / 2nd / 3rd Marriage">
        ${opt('1st Wife', '1st Wife')}
        ${opt('2nd Wife', '2nd Wife')}
        ${opt('3rd Wife', '3rd Wife')}
        ${opt('4th Wife', '4th Wife')}
        ${opt('1st Husband', '1st Husband')}
        ${opt('2nd Husband', '2nd Husband')}
        ${opt('3rd Husband', '3rd Husband')}
        ${opt('2nd Spouse', '2nd Partner / Spouse')}
      </optgroup>
      <optgroup label="Former / Ex / Late">
        ${opt('Ex-Wife', 'Ex-Wife')}
        ${opt('Ex-Husband', 'Ex-Husband')}
        ${opt('Ex-Partner', 'Ex-Partner')}
        ${opt('Ex-Girlfriend', 'Ex-Girlfriend')}
        ${opt('Ex-Boyfriend', 'Ex-Boyfriend')}
        ${opt('Former Wife', 'Former Wife')}
        ${opt('Former Husband', 'Former Husband')}
        ${opt('Late Wife', 'Late Wife')}
        ${opt('Late Husband', 'Late Husband')}
      </optgroup>
      <optgroup label="Co-Parent">
        ${opt('Mother of Child', 'Mother of Child')}
        ${opt('Father of Child', 'Father of Child')}
        ${opt('Co-Parent', 'Co-Parent')}
      </optgroup>
    </select>
    <select class="input input-sm spouse-status-select" aria-label="Partner status">
      <option value="living" ${status === 'living' ? 'selected' : ''}>Living</option>
      <option value="deceased" ${status === 'deceased' ? 'selected' : ''}>Deceased</option>
    </select>
    <button type="button" class="btn btn-ghost btn-sm danger remove-spouse-btn" aria-label="Remove partner">&times;</button>
  `;

  const imgEl = row.querySelector('.spouse-photo-preview');
  const clearBtn = row.querySelector('.clear-spouse-photo-btn');
  const nameInput = row.querySelector('.spouse-name-input');
  const statusSel = row.querySelector('.spouse-status-select');

  const syncFallbackAvatar = () => {
    if (!row.dataset.spousePhoto) {
      imgEl.src = getPersonCameoUri(nameInput.value || 'S', statusSel.value);
    }
  };

  nameInput.addEventListener('input', () => {
    syncFallbackAvatar();
    refreshChildUnionDropdowns();
  });
  statusSel.addEventListener('change', syncFallbackAvatar);
  row.querySelector('.spouse-role-select').addEventListener('change', (ev) => {
    // Auto-select Deceased if user picks Late Wife / Late Husband
    if ((ev.target.value === 'Late Wife' || ev.target.value === 'Late Husband') && statusSel.value !== 'deceased') {
      statusSel.value = 'deceased';
      syncFallbackAvatar();
    }
    refreshChildUnionDropdowns();
  });

  row.querySelector('.spouse-photo-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const compressed = await compressImage(file, 520, 0.82);
      row.dataset.spousePhoto = compressed;
      imgEl.src = compressed;
      clearBtn.classList.remove('hidden');
    } catch (_) {
      showToast('Please select a valid image file.');
    }
    e.target.value = '';
  });

  clearBtn.onclick = () => {
    row.dataset.spousePhoto = '';
    clearBtn.classList.add('hidden');
    syncFallbackAvatar();
  };

  row.querySelector('.remove-spouse-btn').onclick = () => {
    row.remove();
    refreshChildUnionDropdowns();
  };
  container.appendChild(row);
  refreshChildUnionDropdowns();
}

function refreshChildRowOrderStates() {
  const rows = Array.from(document.querySelectorAll('#childrenRowsContainer .child-row'));
  rows.forEach((r, idx) => {
    const badge = r.querySelector('.child-order-badge');
    if (badge) badge.textContent = `#${idx + 1}`;
    const upBtn = r.querySelector('.move-child-up');
    const downBtn = r.querySelector('.move-child-down');
    if (upBtn) upBtn.disabled = idx === 0;
    if (downBtn) downBtn.disabled = idx === rows.length - 1;
  });
}

function addChildRow(name = '', status = 'living', id = '', unionLabel = '') {
  const container = document.getElementById('childrenRowsContainer');
  const row = document.createElement('div');
  row.className = 'child-row single-union';
  row.dataset.childId = id || 'ch-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5);
  row.innerHTML = `
    <span class="child-order-badge">#1</span>
    <input type="text" class="input input-sm child-name-input" maxlength="70" placeholder="Child's full name" value="${escapeHtml(name)}" />
    <select class="input input-sm child-union-select hidden" data-saved-union="${escapeHtml(unionLabel)}"></select>
    <select class="input input-sm child-status-select">
      <option value="living" ${status === 'living' ? 'selected' : ''}>Living</option>
      <option value="newborn" ${status === 'newborn' ? 'selected' : ''}>Newborn &#10024;</option>
      <option value="deceased" ${status === 'deceased' ? 'selected' : ''}>Deceased</option>
    </select>
    <div class="child-row-actions">
      <button type="button" class="btn btn-outline btn-sm child-move-btn move-child-up" title="Move older (up)" aria-label="Move child up">&uarr;</button>
      <button type="button" class="btn btn-outline btn-sm child-move-btn move-child-down" title="Move younger (down)" aria-label="Move child down">&darr;</button>
      <button type="button" class="btn btn-ghost btn-sm danger remove-child-btn" title="Remove child row" aria-label="Remove child">&times;</button>
    </div>
  `;
  const unionSel = row.querySelector('.child-union-select');
  unionSel.addEventListener('change', () => {
    const selectedOpt = unionSel.options[unionSel.selectedIndex];
    if (selectedOpt?.dataset?.spouseId) {
      unionSel.dataset.selectedSpouseId = selectedOpt.dataset.spouseId;
    } else {
      delete unionSel.dataset.selectedSpouseId;
    }
  });

  row.querySelector('.move-child-up').onclick = () => {
    const prev = row.previousElementSibling;
    if (prev) {
      container.insertBefore(row, prev);
      refreshChildRowOrderStates();
    }
  };

  row.querySelector('.move-child-down').onclick = () => {
    const next = row.nextElementSibling;
    if (next) {
      container.insertBefore(next, row);
      refreshChildRowOrderStates();
    }
  };

  row.querySelector('.remove-child-btn').onclick = () => {
    const cName = row.querySelector('.child-name-input').value.trim();
    if (cName && !confirm(`Remove "${cName}" from this household's children list? (Any separate household card under their name stays intact.)`)) {
      return;
    }
    row.remove();
    refreshChildRowOrderStates();
  };

  container.appendChild(row);
  refreshChildUnionDropdowns();
  refreshChildRowOrderStates();
}

function syncHeadAvatarPreview() {
  const img = document.getElementById('hhHeadPhotoPreview');
  const clearBtn = document.getElementById('clearHeadPhotoBtn');
  if (state.pendingHeadPhoto) {
    img.src = state.pendingHeadPhoto;
    clearBtn.classList.remove('hidden');
  } else {
    const hName = document.getElementById('hhHeadName').value || 'H';
    const hStatus = document.getElementById('hhHeadStatus').value || 'living';
    img.src = getPersonCameoUri(hName, hStatus);
    clearBtn.classList.add('hidden');
  }
}

function renderHhGalleryBuilder() {
  const grid = document.getElementById('hhGalleryBuilderGrid');
  const badge = document.getElementById('hhGalleryCountBadge');
  const uploadLbl = document.getElementById('hhGalleryUploadLabel');
  if (!grid) return;

  const items = state.pendingHhGallery || [];
  if (badge) badge.textContent = `${items.length} / ${MAX_HH_GALLERY} photos`;
  if (uploadLbl) uploadLbl.classList.toggle('hidden', items.length >= MAX_HH_GALLERY);

  if (!items.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;padding:12px;">No personal household photos added yet (optional &mdash; up to ${MAX_HH_GALLERY} photos).</div>`;
    return;
  }

  grid.innerHTML = items
    .map(
      (ph, idx) => `<div class="manage-photo-card" data-hh-gal-idx="${idx}">
        <div class="manage-photo-thumb-wrap">
          <img src="${ph.src}" alt="${escapeHtml(ph.caption || 'Household photo')}" />
          <span class="manage-photo-num">#${String(idx + 1).padStart(2, '0')}</span>
        </div>
        <div class="manage-photo-fields">
          <input type="text" class="input input-sm hh-gal-cap" maxlength="120" placeholder="Caption (optional)" value="${escapeHtml(ph.caption || '')}" />
          <input type="text" class="input input-sm hh-gal-year" maxlength="25" placeholder="Year / Date (optional)" value="${escapeHtml(ph.year || '')}" />
        </div>
        <div class="manage-photo-bar">
          <div class="manage-order-btns">
            <button type="button" class="btn btn-outline btn-sm" data-hh-gal-move="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} title="Move earlier">&larr;</button>
            <button type="button" class="btn btn-outline btn-sm" data-hh-gal-move="${idx}" data-dir="1" ${idx === items.length - 1 ? 'disabled' : ''} title="Move later">&rarr;</button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm danger" data-hh-gal-del="${idx}">Remove</button>
        </div>
      </div>`
    )
    .join('');

  grid.querySelectorAll('[data-hh-gal-idx]').forEach((card) => {
    const i = Number(card.dataset.hhGalIdx);
    card.querySelector('.hh-gal-cap').addEventListener('input', (ev) => {
      if (state.pendingHhGallery[i]) state.pendingHhGallery[i].caption = ev.target.value;
    });
    card.querySelector('.hh-gal-year').addEventListener('input', (ev) => {
      if (state.pendingHhGallery[i]) state.pendingHhGallery[i].year = ev.target.value;
    });
  });

  grid.querySelectorAll('[data-hh-gal-move]').forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.hhGalMove);
      const target = idx + Number(btn.dataset.dir);
      if (target >= 0 && target < state.pendingHhGallery.length) {
        const [moved] = state.pendingHhGallery.splice(idx, 1);
        state.pendingHhGallery.splice(target, 0, moved);
        renderHhGalleryBuilder();
      }
    };
  });

  grid.querySelectorAll('[data-hh-gal-del]').forEach((btn) => {
    btn.onclick = () => {
      state.pendingHhGallery.splice(Number(btn.dataset.hhGalDel), 1);
      renderHhGalleryBuilder();
    };
  });
}

function bindHouseholdForm() {
  syncHeadAvatarPreview();
  addSpouseRow();
  addChildRow();
  setPortraitMode('group');
  renderHhGalleryBuilder();

  document.querySelectorAll('[data-portrait-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setPortraitMode(btn.dataset.portraitMode));
  });

  document.getElementById('hhHeadName').addEventListener('input', syncHeadAvatarPreview);
  document.getElementById('hhHeadStatus').addEventListener('change', syncHeadAvatarPreview);

  document.getElementById('hhHeadPhotoInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      state.pendingHeadPhoto = await compressImage(file, 520, 0.82);
      syncHeadAvatarPreview();
    } catch (_) {
      showToast('Please select a valid image file.');
    }
    e.target.value = '';
  });

  document.getElementById('clearHeadPhotoBtn').onclick = () => {
    state.pendingHeadPhoto = '';
    syncHeadAvatarPreview();
  };

  document.getElementById('addSpouseRowBtn').onclick = () => {
    // If there is currently 1 spouse with generic 'Wife' or 'Husband', auto-upgrade Row 1 to '1st Wife' / '1st Husband' when adding a 2nd!
    const existingRows = document.querySelectorAll('#spousesRowsContainer .spouse-row');
    if (existingRows.length === 1) {
      const firstSel = existingRows[0].querySelector('.spouse-role-select');
      if (firstSel?.value === 'Wife') firstSel.value = '1st Wife';
      else if (firstSel?.value === 'Husband') firstSel.value = '1st Husband';
    }
    addSpouseRow('', getSmartNextSpouseRole(), 'living', '', '');
  };
  document.getElementById('addChildRowBtn').onclick = () => addChildRow();

  // Auto-calculate Generation when Parent Household is chosen (Root=1 -> 1st Gen=2 -> 2nd Gen=3...)
  document.getElementById('hhParentSelect').addEventListener('change', (e) => {
    const parent = getHousehold(e.target.value);
    document.getElementById('hhGenerationSelect').value = parent
      ? String(Math.min(7, (Number(parent.generation) || 1) + 1))
      : '1';
  });

  // Auto-suggest Household Name when typing Head Name
  document.getElementById('hhHeadName').addEventListener('blur', () => {
    const hhInput = document.getElementById('hhNameInput');
    const head = document.getElementById('hhHeadName').value.trim();
    if (head && !hhInput.value.trim()) {
      hhInput.value = `${head}'s Household`;
      checkLiveHhDuplicate();
    }
  });

  const collectFormSpouses = () => {
    const arr = [];
    document.querySelectorAll('#spousesRowsContainer .spouse-row').forEach((row) => {
      const name = row.querySelector('.spouse-name-input').value.trim();
      const role = row.querySelector('.spouse-role-select').value;
      const status = row.querySelector('.spouse-status-select').value;
      const photo = row.dataset.spousePhoto || '';
      if (name) arr.push({ id: row.dataset.spouseId, name, role, status, photo });
    });
    return arr;
  };

  const checkLiveHhDuplicate = () => {
    const alertBox = document.getElementById('hhDuplicateAlert');
    const matches = findDuplicateHousehold({
      householdName: document.getElementById('hhNameInput').value,
      headName: document.getElementById('hhHeadName').value,
      spouseNames: collectFormSpouses().map((s) => s.name),
      excludeId: document.getElementById('hhEditId').value
    });
    if (!matches.length) {
      alertBox.classList.add('hidden');
      return;
    }
    alertBox.classList.remove('hidden');
    alertBox.innerHTML = `
      <span>&#9888; <strong>${escapeHtml(matches[0].householdName)}</strong> already exists!</span>
      <button type="button" class="btn btn-outline btn-sm" id="editExistingHhBtn">Edit Existing Household</button>
    `;
    document.getElementById('editExistingHhBtn').onclick = () => loadHouseholdIntoForm(matches[0].id);
  };

  ['hhNameInput', 'hhHeadName'].forEach((id) => {
    document.getElementById(id).addEventListener('input', checkLiveHhDuplicate);
  });

  document.getElementById('hhPortraitInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      state.pendingPortrait = await compressImage(file, 960, 0.8);
      document.getElementById('hhPortraitPreviewImg').src = state.pendingPortrait;
      document.getElementById('hhPortraitPreviewWrap').classList.remove('hidden');
    } catch (_) {
      showToast('Please select a valid image file.');
      e.target.value = '';
    }
  });

  document.getElementById('removeHhPortraitBtn').onclick = () => {
    state.pendingPortrait = '';
    document.getElementById('hhPortraitInput').value = '';
    document.getElementById('hhPortraitPreviewWrap').classList.add('hidden');
  };

  document.getElementById('hhGalleryFilesInput').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const remaining = MAX_HH_GALLERY - state.pendingHhGallery.length;
    if (remaining <= 0) {
      showToast(`Each household can have up to ${MAX_HH_GALLERY} personal gallery photos.`);
      e.target.value = '';
      return;
    }
    if (files.length > remaining) {
      showToast(`Adding the first ${remaining} photo(s) (maximum ${MAX_HH_GALLERY} per household).`);
    }

    const existingFp = new Set(state.pendingHhGallery.map((p) => photoFingerprint(p.src)));
    for (const f of files.slice(0, remaining)) {
      try {
        const src = await compressImage(f, 920, 0.8);
        const fp = photoFingerprint(src);
        if (existingFp.has(fp)) continue;
        existingFp.add(fp);
        state.pendingHhGallery.push({
          id: 'hph-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          src,
          caption: '',
          year: ''
        });
      } catch (_) {}
    }
    e.target.value = '';
    renderHhGalleryBuilder();
  });

  document.getElementById('cancelHhEditBtn').onclick = resetHouseholdForm;

  document.getElementById('panel-household').addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = document.getElementById('hhEditId').value;
    const parentHouseholdId = document.getElementById('hhParentSelect').value;
    const householdName = document.getElementById('hhNameInput').value.trim();
    const address = document.getElementById('hhAddressInput').value.trim();
    const phone = document.getElementById('hhPhoneInput').value.trim();
    const headName = document.getElementById('hhHeadName').value.trim();
    const spouses = collectFormSpouses();
    const note = document.getElementById('hhNoteInput').value.trim();

    const cleanHhGallery = (state.pendingHhGallery || []).slice(0, MAX_HH_GALLERY).map((p) => ({
      id: p.id || 'hph-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      src: p.src,
      caption: String(p.caption || '').trim(),
      year: String(p.year || '').trim()
    }));

    if (
      !checkAntiSpam(
        'hpHousehold',
        householdName,
        address,
        phone,
        headName,
        ...spouses.map((s) => s.name),
        note,
        ...cleanHhGallery.map((p) => `${p.caption} ${p.year}`)
      )
    ) {
      return;
    }

    if (editId && createsHouseholdCycle(editId, parentHouseholdId)) {
      showToast('Cannot set a child household as its own parent household.');
      return;
    }

    const children = [];
    const seenChildNames = new Set();
    document.querySelectorAll('#childrenRowsContainer .child-row').forEach((row) => {
      const cName = row.querySelector('.child-name-input').value.trim();
      const cStatus = row.querySelector('.child-status-select').value;
      const unionSelEl = row.querySelector('.child-union-select');
      const cUnion = unionSelEl && !unionSelEl.classList.contains('hidden') ? unionSelEl.value : '';
      if (!cName) return;
      const key = normKey(cName);
      if (seenChildNames.has(key)) return;
      seenChildNames.add(key);
      children.push({ id: row.dataset.childId, name: cName, status: cStatus, unionLabel: cUnion });
    });

    if (!editId) {
      const dups = findDuplicateHousehold({ householdName, headName, spouseNames: spouses.map((s) => s.name) });
      if (dups.length && !confirm(`"${dups[0].householdName}" is already recorded. Click Cancel to edit it instead, or OK if this is a separate household.`)) {
        loadHouseholdIntoForm(dups[0].id);
        return;
      }
    }

    const useGroupPortrait = state.portraitMode === 'group';
    const hhObj = {
      id: editId || 'hh-' + Date.now(),
      householdName,
      address,
      phone,
      parentHouseholdId,
      generation: Number(document.getElementById('hhGenerationSelect').value) || 1,
      familyPortrait: useGroupPortrait ? state.pendingPortrait : '',
      head: {
        name: headName,
        status: document.getElementById('hhHeadStatus').value,
        photo: useGroupPortrait ? '' : state.pendingHeadPhoto
      },
      spouses: useGroupPortrait ? spouses.map((s) => ({ ...s, photo: '' })) : spouses,
      children,
      gallery: cleanHhGallery,
      note,
      updatedAt: new Date().toISOString()
    };

    pushUndo();
    const idx = state.data.households.findIndex((h) => h.id === hhObj.id);
    if (idx >= 0) state.data.households[idx] = hhObj;
    else state.data.households.push(hhObj);

    // Auto-reconnect any orphaned child households if a previously deleted parent household is re-added!
    const nowIso = new Date().toISOString();
    state.data.households.forEach((other) => {
      if (other.id !== hhObj.id && !other.parentHouseholdId && other.orphanedFromName) {
        if (
          normKey(other.orphanedFromName) === normKey(hhObj.householdName) ||
          normKey(other.orphanedFromHead) === normKey(hhObj.head?.name)
        ) {
          other.parentHouseholdId = hhObj.id;
          delete other.orphanedFromName;
          delete other.orphanedFromHead;
          other.updatedAt = nowIso;
        }
      }
    });

    resetHouseholdForm();
    saveLocal();
    renderAll();
    showToast(`Saved ${hhObj.householdName}!`);
    switchView('album');
  });
}

function loadHouseholdIntoForm(hhId) {
  const hh = getHousehold(hhId);
  if (!hh) return;
  closeDrawer();
  openFillTool('household');
  populateDropdowns();

  document.getElementById('hhEditId').value = hh.id;
  document.getElementById('hhFormTitle').textContent = `Editing: ${hh.householdName}`;
  document.getElementById('cancelHhEditBtn').classList.remove('hidden');
  document.getElementById('hhParentSelect').value = hh.parentHouseholdId || '';
  document.getElementById('hhGenerationSelect').value = String(hh.generation || 1);
  document.getElementById('hhNameInput').value = hh.householdName || '';
  document.getElementById('hhAddressInput').value = hh.address || '';
  document.getElementById('hhPhoneInput').value = hh.phone || '';
  document.getElementById('hhHeadName').value = hh.head?.name || '';
  document.getElementById('hhHeadStatus').value = hh.head?.status || 'living';
  document.getElementById('hhNoteInput').value = hh.note || '';

  state.pendingHeadPhoto = hh.head?.photo || '';
  syncHeadAvatarPreview();

  state.pendingPortrait = hh.familyPortrait || '';
  document.getElementById('hhPortraitPreviewWrap').classList.toggle('hidden', !hh.familyPortrait);
  if (hh.familyPortrait) document.getElementById('hhPortraitPreviewImg').src = hh.familyPortrait;

  const spWrap = document.getElementById('spousesRowsContainer');
  spWrap.innerHTML = '';
  const spouses = getSpouses(hh);
  const hasIndividualPhotos = Boolean(hh.head?.photo || spouses.some((s) => s.photo));
  setPortraitMode(!hh.familyPortrait && hasIndividualPhotos ? 'individual' : 'group');

  if (spouses.length) {
    spouses.forEach((s) => addSpouseRow(s.name, s.role || 'Partner', s.status || 'living', s.id, s.photo || ''));
  } else {
    addSpouseRow();
  }

  const rowsWrap = document.getElementById('childrenRowsContainer');
  rowsWrap.innerHTML = '';
  if ((hh.children || []).length) {
    hh.children.forEach((c) => addChildRow(c.name, c.status, c.id, c.unionLabel || ''));
  } else {
    addChildRow();
  }
  state.pendingHhGallery = toArraySafe(hh.gallery).map((p) => ({ ...p }));
  renderHhGalleryBuilder();
  document.getElementById('hhDuplicateAlert').classList.add('hidden');
}

/* Pre-fill a brand-new next-generation household from a grown child (living or deceased)! */
function startHouseholdFromChild(parentHhId, childName = '', childStatus = 'living') {
  const parentHh = getHousehold(parentHhId);
  closeDrawer();
  resetHouseholdForm();
  openFillTool('household');
  populateDropdowns();

  document.getElementById('hhParentSelect').value = parentHhId;
  document.getElementById('hhGenerationSelect').value = String(Math.min(7, (Number(parentHh?.generation) || 1) + 1));

  if (childName) {
    document.getElementById('hhHeadName').value = childName;
    document.getElementById('hhHeadStatus').value = childStatus === 'deceased' ? 'deceased' : 'living';
    document.getElementById('hhNameInput').value = `${childName}'s Household`;
    syncHeadAvatarPreview();
    refreshChildUnionDropdowns();
    document.querySelector('#spousesRowsContainer .spouse-name-input')?.focus();
  } else {
    document.getElementById('hhHeadName')?.focus();
  }
}

function resetHouseholdForm() {
  document.getElementById('panel-household').reset();
  document.getElementById('hhEditId').value = '';
  document.getElementById('hhFormTitle').textContent = 'Add a Family Household';
  document.getElementById('cancelHhEditBtn').classList.add('hidden');
  document.getElementById('hhDuplicateAlert').classList.add('hidden');
  document.getElementById('hhPortraitPreviewWrap').classList.add('hidden');
  state.pendingPortrait = '';
  state.pendingHeadPhoto = '';
  state.pendingHhGallery = [];
  syncHeadAvatarPreview();
  setPortraitMode('group');
  renderHhGalleryBuilder();
  document.getElementById('spousesRowsContainer').innerHTML = '';
  document.getElementById('childrenRowsContainer').innerHTML = '';
  addSpouseRow();
  addChildRow();
}

/* ==================== TOOL 2: QUICK NEWBORN / DECEASED ==================== */
function bindQuickStatusTool() {
  document.getElementById('quickHhSelect').addEventListener('change', renderQuickStatusPeople);

  document.getElementById('quickAddBabyForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const hh = getHousehold(document.getElementById('quickHhSelect').value);
    const babyName = document.getElementById('quickBabyName').value.trim();
    if (!hh || !babyName) return;
    if (!checkAntiSpam('hpQuickBaby', babyName)) return;

    hh.children = hh.children || [];
    if (hh.children.some((c) => normKey(c.name) === normKey(babyName))) {
      showToast(`${babyName} is already listed in ${hh.householdName}.`);
      return;
    }

    pushUndo();
    hh.children.push({ id: 'ch-' + Date.now(), name: babyName, status: 'newborn' });
    hh.updatedAt = new Date().toISOString();
    document.getElementById('quickBabyName').value = '';
    saveLocal();
    renderAll();
    showToast(`Added newborn ${babyName} to ${hh.householdName}!`);
  });
}

function renderQuickStatusPeople() {
  const box = document.getElementById('quickPeopleList');
  const hh = getHousehold(document.getElementById('quickHhSelect').value);
  if (!hh) {
    box.innerHTML = `<div class="empty-state">Add a household first.</div>`;
    return;
  }

  const rows = [];
  if (hh.head?.name) {
    rows.push({ role: 'head', label: `${hh.head.name} (Head)`, status: hh.head.status, allowNewborn: false });
  }
  const spouses = getSpouses(hh);
  hh.spouses = spouses;
  spouses.forEach((sp, sIdx) => {
    rows.push({
      role: `spouse:${sIdx}`,
      label: `${sp.name} (${sp.role || 'Partner'})`,
      status: sp.status,
      allowNewborn: false
    });
  });
  (hh.children || []).forEach((c, idx) => {
    rows.push({ role: `child:${idx}`, label: `${c.name} (Child)`, status: c.status, allowNewborn: true });
  });

  box.innerHTML = rows
    .map(
      (r) => `<div class="quick-person-row">
        <strong>${escapeHtml(r.label)}</strong>
        <select class="input input-sm" data-quick-role="${escapeHtml(r.role)}">
          <option value="living" ${r.status === 'living' ? 'selected' : ''}>Living</option>
          ${r.allowNewborn ? `<option value="newborn" ${r.status === 'newborn' ? 'selected' : ''}>Newborn &#10024;</option>` : ''}
          <option value="deceased" ${r.status === 'deceased' ? 'selected' : ''}>Deceased</option>
        </select>
      </div>`
    )
    .join('');

  box.querySelectorAll('[data-quick-role]').forEach((sel) => {
    sel.onchange = () => {
      pushUndo();
      const role = sel.dataset.quickRole;
      if (role === 'head') hh.head.status = sel.value;
      else if (role.startsWith('spouse:')) {
        const sIdx = Number(role.split(':')[1]);
        if (hh.spouses[sIdx]) hh.spouses[sIdx].status = sel.value;
      } else if (role.startsWith('child:')) {
        const idx = Number(role.split(':')[1]);
        if (hh.children[idx]) hh.children[idx].status = sel.value;
      }
      hh.updatedAt = new Date().toISOString();
      saveLocal();
      renderAll();
      showToast('Status updated!');
    };
  });
}

/* ==================== TOOL 3: GALLERY UPLOAD ==================== */
function bindGalleryTool() {
  document.getElementById('uploadGalleryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const files = Array.from(document.getElementById('galFilesInput').files || []);
    if (!files.length) return;
    if (files.length > 6) {
      showToast('Please select up to 6 photos at a time.');
      return;
    }

    const caption = document.getElementById('galCaptionInput').value.trim();
    const year = document.getElementById('galYearInput').value.trim();
    if (!checkAntiSpam('hpGallery', caption, year)) return;

    pushUndo();
    state.data.photos = state.data.photos || [];
    const existingFp = new Set(state.data.photos.map((p) => photoFingerprint(p.src)));
    let added = 0, skipped = 0;

    for (const f of files) {
      try {
        const src = await compressImage(f, 960, 0.8);
        const fp = photoFingerprint(src);
        if (existingFp.has(fp)) { skipped++; continue; }
        existingFp.add(fp);
        state.data.photos.unshift({
          id: 'ph-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          caption,
          year,
          src,
          updatedAt: new Date().toISOString()
        });
        added++;
      } catch (_) {}
    }

    e.target.reset();
    saveLocal();
    renderAll();
    showToast(skipped ? `Uploaded ${added} photo(s), skipped ${skipped} duplicate(s).` : `Uploaded ${added} photo(s)!`);
  });
}

/* ==================== TOOL 4: ORIGIN & INTRODUCTION PAGE ==================== */
function bindOriginForm() {
  document.getElementById('panel-origin').addEventListener('submit', (e) => {
    e.preventDefault();
    const familyName = document.getElementById('origTitleInput').value.trim();
    const homeland = document.getElementById('origHomeInput').value.trim();
    const summary = document.getElementById('origSummaryInput').value.trim();
    const introHeading = document.getElementById('origIntroHeadingInput').value.trim();
    const introSignoff = document.getElementById('origIntroSignoffInput').value.trim();
    const introBody = document.getElementById('origIntroBodyInput').value.trim();
    if (!checkAntiSpam('', familyName, homeland, summary, introHeading, introSignoff, introBody)) return;

    pushUndo();
    state.data.origin = {
      familyName,
      homeland,
      summary,
      introHeading,
      introSignoff,
      introBody,
      updatedAt: new Date().toISOString()
    };
    saveLocal();
    renderAll();
    showToast('Origin & Introduction Page saved!');
    switchView('album');
  });
}

/* ==================== HOUSEHOLD DRAWER ==================== */
function openHouseholdDrawer(hhId) {
  const hh = getHousehold(hhId);
  if (!hh) return;
  const parentHh = hh.parentHouseholdId ? getHousehold(hh.parentHouseholdId) : null;
  const kids = hh.children || [];

  const cameos = getHouseholdAdultCameos(hh);
  const drawerVisualHtml = hh.familyPortrait
    ? `<img class="drawer-portrait" src="${hh.familyPortrait}" alt="${escapeHtml(hh.householdName)}" />`
    : `<div class="hh-cameos-banner" style="border-radius:10px;border:1px solid var(--border);margin-bottom:12px;">
        <div class="hh-cameos-row">
          ${cameos
            .map(
              (c) => `<div class="cameo-item ${c.status === 'deceased' ? 'is-deceased' : ''}">
                <img class="cameo-avatar" src="${c.src}" alt="${escapeHtml(c.name)}" />
                <span class="cameo-name">${escapeHtml(c.name)}</span>
                <span class="cameo-role">${escapeHtml(c.role)}</span>
              </div>`
            )
            .join('')}
        </div>
      </div>`;

  document.getElementById('hhDrawerContent').innerHTML = `
    ${drawerVisualHtml}
    <span class="eyebrow">${ordinalGen(Number(hh.generation) || 1)}</span>
    <h3 style="font-size:1.25rem;margin-bottom:4px;">${escapeHtml(hh.householdName)}</h3>
    ${parentHh ? `<p class="muted" style="margin-bottom:8px;">Connected to: ${escapeHtml(parentHh.householdName)}</p>` : ''}
    ${
      hh.address || hh.phone
        ? `<div class="hh-contact-meta" style="margin-bottom:10px;">
            ${hh.address ? `<div>&#128205; ${escapeHtml(hh.address)}</div>` : ''}
            ${hh.phone ? `<div>&#128222; <a href="tel:${escapeHtml(hh.phone)}">${escapeHtml(hh.phone)}</a></div>` : ''}
          </div>`
        : ''
    }
    ${hh.note ? `<p style="font-size:0.86rem;margin-bottom:12px;">${escapeHtml(hh.note)}</p>` : ''}

    <div class="hh-parents-box" style="margin-bottom:14px;">
      <div class="person-line">
        <span>${escapeHtml(hh.head?.name || '')}</span>
        ${statusBadgeHtml(hh.head?.status || 'living')}
      </div>
      ${getSpouses(hh)
        .map(
          (sp) => `<div class="person-line">
            <span>${escapeHtml(sp.name)}${sp.role && sp.role !== 'Partner' ? ` <small class="muted">(${escapeHtml(sp.role)})</small>` : ''}</span>
            ${statusBadgeHtml(sp.status || 'living')}
          </div>`
        )
        .join('')}
    </div>

    <div style="margin-bottom:16px;">
      <div class="hh-children-label" style="margin-bottom:6px;">Children (${kids.length})</div>
      ${
        kids.length
          ? kids
              .map((c) => {
                const existingChildHh = (state.data.households || []).find(
                  (other) => other.id !== hh.id && normKey(other.head?.name) === normKey(c.name)
                );
                let actionBtnHtml = '';
                if (existingChildHh) {
                  actionBtnHtml = `<button type="button" class="btn btn-outline btn-sm" data-open-child-hh="${escapeHtml(existingChildHh.id)}">View Household</button>`;
                } else if (c.status !== 'newborn') {
                  actionBtnHtml = `<button type="button" class="btn btn-outline btn-sm" data-branch-child="${escapeHtml(c.name)}" data-branch-status="${escapeHtml(c.status || 'living')}">+ Their Household</button>`;
                }
                return `<div class="drawer-child-row">
                  <div>
                    <strong>${escapeHtml(c.name)}</strong>${c.unionLabel ? ` <small class="muted">(${escapeHtml(c.unionLabel)})</small>` : ''}
                    <div style="margin-top:2px;">${statusBadgeHtml(c.status || 'living')}</div>
                  </div>
                  ${actionBtnHtml}
                </div>`;
              })
              .join('')
          : `<p class="muted">No children listed yet.</p>`
      }
    </div>

    <div style="margin-bottom:16px;">
      <div class="hh-children-label" style="margin-bottom:6px;">Personal Household Gallery (${(hh.gallery || []).length} / ${MAX_HH_GALLERY})</div>
      ${
        (hh.gallery || []).length
          ? `<div class="drawer-hh-gallery-grid">
              ${hh.gallery
                .map(
                  (gp, gIdx) => `<div class="drawer-hh-photo" data-hh-photo-idx="${gIdx}" data-hh-photo-owner="${escapeHtml(hh.id)}">
                    <img src="${gp.src}" alt="${escapeHtml(gp.caption || 'Household memory')}" loading="lazy" />
                    ${gp.caption || gp.year ? `<div class="drawer-hh-photo-cap">${escapeHtml(gp.caption || gp.year)}</div>` : ''}
                  </div>`
                )
                .join('')}
            </div>`
          : `<p class="muted" style="font-size:0.8rem;">No personal household photos yet &mdash; click <strong>Edit Household / Photos</strong> below to add 4&ndash;8 memories.</p>`
      }
    </div>

    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button type="button" class="btn btn-primary btn-sm" id="drawerEditHhBtn">Edit Household / Photos</button>
      <button type="button" class="btn btn-outline btn-sm" id="drawerAddBranchHhBtn">+ Add Child Household</button>
      <button type="button" class="btn btn-outline btn-sm" id="drawerQuickStatusBtn">Update Newborn / Deceased</button>
      <button type="button" class="btn btn-ghost btn-sm danger" id="drawerDeleteHhBtn">Delete Household</button>
    </div>
  `;

  document.getElementById('hhDrawerBackdrop').classList.remove('hidden');

  document.getElementById('drawerEditHhBtn').onclick = () => loadHouseholdIntoForm(hh.id);
  document.getElementById('drawerAddBranchHhBtn').onclick = () => startHouseholdFromChild(hh.id, '', 'living');
  document.getElementById('drawerQuickStatusBtn').onclick = () => {
    closeDrawer();
    openFillTool('quickstatus');
    document.getElementById('quickHhSelect').value = hh.id;
    renderQuickStatusPeople();
  };
  document.getElementById('drawerDeleteHhBtn').onclick = () => {
    const connectedKids = state.data.households.filter((x) => x.parentHouseholdId === hh.id);
    if (connectedKids.length > 0) {
      const typed = prompt(
        `⚠️ "${hh.householdName}" has ${connectedKids.length} connected child household(s) underneath it!\n\nDeleting this household will disconnect those ${connectedKids.length} child household(s) (unless you click Undo right after).\n\nType DELETE in capital letters to confirm, or click Cancel to keep it safe:`
      );
      if (typed !== 'DELETE') return;
    } else {
      if (!confirm(`Delete "${hh.householdName}"? (You can click Undo right after if needed.)`)) return;
    }

    pushUndo();
    markDeleted(hh.id);
    state.data.households = state.data.households.filter((x) => x.id !== hh.id);
    const nowIso = new Date().toISOString();
    state.data.households.forEach((other) => {
      if (other.parentHouseholdId === hh.id) {
        other.parentHouseholdId = '';
        other.orphanedFromName = hh.householdName || '';
        other.orphanedFromHead = hh.head?.name || '';
        other.updatedAt = nowIso;
      }
    });
    closeDrawer();
    saveLocal();
    renderAll();
    showToast('Household removed (click Undo in top bar to restore).');
  };

  document.querySelectorAll('[data-branch-child]').forEach((btn) => {
    btn.onclick = () => startHouseholdFromChild(hh.id, btn.dataset.branchChild, btn.dataset.branchStatus || 'living');
  });

  document.querySelectorAll('[data-open-child-hh]').forEach((btn) => {
    btn.onclick = () => openHouseholdDrawer(btn.dataset.openChildHh);
  });
}

function closeDrawer() {
  document.getElementById('hhDrawerBackdrop').classList.add('hidden');
}

/* ==================== TREE DRAG, 2-FINGER PINCH-TO-ZOOM & TRACKPAD ZOOM ==================== */
function bindTreeViewport() {
  const vp = document.getElementById('treeViewport');
  const canvas = document.getElementById('treeCanvas');

  const zoomAroundPoint = (newZoom, clientX, clientY) => {
    const clamped = Math.max(0.22, Math.min(1.65, +newZoom.toFixed(3)));
    const oldZoom = state.treeZoom || 1;
    if (clamped === oldZoom) return;

    const rect = vp.getBoundingClientRect();
    const viewX = clientX - rect.left;
    const viewY = clientY - rect.top;
    const treeX = (vp.scrollLeft + viewX) / oldZoom;
    const treeY = (vp.scrollTop + viewY) / oldZoom;

    state.treeZoom = clamped;
    applyZoom();

    vp.scrollLeft = Math.max(0, treeX * clamped - viewX);
    vp.scrollTop = Math.max(0, treeY * clamped - viewY);
  };

  document.getElementById('zoomInBtn').onclick = () => {
    const rect = vp.getBoundingClientRect();
    zoomAroundPoint(state.treeZoom + 0.14, rect.left + rect.width / 2, rect.top + rect.height / 2);
  };
  document.getElementById('zoomOutBtn').onclick = () => {
    const rect = vp.getBoundingClientRect();
    zoomAroundPoint(state.treeZoom - 0.14, rect.left + rect.width / 2, rect.top + rect.height / 2);
  };
  document.getElementById('zoomFitBtn').onclick = () => fitTreeToViewport(true);

  // Desktop mouse drag-to-pan
  let down = false, sx = 0, sy = 0, sl = 0, st = 0;
  vp.addEventListener('mousedown', (e) => {
    if (e.target.closest('.tree-hh-node')) return;
    down = true;
    vp.classList.add('dragging');
    sx = e.pageX - vp.offsetLeft;
    sy = e.pageY - vp.offsetTop;
    sl = vp.scrollLeft;
    st = vp.scrollTop;
  });
  window.addEventListener('mouseup', () => {
    down = false;
    vp.classList.remove('dragging');
  });
  vp.addEventListener('mousemove', (e) => {
    if (!down) return;
    e.preventDefault();
    vp.scrollLeft = sl - (e.pageX - vp.offsetLeft - sx);
    vp.scrollTop = st - (e.pageY - vp.offsetTop - sy);
  });

  // Laptop trackpad pinch / Ctrl + MouseWheel zoom
  vp.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      canvas.classList.add('is-pinching');
      const factor = Math.exp(-e.deltaY * 0.004);
      zoomAroundPoint(state.treeZoom * factor, e.clientX, e.clientY);
      clearTimeout(vp._wheelZoomEnd);
      vp._wheelZoomEnd = setTimeout(() => canvas.classList.remove('is-pinching'), 120);
    },
    { passive: false }
  );

  // Mobile & Tablet 2-Finger Pinch-to-Zoom (anchored right between your 2 fingers!)
  let isPinching = false;
  let pinchStartDist = 0;
  let pinchStartZoom = 1;

  const touchDistance = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  vp.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        isPinching = true;
        canvas.classList.add('is-pinching');
        pinchStartDist = Math.max(10, touchDistance(e.touches[0], e.touches[1]));
        pinchStartZoom = state.treeZoom || 1;
      }
    },
    { passive: false }
  );

  vp.addEventListener(
    'touchmove',
    (e) => {
      if (isPinching && e.touches.length === 2) {
        e.preventDefault();
        const curDist = Math.max(10, touchDistance(e.touches[0], e.touches[1]));
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const nextZoom = pinchStartZoom * (curDist / pinchStartDist);
        zoomAroundPoint(nextZoom, midX, midY);
      }
    },
    { passive: false }
  );

  const endPinch = (e) => {
    if (isPinching && (!e.touches || e.touches.length < 2)) {
      isPinching = false;
      canvas.classList.remove('is-pinching');
    }
  };
  vp.addEventListener('touchend', endPinch);
  vp.addEventListener('touchcancel', endPinch);
}

/* ==================== LIGHTBOX, JSON SHARE/MERGE & PRINT PDF ==================== */
function getActiveLightboxList() {
  if (state.lightboxScope?.type === 'household' && state.lightboxScope.hhId) {
    const hh = getHousehold(state.lightboxScope.hhId);
    if (!hh) return [];
    hh.gallery = hh.gallery || [];
    return hh.gallery;
  }
  state.data.photos = state.data.photos || [];
  return state.data.photos;
}

function openLightbox(idx, scope = { type: 'general', hhId: '' }) {
  state.lightboxScope = scope;
  const list = getActiveLightboxList();
  if (!list[idx]) return;
  state.lightboxIndex = idx;
  showLightboxSlide();
  document.getElementById('lightboxBackdrop').classList.remove('hidden');
}

function showLightboxSlide() {
  const list = getActiveLightboxList();
  const ph = list[state.lightboxIndex];
  if (!ph) return;
  document.getElementById('lightboxImg').src = ph.src;
  document.getElementById('lightboxCaption').textContent = ph.caption || '';
  document.getElementById('lightboxYear').textContent = ph.year || '';
  document.getElementById('lightboxCaptionInput').value = ph.caption || '';
  document.getElementById('lightboxYearInput').value = ph.year || '';
  document.getElementById('lightboxEditForm').classList.add('hidden');
}

function bindModals() {
  document.getElementById('closeDrawerBtn').onclick = closeDrawer;
  document.getElementById('hhDrawerBackdrop').onclick = (e) => { if (e.target.id === 'hhDrawerBackdrop') closeDrawer(); };

  // Lightbox (supports both General Gallery & Household Personal Gallery)
  document.getElementById('closeLightboxBtn').onclick = () => document.getElementById('lightboxBackdrop').classList.add('hidden');
  document.getElementById('lightboxBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'lightboxBackdrop') document.getElementById('lightboxBackdrop').classList.add('hidden');
  });
  document.getElementById('lightboxPrevBtn').onclick = () => {
    const len = getActiveLightboxList().length;
    if (!len) return;
    state.lightboxIndex = (state.lightboxIndex - 1 + len) % len;
    showLightboxSlide();
  };
  document.getElementById('lightboxNextBtn').onclick = () => {
    const len = getActiveLightboxList().length;
    if (!len) return;
    state.lightboxIndex = (state.lightboxIndex + 1) % len;
    showLightboxSlide();
  };

  document.getElementById('toggleLightboxEditBtn').onclick = () => {
    const form = document.getElementById('lightboxEditForm');
    const ph = getActiveLightboxList()[state.lightboxIndex];
    if (!ph) return;
    const willOpen = form.classList.contains('hidden');
    if (willOpen) {
      document.getElementById('lightboxCaptionInput').value = ph.caption || '';
      document.getElementById('lightboxYearInput').value = ph.year || '';
      form.classList.remove('hidden');
      document.getElementById('lightboxCaptionInput').focus();
    } else {
      form.classList.add('hidden');
    }
  };

  document.getElementById('cancelLightboxEditBtn').onclick = () => {
    document.getElementById('lightboxEditForm').classList.add('hidden');
  };

  document.getElementById('lightboxEditForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const list = getActiveLightboxList();
    const ph = list[state.lightboxIndex];
    if (!ph) return;
    const newCap = document.getElementById('lightboxCaptionInput').value.trim();
    const newYear = document.getElementById('lightboxYearInput').value.trim();
    if (!checkAntiSpam('', newCap, newYear)) return;

    pushUndo();
    ph.caption = newCap;
    ph.year = newYear;
    ph.updatedAt = new Date().toISOString();
    if (state.lightboxScope?.type === 'household' && state.lightboxScope.hhId) {
      const hh = getHousehold(state.lightboxScope.hhId);
      if (hh) hh.updatedAt = new Date().toISOString();
      if (!document.getElementById('hhDrawerBackdrop').classList.contains('hidden')) {
        openHouseholdDrawer(state.lightboxScope.hhId);
      }
    }
    saveLocal();
    renderAll();
    showLightboxSlide();
    showToast('Photo caption & year saved!');
  });
  document.getElementById('deletePhotoFromLightboxBtn').onclick = () => {
    if (!confirm('Remove this photo from the gallery?')) return;
    pushUndo();
    const list = getActiveLightboxList();
    const removed = list.splice(state.lightboxIndex, 1)[0];
    if (state.lightboxScope?.type === 'household' && state.lightboxScope.hhId) {
      const hh = getHousehold(state.lightboxScope.hhId);
      if (hh) hh.updatedAt = new Date().toISOString();
      if (!document.getElementById('hhDrawerBackdrop').classList.contains('hidden')) {
        openHouseholdDrawer(state.lightboxScope.hhId);
      }
    } else if (removed?.id) {
      markDeleted(removed.id);
    }
    document.getElementById('lightboxBackdrop').classList.add('hidden');
    saveLocal();
    renderAll();
    showToast('Photo deleted.');
  };

  // Live Cloud Sync & JSON Share / Merge Modal
  const jsonModal = document.getElementById('jsonModalBackdrop');
  document.getElementById('openJsonModalBtn').onclick = () => {
    updateCloudUiStatus(state.cloudStatus);
    jsonModal.classList.remove('hidden');
  };
  document.getElementById('closeJsonModalBtn').onclick = () => jsonModal.classList.add('hidden');

  document.getElementById('syncNowBtn').onclick = () => {
    syncWithCloud({ forcePush: true, showToastOnSuccess: true });
  };

  document.getElementById('lockAlbumBtn').onclick = () => {
    localStorage.removeItem(PASSCODE_STORAGE_KEY);
    state.accessCode = '';
    jsonModal.classList.add('hidden');
    lockAppShell();
    showToast('Album locked on this browser.');
  };

  document.getElementById('downloadJsonBtn').onclick = async () => {
    const jsonStr = JSON.stringify(state.data, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const fileName = 'family-data.json';

    if (navigator.canShare) {
      const f = new File([blob], fileName, { type: 'application/json' });
      if (navigator.canShare({ files: [f] })) {
        try {
          await navigator.share({ title: state.data.origin.familyName || 'Family Album', files: [f] });
          return;
        } catch (_) {}
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Saved family-data.json!');
  };

  // Aesthetic Keepsake Album Studio & PDF Export Modal
  const printModal = document.getElementById('printModalBackdrop');
  const themeSelect = document.getElementById('albumThemeSelect');
  const genFilterSelect = document.getElementById('albumGenFilterSelect');
  const introDrawer = document.getElementById('studioIntroDrawer');

  const populateExportGenFilter = () => {
    if (!genFilterSelect) return;
    const prev = genFilterSelect.value || 'all';
    const levels = Array.from(
      new Set((state.data.households || []).map((h) => Number(h.generation) || 1))
    ).sort((a, b) => a - b);

    genFilterSelect.innerHTML =
      `<option value="all">All Generations (Full Book)</option>` +
      levels
        .map(
          (lvl) =>
            `<option value="${lvl}">${escapeHtml(lvl <= 1 ? 'Root Only (Founding)' : `${ordinalGen(lvl)} Only`)}</option>`
        )
        .join('');
    if (Array.from(genFilterSelect.options).some((o) => o.value === prev)) {
      genFilterSelect.value = prev;
    }
  };

  const refreshAlbumStudioPreview = () => {
    const html = buildKeepsakeAlbumHtml();
    const previewMount = document.getElementById('albumPreviewMount');
    const printBook = document.getElementById('keepsakePrintBook');
    previewMount.innerHTML = html;
    if (printBook) printBook.innerHTML = html;
  };

  document.getElementById('openPrintModalBtn').onclick = () => {
    document.getElementById('studioIntroHeading').value = state.data.origin.introHeading || 'Introduction & Family Dedication';
    document.getElementById('studioIntroSignoff').value = state.data.origin.introSignoff || state.data.origin.homeland || '';
    document.getElementById('studioIntroBody').value = state.data.origin.introBody || '';
    populateExportGenFilter();
    printModal.classList.remove('hidden');
    refreshAlbumStudioPreview();
  };

  document.getElementById('toggleStudioIntroEditorBtn').onclick = () => {
    introDrawer.classList.toggle('hidden');
  };

  ['studioIntroHeading', 'studioIntroSignoff', 'studioIntroBody'].forEach((id) => {
    document.getElementById(id).addEventListener('input', () => {
      state.data.origin.introHeading = document.getElementById('studioIntroHeading').value;
      state.data.origin.introSignoff = document.getElementById('studioIntroSignoff').value;
      state.data.origin.introBody = document.getElementById('studioIntroBody').value;
      state.data.origin.updatedAt = new Date().toISOString();
      saveLocal(true, 800);
      populateDropdowns();
      refreshAlbumStudioPreview();
    });
  });

  document.getElementById('closePrintModalBtn').onclick = () => printModal.classList.add('hidden');
  themeSelect.addEventListener('change', refreshAlbumStudioPreview);
  genFilterSelect?.addEventListener('change', refreshAlbumStudioPreview);
  printModal.querySelectorAll('.studio-toggles input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('change', refreshAlbumStudioPreview);
  });

  document.getElementById('confirmPrintBtn').onclick = () => {
    refreshAlbumStudioPreview();
    setTimeout(() => {
      window.print();
    }, 120);
  };
}

/* Build full-size, cut-by-generation Pedigree Blocks (Parent at top -> 2-3 column wrapped grid of up to 6 child households per page!) */
function renderPedigreeParentBlockHtml(parentHh, childSlice, partIndex = 0, totalParts = 0) {
  const pCameos = getHouseholdAdultCameos(parentHh);
  const pSpouses = getSpouses(parentHh);
  const pCouple = [
    `${escapeHtml(parentHh.head?.name || '')}${parentHh.head?.status === 'deceased' ? ' †' : ''}`,
    ...pSpouses.map(
      (sp) =>
        `${escapeHtml(sp.name)}${sp.role && sp.role !== 'Partner' ? ` (${escapeHtml(sp.role)})` : ''}${sp.status === 'deceased' ? ' †' : ''}`
    )
  ].join(' &bull; ');

  const colClass = childSlice.length === 1 ? 'cols-1' : childSlice.length === 2 ? 'cols-2' : '';
  const targetGenLabel = ordinalGen(Number(childSlice[0]?.generation) || (Number(parentHh.generation) || 1) + 1);
  const partSuffix = totalParts > 1 ? ` &middot; Part ${partIndex + 1} of ${totalParts}` : '';

  return `<div class="ks-ped-block">
    <div class="ks-ped-parent-card">
      <div class="ks-ped-parent-avatars">
        ${pCameos
          .slice(0, 3)
          .map((c) => `<img src="${c.src}" alt="${escapeHtml(c.name)}" />`)
          .join('')}
      </div>
      <div class="ks-ped-parent-copy">
        <span class="ks-ped-parent-gen">${ordinalGen(Number(parentHh.generation) || 1)} &middot; Parent Household</span>
        <div class="ks-ped-parent-title">${escapeHtml(parentHh.householdName)}</div>
        <div class="ks-ped-parent-couple">${pCouple}</div>
      </div>
    </div>

    <div class="ks-ped-connector">
      <div class="ks-ped-stem-line"></div>
      <div class="ks-ped-stem-bar">&#10022; ${escapeHtml(targetGenLabel)} Descendant Households${partSuffix} &#10022;</div>
    </div>

    <div class="ks-ped-grid ${colClass}">
      ${childSlice
        .map((ch) => {
          const chCameos = getHouseholdAdultCameos(ch);
          const chSpouses = getSpouses(ch);
          const chKids = (ch.children || []).slice(0, 12);
          const extraKids = Math.max(0, (ch.children || []).length - chKids.length);
          const chCouple = [
            `${escapeHtml(ch.head?.name || '')}${ch.head?.status === 'deceased' ? ' †' : ''}`,
            ...chSpouses.map(
              (sp) =>
                `${escapeHtml(sp.name)}${sp.role && sp.role !== 'Partner' ? ` (${escapeHtml(sp.role)})` : ''}${sp.status === 'deceased' ? ' †' : ''}`
            )
          ].join(' &bull; ');

          const visualTop = ch.familyPortrait
            ? `<img class="ks-ped-child-portrait" src="${ch.familyPortrait}" alt="${escapeHtml(ch.householdName)}" />`
            : chCameos
                .slice(0, 3)
                .map((c) => `<img class="ks-ped-child-cameo" src="${c.src}" alt="${escapeHtml(c.name)}" />`)
                .join('');

          return `<div class="ks-ped-child-card">
            <div class="ks-ped-child-top">${visualTop}</div>
            <div class="ks-ped-child-title">${escapeHtml(ch.householdName)}</div>
            <div class="ks-ped-child-couple">${chCouple}</div>
            ${
              chKids.length
                ? `<div class="ks-ped-kids-wrap">
                    <div class="ks-ped-kids-label">Children (${(ch.children || []).length})</div>
                    <div class="ks-ped-kids-grid">
                      ${chKids
                        .map(
                          (k) =>
                            `<span class="ks-ped-kid-item">${escapeHtml(k.name)}${k.status === 'newborn' ? ' &#10024;' : k.status === 'deceased' ? ' &dagger;' : ''}</span>`
                        )
                        .join('')}
                      ${extraKids > 0 ? `<span class="ks-ped-kid-item">+${extraKids} more</span>` : ''}
                    </div>
                  </div>`
                : ''
            }
          </div>`;
        })
        .join('')}
    </div>
  </div>`;
}

/* ==================== AESTHETIC KEEPSAKE PHOTO ALBUM GENERATOR ==================== */
function buildKeepsakeAlbumHtml() {
  const modal = document.getElementById('printModalBackdrop');
  const theme = document.getElementById('albumThemeSelect')?.value || 'linen';
  const genFilterVal = document.getElementById('albumGenFilterSelect')?.value || 'all';
  const targetGenLevel = genFilterVal === 'all' ? null : Number(genFilterVal);

  const checked = new Set(
    Array.from(modal.querySelectorAll('.studio-toggles input[type="checkbox"]:checked')).map((c) => c.value)
  );

  const { origin, households, photos } = state.data;
  const familyTitle = origin.familyName || 'Our Family Album';
  const allSortedHouseholds = sortHouseholdsByLineage(households || []);
  const scopedHouseholds = targetGenLevel
    ? allSortedHouseholds.filter((h) => (Number(h.generation) || 1) === targetGenLevel)
    : allSortedHouseholds;

  const gensCount = new Set(
    allSortedHouseholds
      .filter((h) => (Number(h.generation) || 1) >= 2)
      .map((h) => (Number(h.generation) || 1) - 1)
  ).size;

  const ornamentSvg = `<svg class="ks-ornament-svg" viewBox="0 0 200 42" fill="none" aria-hidden="true">
    <path d="M18 21H76M124 21H182" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>
    <path d="M100 7C93 14 93 28 100 35C107 28 107 14 100 7Z" stroke="currentColor" stroke-width="1.4"/>
    <path d="M84 21C78 15 69 15 64 21C69 27 78 27 84 21ZM116 21C122 15 131 15 136 21C131 27 122 27 116 21Z" stroke="currentColor" stroke-width="1.2"/>
    <circle cx="100" cy="21" r="2.5" fill="currentColor"/>
  </svg>`;

  const sheets = [];
  let pageNum = 1;

  const wrapSheet = (innerHtml, customFooterLeft = familyTitle) => {
    const folio = pageNum++;
    return `<section class="keepsake-sheet">
      <span class="ks-corner tl"></span><span class="ks-corner tr"></span>
      <span class="ks-corner bl"></span><span class="ks-corner br"></span>
      <div class="ks-sheet-body">${innerHtml}</div>
      <footer class="ks-folio-footer">
        <span>${escapeHtml(customFooterLeft)}</span>
        <span>Page ${folio}</span>
      </footer>
    </section>`;
  };

  // 1. KEEPSAKE COVER PAGE (Pure Typographic & Botanical Crest Cover — No Photos So Zero Favoritism!)
  if (checked.has('cover')) {
    const crestEmblemSvg = `<svg class="ks-cover-emblem" viewBox="0 0 120 120" fill="none" aria-hidden="true">
      <circle cx="60" cy="60" r="54" stroke="currentColor" stroke-width="1.2" stroke-dasharray="4 3"/>
      <circle cx="60" cy="60" r="46" stroke="currentColor" stroke-width="1"/>
      <path d="M60 88V44M60 58C48 58 40 49 40 38C51 38 60 47 60 58ZM60 52C72 52 80 43 80 32C69 32 60 41 60 52ZM60 72C49 72 42 65 42 55C52 55 60 62 60 72ZM60 68C71 68 78 61 78 51C68 51 60 58 60 68Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M46 88H74" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
    </svg>`;

    const ribbonText = targetGenLevel
      ? `${ordinalGen(targetGenLevel)} Chapter &middot; ${scopedHouseholds.length} ${scopedHouseholds.length === 1 ? 'Household' : 'Households'}`
      : `${allSortedHouseholds.length} ${allSortedHouseholds.length === 1 ? 'Household' : 'Households'} &middot; ${
          gensCount > 0
            ? `Root &amp; ${gensCount} ${gensCount === 1 ? 'Generation' : 'Generations'}`
            : 'Founding Root'
        }`;

    sheets.push(
      wrapSheet(
        `<div class="ks-cover-center">
          ${ornamentSvg}
          <span class="ks-script-overline">${targetGenLevel ? `${escapeHtml(ordinalGen(targetGenLevel))} Volume` : 'A Cherished Family Keepsake'}</span>
          <h1 class="ks-cover-title">${escapeHtml(familyTitle)}</h1>
          ${origin.homeland ? `<p class="ks-cover-homeland">${escapeHtml(origin.homeland)}</p>` : ''}
          <div class="ks-divider-diamond">&#10022;</div>
          ${origin.summary ? `<p class="ks-cover-story">&ldquo;${escapeHtml(origin.summary)}&rdquo;</p>` : ''}
          ${crestEmblemSvg}
          <div class="ks-cover-Ribbon">${ribbonText}</div>
        </div>`,
        origin.homeland || 'Prepared by Luise Yambao (2026)'
      )
    );
  }

  // 2. DEDICATED INTRODUCTION / FOREWORD PAGE
  if (checked.has('intro')) {
    const introTitle = origin.introHeading || 'Introduction & Family Dedication';
    const introParagraphs = String(origin.introBody || origin.summary || '')
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean);
    const introSign = origin.introSignoff || origin.homeland || '';

    sheets.push(
      wrapSheet(
        `<div class="ks-intro-sheet">
          <div class="ks-intro-head">
            ${ornamentSvg}
            <span class="ks-script-overline">Foreword</span>
            <h2>${escapeHtml(introTitle)}</h2>
            <div class="ks-divider-diamond" style="margin-inline:auto;">&#10022;</div>
          </div>
          <div class="ks-intro-paragraphs">
            ${
              introParagraphs.length
                ? introParagraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')
                : `<p>Click "Edit Intro Text" in the toolbar above to write your custom introduction for this family album.</p>`
            }
          </div>
          ${introSign ? `<div class="ks-intro-signoff">&mdash; ${escapeHtml(introSign)}</div>` : ''}
        </div>`
      )
    );
  }

  // 3. FAMILY LINEAGE TREE PAGES — PLACED RIGHT AFTER INTRODUCTION & CUT CLEANLY BY GENERATION!
  if (checked.has('tree') && allSortedHouseholds.length) {
    const maxLevel = Math.max(...allSortedHouseholds.map((h) => Number(h.generation) || 1));
    const parentLevelsToRender = [];

    if (!targetGenLevel) {
      for (let pLvl = 1; pLvl < maxLevel; pLvl++) parentLevelsToRender.push(pLvl);
    } else if (targetGenLevel === 1) {
      if (maxLevel >= 2) parentLevelsToRender.push(1);
    } else {
      parentLevelsToRender.push(targetGenLevel - 1);
    }

    let renderedAnyPedigree = false;

    parentLevelsToRender.forEach((pLvl) => {
      const childLvl = pLvl + 1;
      const parentsAtLevel = allSortedHouseholds.filter((h) => (Number(h.generation) || 1) === pLvl);
      const stepUnits = [];

      parentsAtLevel.forEach((pHh) => {
        const directKids = allSortedHouseholds.filter((c) => c.parentHouseholdId === pHh.id);
        if (!directKids.length) return;
        const perPage = 6; // 3 columns x 2 rows = 6 big, full-size cards per page (8–12 kids = 2 crisp pages!)
        const totalParts = Math.ceil(directKids.length / perPage);
        for (let i = 0; i < directKids.length; i += perPage) {
          stepUnits.push({
            parentHh: pHh,
            slice: directKids.slice(i, i + perPage),
            partIdx: Math.floor(i / perPage),
            totalParts,
            isCompactSingleRow: directKids.length <= 3 && totalParts === 1
          });
        }
      });

      // Pack up to two 1-row (1–3 child households) sub-branches onto 1 sheet so pages aren't half empty!
      let idx = 0;
      while (idx < stepUnits.length) {
        const cur = stepUnits[idx];
        const next = stepUnits[idx + 1];
        const canPair = cur.isCompactSingleRow && next && next.isCompactSingleRow;

        const stepOverline = `${ordinalGen(pLvl)} &rarr; ${ordinalGen(childLvl)}`;
        const blocksHtml = canPair
          ? renderPedigreeParentBlockHtml(cur.parentHh, cur.slice, cur.partIdx, cur.totalParts) +
            renderPedigreeParentBlockHtml(next.parentHh, next.slice, next.partIdx, next.totalParts)
          : renderPedigreeParentBlockHtml(cur.parentHh, cur.slice, cur.partIdx, cur.totalParts);

        const sheetHeading = canPair
          ? `${ordinalGen(childLvl)} Family Branches`
          : pLvl === 1
            ? `Founding Root &amp; ${ordinalGen(childLvl)}`
            : `${escapeHtml(cur.parentHh.householdName)} Branch`;

        sheets.push(
          wrapSheet(
            `
            <div class="ks-page-header">
              <span class="ks-script-overline">${stepOverline} &middot; Lineage Tree</span>
              <h2>${sheetHeading}</h2>
              <p>Ordered by direct family branch &amp; birth order</p>
            </div>
            <div class="ks-pedigree-page">
              ${blocksHtml}
            </div>
          `,
            `${familyTitle} · ${ordinalGen(pLvl)} to ${ordinalGen(childLvl)} Lineage`
          )
        );

        renderedAnyPedigree = true;
        idx += canPair ? 2 : 1;
      }
    });

    // Fallback when only a single Root household exists with 0 child households yet
    if (!renderedAnyPedigree && scopedHouseholds.length) {
      const solo = scopedHouseholds[0];
      sheets.push(
        wrapSheet(
          `
          <div class="ks-page-header">
            <span class="ks-script-overline">Founding Lineage</span>
            <h2>Family Lineage Tree</h2>
            <p>${escapeHtml(solo.householdName)}</p>
          </div>
          <div class="ks-pedigree-page">
            ${renderPedigreeParentBlockHtml(solo, [], 0, 1).replace(/<div class="ks-ped-connector">[\s\S]*$/, '</div>')}
          </div>
        `,
          `${familyTitle} · Family Lineage Tree`
        )
      );
    }
  }

  // 4. WHOLE-PAGE HOUSEHOLD EDITORIAL PROFILES (SORTED BY GENERATION & DIRECT DESCENDANT FAMILY LINE!)
  if ((checked.has('households') || checked.has('hh-galleries')) && scopedHouseholds.length) {
    const hhTapes = ['tape-gold', 'tape-sage', 'tape-rose', 'tape-kraft'];
    scopedHouseholds.forEach((hh) => {
      const parentHh = hh.parentHouseholdId ? getHousehold(hh.parentHouseholdId) : null;
      const grandParentHh = parentHh?.parentHouseholdId ? getHousehold(parentHh.parentHouseholdId) : null;
      const spouses = getSpouses(hh);
      const kids = hh.children || [];
      const cameos = getHouseholdAdultCameos(hh);
      const unionGroups = groupChildrenByUnion(kids);
      const newbornCount = kids.filter((c) => c.status === 'newborn').length;

      const portraitMarkup = hh.familyPortrait
        ? `<div class="ks-group-portrait-frame">
            <img src="${hh.familyPortrait}" alt="${escapeHtml(hh.householdName)}" />
          </div>`
        : `<div class="ks-cameos-showcase">
            ${cameos
              .map(
                (c) => `<div class="ks-cameo-card ${c.status === 'deceased' ? 'is-deceased' : ''}">
                  <div class="ks-cameo-ring"><img src="${c.src}" alt="${escapeHtml(c.name)}" /></div>
                  <div class="ks-cameo-name">${escapeHtml(c.name)}</div>
                  <div class="ks-cameo-role">${escapeHtml(c.role)}</div>
                  ${c.status === 'deceased' ? `<div class="ks-cameo-mem">&dagger; In Loving Memory</div>` : ''}
                </div>`
              )
              .join('')}
          </div>`;

      const headInfoText = `${escapeHtml(hh.head?.name || '—')}${hh.head?.status === 'deceased' ? ' <em>(In Memory)</em>' : ''}`;
      const spousesInfoText = spouses.length
        ? spouses
            .map(
              (sp) =>
                `${escapeHtml(sp.name)}${sp.role && sp.role !== 'Partner' ? ` (${escapeHtml(sp.role)})` : ''}${sp.status === 'deceased' ? ' <em>(In Memory)</em>' : ''}`
            )
            .join('<br/>')
        : '—';

      const childrenRegisterHtml = kids.length
        ? `<div class="ks-children-directory">
            ${unionGroups
              .map(
                (grp) => `<div class="ks-union-group">
                  <div class="ks-kids-title">&#10022; ${escapeHtml(grp.label || `Children & Descendants (${kids.length})`)} &#10022;</div>
                  <div class="ks-register-grid">
                    ${grp.items
                      .map((c, i) => {
                        const stHtml =
                          c.status === 'newborn'
                            ? `<span class="ks-reg-status is-newborn">&#10024; Newborn</span>`
                            : c.status === 'deceased'
                              ? `<span class="ks-reg-status">&dagger; In Memory</span>`
                              : `<span class="ks-reg-status">Living</span>`;
                        return `<div class="ks-register-row">
                          <span class="ks-reg-name"><span class="ks-kid-num">${String(i + 1).padStart(2, '0')}.</span> ${escapeHtml(c.name)}</span>
                          ${stHtml}
                        </div>`;
                      })
                      .join('')}
                  </div>
                </div>`
              )
              .join('')}
          </div>`
        : `<div class="ks-profile-note">No children recorded in this household yet.</div>`;

      const lineageSubtitle = parentHh
        ? `Direct Descendant of ${escapeHtml(parentHh.householdName)}${
            grandParentHh && (Number(hh.generation) || 1) >= 4
              ? ` (${escapeHtml(grandParentHh.householdName)} Branch)`
              : ''
          }`
        : 'Founding Ancestral Root Household';

      if (checked.has('households')) {
        const densityClass =
          kids.length >= 11 ? 'density-compact' : kids.length >= 7 ? 'density-medium' : '';
        sheets.push(
          wrapSheet(
            `<div class="ks-fullpage-profile ${densityClass}">
              <div class="ks-profile-masthead">
                ${ornamentSvg}
                <div><span class="ks-gen-chapter-pill">${ordinalGen(Number(hh.generation) || 1)} &middot; Household Profile</span></div>
                <h2 class="ks-profile-title">${escapeHtml(hh.householdName)}</h2>
                <div class="ks-hh-origin-branch">${lineageSubtitle}</div>
              </div>

              ${portraitMarkup}

              <div class="ks-info-ledger">
                <div class="ks-ledger-item">
                  <span class="ks-ledger-label">Head of Household</span>
                  <span class="ks-ledger-value">${headInfoText}</span>
                </div>
                <div class="ks-ledger-item">
                  <span class="ks-ledger-label">${spouses.length > 1 ? 'Spouses / Unions' : 'Spouse / Partner'}</span>
                  <span class="ks-ledger-value">${spousesInfoText}</span>
                </div>
                <div class="ks-ledger-item">
                  <span class="ks-ledger-label">Home Address</span>
                  <span class="ks-ledger-value">${hh.address ? escapeHtml(hh.address) : '—'}</span>
                </div>
                <div class="ks-ledger-item">
                  <span class="ks-ledger-label">Telephone / Contact</span>
                  <span class="ks-ledger-value">${hh.phone ? escapeHtml(hh.phone) : '—'}</span>
                </div>
                <div class="ks-ledger-item span-full">
                  <span class="ks-ledger-label">Household Summary</span>
                  <span class="ks-ledger-value">${ordinalGen(Number(hh.generation) || 1)} &bull; ${kids.length} ${kids.length === 1 ? 'Child' : 'Children'}${newbornCount ? ` &bull; ${newbornCount} Newborn${newbornCount > 1 ? 's' : ''}` : ''}${hh.note ? ` &bull; ${escapeHtml(hh.note)}` : ''}</span>
                </div>
              </div>

              ${childrenRegisterHtml}
            </div>`,
            `${hh.householdName} · ${ordinalGen(Number(hh.generation) || 1)}`
          )
        );
      }

      // Optional Personal Household Scrapbook Gallery (1–8 photos -> 1 or 2 pages right after their household profile!)
      const hhGallery = toArraySafe(hh.gallery).filter((p) => p && p.src).slice(0, MAX_HH_GALLERY);
      if (checked.has('hh-galleries') && hhGallery.length) {
        const totalHhSpreads = Math.ceil(hhGallery.length / 4);
        for (let gi = 0; gi < hhGallery.length; gi += 4) {
          const gSlice = hhGallery.slice(gi, gi + 4);
          const spreadNum = Math.floor(gi / 4) + 1;
          sheets.push(
            wrapSheet(
              `
              <div class="ks-page-header">
                <span class="ks-script-overline">${ordinalGen(Number(hh.generation) || 1)} &middot; Household Memories</span>
                <h2>${escapeHtml(hh.householdName)}</h2>
                <p>Personal household snapshots &amp; cherished moments${totalHhSpreads > 1 ? ` (${spreadNum} of ${totalHhSpreads})` : ''}</p>
              </div>
              <div class="ks-scrapbook-grid count-${gSlice.length}">
                ${gSlice
                  .map(
                    (ph, idx) => `<figure class="ks-polaroid-large">
                      <span class="sb-tape ${hhTapes[(gi + idx) % hhTapes.length]}" aria-hidden="true"></span>
                      <img src="${ph.src}" alt="${escapeHtml(ph.caption || hh.householdName)}" />
                      ${ph.caption ? `<figcaption class="ks-polaroid-caption">${escapeHtml(ph.caption)}</figcaption>` : ''}
                      ${ph.year ? `<span class="ks-polaroid-year">${escapeHtml(ph.year)}</span>` : ''}
                    </figure>`
                  )
                  .join('')}
              </div>
              `,
              `${hh.householdName} · Household Gallery`
            )
          );
        }
      }
    });
  }

  // 5. GENERAL FAMILY SCRAPBOOK GALLERY SPREADS AT THE END OF THE EXPORTED BOOK
  if (checked.has('gallery') && !targetGenLevel && (photos || []).length) {
    const tapes = ['tape-gold', 'tape-sage', 'tape-rose', 'tape-kraft'];
    const totalGenSpreads = Math.ceil(photos.length / 4);
    for (let i = 0; i < photos.length; i += 4) {
      const slice = photos.slice(i, i + 4);
      const genSpreadNum = Math.floor(i / 4) + 1;
      sheets.push(
        wrapSheet(
          `
          <div class="ks-page-header">
            <span class="ks-script-overline">Shared Clan Memories</span>
            <h2>General Family Scrapbook Gallery</h2>
            <p>Reunions, gatherings, and treasured moments together${totalGenSpreads > 1 ? ` (${genSpreadNum} of ${totalGenSpreads})` : ''}</p>
          </div>
          <div class="ks-scrapbook-grid count-${slice.length}">
            ${slice
              .map(
                (ph, idx) => `<figure class="ks-polaroid-large">
                  <span class="sb-tape ${tapes[(i + idx) % tapes.length]}" aria-hidden="true"></span>
                  <img src="${ph.src}" alt="${escapeHtml(ph.caption || 'Family memory')}" />
                  ${ph.caption ? `<figcaption class="ks-polaroid-caption">${escapeHtml(ph.caption)}</figcaption>` : ''}
                  ${ph.year ? `<span class="ks-polaroid-year">${escapeHtml(ph.year)}</span>` : ''}
                </figure>`
              )
              .join('')}
          </div>
        `,
          'General Family Scrapbook Gallery'
        )
      );
    }
  }

  if (!sheets.length) {
    sheets.push(wrapSheet(`<div class="ks-cover-center"><p>Select at least one section above to preview your Keepsake Album.</p></div>`));
  }

  return `<div class="keepsake-book theme-${escapeHtml(theme)}">${sheets.join('')}</div>`;
}

function mergeIncomingJson(incoming, recordUndo = true) {
  let added = 0, updated = 0, photos = 0;
  const nowIso = new Date().toISOString();
  if (recordUndo) pushUndo();

  if (incoming.origin?.familyName) {
    state.data.origin = {
      ...state.data.origin,
      ...incoming.origin,
      updatedAt: recordUndo ? nowIso : incoming.origin.updatedAt || state.data.origin.updatedAt || ''
    };
  }

  const incomingHouseholds = toArraySafe(incoming.households);
  if (incomingHouseholds.length) {
    const byId = new Map(state.data.households.map((h) => [h.id, h]));
    const idRemap = new Map();

    incomingHouseholds.forEach((inc) => {
      if (!inc?.householdName || hasSpam(inc.householdName, inc.head?.name, inc.note)) return;
      if (recordUndo && inc.id && state.data.meta?.deletedIds) {
        delete state.data.meta.deletedIds[inc.id];
      }

      if (byId.has(inc.id)) {
        Object.assign(byId.get(inc.id), inc, recordUndo ? { updatedAt: nowIso } : {});
        updated++;
        return;
      }

      const incSpouses = getSpouses(inc);
      const dup = findDuplicateHousehold({
        householdName: inc.householdName,
        headName: inc.head?.name,
        spouseNames: incSpouses.map((s) => s.name)
      })[0];

      if (dup) {
        idRemap.set(inc.id, dup.id);
        if (!dup.address && inc.address) dup.address = inc.address;
        if (!dup.phone && inc.phone) dup.phone = inc.phone;
        if (!dup.familyPortrait && inc.familyPortrait) dup.familyPortrait = inc.familyPortrait;
        if (!dup.head?.photo && inc.head?.photo) dup.head.photo = inc.head.photo;
        if (inc.head?.status === 'deceased') dup.head.status = 'deceased';
        dup.spouses = getSpouses(dup);
        const existingSpMap = new Map(dup.spouses.map((s) => [normKey(s.name), s]));
        incSpouses.forEach((isp) => {
          const sk = normKey(isp.name);
          if (existingSpMap.has(sk)) {
            existingSpMap.get(sk).status = isp.status;
            if (!existingSpMap.get(sk).photo && isp.photo) existingSpMap.get(sk).photo = isp.photo;
          } else {
            dup.spouses.push(isp);
          }
        });
        const existingKids = new Map((dup.children || []).map((c) => [normKey(c.name), c]));
        toArraySafe(inc.children).forEach((ic) => {
          const k = normKey(ic.name);
          if (existingKids.has(k)) existingKids.get(k).status = ic.status;
          else dup.children.push(ic);
        });
        if (recordUndo) dup.updatedAt = nowIso;
        updated++;
      } else {
        const cleanInc = {
          ...inc,
          spouses: incSpouses,
          children: toArraySafe(inc.children),
          updatedAt: recordUndo ? nowIso : inc.updatedAt || nowIso
        };
        state.data.households.push(cleanInc);
        byId.set(cleanInc.id, cleanInc);
        added++;
      }
    });

    if (idRemap.size) {
      state.data.households.forEach((h) => {
        if (h.parentHouseholdId && idRemap.has(h.parentHouseholdId)) {
          h.parentHouseholdId = idRemap.get(h.parentHouseholdId);
        }
      });
    }
  }

  const seenFp = new Set((state.data.photos || []).map((p) => photoFingerprint(p.src)));
  toArraySafe(incoming.photos).forEach((ph) => {
    const fp = photoFingerprint(ph.src);
    if (!seenFp.has(fp)) {
      if (recordUndo && ph.id && state.data.meta?.deletedIds) {
        delete state.data.meta.deletedIds[ph.id];
      }
      state.data.photos.push(ph);
      seenFp.add(fp);
      photos++;
    }
  });

  return { added, updated, photos };
}

function showToast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.getElementById('toastWrap').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}
