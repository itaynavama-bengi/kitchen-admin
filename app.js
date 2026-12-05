/* =========================================================
   אפליקציית "ניהול המטבח של איתי" - הקוד הראשי (שלב 1: רעיונות ותובנות)
   ---------------------------------------------------------
   איך זה עובד, בקצרה:
   1. כל המידע של האפליקציה נמצא בקובץ אחד: data.json
   2. הקובץ הזה שמור במאגר פרטי ב-GitHub (מעין תיקייה בענן שרק לך יש גישה אליה).
   3. האפליקציה קוראת אותו כשהיא נפתחת, ושומרת אותו מחדש אחרי כל שינוי.
   4. עותק נשמר גם במכשיר עצמו, כך שאפשר לעבוד גם בלי אינטרנט.
   5. Claude קורא את אותו קובץ, ולכן כשפותחים שיחה איתו הוא רואה את מה שכתבת.
   ========================================================= */

'use strict';

// ---------- מצב האפליקציה (המשתנים המרכזיים) ----------
let S = null;               // כל הנתונים (התוכן של data.json)
let sha = null;             // "טביעת אצבע" של הגרסה האחרונה ב-GitHub - כדי לא לדרוס שינויים של אחרים
let pending = [];           // שינויים שעוד לא נשמרו ב-GitHub
let changeNotes = [];       // תיאור קצר של השינויים, לשמירה בהיסטוריה של GitHub
let syncing = false;
let syncTimer = null;
let syncState = 'local';    // local / ok / pending / error
let tab = 'home';           // המסך הנוכחי
let filter = 'waiting';     // סינון ברשימת הרעיונות: waiting / done / all
let sheetState = null;      // מה פתוח בחלון הקופץ (עריכת רעיון)
let recipeNames = [];       // שמות המתכונים באתר (להצעות בשדה "קשור למתכון")

const KEYS = { cfg: 'kadmin.cfg', cache: 'kadmin.cache', draft: 'kadmin.draft', recipes: 'kadmin.recipeNames' };
const SITE_RECIPES_URL = 'https://itaynavama-bengi.github.io/itays-kitechen/recipes.js';
const EDITOR_URL = 'https://itaynavama-bengi.github.io/itays-kitechen/editor.html';   // עורך המתכונים הקיים באתר

