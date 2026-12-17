/**
 * ESP. Actu Lyon — serveur de l'outil interne (Google Apps Script)
 *
 * Script LIÉ au Google Sheet « Actu Lyon – Base éditoriale » (Extensions → Apps Script).
 * L'interface de l'outil est publiée sur GitHub Pages (admin/index.html). Elle appelle ce
 * script (doPost) avec le jeton de connexion Google de la personne : le script vérifie ce
 * jeton, contrôle que l'adresse fait partie des accès autorisés, puis lit ou écrit le Sheet
 * et le dossier Drive des médias EN SON PROPRE NOM (les personnes n'ont pas besoin d'accès
 * au Sheet). Il publie aussi l'écran TV sur GitHub (data/*.json, media/*).
 *
 * Rôles :
 *   admin        tout, y compris réglages, jeton GitHub et gestion des accès
 *   editeur      tous les contenus, éditions, temps forts, flashs, publication
 *   contributeur propose des contenus (statut Brouillon ou À traiter), commente, envoie des médias
 * La personne propriétaire du script est toujours admin.
 *
 * Réglages (Propriétés du script ; la plupart se changent depuis l'onglet « Diffusion TV ») :
 *   GITHUB_REPO compte/depot · GITHUB_BRANCH main · GITHUB_TOKEN jeton (Contents: read & write)
 *   TV_URL, ADMIN_URL · DRIVE_FOLDER_ID (sinon dossier « Images Actu Lyon »)
 *   ACCESS        accès autorisés, gérés depuis l'outil (Diffusion TV → Accès)
 */

/** Identifiant client OAuth « Application Web » (Google Cloud), le même que dans admin/config.js. */
const GOOGLE_CLIENT_ID = '284584528626-nsp94ifn8gqdnaghtik99c34i0o2sb79.apps.googleusercontent.com';

/** Publication GitHub (compte maxime-esdlyon, dépôt esp-actu-lyon) : valeurs posées par setup() si elles sont vides. */
const DEFAULTS = {
  GITHUB_REPO: "maxime-esdlyon/esp-actu-lyon",
  GITHUB_BRANCH: "main",
  TV_URL: "https://maxime-esdlyon.github.io/esp-actu-lyon/tv/",
  ADMIN_URL: "https://maxime-esdlyon.github.io/esp-actu-lyon/admin/"
};

/** Accès créés au premier lancement de setup() (modifiables ensuite depuis l'outil). */
const INITIAL_ACCESS = {
  'vchiapello@espub.org': 'admin',
  'mbouquet-cognasse@espub.org': 'admin',
  'vchiapello@esp-esd.com': 'admin',
  'mbouquet-cognasse@esp-esd.com': 'admin'
};

const TABS = {
  items: 'Contenus', editions: 'Éditions', comments: 'Commentaires', tempsForts: 'Temps forts',
  flashes: 'Flash', categories: 'Catégories', team: 'Équipe', history: 'Historique'
};
// Colonnes attendues : les manquantes sont ajoutées en fin de ligne 1, sans toucher aux existantes.
const COLUMNS = {
  items: ['id', 'titre', 'accroche', 'resume_court', 'description', 'categorie', 'statut', 'priorite', 'support', 'image_id', 'source', 'lien_externe',
    'date_creation', 'date_publication', 'date_expiration', 'mots_cles', 'responsable', 'notes_internes', 'archive', 'semaine', 'edition_id', 'ordre',
    'modifie_le', 'modifie_par', 'date_evenement', 'rubrique_campus', 'format_tv', 'qr_tv', 'filtre_photo', 'galerie', 'photo_entiere', 'legende_qr', 'groupe_tv', 'blocs', 'nature', 'ou_trouver'],
  editions: ['id', 'titre', 'numero_semaine', 'date_debut', 'date_fin', 'texte_editorial', 'contenu_une_id', 'statut', 'contenus_ordonnes', 'cree_le', 'publie_le', 'modifie_le', 'modifie_par', 'magazine'],
  comments: ['id', 'contenu_id', 'auteur', 'texte', 'date'],
  tempsForts: ['id', 'titre', 'date_debut', 'date_fin', 'couleur', 'note', 'modifie_par', 'afficher_tv', 'modifie_le'],
  flashes: ['id', 'titre', 'message', 'niveau', 'duree_secondes', 'statut', 'debut', 'cree_le', 'modifie_par', 'fin', 'modifie_le', 'repetition'],
  categories: ['id', 'libelle', 'couleur', 'description'],
  team: ['initiales', 'nom', 'email', 'role'],
  history: ['date', 'par', 'email', 'onglet', 'id', 'action', 'titre', 'avant', 'apres']
};
const WRITABLE = ['items', 'editions', 'comments', 'tempsForts', 'flashes'];
const MEDIA_SHEET = '_Médias publiés';
const PROPS = PropertiesService.getScriptProperties();
const ROLES = ['contributeur', 'editeur', 'admin'];
const OPEN_STATUSES = ['brouillon', 'a traiter'];   // statuts qu'un·e contributeur·rice peut donner
const MAX_CELL = 45000;                             // une cellule Sheets contient 50 000 caractères au plus

/** Personne qui fait la requête en cours (définie par doPost après vérification du jeton). */
let CURRENT = null;

/* ------------------------------------------------------------------ */
/* Points d'entrée web                                                */
/* ------------------------------------------------------------------ */
function doGet() {
  const url = PROPS.getProperty('ADMIN_URL') || String(PROPS.getProperty('TV_URL') || '').replace(/tv\/?(index\.html)?$/, 'admin/');
  const html = '<!doctype html><meta charset="utf-8"><title>ESP. Actu Lyon</title>' +
    '<body style="font-family:Arial,sans-serif;background:#FBFAF6;color:#0E0E0E;display:grid;place-items:center;min-height:90vh">' +
    '<p>Ce lien est le serveur de l’outil interne. ' + (url ? '<a style="color:#D20014" target="_top" href="' + url.replace(/"/g, '') + '">Ouvrir l’outil ESP. Actu Lyon</a>' : 'Ouvre l’outil depuis son adresse GitHub Pages.') + '</p>';
  return HtmlService.createHtmlOutput(html).setTitle('ESP. Actu Lyon');
}

/** Toutes les actions de l'outil : { fn, args, token } en JSON, réponse { ok, data } ou { error, code }. */
function doPost(e) {
  let out;
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const route = ROUTES[req.fn];
    if (!route) throw httpError_(400, 'Action inconnue : ' + req.fn);
    CURRENT = authenticate_(req.token);
    if (ROLES.indexOf(CURRENT.role) < ROLES.indexOf(route.role)) {
      throw httpError_(403, 'Ton rôle (' + CURRENT.role + ') ne permet pas cette action.');
    }
    out = { ok: true, data: route.fn.apply(null, req.args || []) };
  } catch (err) {
    out = { error: String(err && err.message || err), code: err && err.code || 500 };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

const ROUTES = {
  load:    { role: 'contributeur', fn: () => apiLoad_() },
  rev:     { role: 'contributeur', fn: () => ({ rev: rev_() }) },
  save:    { role: 'contributeur', fn: (kind, obj, expected) => apiSave_(kind, obj, expected) },
  upload:  { role: 'contributeur', fn: (f) => apiUpload_(f) },
  suggest: { role: 'contributeur', fn: (url, title) => apiSuggest_(url, title) },
  history: { role: 'contributeur', fn: (kind, id) => apiHistory_(kind, id) },
  radar:   { role: 'contributeur', fn: (op, slug, id) => apiRadar_(op, slug, id) },
  remove:  { role: 'editeur',      fn: (kind, id) => apiRemove_(kind, id) },
  publish: { role: 'editeur',      fn: (what) => what === 'flash' ? publishFlash_() : publishAll_(displayName_()) },
  settings:{ role: 'admin',        fn: (s) => apiSettings_(s) },
  display: { role: 'editeur',      fn: (s) => apiDisplay_(s) },
  access:  { role: 'admin',        fn: (op, email, role) => apiAccess_(op, email, role) }
};

/** Déclencheur simple : toute modification faite directement dans le Sheet est signalée aux personnes connectées. */
function onEdit() { bumpRev_(); }

/* ------------------------------------------------------------------ */
/* Connexion Google et accès                                          */
/* ------------------------------------------------------------------ */
function httpError_(code, msg) { const e = new Error(msg); e.code = code; return e; }

/** Vérifie le jeton d'identité Google (signature contrôlée par Google, audience = notre client). */
function authenticate_(token) {
  if (!GOOGLE_CLIENT_ID) throw httpError_(500, 'GOOGLE_CLIENT_ID n’est pas renseigné dans Code.gs.');
  if (!token) throw httpError_(401, 'Connexion requise.');
  const cache = CacheService.getScriptCache();
  const key = 'idt_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
  let info = null;
  const hit = cache.get(key);
  if (hit) info = JSON.parse(hit);
  else {
    const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token), { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw httpError_(401, 'Session expirée, reconnecte-toi.');
    const t = JSON.parse(r.getContentText());
    const okIss = t.iss === 'accounts.google.com' || t.iss === 'https://accounts.google.com';
    if (t.aud !== GOOGLE_CLIENT_ID || !okIss || String(t.email_verified) !== 'true') throw httpError_(401, 'Jeton de connexion refusé.');
    info = { email: String(t.email).toLowerCase(), name: t.name || '', exp: Number(t.exp) };
    const ttl = Math.min(21600, Math.floor(info.exp - Date.now() / 1000));
    if (ttl > 30) cache.put(key, JSON.stringify(info), ttl);
  }
  if (info.exp * 1000 < Date.now()) throw httpError_(401, 'Session expirée, reconnecte-toi.');
  const role = roleOf_(info.email);
  if (!role) throw httpError_(403, 'Le compte ' + info.email + ' n’a pas accès à l’outil. Demande à un·e admin de t’ajouter.');
  return { email: info.email, name: info.name, role: role };
}

function ownerEmail_() { try { return (Session.getEffectiveUser().getEmail() || '').toLowerCase(); } catch (e) { return ''; } }
function accessMap_() { try { return JSON.parse(PROPS.getProperty('ACCESS') || '{}'); } catch (e) { return {}; } }
function roleOf_(email) {
  email = String(email || '').toLowerCase();
  if (email && email === ownerEmail_()) return 'admin';
  const r = accessMap_()[email];
  return ROLES.indexOf(r) >= 0 ? r : null;
}

/** Gestion des accès (admin) : op = list | set | remove. */
function apiAccess_(op, email, role) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const map = accessMap_();
    email = String(email || '').trim().toLowerCase();
    if (op === 'set' || op === 'remove') {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Adresse e-mail invalide.');
      if (email === ownerEmail_()) throw new Error('La personne propriétaire du script reste admin.');
    }
    if (op === 'set') {
      if (ROLES.indexOf(role) < 0) throw new Error('Rôle inconnu : ' + role);
      if (email === CURRENT.email && role !== 'admin') throw new Error('Tu ne peux pas retirer ton propre rôle admin.');
      map[email] = role;
      shareMedia_(email, true);
    } else if (op === 'remove') {
      if (email === CURRENT.email) throw new Error('Tu ne peux pas retirer ton propre accès.');
      delete map[email];
      shareMedia_(email, false);
    }
    if (op !== 'list') {
      PROPS.setProperty('ACCESS', JSON.stringify(map));
      logHistory_('acces', email, op === 'set' ? 'acces ' + role : 'acces retire', email, null, null);
    }
    return accessList_();
  } finally { lock.releaseLock(); }
}
function accessList_() {
  const map = accessMap_(), owner = ownerEmail_();
  const list = Object.keys(map).sort().map(e => ({ email: e, role: map[e] }));
  if (owner && !map[owner]) list.unshift({ email: owner, role: 'admin', owner: true });
  return list;
}
/** Les vignettes Drive ne s'affichent que si la personne peut voir le dossier des médias. */
function shareMedia_(email, on) {
  try { const f = mediaFolder_(); if (on) f.addViewer(email); else f.removeViewer(email); }
  catch (e) { console.warn('Partage du dossier médias impossible pour ' + email + ' : ' + e.message); }
}

/* ------------------------------------------------------------------ */
/* Lecture / écriture                                                 */
/* ------------------------------------------------------------------ */
function apiLoad_() {
  const ss = SpreadsheetApp.getActive();
  const db = {};
  Object.keys(TABS).filter(k => k !== 'history').forEach(k => { db[k] = readTab_(ss, k); });
  return { db: db, me: { email: CURRENT.email, name: displayName_(), role: CURRENT.role }, settings: publicSettings_(), rev: rev_(), media: mediaIndex_() };
}
/** Médias déjà copiés sur GitHub Pages (drive_id → chemin) : le magazine et la newsletter utilisent ces adresses publiques. */
function mediaIndex_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(MEDIA_SHEET), m = {};
  if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(r => { if (r[0] && r[1]) m[String(r[0])] = String(r[1]); });
  return m;
}

