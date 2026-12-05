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

// סוגי הערות
const TYPES = {
  idea:    { icon: '💡', label: 'רעיון' },
  insight: { icon: '🔍', label: 'תובנה' },
  add:     { icon: '➕', label: 'להוסיף לאתר' },
  insta:   { icon: '📸', label: 'פוסט לאינסטגרם' },
};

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

function fmtDate(iso) {
  return iso ? new Date(iso).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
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
  const waiting = S.journal.filter(j => j.status !== 'done').length;
  document.getElementById('appSub').textContent = waiting ? `${waiting} רעיונות מחכים לטיפול` : '';
  const view = document.getElementById('view');
  view.innerHTML = tab === 'ideas' ? viewIdeas() : tab === 'settings' ? viewSettings() : viewHome();
}

// ---------- בית ----------
function viewHome() {
  const waiting = S.journal.filter(j => j.status !== 'done').length;
  const done = S.journal.filter(j => j.status === 'done').length;
  let html = `<h2>שלום איתי 👋</h2>
  <div class="stats">
    <div class="stat"><b>${waiting}</b><span>מחכים לטיפול</span></div>
    <div class="stat"><b>${done}</b><span>טופלו</span></div>
    <div class="stat"><b>${S.journal.length}</b><span>סה"כ</span></div>
  </div>`;
  html += hasRemote()
    ? `<div class="card"><b>✅ מחובר ל-GitHub.</b><div class="muted">מה שאתה כותב כאן נשמר בענן, ו-Claude רואה אותו בשיחה הבאה.</div></div>`
    : `<div class="card"><b>📱 עובד רק במכשיר הזה.</b><div class="muted">כדי שהנתונים יישמרו בענן ו-Claude יוכל לקרוא אותם, חבר את האפליקציה בהגדרות.</div>
       <button class="btn ghost small" style="margin-top:10px" data-act="goto" data-to="settings">⚙️ להגדרות החיבור</button></div>`;
  html += `<button class="btn block" data-act="goto" data-to="ideas">💡 כתוב רעיון, תובנה או פוסט חדשים</button>
  <h3>כלים</h3>
  <a class="card tool" href="${EDITOR_URL}" target="_blank" rel="noopener">
    <b>✏️ עורך המתכונים</b> <span class="tag ok">זמין</span>
    <div class="muted">נפתח בחלון חדש. אחרי העריכה מורידים את הקובץ ומעבירים אותו אליי, ואני מעלה לאתר באישורך.</div></a>
  <div class="card"><b>💡 רעיונות, תובנות ופוסטים</b> <span class="tag ok">זמין</span>
    <div class="muted">כותבים כאן, ו-Claude עובר על הכול בשיחה הבאה: מציע, מתקן ומכין טיוטות של פוסטים. התשובות שלו מופיעות מתחת לכל פריט.</div></div>
  <h3>בקרוב</h3>
  <div class="card soon"><b>📢 ניהול הודעות האתר</b> <span class="tag">שלב 2</span></div>
  <div class="card soon"><b>📖 עריכת מתכונים בתוך האפליקציה</b> <span class="tag">שלב 3</span></div>
  <div class="card soon"><b>📸 לוח פוסטים לאינסטגרם</b> <span class="tag">שלב 4</span>
    <div class="muted">בינתיים אפשר לכתוב כאן רעיון לפוסט (בחר "פוסט לאינסטגרם").</div></div>`;
  return html;
}

// ---------- רעיונות ותובנות ----------
/* כל הערה נשמרת ב-data.json תחת journal, ונשלחת ל-GitHub כמו כל השאר.
   כשאיתי חוזר לשיחה, Claude קורא את ההערות החדשות, מציע שינויים לאישור,
   ואחרי הביצוע מסמן "טופל" וכותב ב-reply מה נעשה. */
function typeChips(selected, act) {
  return `<div class="chips">${Object.entries(TYPES).map(([k, t]) =>
    `<button type="button" class="chip ${selected === k ? 'on' : ''}" data-act="${act}" data-type="${k}">${t.icon} ${t.label}</button>`).join('')}</div>`;
}