// סוגי הערות. ico = שם האייקון (מוגדרים ב-index.html), short = שם קצר לכפתור
const TYPES = {
  idea:    { ico: 'idea',    label: 'רעיון',          short: 'רעיון' },
  insight: { ico: 'insight', label: 'תובנה',          short: 'תובנה' },
  add:     { ico: 'add',     label: 'להוסיף לאתר',    short: 'להוסיף' },
  insta:   { ico: 'insta',   label: 'פוסט לאינסטגרם', short: 'אינסטגרם' },
};
// מצייר אייקון מתוך הספרייה שב-index.html
const ico = (name, cls) => `<svg class="i ${cls || ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

// קריאה וכתיבה לזיכרון של הדפדפן, בלי לקרוס אם הוא חסום
function lsGet(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* אין מה לעשות */ }
}

// פרטי החיבור ל-GitHub. המפתח (token) נשמר רק במכשיר הזה.
let cfg = Object.assign({ owner: 'itaynavama-bengi', repo: 'kitchen-data', path: 'data.json', branch: 'main', token: '' }, lsGet(KEYS.cfg, {}));
const hasRemote = () => !!(cfg.owner && cfg.repo && cfg.token);

// טיוטת רעיון שעוד לא נשמר - נשארת גם אם יוצאים מהמסך או סוגרים את האפליקציה
let draft = Object.assign({ type: 'idea', text: '', recipe: '' }, lsGet(KEYS.draft, {}));

// נתונים ריקים להתחלה
function emptyData() {
  return { rev: 1, journal: [], instagram: [] };
}

// =========================================================
// חלק 1: שמירה וטעינה מ-GitHub
// =========================================================

// GitHub שומר קבצים בקידוד base64. שתי הפונקציות האלה ממירות טקסט עברי הלוך וחזור.
function toBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function fromBase64(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function apiUrl() {
  return `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${cfg.path || 'data.json'}`;
}
function apiHeaders() {
  return { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json' };
}

// שגיאת GitHub עם מספר הסטטוס, והסבר בעברית
function httpError(status) {
  const e = new Error('GitHub החזיר שגיאה ' + status);
  e.status = status;
  return e;
}
function friendly(e) {
  if (e.status === 401) return 'המפתח לא תקין או שפג תוקפו';
  if (e.status === 403) return 'למפתח אין הרשאה מתאימה';
  if (e.status === 404) return 'המאגר או הקובץ לא נמצאו - בדוק את שם המאגר';
  return e.message;
}

// מוריד את הגרסה העדכנית מ-GitHub
async function remoteLoad() {
  const res = await fetch(apiUrl() + '?ref=' + encodeURIComponent(cfg.branch || 'main') + '&t=' + Date.now(), { headers: apiHeaders(), cache: 'no-store' });
  if (!res.ok) throw httpError(res.status);
  const j = await res.json();
  const data = JSON.parse(fromBase64(j.content));
  upgrade(data);
  return { data, sha: j.sha };
}

// שומר את הגרסה הנוכחית ב-GitHub
async function remoteSave(message) {
  const body = {
    message: message,
    content: toBase64(JSON.stringify(S, null, 1)),
    branch: cfg.branch || 'main',
  };
  if (sha) body.sha = sha;
  const res = await fetch(apiUrl(), { method: 'PUT', headers: { ...apiHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 409 || res.status === 422) { const e = new Error('conflict'); e.conflict = true; throw e; }
  if (!res.ok) throw httpError(res.status);
  const j = await res.json();
  sha = j.content.sha;
}

// שומר עותק במכשיר עצמו
function saveCache() {
  lsSet(KEYS.cache, { state: S, sha: sha, dirty: pending.length > 0 });
}

/* כל שינוי באפליקציה עובר דרך הפונקציה הזו.
   fn = פעולה שמשנה את הנתונים. note = תיאור קצר לשמירה בהיסטוריה.
   השינוי נשמר מיד במכשיר, ואחרי שנייה וחצי נשלח ל-GitHub. */
function change(fn, note) {
  fn(S);
  pending.push(fn);
  if (note) changeNotes.push(note);
  saveCache();
  render();
  scheduleSync();
}

function scheduleSync() {
  if (!hasRemote()) { setSync('local'); return; }
  setSync('pending');
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, 1500);
}

async function sync() {
  if (!hasRemote() || syncing || pending.length === 0) return;
  syncing = true;
  const sending = pending.slice();
  const notes = changeNotes.splice(0);
  const msg = 'עדכון מהאפליקציה: ' + (notes.slice(-3).join('; ') || 'שינויים');
  try {
    try {
      await remoteSave(msg);
    } catch (e) {
      if (!e.conflict) throw e;
      // מישהו אחר (או Claude) שמר בינתיים גרסה חדשה.
      // טוענים אותה, ומפעילים עליה מחדש את השינויים שלנו - כך אף אחד לא נדרס.
      const r = await remoteLoad();
      S = r.data; sha = r.sha;
      pending.forEach(f => f(S));
      await remoteSave(msg);
      render();
    }
    pending = pending.slice(sending.length);
    saveCache();
    setSync(pending.length ? 'pending' : 'ok');
  } catch (e) {
    changeNotes.unshift(...notes);
    setSync('error');
    toast('לא הצלחתי לשמור ב-GitHub (' + friendly(e) + '). השינוי שמור במכשיר וינסה שוב.');
    syncTimer = setTimeout(sync, 20000);
  } finally {
    syncing = false;
    if (pending.length) scheduleSync();
  }
}

// בדיקה כל דקה: האם מישהו אחר עדכן? (מכשיר אחר, Claude)
async function poll() {
  if (!hasRemote() || syncing || pending.length || document.hidden) return;
  const a = document.activeElement;
  if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return; // לא מפריעים באמצע הקלדה
  if (sheetState) return;                                   // ולא כשחלון עריכה פתוח
  try {
    const r = await remoteLoad();
    if (r.sha !== sha) { S = r.data; sha = r.sha; saveCache(); render(); toast('התקבל עדכון חדש'); }
    setSync('ok');
  } catch (e) { setSync('error'); }
}

function setSync(state) {
  syncState = state;
  const b = document.getElementById('syncBtn');
  b.className = 'sync ' + (state === 'ok' ? '' : state);
  b.title = { ok: 'מסונכרן עם GitHub', pending: 'שומר…', error: 'שגיאת סנכרון - לחץ לנסות שוב', local: 'שמור רק במכשיר הזה' }[state];
  document.getElementById('syncLabel').textContent = { ok: 'מסונכרן', pending: 'שומר…', error: 'שגיאה', local: 'במכשיר' }[state];
}

// =========================================================
// חלק 2: כלי עזר קטנים
// =========================================================

// מונע מטקסט שהוקלד להפוך לקוד בדף (אבטחה בסיסית)
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const val = id => { const el = document.getElementById(id); return el ? el.value : ''; };

function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2800);
}

function openSheet(html) {
  document.getElementById('sheetBody').innerHTML = html;
  document.getElementById('sheet').classList.remove('hidden');
}
function closeSheet() {
  document.getElementById('sheet').classList.add('hidden');
  sheetState = null;
}

// "לפני 3 שעות", "אתמול", ואחרי שבוע - תאריך
function fmtWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const min = Math.round((Date.now() - d.getTime()) / 60000);
  if (min < 1) return 'הרגע';
  if (min < 60) return `לפני ${min} דק׳`;
  const hours = Math.round(min / 60);
  if (hours < 24) return hours === 1 ? 'לפני שעה' : `לפני ${hours} שעות`;
  const days = Math.round(hours / 24);
  if (days < 7) return days === 1 ? 'אתמול' : `לפני ${days} ימים`;
  return d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' });
}

// מספר הכרטיס: לפי סדר היצירה (#001 הוא הרעיון הראשון שנכתב)
function ticketNo(id) {
  const order = S.journal.slice().sort((a, b) => (a.at || '').localeCompare(b.at || ''));
  return '#' + String(order.findIndex(j => j.id === id) + 1).padStart(3, '0');
}

// שמות המתכונים באתר - להצעות בשדה "קשור למתכון". אם נכשל, פשוט אין הצעות.
async function loadRecipeNames() {
  recipeNames = lsGet(KEYS.recipes, []);
  try {
    const res = await fetch(SITE_RECIPES_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const text = await res.text();
    const names = [];
    const re = /\bname\s*:\s*"((?:[^"\\]|\\.)*)"/g;   // מחפש name: "..." בקובץ המתכונים
    let m;
    while ((m = re.exec(text))) names.push(m[1].replace(/\\(.)/g, '$1'));
    if (names.length) { recipeNames = [...new Set(names)].sort((a, b) => a.localeCompare(b, 'he')); lsSet(KEYS.recipes, recipeNames); }
  } catch (e) { /* אין אינטרנט - נשארים עם מה ששמור */ }
}
const recipeDatalist = () => `<datalist id="recipeList">${recipeNames.map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;

// =========================================================
// חלק 3: המסכים
// =========================================================

function render() {
  if (!S) return;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  // מספר הרעיונות הממתינים מופיע כתג על לשונית "רעיונות"
  const waiting = S.journal.filter(j => j.status !== 'done').length;
  const badge = document.getElementById('badge');
  badge.textContent = waiting; badge.hidden = !waiting;
  const view = document.getElementById('view');
  view.innerHTML = tab === 'ideas' ? viewIdeas() : tab === 'settings' ? viewSettings() : viewHome();
}

// ---------- בית ----------
// "המסילה": הרעיונות הממתינים תלויים כמו כרטיסים במטבח, והישן ביותר ראשון
function viewHome() {
  const all = S.journal.slice().sort((a, b) => (a.at || '').localeCompare(b.at || ''));
  const waitingList = all.filter(j => j.status !== 'done');
  const done = all.length - waitingList.length;

  const stubs = waitingList.slice(0, 8).map(j => {
    const t = TYPES[j.type] || TYPES.idea;
    return `<button class="stub" data-act="goto" data-to="ideas">
      <div class="s-top">${ico(t.ico, 'sm')}<span class="s-no">${ticketNo(j.id)}</span></div>
      <div class="s-text">${esc(j.text)}</div></button>`;
  }).join('');

  let html = `<section class="pass">
    <div class="pass-head">
      <h1 class="page-title">המסילה</h1>
      <div class="pass-count"><b>${waitingList.length}</b><span>ממתינים לטיפול</span></div>
    </div>
    <div class="rail-bar"></div>
    ${waitingList.length
      ? `<div class="stubs">${stubs}</div>`
      : `<div class="pass-empty"><b>המסילה ריקה</b>${all.length ? 'הכול טופל. אפשר לכתוב רעיון חדש.' : 'עוד לא כתבת כלום. הרעיון הראשון יתלה כאן.'}</div>`}
    <div class="pass-foot"><span><b>${done}</b> טופלו</span><span><b>${all.length}</b> בסך הכול</span></div>
  </section>
  <button class="btn block cta" data-act="goto" data-to="ideas">${ico('plus')}כתוב רעיון חדש</button>`;

  html += hasRemote()
    ? `<div class="link-strip"><i class="led"></i><span>מחובר ל-GitHub. מה שנכתב כאן מחכה ל-Claude בשיחה הבאה.</span></div>`
    : `<div class="link-strip local"><i class="led"></i><span>עובד רק במכשיר הזה.</span><a href="#" data-act="goto" data-to="settings">חבר ל-GitHub</a></div>`;

  html += `<div class="section-label">תחנות</div>
  <div class="stations">
    <a class="station live" href="${EDITOR_URL}" target="_blank" rel="noopener">
      <span class="s-state on">זמין</span><span class="s-ico">${ico('pencil')}</span>
      <b>עורך המתכונים</b><small>נפתח בחלון חדש. אחרי העריכה מורידים את הקובץ ומעבירים אותו ל-Claude להעלאה.</small></a>
    <button class="station live" data-act="goto" data-to="ideas">
      <span class="s-state on">זמין</span><span class="s-ico">${ico('idea')}</span>
      <b>רעיונות ותובנות</b><small>כותבים כאן, ו-Claude עובר על הכול בשיחה הבאה ומשאיר תגובה.</small></button>
    <div class="station soon"><span class="s-state">שלב 2</span><span class="s-ico">${ico('megaphone')}</span>
      <b>הודעות האתר</b><small>הוספה ועריכה של ההודעות שמופיעות באתר.</small></div>
    <div class="station soon"><span class="s-state">שלב 3</span><span class="s-ico">${ico('book')}</span>
      <b>עורך בתוך האפליקציה</b><small>עריכת מתכונים והעלאת תמונות, בלי קבצים להעברה.</small></div>
    <div class="station soon"><span class="s-state">שלב 4</span><span class="s-ico">${ico('insta')}</span>
      <b>פוסטים לאינסטגרם</b><small>בינתיים: כתוב רעיון מסוג "אינסטגרם", ו-Claude יכין טיוטה.</small></div>
  </div>`;
  return html;
}

// ---------- רעיונות ותובנות ----------
/* כל הערה נשמרת ב-data.json תחת journal, ונשלחת ל-GitHub כמו כל השאר.
   כשאיתי חוזר לשיחה, Claude קורא את ההערות החדשות, מציע שינויים לאישור,
   ואחרי הביצוע מסמן "טופל" וכותב ב-reply מה נעשה. */

// בחירת סוג (רעיון / תובנה / להוסיף לאתר / אינסטגרם)
function typeSeg(selected, act) {
  return `<div class="seg-types" role="group" aria-label="סוג">${Object.entries(TYPES).map(([k, t]) =>
    `<button type="button" class="${selected === k ? 'on' : ''}" data-act="${act}" data-type="${k}" aria-pressed="${selected === k}">${ico(t.ico)}<span>${t.short}</span></button>`).join('')}</div>`;
}

// כרטיס אחד ברשימה
function ticketHtml(j) {
  const t = TYPES[j.type] || TYPES.idea;
  const isDone = j.status === 'done';
  return `<article class="ticket ${isDone ? 'done' : ''}">
    <header class="t-head">
      <span class="t-no">${ticketNo(j.id)}</span>
      <span class="t-type">${ico(t.ico, 'sm')}${t.label}</span>
      <span class="t-when">${esc(fmtWhen(j.at))}</span>
    </header>
    <div class="t-body">
      <p class="t-text">${esc(j.text)}</p>
      ${j.recipe ? `<span class="t-recipe">${ico('book', 'sm')}${esc(j.recipe)}</span>` : ''}
    </div>
    ${j.reply ? `<div class="t-note"><b>תגובת Claude</b>${esc(j.reply)}</div>` : ''}
    <div class="t-actions">
      ${isDone ? `<button class="btn ghost small" data-act="reopenIdea" data-id="${j.id}">${ico('undo', 'sm')}החזר לטיפול</button>`
               : `<button class="btn ghost small" data-act="editIdea" data-id="${j.id}">${ico('pencil', 'sm')}עריכה</button>`}
      <button class="btn ghost small warn" data-act="delIdea" data-id="${j.id}">${ico('trash', 'sm')}מחיקה</button>
    </div>
    ${isDone ? `<span class="stamp">טופל</span>` : ''}
  </article>`;
}

function viewIdeas() {
  const all = S.journal.slice().sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  const waiting = all.filter(j => j.status !== 'done').length;
  const done = all.length - waiting;
  const list = all.filter(j => filter === 'all' || (filter === 'done' ? j.status === 'done' : j.status !== 'done'));
  const emptyText = all.length
    ? (filter === 'done' ? ['עוד אין כרטיסים שטופלו', 'כש-Claude יטפל ברעיון, הוא יופיע כאן עם חותמת.'] : ['אין כרטיסים ממתינים', 'הכול טופל.'])
    : ['עוד אין רעיונות', 'כתוב את הראשון בכרטיס החדש.'];

  return `<h1 class="page-title">רעיונות ותובנות</h1>
  <p class="lede">כותבים כאן. Claude עובר על הכול בשיחה הבאה, מציע מה לעשות, ומשאיר תגובה מתחת לכל כרטיס.</p>
  <div class="ideas-layout">
    <div class="composer"><div class="paper">
      <div class="paper-title">כרטיס חדש</div>
      ${typeSeg(draft.type, 'draftType')}
      <label class="field"><span>מה עלה לך?</span>
        <textarea id="i-text" placeholder="למשל: להוסיף לאתר מתכון לחומוס, או: בפסנג'ון כדאי להוסיף יותר כוסברה">${esc(draft.text)}</textarea></label>
      <label class="field"><span>קשור למתכון (לא חובה)</span>
        <input type="text" id="i-recipe" list="recipeList" value="${esc(draft.recipe)}" placeholder="בחר מהרשימה או הקלד">${recipeDatalist()}</label>
      <button class="btn block" data-act="addIdea">שמור</button>
      <p class="hint">הכרטיס נשמר מיד. Claude יראה אותו בשיחה הבאה, ויציע שינויים לאישורך.</p>
    </div></div>
    <div class="list-col">
      <div class="filters" role="group" aria-label="סינון">
        <button class="${filter === 'waiting' ? 'on' : ''}" data-act="filter" data-f="waiting">ממתינים<span class="n">${waiting}</span></button>
        <button class="${filter === 'done' ? 'on' : ''}" data-act="filter" data-f="done">טופלו<span class="n">${done}</span></button>
        <button class="${filter === 'all' ? 'on' : ''}" data-act="filter" data-f="all">הכול<span class="n">${all.length}</span></button>
      </div>
      ${list.length ? `<div class="tickets">${list.map(ticketHtml).join('')}</div>` : `<div class="empty"><b>${emptyText[0]}</b>${emptyText[1]}</div>`}
    </div>
  </div>`;
}

// ---------- הגדרות ----------
function viewSettings() {
  return `<h1 class="page-title">הגדרות וסנכרון</h1>
  <p class="lede">החיבור ל-GitHub שומר את הנתונים בענן, כך שהם זמינים מכל מכשיר וגם ל-Claude.</p>
  <section class="panel">
    <div class="row"><h3 class="grow">חיבור ל-GitHub</h3>
      <span class="status-pill ${hasRemote() ? '' : 'off'}"><i class="led"></i>${hasRemote() ? 'מחובר' : 'לא מחובר'}</span></div>
    <p class="muted">המפתח נשמר רק במכשיר הזה.</p>
    <label class="field"><span>שם המשתמש ב-GitHub</span><input type="text" class="ltr" id="c-owner" value="${esc(cfg.owner)}"></label>
    <label class="field"><span>שם המאגר הפרטי</span><input type="text" class="ltr" id="c-repo" value="${esc(cfg.repo)}"></label>
    <label class="field"><span>מפתח גישה (token)</span><input type="password" class="ltr" id="c-token" value="${esc(cfg.token)}" placeholder="github_pat_..." autocomplete="off"></label>
    <div class="row wrap">
      <button class="btn grow" data-act="connect">${ico('plug')}חבר ובדוק</button>
      ${hasRemote() ? `<button class="btn ghost" data-act="disconnect">נתק</button>` : ''}
    </div>
  </section>
  <details class="help panel"><summary>איך יוצרים מפתח גישה? (פעם אחת)</summary>
    <ol>
      <li><span>נכנסים ל-GitHub: תמונת הפרופיל ← Settings ← Developer settings ← Personal access tokens ← <b>Fine-grained tokens</b> ← Generate new token.</span></li>
      <li><span>שם: <code>kitchen-admin</code>. תוקף: שנה.</span></li>
      <li><span>ב-Repository access בוחרים <b>Only select repositories</b>, ואת מאגר הנתונים הפרטי בלבד.</span></li>
      <li><span>ב-Permissions ← Repository permissions: <b>Contents</b> ← Read and write.</span></li>
      <li><span>לוחצים Generate token, מעתיקים את המפתח, ומדביקים אותו בשדה למעלה.</span></li>
    </ol>
    <p class="muted" style="margin:0">את המפתח לא שולחים לאף אחד, גם לא ל-Claude.</p>
  </details>
  <section class="panel">
    <h3>גיבוי</h3>
    <p class="muted">קובץ עם כל הנתונים, לשמירה אצלך. הנתונים גם נשמרים ב-GitHub, עם היסטוריה מלאה.</p>
    <div class="row wrap">
      <button class="btn ghost grow" data-act="export">${ico('down')}שמור גיבוי</button>
      <button class="btn ghost grow" data-act="import">${ico('up')}טען גיבוי</button>
    </div>
  </section>`;
}

// ---------- חלון עריכת רעיון ----------
function renderSheet() {
  if (!sheetState) return;
  const j = S.journal.find(x => x.id === sheetState.id);
  if (!j) { closeSheet(); return; }
  openSheet(`<div class="paper">
    <div class="paper-title">עריכת כרטיס ${ticketNo(j.id)}</div>
    ${typeSeg(sheetState.type, 'sheetType')}
    <label class="field"><span>הטקסט</span><textarea id="e-text">${esc(sheetState.text)}</textarea></label>
    <label class="field"><span>קשור למתכון (לא חובה)</span><input type="text" id="e-recipe" list="recipeList" value="${esc(sheetState.recipe)}">${recipeDatalist()}</label>
    <button class="btn block" data-act="saveEdit">שמור שינויים</button>
  </div>`);
}

// =========================================================
// חלק 4: פעולות (כל מה שקורה כשלוחצים על כפתור)
// =========================================================

const actions = {
  goto: el => { tab = el.dataset.to; render(); window.scrollTo(0, 0); },
  filter: el => { filter = el.dataset.f; render(); },

  // סוג הרעיון בטופס החדש (הטקסט שהוקלד נשמר בטיוטה, אז הוא לא הולך לאיבוד)
  draftType: el => { draft.type = el.dataset.type; lsSet(KEYS.draft, draft); render(); },

  addIdea: () => {
    const text = val('i-text').trim();
    if (!text) return toast('צריך לכתוב משהו');
    const item = { id: uid('i'), at: new Date().toISOString(), type: draft.type, text, recipe: val('i-recipe').trim(), status: 'new', reply: '' };
    // אם אותו רעיון כבר קיים (למשל אחרי ניסיון שמירה חוזר) - לא מוסיפים אותו פעמיים
    change(s => { if (!s.journal.some(x => x.id === item.id)) s.journal.push(item); }, 'רעיון חדש');
    draft = { type: draft.type, text: '', recipe: '' };
    lsSet(KEYS.draft, draft);
    render();
    toast('נשמר ✓');
  },

  editIdea: el => {
    const j = S.journal.find(x => x.id === el.dataset.id);
    if (!j) return;
    sheetState = { id: j.id, type: j.type || 'idea', text: j.text, recipe: j.recipe || '' };
    renderSheet();
  },
  sheetType: el => {
    // שומרים את מה שהוקלד בחלון לפני שמציירים אותו מחדש
    sheetState.text = val('e-text'); sheetState.recipe = val('e-recipe');
    sheetState.type = el.dataset.type; renderSheet();
  },
  saveEdit: () => {
    const text = val('e-text').trim();
    if (!text) return toast('הטקסט לא יכול להיות ריק');
    const id = sheetState.id, type = sheetState.type, recipe = val('e-recipe').trim();
    change(s => { const x = s.journal.find(q => q.id === id); if (x) { x.text = text; x.type = type; x.recipe = recipe; } }, 'עריכת רעיון');
    closeSheet(); toast('נשמר ✓');
  },

  delIdea: el => {
    if (!confirm('למחוק את הרעיון? אי אפשר לבטל.')) return;
    const id = el.dataset.id;
    change(s => { s.journal = s.journal.filter(x => x.id !== id); }, 'מחיקת רעיון');
  },
  // מחזיר רעיון שטופל למצב "מחכה" (למשל אם רוצים שClaude יטפל בו שוב)
  reopenIdea: el => {
    const id = el.dataset.id;
    change(s => { const x = s.journal.find(q => q.id === id); if (x) x.status = 'new'; }, 'החזרת רעיון לטיפול');
  },

  connect: async () => {
    cfg = { ...cfg, owner: val('c-owner').trim(), repo: val('c-repo').trim(), token: val('c-token').trim() };
    if (!hasRemote()) return toast('צריך למלא את שלושת השדות');
    try {
      toast('בודק חיבור…');
      const r = await remoteLoad();
      lsSet(KEYS.cfg, cfg);
      // אם במכשיר יש רעיונות שעוד לא נשמרו - מוסיפים אותם לגרסה שבענן (לא דורסים אותה)
      const hadPending = pending.length > 0;
      S = r.data; sha = r.sha;
      if (hadPending) { pending.forEach(f => f(S)); scheduleSync(); } else { saveCache(); setSync('ok'); }
      toast('מחובר ✓'); render();
    } catch (e) {
      // אם הקובץ עוד לא קיים במאגר - יוצרים אותו מהנתונים שבמכשיר
      if (e.status === 404 && confirm('המאגר נמצא אבל אין בו עדיין data.json. ליצור אותו עכשיו?')) {
        lsSet(KEYS.cfg, cfg); sha = null; pending.push(() => {}); changeNotes.push('יצירת קובץ הנתונים'); scheduleSync(); render();
      } else { cfg.token = lsGet(KEYS.cfg, {}).token || ''; toast('החיבור נכשל: ' + friendly(e)); }
    }
  },
  disconnect: () => {
    if (!confirm('לנתק את הסנכרון במכשיר הזה? הנתונים יישארו במכשיר.')) return;
    cfg = { ...cfg, token: '' }; lsSet(KEYS.cfg, cfg); setSync('local'); render();
  },
  export: () => {
    const blob = new Blob([JSON.stringify(S, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = 'kitchen-admin-backup-' + new Date().toISOString().slice(0, 10) + '.json'; a.click();
  },
  import: () => document.getElementById('importFile').click(),
};

// לחיצה על כל דבר עם data-act מפעילה את הפעולה המתאימה מהרשימה למעלה
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const fn = actions[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el); }
});

// הטיוטה נשמרת תוך כדי הקלדה, כדי שלא תלך לאיבוד
document.addEventListener('input', e => {
  if (e.target.id === 'i-text') { draft.text = e.target.value; lsSet(KEYS.draft, draft); }
  if (e.target.id === 'i-recipe') { draft.recipe = e.target.value; lsSet(KEYS.draft, draft); }
});

document.addEventListener('change', e => {
  if (e.target.id === 'importFile') importFile(e.target.files[0]);
});

function importFile(file) {
  if (!file) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const data = JSON.parse(r.result);
      if (!Array.isArray(data.journal)) throw new Error();
      if (!confirm('לטעון את הגיבוי? הוא יחליף את הנתונים הנוכחיים.')) return;
      change(s => { Object.keys(s).forEach(k => delete s[k]); Object.assign(s, data); }, 'טעינת גיבוי');
      toast('הגיבוי נטען ✓');
    } catch (e) { toast('הקובץ לא נראה כמו גיבוי של האפליקציה'); }
    document.getElementById('importFile').value = '';
  };
  r.readAsText(file);
}