/** Un·e contributeur·rice ne crée ou ne modifie que des contenus encore en Brouillon / À traiter. */
function checkContributor_(kind, current, obj) {
  if (CURRENT.role !== 'contributeur') return;
  if (kind === 'comments') { if (current) throw httpError_(403, 'Un commentaire ne se modifie pas.'); return; }
  if (kind !== 'items') throw httpError_(403, 'Ton rôle (contributeur) permet seulement de proposer des contenus et de commenter.');
  if (current && OPEN_STATUSES.indexOf(norm_(current.statut)) < 0) throw httpError_(403, 'Ce contenu est déjà en cours de traitement : seul·e un·e éditeur·rice peut le modifier.');
  const st = obj.statut !== undefined ? obj.statut : (current ? current.statut : 'À traiter');
  if (OPEN_STATUSES.indexOf(norm_(st)) >= 0) return;
  throw httpError_(403, 'Ton rôle permet les statuts Brouillon ou À traiter ; un·e éditeur·rice fera la suite.');
}

function apiSave_(kind, obj, expected) {
  if (WRITABLE.indexOf(kind) < 0) throw new Error('Onglet non modifiable : ' + kind);
  if (!obj || !obj.id) throw new Error('Identifiant manquant.');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = sheet_(kind);
    const headers = headers_(sh);
    const idCol = headers.indexOf('id');
    const last = sh.getLastRow();
    const ids = last > 1 ? sh.getRange(2, idCol + 1, last - 1, 1).getDisplayValues().map(r => r[0]) : [];
    const pos = ids.indexOf(String(obj.id));
    let current = null, row;
    if (pos >= 0) {
      row = pos + 2;
      current = rowToObj_(headers, sh.getRange(row, 1, 1, headers.length).getValues()[0]);
      checkContributor_(kind, current, obj);
      if (expected && current.modifie_le && current.modifie_le !== expected) return { conflict: true, current: current };
    } else {
      checkContributor_(kind, null, obj);
      row = last + 1;
    }
    const merged = Object.assign({}, current || {}, obj);
    // La signature vient du compte connecté, pas du navigateur.
    if (kind === 'comments') { if (!current) merged.auteur = displayName_(); }
    else merged.modifie_par = displayName_();
    sh.getRange(row, 1, 1, headers.length).setValues([headers.map(h => cell_(merged[h]))]);
    logHistory_(kind, merged.id, current ? 'modification' : 'creation', merged.titre || merged.texte || '', current, merged);
    // Pas de SpreadsheetApp.flush() : il attend le recalcul de tout le classeur (formules externes comprises) en gardant le verrou.
    const res = { ok: true, obj: merged, rev: bumpRev_() };
    if (kind === 'flashes' && ghReady_()) {
      try { publishFlash_(); res.flashPublished = true; } catch (e) { res.flashError = String(e.message || e); }
    }
    return res;
  } finally { lock.releaseLock(); }
}

function apiRemove_(kind, id) {
  if (WRITABLE.indexOf(kind) < 0) throw new Error('Onglet non modifiable : ' + kind);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = sheet_(kind);
    const before = readTab_(SpreadsheetApp.getActive(), kind).find(o => o.id === String(id)) || null;
    deleteWhere_(sh, 'id', id);
    if (kind === 'items') deleteWhere_(sheet_('comments'), 'contenu_id', id);
    logHistory_(kind, id, 'suppression', before ? (before.titre || before.texte || '') : '', before, null);
    const rev = bumpRev_();
    if (kind === 'flashes' && ghReady_()) { try { publishFlash_(); } catch (e) { /* republication au prochain passage */ } }
    return { ok: true, rev: rev };
  } finally { lock.releaseLock(); }
}

function apiUpload_(f) {
  const okType = /^image\/(jpeg|png|webp|gif)$/.test(f.mime) || /^video\/(mp4|webm)$/.test(f.mime);
  if (!okType) throw new Error('Format non accepté (photos JPEG/PNG/WebP/GIF, vidéos MP4/WebM).');
  // Limite : 60 envois par personne et par heure
  const cache = CacheService.getScriptCache(), key = 'up_' + CURRENT.email;
  const n = Number(cache.get(key) || 0);
  if (n >= 60) throw httpError_(429, 'Trop d’envois en une heure : réessaie plus tard.');
  cache.put(key, String(n + 1), 3600);
  const bytes = Utilities.base64Decode(f.data);
  if (bytes.length > 20 * 1024 * 1024) throw new Error('Fichier trop lourd (20 Mo maximum).');
  const file = mediaFolder_().createFile(Utilities.newBlob(bytes, f.mime, String(f.name || 'media').slice(0, 120)));
  file.setDescription('Actu Lyon · envoyé par ' + displayName_() + ' (' + CURRENT.email + ') le ' + nowLocal_());
  return { id: file.getId() };
}

/**
 * Proposition de contenu à partir d'un lien (gratuit, sans IA payante) : lit la page (balises Open Graph,
 * description, données d'événement schema.org), en tire titre, accroche, texte, dates et source,
 * et copie l'image de partage de la page dans le dossier des médias. La personne relit avant d'enregistrer.
 */