function viewIdeas() {
  const all = S.journal.slice().sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  const waiting = all.filter(j => j.status !== 'done').length;
  const list = all.filter(j => filter === 'all' || (filter === 'done' ? j.status === 'done' : j.status !== 'done'));
  let html = `<h2>רעיונות ותובנות</h2>
  <div class="card">
    ${typeChips(draft.type, 'draftType')}
    <label class="field"><span>מה עלה לך?</span>
    <textarea id="i-text" placeholder="למשל: להוסיף לאתר מתכון לחומוס, או: בפסנג'ון כדאי להוסיף יותר כוסברה">${esc(draft.text)}</textarea></label>
    <label class="field"><span>קשור למתכון (לא חובה)</span>
    <input type="text" id="i-recipe" list="recipeList" value="${esc(draft.recipe)}" placeholder="בחר מהרשימה או הקלד">${recipeDatalist()}</label>
    <button class="btn block" data-act="addIdea">💾 שמור</button>
    <div class="muted" style="margin-top:8px">הרעיונות נשמרים ב-GitHub. בשיחה הבאה עם Claude הוא יעבור עליהם, יציע שינויים לאישורך, ויסמן כל רעיון שטופל.</div>
  </div>
  <div class="chips">
    <button class="chip ${filter === 'waiting' ? 'on' : ''}" data-act="filter" data-f="waiting">🟡 מחכים (${waiting})</button>
    <button class="chip ${filter === 'done' ? 'on' : ''}" data-act="filter" data-f="done">✅ טופלו</button>
    <button class="chip ${filter === 'all' ? 'on' : ''}" data-act="filter" data-f="all">הכל</button>
  </div>`;
  if (!list.length) html += `<div class="empty">${all.length ? 'אין כאן כלום בסינון הזה' : 'עוד אין רעיונות. כתוב את הראשון למעלה 👆'}</div>`;
  for (const j of list) {
    const t = TYPES[j.type] || TYPES.idea;
    const isDone = j.status === 'done';
    html += `<div class="card idea">
      <div class="row wrap"><span class="tag type">${t.icon} ${t.label}</span>
        <span class="tag ${isDone ? 'ok' : 'warn'}">${isDone ? '✅ טופל' : '🟡 מחכה'}</span>
        <span class="muted grow"><bdi dir="ltr">${esc(fmtDate(j.at))}</bdi>${j.recipe ? ' · ' + esc(j.recipe) : ''}</span></div>
      <div class="itext">${esc(j.text)}</div>
      ${j.reply ? `<div class="ireply"><b>Claude:</b> ${esc(j.reply)}</div>` : ''}
      <div class="actions">
        ${isDone ? `<button class="btn ghost small" data-act="reopenIdea" data-id="${j.id}">↩️ החזר לטיפול</button>`
                 : `<button class="btn ghost small" data-act="editIdea" data-id="${j.id}">✏️ עריכה</button>`}
        <button class="btn ghost small" data-act="delIdea" data-id="${j.id}">🗑️ מחיקה</button>
      </div>
    </div>`;
  }
  return html;
}

// ---------- הגדרות ----------
function viewSettings() {
  return `<h2>הגדרות וסנכרון</h2>
  <div class="card">
    <div class="row"><b class="grow">חיבור ל-GitHub</b><span class="tag ${hasRemote() ? 'ok' : ''}">${hasRemote() ? 'מחובר' : 'לא מחובר'}</span></div>
    <div class="muted" style="margin:6px 0 12px">החיבור גורם לנתונים להישמר בענן, כך שהם זמינים מכל מכשיר וגם ל-Claude. המפתח נשמר רק במכשיר הזה.</div>
    <label class="field"><span>שם המשתמש ב-GitHub</span><input type="text" class="ltr" id="c-owner" value="${esc(cfg.owner)}"></label>
    <label class="field"><span>שם המאגר הפרטי</span><input type="text" class="ltr" id="c-repo" value="${esc(cfg.repo)}"></label>
    <label class="field"><span>מפתח גישה (token)</span><input type="password" class="ltr" id="c-token" value="${esc(cfg.token)}" placeholder="github_pat_..." autocomplete="off"></label>
    <div class="row wrap">
      <button class="btn grow" data-act="connect">🔌 חבר ובדוק</button>
      ${hasRemote() ? `<button class="btn ghost" data-act="disconnect">נתק</button>` : ''}
    </div>
  </div>
  <details class="help card"><summary>📖 איך יוצרים מפתח גישה? (פעם אחת)</summary>
    <ol>
      <li>נכנסים ל-GitHub, ואז: תמונת הפרופיל ← Settings ← Developer settings ← Personal access tokens ← <b>Fine-grained tokens</b> ← Generate new token.</li>
      <li>שם: <code>kitchen-admin</code>. תוקף: שנה.</li>
      <li>ב-Repository access בוחרים <b>Only select repositories</b> ובוחרים את מאגר הנתונים הפרטי בלבד.</li>
      <li>ב-Permissions ← Repository permissions: <b>Contents</b> ← Read and write.</li>
      <li>לוחצים Generate token, מעתיקים את המפתח, ומדביקים אותו בשדה למעלה.</li>
    </ol>
    <div class="muted">חשוב: את המפתח לא שולחים לאף אחד, גם לא ל-Claude.</div>
  </details>
  <div class="card">
    <b>גיבוי</b>
    <div class="muted" style="margin:6px 0 12px">קובץ עם כל הנתונים, לשמירה אצלך. (הנתונים גם נשמרים ב-GitHub עם היסטוריה מלאה.)</div>
    <div class="row wrap">
      <button class="btn ghost grow" data-act="export">⬇️ שמור גיבוי</button>
      <button class="btn ghost grow" data-act="import">⬆️ טען גיבוי</button>
    </div>
  </div>`;
}

// ---------- חלון עריכת רעיון ----------
function renderSheet() {
  if (!sheetState) return;
  const j = S.journal.find(x => x.id === sheetState.id);
  if (!j) { closeSheet(); return; }
  openSheet(`<h2 style="clear:both">עריכת רעיון</h2>
    ${typeChips(sheetState.type, 'sheetType')}
    <label class="field"><span>הטקסט</span><textarea id="e-text">${esc(sheetState.text)}</textarea></label>
    <label class="field"><span>קשור למתכון (לא חובה)</span><input type="text" id="e-recipe" list="recipeList" value="${esc(sheetState.recipe)}">${recipeDatalist()}</label>
    <button class="btn block" data-act="saveEdit">💾 שמור שינויים</button>`);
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