document.getElementById('tabs').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  tab = b.dataset.tab; closeSheet(); render(); window.scrollTo(0, 0);
});
document.getElementById('sheetClose').addEventListener('click', () => closeSheet());
document.getElementById('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
document.getElementById('syncBtn').addEventListener('click', () => {
  if (!hasRemote()) { tab = 'settings'; render(); return; }
  if (pending.length) sync(); else poll().then(() => toast('בדקתי - הכול מעודכן'));
});

// =========================================================
// חלק 5: הפעלה
// =========================================================

/* שדרוגי נתונים: כל שינוי שאני (Claude) מכניס למבנה הנתונים נכתב כאן כ"שלב",
   ומוחל רק על מה שהוא נוגע בו. רעיונות והערות שלך לא נמחקים לעולם.
   מחזיר true אם משהו השתנה. */
function upgrade(s) {
  if (!s) return false;
  const from = s.rev || 1;
  if (!Array.isArray(s.journal)) s.journal = [];
  if (!Array.isArray(s.instagram)) s.instagram = [];
  s.rev = Math.max(from, 1);
  return from < 1;
}

/* כשגם במכשיר וגם ב-GitHub יש שינויים: GitHub מנצח, אבל רעיונות שנכתבו רק במכשיר
   מצטרפים אליו (כך שלא הולך לאיבוד שום רעיון). */
function mergeLocalIdeas(remote, local) {
  const known = new Set(remote.journal.map(j => j.id));
  local.journal.forEach(j => { if (!known.has(j.id)) remote.journal.push(j); });
  return remote;
}

async function init() {
  const cache = lsGet(KEYS.cache, null);
  if (cache && cache.state) {
    S = cache.state; sha = cache.sha;
    upgrade(S);
    // אם נשארו שינויים שלא נשמרו מהפעם הקודמת - נסמן אותם לשמירה
    if (cache.dirty) { pending.push(() => {}); changeNotes.push('שינויים שנשמרו במכשיר'); }
  } else {
    S = emptyData();
  }
  render();
  loadRecipeNames();

  if (hasRemote()) {
    try {
      const r = await remoteLoad();
      if (pending.length && cache && cache.sha === r.sha) {
        scheduleSync();                                  // השינויים המקומיים חדשים יותר - שולחים
      } else if (pending.length) {
        // גם במכשיר וגם ב-GitHub יש שינויים: ממזגים, ושומרים גיבוי של הגרסה המקומית
        lsSet('kadmin.localBackup', S);
        const local = S;
        S = mergeLocalIdeas(r.data, local); sha = r.sha;
        saveCache(); scheduleSync();
        toast('הנתונים מוזגו עם הגרסה שב-GitHub');
      } else { S = r.data; sha = r.sha; saveCache(); }
      setSync(pending.length ? 'pending' : 'ok');
    } catch (e) {
      setSync('error');
      toast('אין חיבור ל-GitHub (' + friendly(e) + ') - עובד מהעותק שבמכשיר');
    }
  } else {
    setSync('local');
  }
  render();
  setInterval(poll, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  window.addEventListener('online', () => { if (pending.length) sync(); });
}

// רישום "עובד הרקע" - מה שמאפשר להתקין את האפליקציה ולפתוח אותה גם בלי אינטרנט
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();