function apiSuggest_(url, title) {
  url = String(url || '').trim(); title = String(title || '').trim();
  if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error('Indique un lien qui commence par https://');
  const cache = CacheService.getScriptCache(), key = 'sg_' + CURRENT.email, n = Number(cache.get(key) || 0);
  if (n >= 40) throw httpError_(429, 'Trop de générations en une heure : réessaie plus tard.');
  cache.put(key, String(n + 1), 3600);
  const UA = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.6' };
  let html = '';
  try {
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, headers: UA });
    if (r.getResponseCode() < 400 && /html/i.test(String(r.getHeaders()['Content-Type'] || r.getHeaders()['content-type'] || 'html'))) html = r.getContentText().slice(0, 800000);
  } catch (e) { html = ''; }
  const dec = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&rsquo;/g, '’').replace(/&lsquo;/g, '‘').replace(/&laquo;/g, '«').replace(/&raquo;/g, '»').replace(/&eacute;/g, 'é').replace(/&egrave;/g, 'è').replace(/&agrave;/g, 'à').replace(/&ccedil;/g, 'ç')
    .replace(/&#(\d+);/g, (m, c) => String.fromCharCode(+c)).replace(/&#x([0-9a-f]+);/gi, (m, c) => String.fromCharCode(parseInt(c, 16))).replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const meta = name => {
    const m = html.match(new RegExp('<meta[^>]+(?:property|name|itemprop)\\s*=\\s*["\']' + name + '["\'][^>]*>', 'i'));
    if (!m) return '';
    const c = m[0].match(/content\s*=\s*"([^"]*)"/i) || m[0].match(/content\s*=\s*'([^']*)'/i);
    return c ? dec(c[1]) : '';
  };
  // Données schema.org (JSON-LD) : on cherche un événement
  let ev = null;
  (html.match(/<script[^>]+application\/ld\+json[^>]*>[\s\S]*?<\/script>/gi) || []).forEach(s => {
    if (ev) return;
    try {
      const walk = o => { if (!o || ev) return; if (Array.isArray(o)) return o.forEach(walk); if (typeof o !== 'object') return;
        const t = [].concat(o['@type'] || []).join(' '); if (/Event/i.test(t) && o.startDate) { ev = o; return; } if (o['@graph']) walk(o['@graph']); };
      walk(JSON.parse(s.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '')));
    } catch (e) {}
  });
  const host = url.replace(/^https?:\/\/(www\.)?/i, '').split(/[\/?#]/)[0];
  const site = meta('og:site_name') || host;
  let t = title || meta('og:title') || meta('twitter:title') || (ev && dec(ev.name)) || dec((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
  if (!title) t = t.replace(new RegExp('\\s*[|–—-]\\s*' + site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i'), '').replace(/\s*\|\s*[^|]{2,40}$/, '').trim();
  const desc = meta('og:description') || meta('description') || meta('twitter:description') || (ev && dec(ev.description)) || '';
  // Paragraphes de la page (texte un peu long, hors menus et mentions)
  const paras = [];
  (html.replace(/<(script|style|nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi, ' ').match(/<p[^>]*>[\s\S]*?<\/p>/gi) || []).forEach(p => {
    const x = dec(p); if (x.length > 90 && x.length < 700 && /[.!?»"…)]$/.test(x) && !/cookie|newsletter|javascript|©|tous droits|abonnez|découvrir découvrir/i.test(x) && paras.indexOf(x) < 0 && paras.length < 3) paras.push(x);
  });
  const cut = (s, max) => { s = String(s || '').trim(); if (s.length <= max) return s; const c = s.slice(0, max); const i = Math.max(c.lastIndexOf('. '), c.lastIndexOf('! '), c.lastIndexOf('? ')); return i > max * 0.5 ? c.slice(0, i + 1) : c.replace(/\s+\S*$/, '') + '…'; };
  const firstSentences = s => cut(s, 160);
  const body = desc && paras.join(' ').indexOf(desc.slice(0, 40)) < 0 ? [desc].concat(paras) : (paras.length ? paras : [desc]);
  const day = v => { const m = String(v || '').match(/(\d{4})-(\d{2})-(\d{2})/); return m ? m[1] + '-' + m[2] + '-' + m[3] : ''; };
  // Dates : données d'événement de la page, sinon dates écrites en français dans le titre ou la description (« du 5 au 8 décembre 2026 »)
  const MOIS = { janvier: 1, fevrier: 2, février: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, août: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12, décembre: 12 };
  const p2 = n => (n < 10 ? '0' : '') + n;
  let start = ev ? day(ev.startDate) : '', end = ev ? day(ev.endDate) || start : '';
  if (!start) {
    const txt = (t + ' ' + desc).toLowerCase(), mo = '(janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)';
    let m = txt.match(new RegExp('(\\d{1,2})(?:er)?\\s*' + mo + '?\\s*(?:au|-|–|et)\\s*(\\d{1,2})(?:er)?\\s+' + mo + '\\s+(20\\d{2})'));
    if (m) { const y = +m[5], m2 = MOIS[m[4]], m1 = m[2] ? MOIS[m[2]] : m2; start = y + '-' + p2(m1) + '-' + p2(+m[1]); end = y + '-' + p2(m2) + '-' + p2(+m[3]); }
    else if ((m = txt.match(new RegExp('(\\d{1,2})(?:er)?\\s+' + mo + '\\s+(20\\d{2})')))) { start = end = m[3] + '-' + p2(MOIS[m[2]]) + '-' + p2(+m[1]); }
  }
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const all = (t + ' ' + desc + ' ' + url).toLowerCase();
  const cat = /esp-esd|ecole-du-digital|esp\.fr|esdlyon/.test(url) ? 'campus'
    : start || /agenda|événement|evenement|soirée|conférence|atelier|meetup|salon|journée|portes ouvertes|fête|spectacle|concert|event/.test(all) ? 'evenements' : 'culture';
  const where = ev && ev.location ? dec([].concat(ev.location)[0].name || '') : '';
  // Image de partage de la page, copiée dans Drive
  let imgUrl = meta('og:image') || meta('og:image:url') || meta('twitter:image') || meta('twitter:image:src') || (ev && [].concat(ev.image || [])[0]) || '';
  if (imgUrl && typeof imgUrl === 'object') imgUrl = imgUrl.url || '';
  imgUrl = String(imgUrl || '').trim();
  if (imgUrl && !/^https?:/i.test(imgUrl)) { const base = url.match(/^https?:\/\/[^\/]+/i)[0]; imgUrl = imgUrl.indexOf('//') === 0 ? 'https:' + imgUrl : base + (imgUrl[0] === '/' ? '' : '/') + imgUrl; }
  let imageId = '', imgNote = '';
  if (imgUrl) {
    try {
      const r = UrlFetchApp.fetch(imgUrl, { muteHttpExceptions: true, followRedirects: true, headers: UA });
      const blob = r.getBlob(), type = String(blob.getContentType() || '');
      if (r.getResponseCode() < 400 && /^image\/(jpeg|png|webp|gif)/.test(type) && blob.getBytes().length < 8 * 1024 * 1024) {
        const f = mediaFolder_().createFile(blob.setName(cut(t || host, 60) + ' - ' + host + '.' + (type.split('/')[1] || 'jpg').replace('jpeg', 'jpg')));
        f.setDescription('Actu Lyon · image de partage de ' + url + ' · récupérée par ' + displayName_() + ' le ' + nowLocal_());
        imageId = f.getId(); imgNote = 'Image reprise de la page source (' + host + ') : visuel de communication de l’événement, à remplacer si besoin.';
      }
    } catch (e) {}
  }
  if (!t && !desc && !paras.length) throw new Error('La page n’a pas pu être lue (site protégé ou lien privé). Remplis la fiche à la main.');
  return {
    titre: cut(t, 110), accroche: firstSentences(desc || paras[0] || ''), resume_court: cut(desc || paras[0] || '', 220),
    description: cut(body.filter(Boolean).join('\n\n'), 1200), source: site, lien_externe: url, image_id: imageId,
    categorie: cat, date_evenement: start, date_expiration: end && end >= today ? end : '', lieu: where,
    legende_qr: start ? 'Infos et inscription' : 'En savoir plus',
    notes: 'Contenu généré depuis ' + url + ' le ' + nowLocal_() + '. À relire avant de programmer.' + (imgNote ? '\n' + imgNote : '')
  };
}

/** Historique d'un élément, du plus récent au plus ancien (30 versions au plus). */
function apiHistory_(kind, id) {
  const sh = SpreadsheetApp.getActive().getSheetByName(TABS.history);
  if (!sh || sh.getLastRow() < 2) return [];
  const headers = headers_(sh);
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, headers.length).getValues();
  const iK = headers.indexOf('onglet'), iI = headers.indexOf('id');
  const out = [];
  for (let r = vals.length - 1; r >= 0 && out.length < 30; r--) {
    if (vals[r][iK] !== kind || String(vals[r][iI]) !== String(id)) continue;
    const o = rowToObj_(headers, vals[r]);
    ['avant', 'apres'].forEach(k => { try { o[k] = o[k] ? JSON.parse(o[k]) : null; } catch (e) { o[k] = null; } });
    out.push(o);
  }
  return out;
}

/** Une ligne par création, modification ou suppression, avec l'état avant et après. */
function logHistory_(kind, id, action, titre, before, after) {
  try {
    const sh = sheet_('history');
    const headers = headers_(sh);
    const j = o => { if (!o) return ''; const s = JSON.stringify(o); return s.length > MAX_CELL ? '' : s; };
    const row = { date: nowLocal_(), par: displayName_(), email: CURRENT ? CURRENT.email : '', onglet: kind, id: id, action: action, titre: String(titre || '').slice(0, 200), avant: j(before), apres: j(after) };
    sh.appendRow(headers.map(h => cell_(row[h])));
  } catch (e) { console.warn('Historique non écrit : ' + e.message); }
}

/** Réglages d'affichage de l'écran (éditeur·rices) : nombre d'infos par écran (1 à 3). Publiés dans content.json. */
function displaySettings_() {
  let d = {}; try { d = JSON.parse(PROPS.getProperty('TV_DISPLAY') || '{}'); } catch (e) { d = {}; }
  const n = parseInt(d.perSlide, 10);
  return { perSlide: n >= 1 && n <= 3 ? n : 3 };
}
function apiDisplay_(s) {
  const cur = displaySettings_();
  if (s && s.perSlide !== undefined) {
    const n = parseInt(s.perSlide, 10);
    if (!(n >= 1 && n <= 3)) throw new Error('Nombre d’infos par écran : entre 1 et 3.');
    cur.perSlide = n;
  }
  PROPS.setProperty('TV_DISPLAY', JSON.stringify(cur));
  logHistory_('reglages', 'affichage', 'modification', 'Infos par écran : ' + cur.perSlide, null, cur);
  return { ok: true, display: cur };
}

function apiSettings_(s) {
  if (s.tvUrl !== undefined) PROPS.setProperty('TV_URL', String(s.tvUrl).trim());
  if (s.adminUrl !== undefined) PROPS.setProperty('ADMIN_URL', String(s.adminUrl).trim());
  if (s.repo !== undefined) {
    if (s.repo && !/^[\w.-]+\/[\w.-]+$/.test(s.repo)) throw new Error('Dépôt attendu sous la forme compte/depot.');
    PROPS.setProperty('GITHUB_REPO', s.repo);
  }
  if (s.branch !== undefined) PROPS.setProperty('GITHUB_BRANCH', s.branch || 'main');
  if (s.token) PROPS.setProperty('GITHUB_TOKEN', s.token);
  if (s.autoPublish !== undefined) setAutoPublish_(!!s.autoPublish);
  return { ok: true, settings: publicSettings_() };
}

/* ------------------------------------------------------------------ */
/* Horoscope de la semaine (automatique, gratuit)                     */
/* ------------------------------------------------------------------ */
/* Chaque lundi, à la première publication (automatique toutes les 10 min
   ou bouton « Publier »), le script crée l'horoscope de la semaine s'il
   n'existe pas : statut Programmé, du lundi au dimanche.
   Style « horoscope de magazine étudiant » : une promesse, puis une chute
   drôle, sans emoji (« … demain », « sauf devant l'imprimante »), toujours
   bienveillante (≈ 50 caractères). Vie étudiante, rendus, stage, alternance.
   {j} = un jour de la semaine, {J} = le même avec une majuscule.
   Pour ne pas l'afficher une semaine : l'archiver (le supprimer le
   ferait recréer). On peut aussi le modifier librement dans l'outil. */
const SIGNES = ['Bélier', 'Taureau', 'Gémeaux', 'Cancer', 'Lion', 'Vierge', 'Balance', 'Scorpion', 'Sagittaire', 'Capricorne', 'Verseau', 'Poissons'];
const HORO_LIGNES = [
  'Ton rendu va briller, même envoyé à 23 h 59.',
  'Les astres prévoient 5 cafés et une idée de génie.',
  'Tu vas ouvrir tes fiches. Les lire, on verra.',
  'Les étoiles valident une sieste stratégique {j}.',
  'Ta meilleure idée viendra devant une pizza.',
  'Tu vas tout donner… dès la semaine prochaine.',
  'Ton ordi tiendra jusqu’au rendu. Croise les doigts.',
  'Un mail « urgent » arrive {j}. Il pouvait attendre.',
  'Le brief change {j}. Ton idée reste la bonne.',
  'Ta prez sera parfaite… à la 4e répétition.',
  'La chance est avec toi, sauf devant l’imprimante.',
  'Ton compte en banque te conseille une soirée pâtes.',
  'Un coup de foudre t’attend {j}… pour une typo.',
  'Ton export sera fini {j}. Enfin, presque.',
  'Ton post LinkedIn décolle. Ton tuteur like.',
  'Une idée géniale sous la douche. Note-la vite.',
  'Ton fichier final_v3_OK_def sauve la journée.',
  'Le tram sera à l’heure {j}. Profite, c’est rare.',
  'Une playlist parfaite va booster ton rendu.',
  'Ton moodboard plaît à tout le monde, même au client.',
  'Le réveil sonne. Les étoiles t’accordent 5 min.',
  'Ton travail de groupe avance… surtout grâce à toi.',
  'Ton A/B test a tranché : ton intuition gagne.',
  'Une pause s’impose {j}. Les astres insistent.',
  'Tu vas tout réussir, à commencer par le déjeuner.',
  'L’imprimante marche du premier coup. Un miracle.',
  'Ton planning est plein. Ton énergie aussi.',
  'Ton idée « nulle » de {j} est en fait géniale.',
  'Un croissant offert {j} va changer ta journée.',
  'Tu prends la parole {j}. Le jury est conquis.',
  'Ta meilleure photo sera celle prise par hasard.',
  'Le client veut « une petite modif ». Spoiler : non.',
  'Il pleut {j} ? Parfait pour boucler ce projet.',
  'Respire : le wifi revient dans 2 minutes.',
  'Ton taux d’engagement grimpe. Ton sommeil, moins.',
  'Ta semaine démarre doucement. Elle finit en beauté.',
  'Une bonne nouvelle arrive {j}. Une vraie.',
  'Ton crush va te répondre… après la réunion.',
  'Ta reco fait l’unanimité. Même toi, tu n’y croyais pas.',
  'Batterie à 2 %, rendu à 100 %. Tu gères.',
  'Tes pâtes du soir seront les meilleures du mois.',
  'Le bug de {j} se règle tout seul. Les astres veillent.',
  'Ta palette de couleurs va faire des jaloux.',
  'Ton avenir est brillant. Ta to-do list, moins.',
  'Tu boucles tout {j}. Personne ne sait comment.',
  'Le week-end arrive avant ta deadline. Ouf.',
  'Les étoiles t’adorent. Ton prof aussi, presque.',
  'Vendredi soir, canapé. Tu l’as bien mérité.'
];
const HORO_ACCROCHES = [
  'Les astres ont parlé (après trois cafés).',
  'Ton avenir en 12 signes, sans spoiler les partiels.',
  'Horoscope garanti 100 % sans fondement scientifique.',
  'Mercure est rétrograde, ton rendu non.',
  'La semaine vue par les étoiles et la machine à café.',
  'Ce que les planètes prévoient pour ton planning.'
];
const JOURS_SEM = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi'];
const MOIS_COURT = ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'];

function mondayOf_(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}
function ymd_(d) { return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd'); }
function frDay_(d) {
  const mois = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  return (d.getDate() === 1 ? '1er' : d.getDate()) + ' ' + mois[d.getMonth()];
}
/** « Horoscope · 30 nov au 6 déc » (« 7 au 13 déc » si le mois est le même). */
function horoTitle_(monday) {
  const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
  const day = d => (d.getDate() === 1 ? '1er' : String(d.getDate()));
  const a = day(monday) + (monday.getMonth() === sunday.getMonth() ? '' : ' ' + MOIS_COURT[monday.getMonth()]);
  return 'Horoscope · ' + a + ' au ' + day(sunday) + ' ' + MOIS_COURT[sunday.getMonth()];
}

/** Textes de la semaine : 12 lignes « Signe : texte », toutes différentes. */
function horoscopeText_(monday) {
  const w = Math.floor(monday.getTime() / (7 * 86400000));
  const n = HORO_LIGNES.length;
  return SIGNES.map((s, i) => {
    // 5 est premier avec 48 : en 4 semaines, chaque ligne sort une fois ; le bloc suivant est décalé.
    const t = HORO_LIGNES[((5 * (i + 12 * w) + 7 * Math.floor(w / 4)) % n + n) % n];
    const j = JOURS_SEM[((w + i * 3) % 5 + 5) % 5];
    return s + ' : ' + t.replace('{j}', j).replace('{J}', j.charAt(0).toUpperCase() + j.slice(1));
  }).join('\n');
}

/** Crée l'horoscope de la semaine en cours s'il n'existe pas encore. Renvoie true s'il a été créé. */
function ensureWeeklyHoroscope_(log) {
  const monday = mondayOf_(new Date());
  const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
  const mon = ymd_(monday), sun = ymd_(sunday), id = 'h-' + mon;
  const items = readTab_(SpreadsheetApp.getActive(), 'items');
  const exists = items.some(r => r.id === id || (norm_(r.categorie) === 'horoscope'
    && ['programme', 'publie'].indexOf(norm_(r.statut)) >= 0 && r.date_publication >= mon && r.date_publication <= sun));
  if (exists) return false;
  const w = Math.floor(monday.getTime() / (7 * 86400000));
  const obj = {
    id: id,
    titre: horoTitle_(monday),
    accroche: HORO_ACCROCHES[w % HORO_ACCROCHES.length],
    resume_court: 'L’horoscope des stagiaires et alternant·es, du lundi ' + frDay_(monday) + ' au dimanche ' + frDay_(sunday) + '.',
    description: horoscopeText_(monday),
    categorie: 'horoscope', statut: 'Programmé', priorite: 'Normale', support: 'NEWS + TV',
    source: 'Horoscope automatique Actu Lyon',
    date_creation: ymd_(new Date()), date_publication: mon, date_expiration: sun,
    mots_cles: 'horoscope, semaine', archive: 'NON',
    notes_internes: 'Créé automatiquement le lundi. Modifiable librement. Pour ne pas l’afficher : Archiver (une suppression le ferait recréer).',
    modifie_le: nowLocal_(), modifie_par: 'Horoscope automatique'
  };
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = sheet_('items'), headers = headers_(sh);
    sh.appendRow(headers.map(h => cell_(obj[h])));
    logHistory_('items', id, 'creation', obj.titre, null, obj);
    bumpRev_();
  } finally { lock.releaseLock(); }
  if (log) log.push('Horoscope de la semaine créé (' + mon + ').');
  return true;
}

/** À lancer à la main depuis l'éditeur pour tester : crée l'horoscope de la semaine et publie. */
function testHoroscope() { Logger.log(JSON.stringify(publishAll_('Test horoscope').log)); }

/* ------------------------------------------------------------------ */
/* Le radar ESP. de la semaine (articles de espub.org/actualites)     */
/* ------------------------------------------------------------------ */
const RADAR_URL = 'https://espub.org/actualites/';

/**
 * Lit la page du Radar (site Next.js, sans flux RSS) : les données des articles sont dans la page.
 * Renvoie [{ slug, url, date, coeur, titre, resume, image }] ; coeur = article « Notre sélection » (cœur sur le site).
 */
function radarArticles_() {
  const r = UrlFetchApp.fetch(RADAR_URL, { muteHttpExceptions: true, followRedirects: true,
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'fr-FR,fr;q=0.9' } });
  if (r.getResponseCode() >= 400) throw new Error('page du Radar indisponible (code ' + r.getResponseCode() + ')');
  const s = r.getContentText().replace(/\\"/g, '"');
  const un = x => { try { return JSON.parse('"' + x + '"'); } catch (e) { return x; } };
  const re = /"slug":"([^"]+)","highlighted":(true|false),"animate":(?:true|false),"publicationDate":"(\d{4}-\d{2}-\d{2})"/g;
  const seen = {}, out = [];
  let m;
  while ((m = re.exec(s))) {
    if (seen[m[1]]) continue;
    let seg = s.slice(m.index + 10, m.index + 8000);
    const next = seg.indexOf('"slug":"'); if (next > 0) seg = seg.slice(0, next);
    const fi = seg.indexOf('"featuredInfos":'); if (fi < 0) continue;
    seg = seg.slice(fi);
    const t = seg.match(/^"featuredInfos":\{"id":\d+,"title":"([^"]+)"/); if (!t) continue;
    const d = seg.match(/"text":"([^"]*)"/), img = seg.match(/"url":"(https:\/\/storage\.googleapis\.com\/[^"]+\.(?:jpe?g|png|webp))"/i);
    seen[m[1]] = 1;
    out.push({ slug: m[1], url: RADAR_URL + m[1], date: m[3], coeur: m[2] === 'true', titre: un(t[1]).trim(), resume: d ? un(d[1]).trim() : '', image: img ? img[1] : '' });
  }
  return out;
}

/**
 * Textes et image d'une fiche Radar à partir d'un article : titre et accroche raccourcis proprement,
 * image de l'article copiée dans le dossier Drive des médias.
 */
function radarFields_(a, id, log) {
  const cut = (x, max) => { x = String(x || '').trim(); if (x.length <= max) return x; const c = x.slice(0, max), i = c.lastIndexOf('. '); return i > max * 0.5 ? c.slice(0, i + 1) : c.replace(/\s+\S*$/, '') + '…'; };
  let imageId = '';
  if (a.image) {
    try {
      const res = UrlFetchApp.fetch(a.image, { muteHttpExceptions: true, followRedirects: true });
      const blob = res.getBlob(), type = String(blob.getContentType() || '');
      if (res.getResponseCode() < 400 && /^image\/(jpeg|png|webp)/.test(type) && blob.getBytes().length < 8 * 1024 * 1024) {
        const f = mediaFolder_().createFile(blob.setName(id + ' - Radar ESP - ' + a.titre.slice(0, 60) + '.' + type.split('/')[1].replace('jpeg', 'jpg')));
        f.setDescription('Actu Lyon · image de l’article ' + a.url + ' · récupérée automatiquement le ' + nowLocal_());
        imageId = f.getId();
      }
    } catch (e) { if (log) log.push('Radar : image non récupérée (' + (e.message || e) + ').'); }
  }
  return { titre: cut(a.titre, 110), accroche: cut(a.resume, 140), resume_court: cut(a.resume, 220), description: a.resume,
    image_id: imageId, lien_externe: a.url, mots_cles: 'radar, espub' + (a.coeur ? ', coup de cœur' : ''), date: a.date, coeur: a.coeur };
}

/**
 * « Changer d'article » dans la fiche d'un Radar.
 * list : articles récents de espub.org (60 jours), avec ceux déjà passés dans un autre contenu.
 * pick : prépare les champs de la fiche pour l'article choisi (rien n'est enregistré : on relit puis on enregistre).
 */
function apiRadar_(op, slug, id) {
  const list = radarArticles_().sort((x, y) => x.date < y.date ? 1 : x.date > y.date ? -1 : 0);
  if (op === 'list') {
    const since = ymd_(new Date(Date.now() - 60 * 86400000)), used = {};
    readTab_(SpreadsheetApp.getActive(), 'items').forEach(r => { if (r.id === id) return; const k = String(r.lien_externe || '').match(/espub\.org\/actualites\/([^\/?#]+)/); if (k) used[k[1]] = r.titre || 1; });
    return list.filter(x => x.date >= since).slice(0, 30).map(x => Object.assign({}, x, { deja: used[x.slug] ? String(used[x.slug]) : '' }));
  }
  if (op === 'pick') {
    const a = list.find(x => x.slug === slug);
    if (!a) throw new Error('Article introuvable sur espub.org (retiré du site ?).');
    return radarFields_(a, String(id || 'radar'), null);
  }
  throw new Error('Action Radar inconnue.');
}

/**
 * Chaque semaine, propose dans « À traiter » une slide « Le radar ESP. de la semaine » (catégorie radar) :
 * l'article avec cœur le plus récent pas encore proposé, sinon le plus récent tout court (14 derniers jours).
 * Le site est relu au plus toutes les 3 heures tant que la slide de la semaine n'existe pas.
 */
function ensureWeeklyRadar_(log) {
  const monday = mondayOf_(new Date()), sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
  const mon = ymd_(monday), id = 'radar-' + mon, today = ymd_(new Date());
  const items = readTab_(SpreadsheetApp.getActive(), 'items');
  if (items.some(r => r.id === id)) return false;
  if (Date.now() - Number(PROPS.getProperty('RADAR_CHECK') || 0) < 3 * 3600000) return false;
  PROPS.setProperty('RADAR_CHECK', String(Date.now()));
  const used = JSON.parse(PROPS.getProperty('RADAR_USED') || '{}');
  items.forEach(r => { const k = String(r.lien_externe || '').match(/espub\.org\/actualites\/([^\/?#]+)/); if (k) used[k[1]] = 1; });
  const since = ymd_(new Date(monday.getTime() - 14 * 86400000));
  const list = radarArticles_().filter(a => !used[a.slug] && a.date <= today && a.date >= since)
    .sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
  const a = list.filter(x => x.coeur)[0] || list[0];
  if (!a) { if (log) log.push('Radar : aucun nouvel article sur espub.org.'); return false; }
  const fx = radarFields_(a, id, log);
  const obj = {
    id: id, titre: fx.titre, accroche: fx.accroche, resume_court: fx.resume_court, description: fx.description,
    categorie: 'radar', statut: 'À traiter', priorite: 'Normale', support: 'NEWS + TV', image_id: fx.image_id,
    source: 'Le Radar ESP (espub.org)', lien_externe: a.url,
    date_creation: today, date_publication: today, date_expiration: ymd_(sunday),
    mots_cles: fx.mots_cles, archive: 'NON',
    qr_tv: 'OUI', legende_qr: 'Lire l’article sur espub.org', filtre_photo: 'NON', photo_entiere: 'NON',
    format_tv: 'Magazine', // mise en page proposée d'abord pour le Radar (modifiable dans la fiche ou la boucle)
    notes_internes: 'Proposé automatiquement depuis le Radar de l’ESP (article du ' + a.date + (a.coeur ? ', marqué d’un cœur' : ', aucun article avec cœur disponible') + ') : ' + a.url +
      '\nÀ relire puis passer en Programmé pour l’afficher. Pour ne pas l’afficher : Archiver (une suppression le ferait recréer).',
    modifie_le: nowLocal_(), modifie_par: 'Radar automatique'
  };
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = sheet_('items'), headers = headers_(sh);
    sh.appendRow(headers.map(h => cell_(obj[h])));
    logHistory_('items', id, 'creation', obj.titre, null, obj);
    bumpRev_();
  } finally { lock.releaseLock(); }
  used[a.slug] = 1; PROPS.setProperty('RADAR_USED', JSON.stringify(used));
  if (log) log.push('Radar de la semaine proposé : « ' + a.titre + ' ».');
  return true;
}

/** À lancer à la main depuis l'éditeur pour tester la lecture du Radar (n'écrit rien). */
function testRadar() { radarArticles_().slice(0, 8).forEach(a => Logger.log(a.date + (a.coeur ? ' ♥ ' : '   ') + a.titre + ' | ' + (a.image ? 'image' : 'sans image'))); }

/* ------------------------------------------------------------------ */
/* Publication vers GitHub                                            */
/* ------------------------------------------------------------------ */
function publishAll_(by) {
  const log = [];
  const lp = { at: nowLocal_(), by: by, ok: false };
  try {
    if (!ghReady_()) throw new Error('Dépôt GitHub ou jeton non configuré (Diffusion TV → Réglages).');
    advanceStatuses_(log);
    archiveExpired_(log);
    try { ensureWeeklyHoroscope_(log); } catch (e) { log.push('Horoscope non créé : ' + (e.message || e)); }
    try { ensureWeeklyRadar_(log); } catch (e) { log.push('Radar non créé : ' + (e.message || e)); }
    try { addProposalImages_(log); } catch (e) { log.push('Images non ajoutées : ' + (e.message || e)); }
    const db = loadDb_();
    const mediaMap = publishMedia_(db, log);
    const pub = buildPublic(db, { by: by, mediaUrl: (id) => mediaMap[id] ? '../' + mediaMap[id] : '', display: displaySettings_() });
    const c = putJsonIfChanged_('data/content.json', pub.content, 'HASH_CONTENT', 'Contenus de l’écran TV (' + by + ')');
    const f = putJsonIfChanged_('data/flash.json', pub.flash, 'HASH_FLASH', 'Flash Info (' + by + ')');
    log.push(c ? 'content.json publié (' + pub.content.items.length + ' contenus, ' + pub.content.tempsForts.length + ' temps forts).' : 'content.json inchangé.');
    log.push(f ? 'flash.json publié (' + pub.flash.flashes.length + ' flash).' : 'flash.json inchangé.');
    lp.ok = true; lp.unchanged = !c && !f;
  } catch (e) {
    lp.error = String(e.message || e); log.push('Erreur : ' + lp.error);
  }
  PROPS.setProperty('LAST_PUBLISH', JSON.stringify(lp));
  return { ok: lp.ok, unchanged: lp.unchanged, error: lp.error, lastPublish: lp, log: log };
}

function publishFlash_() {
  const db = { flashes: readTab_(SpreadsheetApp.getActive(), 'flashes') };
  const pub = buildPublic(db, { by: displayName_() });
  const changed = putJsonIfChanged_('data/flash.json', pub.flash, 'HASH_FLASH', 'Flash Info (' + displayName_() + ')');
  return { ok: true, unchanged: !changed, log: [changed ? 'flash.json publié.' : 'flash.json inchangé.'] };
}

/** Déclencheur toutes les 10 minutes (activé depuis les réglages). */
function autoPublish() {
  if (PROPS.getProperty('AUTO_PUBLISH') !== 'true') return;
  publishAll_('Publication automatique');
}

function setAutoPublish_(on) {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'autoPublish').forEach(t => ScriptApp.deleteTrigger(t));
  if (on) ScriptApp.newTrigger('autoPublish').timeBased().everyMinutes(10).create();
  PROPS.setProperty('AUTO_PUBLISH', on ? 'true' : 'false');
}

/** Un contenu « Programmé » dont la date est arrivée passe en « Publié » ; idem pour les éditions. */
/**
 * Images des propositions : quand les notes internes d'un contenu sans image contiennent le lien
 * d'une photo Unsplash (https://unsplash.com/photos/<id> ou /fr/photos/<titre>-<id>), le script la
 * télécharge (1600 px, lien de téléchargement public d'Unsplash, gratuit), la range dans le dossier
 * des médias, la relie au contenu et ajoute le crédit du photographe aux notes. Une photo payante
 * (Unsplash+) ou introuvable est ignorée ; le contenu n'est pas retenté.
 */
function addProposalImages_(log) {
  const sh = sheet_('items'), headers = headers_(sh);
  const last = sh.getLastRow(); if (last < 2) return;
  const iId = headers.indexOf('id'), iImg = headers.indexOf('image_id'), iN = headers.indexOf('notes_internes'), iA = headers.indexOf('archive');
  if (iImg < 0 || iN < 0) return;
  const vals = sh.getRange(2, 1, last - 1, headers.length).getValues();
  const tried = JSON.parse(PROPS.getProperty('IMG_TRIED') || '{}');
  const usedImg = JSON.parse(PROPS.getProperty('IMG_USED') || '{}'); // photos Openverse déjà prises (pas deux fois la même)
  let n = 0;
  for (let r = 0; r < vals.length && n < 6; r++) {
    const row = vals[r], id = String(row[iId] || ''), notes = String(row[iN] || '');
    if (!id || String(row[iImg] || '').trim() || tried[id] || norm_(row[iA]) === 'oui') continue;
    const m = notes.match(/unsplash\.com\/(?:[a-z]{2}\/)?photos\/([A-Za-z0-9_-]+)/);
    // Pas de photo précise, mais un lien de recherche (« Image suggérée : https://unsplash.com/fr/s/photos/film-camera ») :
    // Unsplash refuse les recherches automatiques, le script cherche donc sur Openverse (gratuit, sans clé)
    // une grande photo en paysage sous licence CC0 ou domaine public (aucun crédit obligatoire).
    const q = m ? null : notes.match(/unsplash\.com\/(?:[a-z]{2}\/)?s\/photos\/([A-Za-z0-9%_+.-]+)/);
    if (!m && !q) continue;
    tried[id] = 1;
    if (q) {
      try {
        const query = decodeURIComponent(q[1]).replace(/[-+_]/g, ' ').trim();
        const got = openverseImage_(query, usedImg);
        if (!got) { log.push('Aucune photo libre trouvée pour ' + id + ' (« ' + query + ' »).'); continue; }
        usedImg[got.key] = 1;
        const file = mediaFolder_().createFile(got.blob.setName(id + ' - ' + got.source + ' - ' + got.title.slice(0, 60) + '.jpg'));
        file.setDescription('Actu Lyon · ' + got.title + ' (' + got.source + ', ' + got.license + ') ' + got.page + ' · ajoutée automatiquement le ' + nowLocal_());
        row[iImg] = file.getId();
        row[iN] = notes + '\nImage : « ' + got.title + ' » (' + got.source + ', licence ' + got.license + ', libre de droits, sans crédit obligatoire) : ' + got.page;
        sh.getRange(r + 2, iImg + 1).setValue(row[iImg]);
        sh.getRange(r + 2, iN + 1).setValue(cell_(row[iN]));
        n++;
      } catch (e) { log.push('Image non ajoutée pour ' + id + ' : ' + (e.message || e)); }
      continue;
    }
    const pid = m[1].slice(-11); // les identifiants Unsplash font 11 caractères (le titre peut les précéder)
    try {
      const first = UrlFetchApp.fetch('https://unsplash.com/photos/' + pid + '/download?force=true&w=1600', { followRedirects: false, muteHttpExceptions: true });
      const loc = first.getHeaders()['Location'] || first.getHeaders()['location'];
      const res = loc ? UrlFetchApp.fetch(loc, { muteHttpExceptions: true }) : first;
      const type = String(res.getHeaders()['Content-Type'] || res.getHeaders()['content-type'] || '');
      if (res.getResponseCode() !== 200 || !/^image\/(jpeg|png|webp)/.test(type)) { log.push('Image Unsplash ' + pid + ' indisponible pour ' + id + '.'); continue; }
      const blob = res.getBlob(); if (blob.getBytes().length > 8 * 1024 * 1024) { log.push('Image trop lourde pour ' + id + '.'); continue; }
      const dl = String(loc || '').match(/[?&]dl=([a-z0-9-]+?)-[A-Za-z0-9_-]{11}-unsplash/);
      const who = dl ? dl[1].split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : '';
      const file = mediaFolder_().createFile(blob.setName(id + ' - Unsplash ' + pid + (who ? ' - ' + who : '') + '.jpg'));
      file.setDescription('Actu Lyon · photo Unsplash https://unsplash.com/photos/' + pid + (who ? ' de ' + who : '') + ' · ajoutée automatiquement le ' + nowLocal_());
      row[iImg] = file.getId();
      if (!/Image :/.test(notes)) row[iN] = notes + '\nImage : photo ' + (who ? 'de ' + who + ' ' : '') + 'sur Unsplash (licence Unsplash, gratuite, crédit apprécié) : https://unsplash.com/photos/' + pid;
      // Seules les deux cellules concernées sont écrites (les dates de la ligne restent intactes).
      sh.getRange(r + 2, iImg + 1).setValue(row[iImg]);
      sh.getRange(r + 2, iN + 1).setValue(cell_(row[iN]));
      n++;
    } catch (e) { log.push('Image non ajoutée pour ' + id + ' : ' + (e.message || e)); }
  }
  PROPS.setProperty('IMG_TRIED', JSON.stringify(tried));
  PROPS.setProperty('IMG_USED', JSON.stringify(usedImg));
  if (n) { log.push(n + ' image(s) de proposition ajoutée(s).'); bumpRev_(); }
}

/**
 * Cherche une photo libre sur Openverse (api.openverse.org, gratuit, sans clé) : licence CC0 ou domaine public,
 * format paysage, grande taille, contenu tout public. Préfère les banques d'images (rawpixel, StockSnap), puis
 * Wikimedia et Flickr. Renvoie { blob, key, title, source, license, page } ou null.
 */
function openverseImage_(query, used) {
  const url = 'https://api.openverse.org/v1/images/?q=' + encodeURIComponent(query) +
    '&license=cc0,pdm&aspect_ratio=wide&size=large&mature=false&page_size=20';
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { 'User-Agent': 'ESP-Actu-Lyon/1.0' } });
  if (res.getResponseCode() !== 200) return null;
  const rank = { rawpixel: 0, stocksnap: 1, wikimedia: 2, flickr: 3 };
  const list = (JSON.parse(res.getContentText()).results || [])
    .filter(r => r && r.url && !used[r.id] && (r.width || 0) >= 1000 && (r.width || 0) > (r.height || 0))
    .sort((a, b) => ((rank[a.source] ?? 9) - (rank[b.source] ?? 9)));
  for (let k = 0; k < Math.min(list.length, 6); k++) {
    const r = list[k];
    try {
      const img = UrlFetchApp.fetch(r.url, { muteHttpExceptions: true, followRedirects: true, headers: { 'User-Agent': 'ESP-Actu-Lyon/1.0' } });
      const type = String(img.getHeaders()['Content-Type'] || img.getHeaders()['content-type'] || '');
      if (img.getResponseCode() !== 200 || !/^image\/(jpeg|png|webp)/.test(type)) continue;
      const blob = img.getBlob(); if (blob.getBytes().length > 8 * 1024 * 1024 || blob.getBytes().length < 30000) continue;
      const title = String(r.title || query).replace(/<[^>]*>/g, '').replace(/^File:/, '').replace(/\.(jpe?g|png)$/i, '').trim();
      return { blob: blob, key: r.id, title: title || query, source: r.source || 'Openverse', license: r.license === 'pdm' ? 'domaine public' : 'CC0', page: r.foreign_landing_url || r.url };
    } catch (e) { /* photo suivante */ }
  }
  return null;
}

/** Archive les contenus dont la date d'expiration est passée (ils restent dans la base). */
function archiveExpired_(log) {
  const td = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const sh = sheet_('items'), headers = headers_(sh);
  const last = sh.getLastRow(); if (last < 2) return;
  const iA = headers.indexOf('archive'), iE = headers.indexOf('date_expiration'), iM = headers.indexOf('modifie_le'), iP = headers.indexOf('modifie_par');
  if (iA < 0 || iE < 0) return;
  const rng = sh.getRange(2, 1, last - 1, headers.length), vals = rng.getValues();
  let n = 0;
  vals.forEach(r => {
    const e = asText_(r[iE]);
    if (e && e < td && norm_(r[iA]) !== 'oui') { r[iA] = 'OUI'; if (iM >= 0) r[iM] = nowLocal_(); if (iP >= 0) r[iP] = 'Archivage automatique'; n++; }
  });
  if (n) { rng.setValues(vals); log.push(n + ' contenu(s) expiré(s) archivé(s).'); bumpRev_(); }
}

function advanceStatuses_(log) {
  const td = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const stamp = nowLocal_();
  [['items', 'Programmé', 'Publié', 'date_publication'], ['editions', 'Programmée', 'Publiée', 'date_debut']].forEach(([kind, from, to, dateCol]) => {
    const sh = sheet_(kind), headers = headers_(sh);
    const last = sh.getLastRow(); if (last < 2) return;
    const rng = sh.getRange(2, 1, last - 1, headers.length), vals = rng.getValues();
    const iS = headers.indexOf('statut'), iD = headers.indexOf(dateCol), iM = headers.indexOf('modifie_le'), iP = headers.indexOf('modifie_par');
    let n = 0;
    vals.forEach(r => {
      const d = asText_(r[iD]);
      if (norm_(r[iS]) === norm_(from) && d && d <= td) { r[iS] = to; if (iM >= 0) r[iM] = stamp; if (iP >= 0) r[iP] = 'Publication automatique'; n++; }
    });
    if (n) { rng.setValues(vals); log.push(n + ' ' + (kind === 'items' ? 'contenu(s)' : 'édition(s)') + ' passé(s) en « ' + to + ' ».'); bumpRev_(); }
  });
}

/** Copie dans le dépôt les médias Drive utilisés à l'écran (une seule fois par fichier). */
function publishMedia_(db, log) {
  const ids = {};
  const td = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  (db.items || []).filter(r => norm_(r.archive) !== 'oui' && ['programme', 'publie'].indexOf(norm_(r.statut)) >= 0 && (!r.date_expiration || r.date_expiration >= td))
    .forEach(r => {
      if (r.image_id && !/^(https?:|\.)/.test(r.image_id)) ids[r.image_id] = 1;
      String(r.galerie || '').split(';').forEach(x => { let id = x.split('|')[0].trim(); if (id.indexOf('v:') === 0) id = id.slice(2); if (id && !/^(https?:|\.)/.test(id)) ids[id] = 1; });
      try { (JSON.parse(String(r.blocs || '[]')) || []).forEach(b => { if (b && b.img && !/^(https?:|\.)/.test(b.img)) ids[b.img] = 1; }); } catch (e) {}
    });
  const ss = SpreadsheetApp.getActive();
  let msh = ss.getSheetByName(MEDIA_SHEET);
  if (!msh) { msh = ss.insertSheet(MEDIA_SHEET); msh.appendRow(['drive_id', 'chemin', 'publie_le']); msh.hideSheet(); }
  const known = {};
  if (msh.getLastRow() > 1) msh.getRange(2, 1, msh.getLastRow() - 1, 2).getValues().forEach(r => { known[r[0]] = r[1]; });
  const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm' };
  let added = 0;
  Object.keys(ids).forEach(id => {
    if (known[id]) return;
    try {
      const blob = DriveApp.getFileById(id).getBlob();
      const ext = EXT[blob.getContentType()] || 'bin';
      const path = 'media/' + id + '.' + ext;
      ghPut_(path, Utilities.base64Encode(blob.getBytes()), 'Média ' + id);
      msh.appendRow([id, path, nowLocal_()]);
      known[id] = path; added++;
    } catch (e) { log.push('Média ' + id + ' ignoré : ' + (e.message || e)); }
  });
  if (added) log.push(added + ' nouveau(x) média(s) envoyé(s).');
  return known;
}

function putJsonIfChanged_(path, obj, hashKey, message) {
  const stable = JSON.stringify(Object.assign({}, obj, { generatedAt: '', generatedBy: '' }));
  const hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, stable, Utilities.Charset.UTF_8));
  if (PROPS.getProperty(hashKey) === hash) return false;
  ghPut_(path, Utilities.base64Encode(JSON.stringify(obj, null, 1), Utilities.Charset.UTF_8), message);
  PROPS.setProperty(hashKey, hash);
  return true;
}

function ghReady_() { return !!(PROPS.getProperty('GITHUB_REPO') && PROPS.getProperty('GITHUB_TOKEN')); }

function ghPut_(path, base64, message) {
  const repo = PROPS.getProperty('GITHUB_REPO'), branch = PROPS.getProperty('GITHUB_BRANCH') || 'main';
  const url = 'https://api.github.com/repos/' + repo + '/contents/' + path.split('/').map(encodeURIComponent).join('/');
  const headers = { Authorization: 'Bearer ' + PROPS.getProperty('GITHUB_TOKEN'), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  const get = UrlFetchApp.fetch(url + '?ref=' + encodeURIComponent(branch), { headers: headers, muteHttpExceptions: true });
  let sha;
  if (get.getResponseCode() === 200) sha = JSON.parse(get.getContentText()).sha;
  else if (get.getResponseCode() !== 404) throw new Error('GitHub (lecture ' + path + ') : ' + get.getResponseCode() + ' ' + get.getContentText().slice(0, 200));
  const body = { message: message, content: base64, branch: branch };
  if (sha) body.sha = sha;
  const put = UrlFetchApp.fetch(url, { method: 'put', headers: headers, contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true });
  if (put.getResponseCode() >= 300) throw new Error('GitHub (écriture ' + path + ') : ' + put.getResponseCode() + ' ' + put.getContentText().slice(0, 200));
}

/* ------------------------------------------------------------------ */
/* Accès au Sheet                                                     */
/* ------------------------------------------------------------------ */
function sheet_(kind) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(TABS[kind]);
  if (!sh) { sh = ss.insertSheet(TABS[kind]); sh.appendRow(COLUMNS[kind]); }
  ensureColumns_(sh, COLUMNS[kind]);
  return sh;
}
function headers_(sh) { return sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0].map(h => String(h).trim()); }
function ensureColumns_(sh, cols) {
  if (sh.getLastColumn() === 0) { sh.appendRow(cols); return; }
  const h = headers_(sh);
  const missing = cols.filter(c => h.indexOf(c) < 0);
  if (missing.length) sh.getRange(1, h.length + 1, 1, missing.length).setValues([missing]);
}
function readTab_(ss, kind) {
  const sh = ss.getSheetByName(TABS[kind]);
  if (!sh || sh.getLastRow() < 2) return [];
  if (COLUMNS[kind] && WRITABLE.indexOf(kind) >= 0) ensureColumns_(sh, COLUMNS[kind]);
  const vals = sh.getDataRange().getValues();
  const headers = vals.shift().map(h => String(h).trim());
  return vals.filter(r => r.some(v => v !== '' && v !== null))
    .map(r => rowToObj_(headers, r))
    .filter(o => kind === 'team' || o.id);
}
function loadDb_() {
  const ss = SpreadsheetApp.getActive(), db = {};
  ['items', 'editions', 'tempsForts', 'flashes', 'categories'].forEach(k => { db[k] = readTab_(ss, k); });
  return db;
}
function rowToObj_(headers, r) { const o = {}; headers.forEach((h, i) => { if (h) o[h] = asText_(r[i]); }); return o; }
function asText_(v) {
  if (v instanceof Date) {
    const tz = Session.getScriptTimeZone();
    const hasTime = v.getHours() || v.getMinutes() || v.getSeconds();
    return Utilities.formatDate(v, tz, hasTime ? "yyyy-MM-dd'T'HH:mm:ss" : 'yyyy-MM-dd');
  }
  return v === null || v === undefined ? '' : String(v);
}
// Les textes sont écrits tels quels ; une valeur commençant par = + @ est neutralisée (pas de formule).
function cell_(v) { v = v === null || v === undefined ? '' : String(v); return /^[=+@]/.test(v) ? "'" + v : v; }
function deleteWhere_(sh, col, value) {
  const h = headers_(sh), i = h.indexOf(col), last = sh.getLastRow();
  if (i < 0 || last < 2) return;
  const vals = sh.getRange(2, i + 1, last - 1, 1).getDisplayValues();
  for (let r = vals.length - 1; r >= 0; r--) if (vals[r][0] === String(value)) sh.deleteRow(r + 2);
}
function mediaFolder_() {
  const id = PROPS.getProperty('DRIVE_FOLDER_ID');
  if (id) return DriveApp.getFolderById(id);
  const it = DriveApp.getFoldersByName('Images Actu Lyon');
  const folder = it.hasNext() ? it.next() : DriveApp.createFolder('Images Actu Lyon');
  PROPS.setProperty('DRIVE_FOLDER_ID', folder.getId());
  return folder;
}

/* ------------------------------------------------------------------ */
/* Divers                                                             */
/* ------------------------------------------------------------------ */
function rev_() { return Number(PROPS.getProperty('REV') || 1); }
function bumpRev_() { const n = rev_() + 1; PROPS.setProperty('REV', String(n)); return n; }
/** Nom affiché : celui de l'onglet Équipe pour cette adresse, sinon celui du compte Google. */
function displayName_() {
  if (!CURRENT) return 'Publication automatique';
  if (CURRENT.display) return CURRENT.display;
  const team = readTab_(SpreadsheetApp.getActive(), 'team');
  const t = team.find(p => p.email && p.email.toLowerCase() === CURRENT.email);
  CURRENT.display = t && t.nom ? t.nom : (CURRENT.name || CURRENT.email.split('@')[0]);
  return CURRENT.display;
}
function canAdmin_() { return !!CURRENT && CURRENT.role === 'admin'; }
function publicSettings_() {
  let lp = null; try { lp = JSON.parse(PROPS.getProperty('LAST_PUBLISH') || 'null'); } catch (e) { /* ignoré */ }
  const s = {
    mode: 'live', tvUrl: PROPS.getProperty('TV_URL') || '', adminUrl: PROPS.getProperty('ADMIN_URL') || '',
    repo: PROPS.getProperty('GITHUB_REPO') || '', branch: PROPS.getProperty('GITHUB_BRANCH') || 'main',
    tokenSet: !!PROPS.getProperty('GITHUB_TOKEN'), autoPublish: PROPS.getProperty('AUTO_PUBLISH') === 'true',
    lastPublish: lp, canAdmin: canAdmin_(), display: displaySettings_()
  };
  if (s.canAdmin) s.access = accessList_();
  return s;
}
function nowLocal_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm"); }
function norm_(s) { return String(s === null || s === undefined ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim(); }

/**
 * À lancer une fois depuis l'éditeur : vérifie les onglets, ajoute les colonnes manquantes,
 * crée l'onglet « Historique », repère le dossier des médias et crée les premiers accès.
 */
function setup() {
  WRITABLE.concat(['history']).forEach(k => sheet_(k));
  const hist = sheet_('history');
  if (!hist.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) {
    hist.protect().setDescription('Historique tenu par l’outil').setWarningOnly(true);
  }
  Object.keys(DEFAULTS).forEach(k => { if (!PROPS.getProperty(k)) PROPS.setProperty(k, DEFAULTS[k]); });
  mediaFolder_();
  if (!PROPS.getProperty('ACCESS')) {
    PROPS.setProperty('ACCESS', JSON.stringify(INITIAL_ACCESS));
    Object.keys(INITIAL_ACCESS).forEach(e => shareMedia_(e, true));
  }
  Logger.log('Onglets vérifiés. Dossier médias : ' + PROPS.getProperty('DRIVE_FOLDER_ID'));
  Logger.log('Accès : ' + JSON.stringify(accessList_()));
  if (!GOOGLE_CLIENT_ID) Logger.log('À FAIRE : renseigner GOOGLE_CLIENT_ID en haut de Code.gs.');
}

/* ------------------------------------------------------------------ */
/* Construction des fichiers publics — COPIE EXACTE de admin/index.html */
/* (ne pas modifier ici sans reporter la modification là-bas)         */
/* ------------------------------------------------------------------ */
function buildPublic(db, opt) {
  opt = opt || {};
  const N = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const Y = v => N(v) === 'oui';
  const p2 = n => String(n).padStart(2, '0');
  const now = opt.now || new Date();
  const td = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate());
  const nowDT = td + 'T' + p2(now.getHours()) + ':' + p2(now.getMinutes()) + ':00';
  const media = opt.mediaUrl || (id => id);
  const src = (id, kind) => !id ? '' : /^(https?:|data:|\.\.?\/)/.test(id) ? id : media(id, kind);
  const cats = (db.categories || []).filter(c => c.id).map(c => ({ id: String(c.id), label: c.libelle || c.id, color: c.couleur || '#F0EB1E' }));
  const catId = v => { const n = N(v); const c = cats.find(c => N(c.id) === n || N(c.label) === n); return c ? c.id : 'campus'; };
  const fmt = v => { const n = N(v); return n === 'seule' ? 'seule' : n.indexOf('group') === 0 ? 'groupe' : n.indexOf('plein') === 0 ? 'plein' : ['magazine', 'degrade', 'bandeau', 'affiche', 'cartes'].includes(n) ? n : ''; };
  const gal = c => String(c || '').split(';').map(x => x.trim()).filter(Boolean).map(x => {
    const i = x.indexOf('|'), id = (i < 0 ? x : x.slice(0, i)).trim(), cap = i < 0 ? '' : x.slice(i + 1).trim();
    const v = id.indexOf('v:') === 0;
    return { type: v ? 'video' : 'image', src: src(v ? id.slice(2) : id, v ? 'video' : 'image'), caption: cap };
  }).filter(g => g.src);
  const blk = c => { let a = []; try { a = JSON.parse(String(c || '[]')); } catch (e) { a = []; }
    return (Array.isArray(a) ? a : []).filter(b => b && String(b.t || '').trim()).slice(0, 3)
      .map(b => ({ title: String(b.t).trim(), text: String(b.x || ''), image: src(b.img, 'image'), link: String(b.l || '').trim(), kind: String(b.n || '').trim(), where: String(b.o || '').trim() })); };
  // Ordre défini par l'édition en cours (Publiée ou Programmée, dates couvrant aujourd'hui)
  const order = {};
  (db.editions || []).filter(e => ['publiee', 'programmee'].indexOf(N(e.statut)) >= 0 && (!e.date_debut || e.date_debut <= td) && (!e.date_fin || e.date_fin >= td))
    .forEach(e => String(e.contenus_ordonnes || '').split(';').map(s => s.trim()).filter(Boolean).forEach((id, k) => { if (!(id in order)) order[id] = k + 1; }));
  const only = opt.onlyIds ? new Set(opt.onlyIds) : null;
  const okSt = r => opt.anyStatus || ['programme', 'publie'].indexOf(N(r.statut)) >= 0;
  const okSup = r => { const s = N(r.support); return !s || s === 'tv' || s === 'news + tv'; };
  const items = (db.items || []).filter(r => r.id && (only ? only.has(r.id) : (!Y(r.archive) && okSt(r) && okSup(r) && (!r.date_expiration || r.date_expiration >= td))))
    .map(r => {
      const c = catId(r.categorie);
      const o = {
        id: r.id, title: r.titre || '', chapo: r.accroche || '', resume: r.resume_court || '', cat: c,
        prio: r.priorite || 'Normale', format: fmt(r.format_tv), qr: Y(r.qr_tv) && !!r.lien_externe, link: r.lien_externe || '',
        qrLabel: r.legende_qr || '', filter: Y(r.filtre_photo), fit: Y(r.photo_entiere), kind: r.nature || '', where: r.ou_trouver || '',
        image: src(r.image_id, 'image'), gallery: gal(r.galerie), blocks: blk(r.blocs),
        pub: only ? '' : (r.date_publication || ''), exp: only ? '' : (r.date_expiration || ''), evt: r.date_evenement || '',
        order: (r.id in order) ? String(order[r.id]) : String(r.ordre || ''),
        group: r.groupe_tv || ''
      };
      if (c === 'horoscope') o.text = r.description || '';
      return o;
    });
  const tempsForts = (db.tempsForts || []).filter(t => t.id && Y(t.afficher_tv) && t.date_debut && (t.date_fin || t.date_debut) >= td)
    .map(t => ({ id: t.id, title: t.titre || '', start: t.date_debut, end: t.date_fin || '', color: t.couleur || 'Rouge' }));
  // Flash répété chaque mois (colonne repetition = « Mensuel ») : mêmes jours et heures que son début et sa fin,
  // à partir du mois de son début (le 31 devient le dernier jour du mois). Dans le titre et le message,
  // {mois} = mois de l'affichage, {mois_precedent} = mois d'avant. On publie l'occurrence en cours et la suivante.
  const MO = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  const occ = f => {
    const re = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/, m = String(f.debut || '').match(re), mb = String(f.fin || '').match(re);
    if (!m || !mb) return [];
    const k0 = +m[1] * 12 + (+m[2] - 1), kb = +mb[1] * 12 + (+mb[2] - 1), gap = Math.max(0, kb - k0), cur = now.getFullYear() * 12 + now.getMonth();
    const day = (k, d) => { const y = Math.floor(k / 12), mo = k % 12; return y + '-' + p2(mo + 1) + '-' + p2(Math.min(d, new Date(y, mo + 1, 0).getDate())); };
    const sub = (s, k) => String(s || '').replace(/\{mois\}/g, MO[k % 12]).replace(/\{mois_precedent\}/g, MO[(k + 11) % 12]);
    const out = [];
    for (let k = Math.max(k0, cur - 1); k <= cur + 1 && out.length < 2; k++) {
      const st = day(k, +m[3]) + 'T' + (m[4] || '00:00') + ':00', en = day(k + gap, +mb[3]) + 'T' + (mb[4] || '23:59') + ':00';
      if (en > nowDT) out.push(Object.assign({}, f, { id: f.id + '-' + day(k, 1).slice(0, 7), titre: sub(f.titre, k), message: sub(f.message, k), debut: st, fin: en }));
    }
    return out;
  };
  const flashes = (db.flashes || []).reduce((l, f) => l.concat(N(f.repetition) === 'mensuel' && N(f.statut) === 'programme' ? occ(f) : [f]), [])
    .filter(f => f.id && N(f.statut) === 'programme' && (!f.fin || f.fin > nowDT))
    .map(f => ({ id: f.id, title: f.titre || '', message: f.message || '', level: f.niveau || 'Info', duration: parseInt(f.duree_secondes, 10) || 30, start: f.debut || '', end: f.fin || '' }));
  const stamp = new Date().toISOString();
  return {
    content: { version: 1, generatedAt: stamp, generatedBy: opt.by || '', categories: cats, items, tempsForts, display: opt.display || {} },
    flash: { version: 1, generatedAt: stamp, flashes }
  };
}
