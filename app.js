"use strict";
/* Inglés de Trabajo · PWA (vanilla JS). Datos en data.js
   Módulo de checo de supervivencia (A0–A1). El campo `en` es el texto
   del idioma que se estudia (inglés o checo). */
const KEY = "ingles-trabajo-v1";
const APP_VERSION = "v12";
const BLANK = { xp: 0, days: {}, known: {}, sents: {}, goal: 50, lvl: "B1", lang: "en" };

function store() { try { return window.localStorage || null; } catch (e) { return null; } }
function load() {
  try {
    const s = store(); const raw = s && s.getItem(KEY);
    const data = raw ? Object.assign({}, BLANK, JSON.parse(raw)) : Object.assign({}, BLANK);
    if (data.lang !== "en" && data.lang !== "cs") data.lang = "en";
    if (!LEVELS.includes(data.lvl)) data.lvl = "B1";
    if (!data.known || typeof data.known !== "object") data.known = {};
    if (!data.sents || typeof data.sents !== "object") data.sents = {};
    if (!data.days || typeof data.days !== "object") data.days = {};
    if (typeof data.xp !== "number") data.xp = 0;
    return data;
  } catch (e) { return Object.assign({}, BLANK); }
}
function canPersist() { try { const s = store(); s.setItem(KEY + ":t", "1"); s.removeItem(KEY + ":t"); return true; } catch (e) { return false; } }
function persist() {
  try {
    // Marca cuándo cambió la configuración (meta/nivel) para resolver conflictos entre equipos.
    if (sync.lastGoal !== null && (save.goal !== sync.lastGoal || save.lvl !== sync.lastLvl)) save._st = Date.now();
    sync.lastGoal = save.goal; sync.lastLvl = save.lvl;
    store().setItem(KEY, JSON.stringify(save));
  } catch (e) {}
  syncSchedule();
}
/* ================= Sincronización (Supabase) =================
   Offline-first: localStorage sigue siendo la copia local. Si hay sesión,
   se mezcla con la copia de la nube (nunca se pierde progreso de ningún lado).
   Solo se usa la clave publicable; la seguridad la da RLS en la tabla `progress`. */
const SB_URL = "https://sbroligmyqnbybyqnlki.supabase.co";
const SB_KEY = "sb_publishable_CguYiztpPOgXJY56s0Qkyw_9-sHHiza";
const SKEY = KEY + ":sb";       // sesión
const UKEY = KEY + ":uid";      // última cuenta sincronizada en este equipo
const SYNC_FIELDS = ["xp", "days", "known", "sents", "goal", "lvl", "_st", "resetAt"];
let sess = null;
try { const raw = store() && store().getItem(SKEY); sess = raw ? JSON.parse(raw) : null; if (!sess || !sess.refresh_token || !sess.uid) sess = null; } catch (e) { sess = null; }
const sync = { state: sess ? "idle" : "off", msg: "", busy: false, again: false, step: "email", email: "", last: 0, started: 0, dirty: false, timer: null, lastGoal: null, lastLvl: null };
function writeSess() { try { if (sess) store().setItem(SKEY, JSON.stringify(sess)); else store().removeItem(SKEY); } catch (e) {} }

function syncable(s) { const o = {}; SYNC_FIELDS.forEach(k => { if (s[k] !== undefined) o[k] = s[k]; }); return o; }
function stable(v) {
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
  return JSON.stringify(v === undefined ? null : v);
}
function normSentRec(p) {
  if (p === true) return { box: MASTER_BOX, due: "1970-01-01", reps: 1, lapses: 0 };
  return (p && typeof p === "object") ? p : null;
}
function pickSent(a, b) {
  if (a === undefined || a === null) return b;
  if (b === undefined || b === null) return a;
  const x = normSentRec(a), y = normSentRec(b);
  if (!x) return b; if (!y) return a;
  const lx = x.last || "", ly = y.last || "";
  let w;
  if (lx !== ly) w = lx > ly ? x : y;
  else if ((x.reps || 0) !== (y.reps || 0)) w = (x.reps || 0) > (y.reps || 0) ? x : y;
  else w = (x.box || 0) >= (y.box || 0) ? x : y;
  return Object.assign({}, w, { reps: Math.max(x.reps || 0, y.reps || 0), lapses: Math.max(x.lapses || 0, y.lapses || 0) });
}
/* Mezcla dos copias del progreso. Conmutativa e idempotente. */
function mergeProgress(l, r) {
  if (!r || typeof r !== "object") return syncable(l);
  const lr = l.resetAt || 0, rr = r.resetAt || 0;
  if (lr > rr) return syncable(l);      // un reinicio más nuevo gana: lo anterior queda descartado
  if (rr > lr) return syncable(r);
  const out = {};
  out.days = Object.assign({}, l.days || {});
  Object.keys(r.days || {}).forEach(k => { out.days[k] = Math.max(out.days[k] || 0, r.days[k] || 0); });
  const sumDays = Object.keys(out.days).reduce((a, k) => a + (out.days[k] || 0), 0);
  out.xp = Math.max(l.xp || 0, r.xp || 0, sumDays);
  out.known = Object.assign({}, l.known || {});
  Object.keys(r.known || {}).forEach(k => { out.known[k] = !!(out.known[k] || r.known[k]); });
  out.sents = Object.assign({}, l.sents || {});
  Object.keys(r.sents || {}).forEach(k => { out.sents[k] = pickSent(out.sents[k], r.sents[k]); });
  const useR = (r._st || 0) > (l._st || 0);
  const src = useR ? r : l;
  if (src.goal !== undefined) out.goal = src.goal;
  if (src.lvl !== undefined) out.lvl = src.lvl;
  const st = Math.max(l._st || 0, r._st || 0); if (st) out._st = st;
  if (lr) out.resetAt = lr;
  return out;
}
function sanitizeRemote(d) {
  if (!d || typeof d !== "object") return null;
  const o = Object.assign({}, d);
  if (!o.days || typeof o.days !== "object") o.days = {};
  if (!o.known || typeof o.known !== "object") o.known = {};
  if (!o.sents || typeof o.sents !== "object") o.sents = {};
  if (typeof o.xp !== "number") o.xp = 0;
  if (o.lvl !== undefined && !LEVELS.includes(o.lvl)) delete o.lvl;
  if (o.goal !== undefined && ![30, 50, 100].includes(o.goal)) delete o.goal;
  return o;
}

async function sbFetch(path, opts, token) {
  const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 15000);
  try {
    const h = Object.assign({ apikey: SB_KEY, Authorization: "Bearer " + (token || SB_KEY) }, (opts && opts.headers) || {});
    if (opts && opts.body && !h["Content-Type"]) h["Content-Type"] = "application/json";
    const res = await fetch(SB_URL + path, Object.assign({}, opts, { headers: h, signal: ctl.signal, cache: "no-store" }));
    let body = null; const txt = await res.text(); try { body = txt ? JSON.parse(txt) : null; } catch (e) { body = txt; }
    if (!res.ok) { const err = new Error((body && (body.msg || body.message || body.error_description)) || ("HTTP " + res.status)); err.status = res.status; err.code = body && (body.error_code || body.code); throw err; }
    return body;
  } finally { clearTimeout(to); }
}
const isNet = e => !e || e.status === undefined;
function setSession(b) {
  const u = b.user || {};
  sess = { access_token: b.access_token, refresh_token: b.refresh_token, expires_at: b.expires_at || (Math.floor(Date.now() / 1000) + (b.expires_in || 3600)), uid: u.id || (sess && sess.uid), email: u.email || (sess && sess.email) || "" };
  writeSess();
}
async function ensureToken(force) {
  if (!sess) throw Object.assign(new Error("sin sesión"), { status: 401 });
  if (!force && sess.expires_at - 60 > Date.now() / 1000) return sess.access_token;
  try {
    const b = await sbFetch("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: JSON.stringify({ refresh_token: sess.refresh_token }) });
    setSession(b);
    return sess.access_token;
  } catch (e) {
    if (!isNet(e) && (e.status === 400 || e.status === 401 || e.status === 403)) { dropSession("Tu sesión venció. Entra de nuevo con tu correo."); }
    throw e;
  }
}
function dropSession(msg) { sess = null; writeSess(); sync.state = "off"; sync.step = "email"; sync.msg = msg || ""; }
function writeLocal() { try { store().setItem(KEY, JSON.stringify(save)); } catch (e) {} }
function setStatus(state, msg) {
  sync.state = state; sync.msg = msg || "";
  const el = document.getElementById("sync-status"); if (el) el.textContent = syncStatusText();
}
function syncStatusText() {
  if (!sess) return sync.msg || "";
  switch (sync.state) {
    case "syncing": case "idle": return "Sincronizando…";
    case "ok": return "Sincronizado ✓" + (sync.last ? " · " + new Date(sync.last).toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" }) : "");
    case "offline": return "Sin conexión: tu progreso está guardado aquí y se sube después.";
    case "error": return "No se pudo sincronizar" + (sync.msg ? ": " + sync.msg : "") + ". Reintenta más tarde.";
    default: return sync.msg;
  }
}
function rerenderKeepInputs() {
  const ids = ["sent-input", "sync-email", "sync-link"], vals = {};
  ids.forEach(i => { const el = document.getElementById(i); if (el && el.value) vals[i] = el.value; });
  render();
  ids.forEach(i => { const el = document.getElementById(i); if (el && vals[i] && !el.value) el.value = vals[i]; });
}
async function syncNow() {
  if (!sess) return;
  if (sync.busy) { sync.again = true; return; }
  sync.busy = true; sync.started = Date.now(); sync.dirty = false; clearTimeout(sync.timer); setStatus("syncing");
  try {
    let done = false, changed = false, forced = false;
    for (let i = 0; i < 5 && !done; i++) {
      let tok = await ensureToken();
      const snap = save;
      let rows;
      try { rows = await sbFetch("/rest/v1/progress?select=data,rev&user_id=eq." + encodeURIComponent(sess.uid), { method: "GET" }, tok); }
      catch (e) { if (e.status === 401 && !forced) { forced = true; await ensureToken(true); continue; } throw e; }
      const row = rows && rows[0] || null;
      const remote = row ? sanitizeRemote(row.data) : null;
      if (save !== snap) continue;               // el usuario cambió algo mientras esperábamos: repetir
      const merged = mergeProgress(syncable(save), remote);
      if (stable(merged) !== stable(syncable(save))) { save = Object.assign({}, save, merged); writeLocal(); changed = true; }
      if (row && remote && stable(merged) === stable(syncable(remote))) { done = true; break; }
      tok = await ensureToken();
      if (row) {
        const up = await sbFetch("/rest/v1/progress?user_id=eq." + encodeURIComponent(sess.uid) + "&rev=eq." + row.rev, { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ data: merged }) }, tok);
        if (up && up.length) done = true;        // si no, otro equipo escribió antes: se repite el ciclo
      } else {
        try { await sbFetch("/rest/v1/progress", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ user_id: sess.uid, data: merged }) }, tok); done = true; }
        catch (e) { if (e.status !== 409) throw e; }
      }
    }
    try { store().setItem(UKEY, sess.uid); } catch (e) {}
    sync.last = Date.now();
    setStatus(done ? "ok" : "error", done ? "" : "conflicto, reintenta");
    if (changed) rerenderKeepInputs();
  } catch (e) {
    if (!sess) { rerenderKeepInputs(); }
    else setStatus(isNet(e) ? "offline" : "error", isNet(e) ? "" : e.message);
  } finally {
    sync.busy = false;
    if (sync.again && sess) { sync.again = false; setTimeout(syncNow, 300); }
  }
}
function syncSchedule() {
  if (!sess) return;
  clearTimeout(sync.timer); sync.dirty = true;
  sync.timer = setTimeout(syncNow, 2500);
}
function syncOnReturn() { if (!sess || sync.busy || Date.now() - sync.started < 4000) return; syncNow(); }
async function syncSendCode() {
  const email = (document.getElementById("sync-email") || {}).value || sync.email;
  const em = String(email).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { sync.msg = "Escribe un correo válido."; setStatus("off", sync.msg); return; }
  sync.email = em; setStatus("sending", "Enviando correo…");
  try {
    await sbFetch("/auth/v1/otp", { method: "POST", body: JSON.stringify({ email: em, create_user: true }) });
    sync.step = "link"; sync.msg = "";
  } catch (e) {
    sync.msg = isNet(e) ? "Sin conexión. Conéctate a internet e intenta de nuevo."
      : e.status === 429 ? "Pediste varios correos seguidos. Espera un minuto e intenta de nuevo (el límite es de unos pocos correos por hora)."
      : "No se pudo enviar el correo (" + e.message + ").";
    sync.state = "off";
  }
  rerenderKeepInputs();
}
/* Lee lo que pegó el usuario: un link del correo de Supabase (…/auth/v1/verify?token=…&type=magiclink…),
   el link de la app con la sesión en el #hash, o un código de 6 números. */
function parseLoginInput(raw) {
  let t = String(raw || "").trim().replace(/&amp;/g, "&");
  if (!t) return { error: "empty" };
  const digits = t.replace(/\s+/g, "");
  if (/^\d{6,10}$/.test(digits)) return { kind: "otp", token: digits };
  const m = t.match(/https?:\/\/[^\s<>"')]+/i);
  if (!m) return { error: "nolink" };
  let u; try { u = new URL(m[0]); } catch (e) { return { error: "nolink" }; }
  const q = u.searchParams, hp = new URLSearchParams((u.hash || "").replace(/^#/, ""));
  if (hp.get("access_token") && hp.get("refresh_token")) return { kind: "session", params: hp };
  const tok = q.get("token_hash") || q.get("token") || "";
  const type = (q.get("type") || "").toLowerCase();
  if (!tok) return { error: "notoken" };
  if (/^\d{6,10}$/.test(tok)) return { kind: "otp", token: tok };
  if (/^pkce_/.test(tok)) return { error: "pkce" };
  return { kind: "hash", token_hash: tok, type };
}
function verifyTypes(type) {
  const base = type === "signup" ? ["signup", "email"] : type === "recovery" ? ["recovery"] : type === "invite" ? ["invite"]
    : type === "email" ? ["email"] : type === "magiclink" ? ["magiclink", "email"] : ["magiclink", "email", "signup"];
  return base;
}
async function verifyTokenHash(token_hash, type) {
  let last;
  for (const ty of verifyTypes(type)) {
    try { return await sbFetch("/auth/v1/verify", { method: "POST", body: JSON.stringify({ type: ty, token_hash }) }); }
    catch (e) { last = e; if (isNet(e) || ![400, 401, 403, 404, 422].includes(e.status)) throw e; }
  }
  throw last;
}
function loginErrText(e) {
  if (isNet(e)) return "Sin conexión. Intenta de nuevo.";
  if (e.status === 429) return "Demasiados intentos. Espera un minuto e intenta de nuevo.";
  if (e.status >= 500) return "El servidor de sincronización tuvo un problema. Intenta de nuevo en un rato.";
  return "El link o el código venció o ya se usó. Pide otro correo y pégalo aquí sin abrirlo antes.";
}
async function syncVerify() {
  const raw = (document.getElementById("sync-link") || {}).value || "";
  const p = parseLoginInput(raw);
  if (p.error) {
    sync.msg = p.error === "empty" ? "Pega el link del correo (o el código de 6 números)."
      : p.error === "pkce" ? "Ese link es de otro tipo de inicio de sesión. Pide un correo nuevo desde aquí y pega su link."
      : "No encontré un link ni un código. Copia el link completo del correo.";
    setStatus("link", sync.msg); return;
  }
  setStatus("verifying", "Conectando…");
  try {
    if (p.kind === "otp") await startSession(await sbFetch("/auth/v1/verify", { method: "POST", body: JSON.stringify({ type: "email", email: sync.email, token: p.token }) }));
    else if (p.kind === "session") await sessionFromParams(p.params);
    else await startSession(await verifyTokenHash(p.token_hash, p.type));
  } catch (e) {
    sync.msg = loginErrText(e); sync.state = "off"; rerenderKeepInputs();
  }
}
async function syncPaste() {
  try {
    const t = await navigator.clipboard.readText();
    const el = document.getElementById("sync-link"); if (el && t) { el.value = t; }
  } catch (e) { setStatus("link", "Mantén presionado el campo y elige Pegar."); }
}
async function startSession(b) {
  const prev = store() && store().getItem(UKEY);
  setSession(b);
  if (prev && prev !== sess.uid) {      // otra cuenta usó este equipo: guardamos su copia aparte y no la mezclamos
    try { store().setItem(KEY + ":backup-" + prev, JSON.stringify(save)); } catch (e) {}
    save = Object.assign({}, BLANK, { lang: save.lang }); writeLocal();
  }
  sync.step = "email"; sync.msg = ""; sync.state = "idle";
  render();
  await syncNow();
}
async function syncSignOut() {
  const tok = sess && sess.access_token;
  try { if (tok) await sbFetch("/auth/v1/logout?scope=local", { method: "POST" }, tok); } catch (e) {}
  dropSession("Sesión cerrada. Tu progreso sigue guardado en este equipo.");
  render();
}
async function sessionFromParams(p) {
  const at = p.get("access_token"), rt = p.get("refresh_token");
  const u = await sbFetch("/auth/v1/user", { method: "GET" }, at);
  await startSession({ access_token: at, refresh_token: rt, expires_at: Number(p.get("expires_at")) || 0, expires_in: Number(p.get("expires_in")) || 3600, user: u });
}
/* Si el usuario tocó el link del correo y se abrió la app en el navegador: termina el login y limpia la URL. */
async function urlLogin() {
  const hp = new URLSearchParams((location.hash || "").replace(/^#/, "")), q = new URLSearchParams(location.search);
  const tokenHash = q.get("token_hash"), hasSess = hp.get("access_token") && hp.get("refresh_token");
  const err = hp.get("error_description") || q.get("error_description") || hp.get("error") || q.get("error");
  const code = q.get("code");
  if (!hasSess && !tokenHash && !err && !code) return;
  const th = tokenHash, ty = (q.get("type") || "").toLowerCase();
  ["token_hash", "type", "code", "error", "error_code", "error_description"].forEach(k => q.delete(k));
  try { history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q.toString() : "")); } catch (e) {}
  if (sess) return;                      // ya hay sesión: solo limpiamos la URL
  try {
    if (hasSess) await sessionFromParams(hp);
    else if (th) await startSession(await verifyTokenHash(th, ty));
    else if (err) { sync.msg = "El link venció o ya se usó. Pide otro correo y pega su link en la app."; sync.step = "email"; rerenderKeepInputs(); }
    else if (code) { sync.msg = "Ese link no se puede completar aquí. Pide otro correo y pega su link en la app."; sync.step = "email"; rerenderKeepInputs(); }
  } catch (e) { sync.msg = loginErrText(e); sync.state = "off"; rerenderKeepInputs(); }
}
function syncAction(a) {
  if (a === "sync-send") syncSendCode();
  else if (a === "sync-verify") syncVerify();
  else if (a === "sync-paste") syncPaste();
  else if (a === "sync-back") { sync.step = "email"; sync.msg = ""; rerenderKeepInputs(); }
  else if (a === "sync-now") syncNow();
  else if (a === "sync-out") { if (confirm("¿Cerrar sesión? Tu progreso se queda guardado en este equipo.")) syncSignOut(); }
}
function viewSync() {
  if (sess) {
    return `<section class="card" id="sync-card"><h3>Sincronización</h3>
    <p class="small" id="sync-status" role="status">${esc(syncStatusText())}</p>
    <p class="small">Cuenta: <b>${esc(sess.email || "")}</b>. Tu avance aparece solo en tus otros equipos donde entres con este correo.</p>
    <div class="row-btns"><button class="btn" data-act="sync-now">🔄 Sincronizar ahora</button><button class="btn danger" data-act="sync-out">Cerrar sesión</button></div></section>`;
  }
  const msg = sync.msg ? `<p class="small" id="sync-status" role="status">${esc(sync.msg)}</p>` : `<p class="small" id="sync-status" role="status"></p>`;
  if (sync.step === "link") {
    return `<section class="card" id="sync-card"><h3>Sincronización</h3>
    <p class="small"><b>Te llegó un correo con un link.</b> Mantén presionado el link, cópialo y pégalo aquí. No lo abras antes: el link se usa una sola vez. (Si el correo trae un código de 6 números, escríbelo aquí.)</p>
    <p class="small">Enviado a <b>${esc(sync.email)}</b>. Si no lo ves, revisa el spam.</p>
    <input class="txt" id="sync-link" type="text" inputmode="url" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Pega aquí el link del correo" aria-label="Link o código del correo">
    ${msg}
    <div class="row-btns"><button class="btn" data-act="sync-verify">Conectar</button><button class="btn" data-act="sync-paste">📋 Pegar</button><button class="btn" data-act="sync-back">Cambiar correo</button></div></section>`;
  }
  return `<section class="card" id="sync-card"><h3>Sincronización</h3>
    <p class="small">Entra con tu correo para ver el mismo progreso en tu iPhone, iPad y Mac. Sin entrar, la app funciona igual y guarda todo en este equipo.</p>
    <input class="txt" id="sync-email" type="email" inputmode="email" autocomplete="email" autocapitalize="off" placeholder="tu@correo.com" aria-label="Correo" value="${esc(sync.email)}">
    ${msg}
    <div class="row-btns"><button class="btn" data-act="sync-send">Enviarme el correo</button></div></section>`;
}

/* Un solo <audio> reutilizado: en iOS Safari el play() tiene que
   arrancar desde el toque del usuario, y crear un Audio nuevo a veces falla. */
let sharedAudio = null;
function getSharedAudio() {
  if (!sharedAudio) {
    sharedAudio = document.getElementById("tts-player") || new Audio();
    sharedAudio.setAttribute("playsinline", "");
    sharedAudio.setAttribute("webkit-playsinline", "");
    sharedAudio.playsInline = true;
    sharedAudio.preload = "auto";
    if (!sharedAudio.isConnected) document.body.appendChild(sharedAudio);
  }
  return sharedAudio;
}
function pickFemaleVoice(lang) {
  if (!("speechSynthesis" in window)) return null;
  const voices = speechSynthesis.getVoices() || [];
  const isEn = /^en/i.test(lang);
  const names = isEn
    ? [/samantha/i, /ava\s*\(.*premium/i, /ava\s*\(.*enhanced/i, /\bava\b/i, /aria/i, /jenny/i, /allison/i, /zoe/i, /nicky/i, /susan/i, /victoria/i, /karen/i, /moira/i, /tessa/i, /fiona/i, /salli/i, /female/i]
    : [/zuzana/i, /vlasta/i, /female/i];
  const langRe = isEn ? /^en/i : /^cs/i;
  const exactRe = isEn ? /^en[-_]US/i : /^cs[-_]CZ/i;
  const pool = voices.filter(v => langRe.test(v.lang));
  for (const re of names) {
    const hit = pool.find(v => re.test(v.name));
    if (hit) return hit;
  }
  return pool.find(v => exactRe.test(v.lang)) || pool[0] || null;
}
function speakFallback(t) {
  try {
    if (!t || !("speechSynthesis" in window)) return;
    const want = isCs() ? "cs-CZ" : "en-US";
    const u = new SpeechSynthesisUtterance(t);
    u.lang = want;
    u.rate = 0.9;
    const v = pickFemaleVoice(want);
    if (v) u.voice = v;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch (e) {}
}
function audioSrc(id, kind) {
  const lang = isCs() ? "cs" : "en";
  const suffix = kind === "ex" ? "-ex" : kind === "s" ? "-s" : "";
  return `audio/${lang}/${encodeURIComponent(id)}${suffix}.mp3`;
}
let speakGen = 0;
function speak(t, id, kind) {
  if (!t) return;
  try { if ("speechSynthesis" in window) speechSynthesis.cancel(); } catch (e) {}
  if (!id) { speakFallback(t); return; }
  const el = getSharedAudio();
  const gen = ++speakGen;
  const src = audioSrc(id, kind);
  try { el.pause(); } catch (e) {}
  el.onerror = null;
  el.onplaying = null;
  /* Solo caemos a speechSynthesis si el MP3 no existe de verdad (404/403).
     AbortError (cambio de src, Range interrumpido) y errores transitorios
     no deben disparar la voz robótica del sistema, ni superponerse al MP3. */
  let usedFallback = false;
  const fallbackIfMissing = () => {
    if (gen !== speakGen || usedFallback) return;
    fetch(src).then(r => {
      if (gen !== speakGen || usedFallback) return;
      if (r.status === 404 || r.status === 403) {
        usedFallback = true;
        speakFallback(t);
      }
    }).catch(() => {});
  };
  el.onplaying = () => {
    if (gen !== speakGen) return;
    try { if ("speechSynthesis" in window) speechSynthesis.cancel(); } catch (e) {}
  };
  el.onerror = fallbackIfMissing;
  el.src = src;
  const p = el.play();
  if (p && p.catch) p.catch(err => {
    if (gen !== speakGen) return;
    if (err && err.name === "AbortError") return;
    fallbackIfMissing();
  });
}
const pad = n => String(n).padStart(2, "0");
const keyOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const parseKey = k => { const p = k.split("-").map(Number); return new Date(p[0], p[1] - 1, p[2]); };
function streaks(days, today) {
  const active = k => (days[k] || 0) > 0;
  let cur = 0, d = today;
  if (!active(keyOf(d))) d = addDays(d, -1);
  while (active(keyOf(d))) { cur++; d = addDays(d, -1); }
  const keys = Object.keys(days).filter(active).sort();
  let best = 0, run = 0, prev = null;
  keys.forEach(k => { if (prev && keyOf(addDays(prev, 1)) === k) run++; else run = 1; if (run > best) best = run; prev = parseKey(k); });
  return { cur, best: Math.max(best, cur) };
}
function hash(s) { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 100003; return h; }
function shuffle(arr, seed) {
  const a = arr.slice(); let s = (seed * 9301 + 49297) % 233280;
  for (let i = a.length - 1; i > 0; i--) { s = (s * 9301 + 49297) % 233280; const j = Math.floor((s / 233280) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let save = load();
sync.lastGoal = save.goal; sync.lastLvl = save.lvl;
const canSave = canPersist();
// Escribe campos nuevos (p. ej. lang) sin tocar el progreso ya guardado.
persist();
const ui = { tab: "inicio", th: "todos", vMode: "tarjetas", sMode: "estudiar",
  fc: { idx: 0, flipped: false, pending: false },
  quiz: null, // {qs, qi, picked, score, done}
  st: { idx: 0, reveal: false, rated: false, id: null },
  wr: { idx: 0, res: null, id: null },
  ch: { idx: 0, picked: null, id: null },
  ord: { idx: 0, pick: [], res: null, id: null },
  pr: { idx: 0, id: null, status: "idle", showTarget: false, transcript: "", kind: null, pct: 0, parts: null, graded: false, rated: false },
  sFailedOnly: false,
  sGen: 0 };
function blankPr(showTarget) {
  return { idx: 0, id: null, status: "idle", showTarget: !!showTarget, transcript: "", kind: null, pct: 0, parts: null, graded: false, rated: false };
}
function blankPractice() {
  return {
    st: { idx: 0, reveal: false, rated: false, id: null },
    wr: { idx: 0, res: null, id: null },
    ch: { idx: 0, picked: null, id: null },
    ord: { idx: 0, pick: [], res: null, id: null },
    pr: blankPr(false)
  };
}
let recInst = null, recGen = 0;
function stopRec() {
  recGen++;
  if (!recInst) return;
  const inst = recInst;
  recInst = null;
  try { inst.abort(); } catch (e) {}
}
function speechCtor() { return window.SpeechRecognition || window.webkitSpeechRecognition || null; }
function resetSub() {
  stopRec();
  ui.fc = { idx: 0, flipped: false, pending: ui.fc.pending };
  ui.quiz = null;
  ui.sGen = (ui.sGen || 0) + 1;
  Object.assign(ui, blankPractice());
}

function isCs() { return save.lang === "cs"; }
function langName() { return isCs() ? "checo" : "inglés"; }
function brandName() { return isCs() ? "Checo de Supervivencia" : "Inglés de Trabajo"; }
function thLabelOf(t) { return (isCs() ? CS_TH_LABEL : TH_LABEL)[t]; }
const wordsAll = () => isCs() ? CS_ALL_WORDS.slice() : ALL_WORDS.filter(w => w.lvl === save.lvl);
const sentsAll = () => isCs() ? CS_ALL_SENTS.slice() : ALL_SENTS.filter(s => s.lvl === save.lvl);
const curWords = () => ui.th === "todos" ? wordsAll() : wordsAll().filter(w => w.th === ui.th);
const curSents = () => ui.th === "todos" ? sentsAll() : sentsAll().filter(s => s.th === ui.th);
function setLang(v) {
  if (v !== "en" && v !== "cs") return;
  save.lang = v; persist(); ui.th = "todos"; ui.sFailedOnly = false; resetSub();
}

let toastTimer;
function toast(msg) {
  const el = document.getElementById("toast"); if (!el) return;
  el.textContent = msg; el.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 1400);
}
function gain(n) {
  const before = save.days[keyOf(new Date())] || 0;
  const k = keyOf(new Date());
  save = Object.assign({}, save, { xp: save.xp + n, days: Object.assign({}, save.days, { [k]: before + n }) });
  persist(); toast(`+${n} XP`);
  if (before < save.goal && before + n >= save.goal) setTimeout(() => toast("¡Meta del día cumplida! 🎉"), 1500);
}
function markWord(id, k) { const was = !!save.known[id]; save.known = Object.assign({}, save.known, { [id]: k }); gain(k ? (was ? 1 : 5) : 2); }
const MASTER_BOX = 5;
const BOX_DAYS = { 1: 1, 2: 3, 3: 7, 4: 14, 5: 14 };
function sentRec(id) {
  const p = save.sents[id];
  if (p === true) return { box: MASTER_BOX, due: "1970-01-01", reps: 1, lapses: 0 };
  if (p && typeof p === "object") return p;
  return null;
}
function isSentMastered(id) {
  const r = sentRec(id);
  return !!(r && r.box >= MASTER_BOX);
}
function isSentFailed(id) {
  const r = sentRec(id);
  return !!(r && r.grade === "again");
}
function sentStats(list) {
  let mastered = 0, learning = 0, neu = 0;
  for (const s of list) {
    const r = sentRec(s.id);
    if (!r) neu++;
    else if (r.box >= MASTER_BOX) mastered++;
    else learning++;
  }
  return { mastered, learning, neu };
}
function gradeSent(id, grade, xpFirst) {
  const today = keyOf(new Date());
  const prev = sentRec(id);
  const r = prev ? Object.assign({}, prev) : { box: 0, reps: 0, lapses: 0 };
  if (grade === "again") {
    r.box = 1;
    r.due = today;
    r.lapses = (r.lapses || 0) + 1;
  } else if (grade === "hard") {
    r.box = prev && r.box > 1 ? Math.max(1, r.box - 1) : 1;
    r.due = keyOf(addDays(new Date(), 1));
  } else {
    r.box = Math.min(MASTER_BOX, (r.box || 0) + 1);
    r.due = keyOf(addDays(new Date(), BOX_DAYS[r.box] || 1));
  }
  r.reps = (r.reps || 0) + 1;
  r.last = today;
  r.grade = grade;
  save.sents = Object.assign({}, save.sents, { [id]: r });
  persist();
  const firstGood = !prev || prev.grade === "again" || (prev.box || 0) < 2;
  if (grade === "good") gain(firstGood ? (xpFirst || 10) : 2);
  else if (grade === "hard") gain(!prev || prev.grade === "again" ? 5 : 1);
}
function sentOk(id, n) { gradeSent(id, "good", n); }

function foldMarks(s) {
  return String(s)
    .replace(/[\u2018\u2019\u02BC\u00B4`]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ");
}
function expandContractions(s) {
  let t = s;
  t = t.replace(/\bwon't\b/g, "will not");
  t = t.replace(/\bcan't\b/g, "cannot");
  t = t.replace(/\bshan't\b/g, "shall not");
  t = t.replace(/\bain't\b/g, "is not");
  t = t.replace(/\blet's\b/g, "let us");
  t = t.replace(/\bo'clock\b/g, "oclock");
  t = t.replace(/\bi'm\b/g, "i am");
  t = t.replace(/\b([a-z]+)'re\b/g, "$1 are");
  t = t.replace(/\b([a-z]+)'ve\b/g, "$1 have");
  t = t.replace(/\b([a-z]+)'ll\b/g, "$1 will");
  t = t.replace(/\b([a-z]+)'d\b/g, "$1 would");
  t = t.replace(/\b([a-z]+)n't\b/g, "$1 not");
  t = t.replace(/\b([a-z]+)'s\b/g, "$1 is");
  t = t.replace(/\bcan not\b/g, "cannot");
  const bare = { dont:"do not", doesnt:"does not", didnt:"did not", isnt:"is not", arent:"are not",
    wasnt:"was not", werent:"were not", shouldnt:"should not", wouldnt:"would not", couldnt:"could not",
    mustnt:"must not", wont:"will not", cant:"cannot", aint:"is not", shant:"shall not",
    im:"i am", ive:"i have", youve:"you have", weve:"we have", theyve:"they have",
    youre:"you are", theyre:"they are", thats:"that is", whats:"what is",
    wheres:"where is", theres:"there is", heres:"here is", hows:"how is", whos:"who is" };
  t = t.replace(/\b([a-z]+)\b/g, (m) => bare[m] || m);
  t = t.replace(/\bcan not\b/g, "cannot");
  return t;
}
function normSent(s) {
  let t = foldMarks(s).toLowerCase().normalize("NFC");
  t = expandContractions(t);
  t = t.replace(/[^a-z0-9áéíóúýàèìòùäëïöüçñčďěňřšťžů\s]/g, " ");
  t = t.replace(/\s+/g, " ").trim();
  t = t.replace(/\bcan not\b/g, "cannot");
  return t;
}
function sentAnswers(s) {
  const arr = [s.en];
  if (Array.isArray(s.alts)) arr.push.apply(arr, s.alts);
  if (s.alt) arr.push(s.alt);
  return arr;
}
function levenshtein(a, b) {
  const n = a.length, m = b.length;
  if (!n) return m; if (!m) return n;
  let prev = new Array(m + 1), cur = new Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    for (let j = 1; j <= m; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j], cur[j - 1], prev[j - 1]);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}
function tokens(s) { return normSent(s).split(" ").filter(Boolean); }
function diffWords(typed, expected) {
  const a = tokens(typed), b = tokens(expected);
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1));
  for (let i = 0; i <= n; i++) dp[i][0] = i;
  for (let j = 0; j <= m; j++) dp[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  const parts = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) { parts.push({ t: "ok", w: b[j - 1] }); i--; j--; }
    else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) { parts.push({ t: "bad", w: a[i - 1], e: b[j - 1] }); i--; j--; }
    else if (j > 0 && (i === 0 || dp[i][j] === dp[i][j - 1] + 1)) { parts.push({ t: "miss", w: b[j - 1] }); j--; }
    else { parts.push({ t: "extra", w: a[i - 1] }); i--; }
  }
  parts.reverse();
  return { dist: dp[n][m], parts, aLen: n, bLen: m };
}
function renderDiff(parts) {
  return parts.map(p => {
    if (p.t === "ok") return `<span class="dw ok">${esc(p.w)}</span>`;
    if (p.t === "bad") return `<span class="dw bad" title="Se esperaba: ${esc(p.e)}">${esc(p.w)}</span>`;
    if (p.t === "miss") return `<span class="dw miss">${esc(p.w)}</span>`;
    return `<span class="dw extra">${esc(p.w)}</span>`;
  }).join(" ");
}
function judgeTyped(typed, s) {
  const answers = sentAnswers(s);
  const nt = normSent(typed);
  if (!nt) return { kind: "bad", expected: s.en, typed, parts: [], empty: true };
  let best = null;
  for (const ans of answers) {
    const na = normSent(ans);
    if (na === nt) return { kind: "ok", expected: ans, typed };
    const d = diffWords(typed, ans);
    const lev = levenshtein(nt, na);
    if (!best || lev < best.lev || (lev === best.lev && d.dist < best.d.dist)) best = { ans, d, lev, na };
  }
  const maxLev = Math.max(2, Math.floor(best.na.length * 0.15));
  const wordAlmost = best.d.dist <= 1 && best.d.bLen >= 2;
  const kind = (best.lev <= maxLev || wordAlmost) ? "almost" : "bad";
  return { kind, expected: best.ans, typed, parts: best.d.parts };
}
function sortSents(sents) {
  const today = keyOf(new Date());
  return sents.map((s, i) => {
    const r = sentRec(s.id);
    let p = 3;
    if (!r) p = 2;
    else if (r.grade === "again") p = 0;
    else if (!r.due || r.due <= today) p = 1;
    else if (r.box >= MASTER_BOX) p = 4;
    else p = 3;
    return { s, i, p };
  }).sort((a, b) => a.p - b.p || a.i - b.i).map(x => x.s);
}
function practiceSents(sents) {
  let list = sortSents(sents);
  if (ui.sFailedOnly) list = list.filter(s => isSentFailed(s.id));
  return list;
}
function sentById(id, pool) {
  if (!id) return null;
  if (pool) {
    const hit = pool.find(s => s.id === id);
    if (hit) return hit;
  }
  return sentsAll().find(s => s.id === id) || null;
}
/* Fija la oración en pantalla. Si no, al calificar el SRS reordena el mazo
   y el mismo índice apunta a otra frase: parece que saltó y quedó mal. */
function currentPractice(sents, state) {
  const deck = practiceSents(sents);
  if (state.id) {
    const s = sentById(state.id, sents) || sentById(state.id, deck);
    if (s) return { deck, s, num: state.num || 1, total: state.total || Math.max(deck.length, 1) };
  }
  const list = (state.skipId && deck.length > 1) ? deck.filter(x => x.id !== state.skipId) : deck;
  const pickFrom = list.length ? list : deck;
  if (!pickFrom.length) return { deck, s: null, num: 0, total: 0 };
  const s = pickFrom[0];
  state.id = s.id;
  state.skipId = null;
  state.num = Math.max(1, deck.findIndex(x => x.id === s.id) + 1);
  state.total = deck.length;
  return { deck, s, num: state.num, total: state.total };
}
function advancePractice(state, extra) {
  const skipId = state.id;
  Object.keys(state).forEach(k => { delete state[k]; });
  Object.assign(state, extra || {}, { id: null, skipId });
}
function viewSentStats(all) {
  const st = sentStats(all);
  return `<p class="small center sent-stats"><span class="ok">Dominadas ${st.mastered}</span> · En curso ${st.learning} · Nuevas ${st.neu}</p>
  <label class="tog"><input type="checkbox" data-act="failedOnly" ${ui.sFailedOnly ? "checked" : ""}> Repasar falladas</label>`;
}
function emptyDeckMsg() {
  return `<div class="card center"><div style="font-size:40px">${ui.sFailedOnly ? "🎯" : "💬"}</div><h3>${ui.sFailedOnly ? "No tienes oraciones falladas en esta selección" : "No hay oraciones en esta selección"}</h3><p class="small">${ui.sFailedOnly ? "Quita “Repasar falladas” para seguir practicando." : "Prueba otro tema o nivel."}</p></div>`;
}


/* ---------- vistas ---------- */
const bar = (pct, cls = "") => `<div class="bar ${cls}"><div style="width:${Math.max(0, Math.min(100, pct))}%"></div></div>`;
const spk = (t, id, kind) => `<button type="button" class="spk" data-act="speak" data-t="${esc(t)}" data-id="${esc(id || "")}" data-kind="${esc(kind || "")}" aria-label="Escuchar">🔊 Escuchar</button>`;
const pron = item => item && item.pron ? `<div class="w-pron">${esc(item.pron)}</div>` : "";
function seg(name, opts, val) {
  return `<div class="seg">${opts.map(([v, l]) => `<button class="${v === val ? "on" : ""}" data-act="seg" data-k="${name}" data-v="${v}">${l}</button>`).join("")}</div>`;
}
function themeOptions() {
  const opt = (v, l) => `<option value="${v}" ${v === ui.th ? "selected" : ""}>${l}</option>`;
  if (!isCs()) {
    return opt("todos", "Todos los temas") + THEMES.map(t => opt(t, TH_LABEL[t])).join("");
  }
  const surv = ["saludos", "numeros", "transporte", "compras", "vivienda", "trabajo", "emergencias"];
  const curso = ["curso-1", "curso-2", "curso-3", "curso-4", "curso-5", "curso-6", "curso-7"];
  const repaso = ["repaso-semestre", "restaurante"];
  return opt("todos", "Todos los temas") +
    `<optgroup label="Repaso">${repaso.map(t => opt(t, CS_TH_LABEL[t])).join("")}</optgroup>` +
    `<optgroup label="Supervivencia">${surv.map(t => opt(t, CS_TH_LABEL[t])).join("")}</optgroup>` +
    `<optgroup label="Mi curso (Czech Unlocked)">${curso.map(t => opt(t, CS_TH_LABEL[t])).join("")}</optgroup>`;
}
function pickers() {
  const lvl = isCs()
    ? `<p class="small">Nivel: A0–A1 · Supervivencia, tu curso y los temas de repaso · pistas de pronunciación en español</p>`
    : seg("lvl", LEVELS.map(l => [l, LVL_LABEL[l]]), save.lvl);
  return lvl + `<label class="sel">Tema <select data-act="theme">${themeOptions()}</select></label>`;
}

function csStats() {
  const w = CS_ALL_WORDS, s = CS_ALL_SENTS;
  const kw = w.filter(x => save.known[x.id]).length, ks = s.filter(x => isSentMastered(x.id)).length;
  return { kw, tw: w.length, ks, ts: s.length, pct: Math.round((kw + ks) / (w.length + s.length) * 100) };
}

function viewInicio() {
  const now = new Date(), todayKey = keyOf(now), todayXp = save.days[todayKey] || 0, st = streaks(save.days, now);
  const goalPct = Math.min(100, Math.round(todayXp / save.goal * 100)), goalMet = todayXp >= save.goal;
  const cal = []; for (let i = 29; i >= 0; i--) { const d = addDays(now, -i); const k = keyOf(d); cal.push({ k, n: d.getDate(), xp: save.days[k] || 0 }); }
  const practiced = cal.filter(c => c.xp > 0).length;
  const lvlStats = LEVELS.map(l => {
    const w = ALL_WORDS.filter(x => x.lvl === l), s = ALL_SENTS.filter(x => x.lvl === l);
    const kw = w.filter(x => save.known[x.id]).length, ks = s.filter(x => isSentMastered(x.id)).length;
    return { l, kw, tw: w.length, ks, ts: s.length, pct: Math.round((kw + ks) / (w.length + s.length) * 100) };
  });
  const cs = csStats();
  const heroTitle = isCs()
    ? (st.cur > 0 ? `¡Racha de ${st.cur} día${st.cur === 1 ? "" : "s"}!` : "Ahoj! Empieza tu checo hoy")
    : (st.cur > 0 ? `¡Racha de ${st.cur} día${st.cur === 1 ? "" : "s"}!` : "¡Empieza tu racha hoy!");
  const heroP = todayXp > 0 ? "Hoy ya practicaste. ¡Sigue así!" : st.cur > 0 ? "Practica hoy para no perder tu racha." : (isCs() ? "Haz unas tarjetas de checo para encender el fuego." : "Haz unas tarjetas para encender el fuego.");
  return `
  <section class="card hero">
    <div class="flame ${st.cur > 0 ? "lit" : ""}">🔥<b>${st.cur}</b></div>
    <div class="hero-txt">
      <h2>${heroTitle}</h2>
      <p>${heroP}</p>
      ${bar(goalPct, "gold")}
      <p class="small">${todayXp} / ${save.goal} XP hoy · ${goalMet ? "¡Meta del día cumplida! 🎉" : `Te faltan ${save.goal - todayXp} XP`}</p>
    </div>
  </section>
  ${isCs() ? `<p class="hint"><b>Checo de supervivencia (A0–A1)</b> para tu llegada a Chequia, más el vocabulario de <b>Mi curso (Czech Unlocked)</b>. Las pistas se leen como en español. Además: <b>sh</b> como en show, <b>j</b> como jota, <b>rzh</b> es la ř checa, <b>c</b> suena ts, <b>ň</b> como ñ, <b>y</b> suena i, <b>ě</b> suena ye (o nye después de n o m).</p>` : ""}
  <div class="row2">
    <button class="big green" data-act="tab" data-v="vocab">📚 Practicar vocabulario</button>
    <button class="big blue" data-act="tab" data-v="frases">💬 Practicar oraciones</button>
  </div>
  <section class="metrics">
    <div class="m"><b>${save.xp}</b><span>XP total</span></div>
    <div class="m"><b>🔥 ${st.cur}</b><span>Racha actual</span></div>
    <div class="m"><b>🏆 ${st.best}</b><span>Mejor racha</span></div>
    <div class="m"><b>${practiced}/30</b><span>Días practicados</span></div>
  </section>
  ${viewSync()}
  <section class="card"><h3>Últimos 30 días</h3>
    <div class="cal">${cal.map(c => `<div class="day ${c.xp >= save.goal ? "full" : c.xp > 0 ? "some" : ""} ${c.k === todayKey ? "today" : ""}" title="${c.k}: ${c.xp} XP">${c.n}</div>`).join("")}</div>
    <p class="small">Color fuerte: cumpliste la meta diaria. Color suave: practicaste, pero no llegaste a la meta. El borde marca hoy.</p>
  </section>
  <section class="card"><h3>Tu progreso</h3>
    <div class="lvl ${isCs() ? "cur" : ""}">
      <div class="lvl-h"><b>Checo · A0–A1 Supervivencia${isCs() ? " · activo" : ""}</b><span>${cs.pct}%</span></div>
      ${bar(cs.pct)}
      <div class="small">Palabras ${cs.kw}/${cs.tw} · Frases ${cs.ks}/${cs.ts}</div>
      ${!isCs() ? `<button class="btn" data-act="lang" data-v="cs">Practicar checo</button>` : ""}
    </div>
    ${lvlStats.map(x => `<div class="lvl ${!isCs() && x.l === save.lvl ? "cur" : ""}">
      <div class="lvl-h"><b>Inglés · ${LVL_LABEL[x.l]}${!isCs() && x.l === save.lvl ? " · activo" : ""}</b><span>${x.pct}%</span></div>
      ${bar(x.pct)}
      <div class="small">Palabras ${x.kw}/${x.tw} · Frases ${x.ks}/${x.ts}</div>
      ${isCs() || x.l !== save.lvl ? `<button class="btn" data-act="setlvl" data-v="${x.l}">Practicar inglés ${x.l}</button>` : ""}
    </div>`).join("")}
    <p class="small">${isCs()
      ? "La racha y el XP son compartidos entre inglés y checo. Tu progreso de inglés se conserva al cambiar de idioma."
      : "Tu resultado EF SET: 45 (B1). Pasa al siguiente nivel cuando domines cerca del 70% del actual. Tu meta para trabajar en Chequia es B2 (51+). El checo de supervivencia te va a servir el primer día, aunque el inglés sea tu herramienta principal."}</p>
  </section>
  <section class="card"><h3>Ajustes</h3>
    <label class="sel">Meta diaria <select data-act="goal">
      ${[[30, "30 XP · suave (unos 5 minutos)"], [50, "50 XP · normal (unos 10 minutos)"], [100, "100 XP · intenso (unos 20 minutos)"]].map(([v, l]) => `<option value="${v}" ${v === save.goal ? "selected" : ""}>${l}</option>`).join("")}
    </select></label>
    <p class="small" id="persist-msg">${canSave ? "✅ Tu progreso se guarda automáticamente en este dispositivo." : "⚠️ Este navegador no permite guardar el progreso. Usa “Exportar” como respaldo."}</p>
    <div class="row-btns">
      <button class="btn" data-act="export">⬇️ Exportar progreso</button>
      <button class="btn" data-act="import">⬆️ Importar progreso</button>
      <input type="file" id="imp" accept="application/json,.json" hidden>
    </div>
    <button class="btn danger" data-act="reset">Reiniciar todo el progreso</button>
  </section>`;
}

function viewFlash(words) {
  const f = ui.fc, known = save.known;
  const deck = f.pending ? words.filter(w => !known[w.id]) : words;
  const kc = words.filter(w => known[w.id]).length;
  const w = deck.length ? deck[f.idx % deck.length] : null;
  let h = `<div class="fc-top"><span class="small">${kc} de ${words.length} palabras aprendidas</span>
    <label class="tog"><input type="checkbox" data-act="pending" ${f.pending ? "checked" : ""}> Solo pendientes</label></div>${bar(kc / words.length * 100)}`;
  if (!w) return h + `<div class="card center"><div style="font-size:40px">🎉</div><h3>¡Dominaste todas las palabras de esta selección!</h3><p class="small">Apaga “Solo pendientes” para repasarlas, o prueba otro tema o nivel.</p></div>`;
  h += `<div class="flash ${f.flipped ? "back" : ""}" data-act="flip" role="button" tabindex="0">
    <span class="small">${thLabelOf(w.th)} · ${f.idx % deck.length + 1}/${deck.length}</span>
    ${!f.flipped ? `<div class="w-en">${esc(w.en)}</div>${pron(w)}${spk(w.en, w.id)}<span class="small">Toca la tarjeta para ver el significado</span>`
      : `<div class="w-es">${esc(w.es)}</div>${pron(w)}<div class="w-ex">“${esc(w.ex)}”</div>${w.exes ? `<div class="small">${esc(w.exes)}</div>` : ""}${spk(w.ex, w.id, "ex")}`}
  </div>
  <div class="row2"><button class="big red" data-act="mark" data-v="0">Repasar de nuevo</button><button class="big green" data-act="mark" data-v="1">Lo sé ✓</button></div>
  ${known[w.id] ? `<p class="small ok center">Ya marcaste esta palabra como aprendida</p>` : ""}`;
  return h;
}

function startQuiz(pool, bank) {
  const total = Math.min(8, pool.length), seed = Math.floor(Math.random() * 100000);
  const qs = shuffle(pool, seed).slice(0, total).map((w, i) => {
    const dir = i % 2 === 0 ? "en-es" : "es-en"; const text = x => dir === "en-es" ? x.es : x.en;
    const wrong = [];
    for (const c of shuffle(bank.filter(b => b.id !== w.id), seed + i)) { const t = text(c); if (t !== text(w) && !wrong.includes(t)) wrong.push(t); if (wrong.length === 3) break; }
    const options = shuffle([text(w), ...wrong], seed + i * 7);
    return { w, dir, options, ans: options.indexOf(text(w)) };
  });
  ui.quiz = { qs, qi: 0, picked: null, score: 0, done: false };
}
function viewQuiz() {
  const z = ui.quiz;
  if (!z) return `<div class="card center"><div style="font-size:40px">🧠</div><h3>Quiz de 8 preguntas</h3><p class="small">+10 XP por respuesta correcta y bonus de +10 XP si aciertas casi todas.</p><button class="big green" data-act="quizstart">Empezar quiz</button></div>`;
  if (z.done) { const great = z.score >= Math.ceil(z.qs.length * 0.75);
    return `<div class="card center"><div style="font-size:40px">${great ? "🏆" : "💪"}</div><h3>${z.score} de ${z.qs.length} correctas</h3><p class="small">${great ? "¡Excelente! Ganaste el bonus de +10 XP." : "Buen intento. Repite el quiz para afirmar las palabras."}</p><button class="big green" data-act="quizstart">Otro quiz</button></div>`; }
  const q = z.qs[z.qi];
  return `${bar(z.qi / z.qs.length * 100)}
  <p class="small">Pregunta ${z.qi + 1} de ${z.qs.length} · ${q.dir === "en-es" ? "¿Qué significa en español?" : `¿Cómo se dice en ${langName()}?`}</p>
  <div class="card center"><div class="w-en">${esc(q.dir === "en-es" ? q.w.en : q.w.es)}</div>${q.dir === "en-es" ? `${pron(q.w)}${spk(q.w.en, q.w.id)}` : ""}</div>
  <div class="opts">${q.options.map((o, i) => { const s = z.picked === null ? "" : i === q.ans ? "right" : i === z.picked ? "wrong" : "dim";
    return `<button class="opt ${s}" data-act="qpick" data-v="${i}" ${z.picked !== null ? "disabled" : ""}>${esc(o)}</button>`; }).join("")}</div>
  ${z.picked !== null ? `<div class="feedback ${z.picked === q.ans ? "good" : "bad"}"><b>${z.picked === q.ans ? "¡Correcto! +10 XP" : `Era: ${esc(q.options[q.ans])}`}</b><button class="big ${z.picked === q.ans ? "green" : "red"}" data-act="qnext">${z.qi + 1 >= z.qs.length ? "Ver resultado" : "Siguiente"}</button></div>` : ""}`;
}

function viewStudy(sents) {
  const { s, num, total } = currentPractice(sents, ui.st);
  const c = ui.st;
  if (!s) return viewSentStats(sentsAll()) + emptyDeckMsg();
  let body;
  if (!c.reveal) {
    body = `<div class="card center sent-prompt">
      <p class="small">¿Cómo se dice en ${langName()}?</p>
      <div class="s-es">${esc(s.es)}</div>
      <p class="small muted">Piénsala y luego revela la respuesta</p>
    </div>
    <button class="big blue" data-act="sreveal">Ver respuesta</button>`;
  } else {
    body = `<div class="card center sent-prompt">
      <p class="small">¿Cómo se dice en ${langName()}?</p>
      <div class="s-es">${esc(s.es)}</div>
      <div class="s-en">${esc(s.en)}</div>
      ${pron(s)}${spk(s.en, s.id, "s")}
    </div>`;
    if (!c.rated) {
      body += `<div class="rate-btns">
        <button class="big red" data-act="srate" data-v="again">No la sabía</button>
        <button class="big gold" data-act="srate" data-v="hard">Más o menos</button>
        <button class="big green" data-act="srate" data-v="good">La sabía</button>
      </div>`;
    } else {
      const msg = c.rated === "good" ? "La sabías ✓" : c.rated === "hard" ? "Más o menos · la repasaremos" : "A repasar";
      const cls = c.rated === "good" ? "good" : c.rated === "hard" ? "mid" : "bad";
      body += `<div class="feedback ${cls}"><b>${msg}</b><button class="big green" data-act="snext">Siguiente</button></div>`;
    }
  }
  return `${viewSentStats(sentsAll())}
  <p class="small">Frase ${num} de ${total} · ${thLabelOf(s.th)}</p>
  ${body}`;
}
function viewWrite(sents) {
  const { s, num, total } = currentPractice(sents, ui.wr);
  const w = ui.wr;
  if (!s) return viewSentStats(sentsAll()) + emptyDeckMsg();
  const ph = isCs() ? "Escribe la oración en checo…" : "Escribe la oración en inglés…";
  let body = `<div class="card center sent-prompt">
    <p class="small">Escribe esta oración en ${langName()}</p>
    <div class="s-es">${esc(s.es)}</div>
  </div>`;
  if (!w.res) {
    body += `<label class="sel sent-lab" for="sent-input">Tu respuesta
      <textarea id="sent-input" class="sent-input" rows="3" lang="${isCs() ? "cs" : "en"}" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="${esc(ph)}"></textarea>
    </label>
    <button class="big green" data-act="wcheck">Comprobar</button>`;
  } else {
    const r = w.res;
    const title = r.empty ? "Escribe la oración para comprobarla" : r.kind === "ok" ? "¡Correcto!" : r.kind === "almost" ? "Casi correcto" : "Incorrecto";
    const cls = r.kind === "ok" ? "good" : r.kind === "almost" ? "mid" : "bad";
    const diff = r.parts && r.parts.length ? `<div class="diff-line">${renderDiff(r.parts)}</div><p class="small">En verde lo correcto, en rojo lo que falló y subrayado lo que faltaba.</p>` : "";
    body += `<div class="feedback ${cls}">
      <b>${title}</b>
      ${r.kind !== "ok" && !r.empty ? `<div class="your-ans small">Escribiste: ${esc(r.typed)}</div>${diff}` : ""}
      ${r.empty ? `<button class="big gray" data-act="wretry">Volver a escribir</button>` : `<div class="s-en">${esc(r.expected)}</div>${pron(s)}${spk(s.en, s.id, "s")}<button class="big ${r.kind === "bad" ? "red" : "green"}" data-act="wnext">Siguiente</button>`}
    </div>`;
  }
  return `${viewSentStats(sentsAll())}
  <p class="small">Frase ${num} de ${total} · ${thLabelOf(s.th)}</p>
  ${body}`;
}

function chooseOpts(s, bank) {
  const wrong = shuffle(bank.filter(b => b.id !== s.id), hash(s.id)).slice(0, 2).map(b => b.en);
  return shuffle([s.en, ...wrong], hash(s.id) + 3);
}
function viewChoose(sents, bank) {
  const { s, num, total } = currentPractice(sents, ui.ch);
  if (!s) return viewSentStats(sentsAll()) + emptyDeckMsg();
  const c = ui.ch, options = chooseOpts(s, bank), ans = options.indexOf(s.en);
  return `${viewSentStats(sentsAll())}<p class="small">Frase ${num} de ${total} · ${thLabelOf(s.th)}</p>
  <div class="card center"><p class="small">¿Cómo se dice en ${langName()}?</p><div class="s-es">${esc(s.es)}</div></div>
  <div class="opts">${options.map((o, i) => { const st = c.picked === null ? "" : i === ans ? "right" : i === c.picked ? "wrong" : "dim";
    return `<button class="opt ${st}" data-act="cpick" data-v="${i}" data-ans="${ans}" data-id="${s.id}" ${c.picked !== null ? "disabled" : ""}>${esc(o)}</button>`; }).join("")}</div>
  ${c.picked !== null ? `<div class="feedback ${c.picked === ans ? "good" : "bad"}"><b>${c.picked === ans ? "¡Correcto!" : "Casi. La correcta está en verde."}</b>${pron(s)}${spk(s.en, s.id, "s")}<button class="big ${c.picked === ans ? "green" : "red"}" data-act="cnext">Siguiente</button></div>` : ""}`;
}
function orderWords(s) {
  const w = s.en.split(" "); let order = shuffle(w.map((_, i) => i), hash(s.id));
  if (order.every((v, i) => v === i)) order = order.reverse();
  return order.map(i => w[i]);
}
function viewOrder(sents) {
  const { s, num, total } = currentPractice(sents, ui.ord);
  if (!s) return viewSentStats(sentsAll()) + emptyDeckMsg();
  const o = ui.ord, words = orderWords(s);
  return `${viewSentStats(sentsAll())}<p class="small">Frase ${num} de ${total} · ${thLabelOf(s.th)}</p>
  <div class="card center"><p class="small">Ordena las palabras para traducir:</p><div class="s-es">${esc(s.es)}</div></div>
  <div class="answer ${o.res || ""}">${o.pick.length ? o.pick.map((i, j) => `<button class="chip" data-act="unpick" data-v="${j}" ${o.res ? "disabled" : ""}>${esc(words[i])}</button>`).join("") : `<span class="small muted">Toca las palabras en orden…</span>`}</div>
  <div class="bank">${words.map((w, i) => `<button class="chip ${o.pick.includes(i) ? "used" : ""}" data-act="opick" data-v="${i}" ${o.pick.includes(i) || o.res ? "disabled" : ""}>${esc(w)}</button>`).join("")}</div>
  ${o.res ? `<div class="feedback ${o.res === "ok" ? "good" : "bad"}"><b>${o.res === "ok" ? "¡Perfecto!" : `Correcta: ${esc(s.en)}`}</b>${pron(s)}${spk(s.en, s.id, "s")}<button class="big ${o.res === "ok" ? "green" : "red"}" data-act="onext">Siguiente</button></div>`
    : `<div class="row2"><button class="big gray" data-act="oclear">Borrar</button><button class="big green" data-act="ocheck" data-id="${s.id}" ${o.pick.length !== words.length ? "disabled" : ""}>Comprobar</button></div>`}`;
}

function scoreTranscript(typed, s) {
  const judged = judgeTyped(typed, s);
  if (!typed || !String(typed).trim() || judged.empty) return Object.assign({}, judged, { pct: 0, parts: judged.parts || [] });
  const d = judged.parts && judged.parts.length ? { parts: judged.parts, bLen: judged.parts.filter(p => p.t !== "extra").length } : diffWords(typed, judged.expected || s.en);
  const ok = (d.parts || []).filter(p => p.t === "ok").length;
  const total = Math.max(d.bLen || tokens(judged.expected || s.en).length, 1);
  let pct = Math.round(ok / total * 100);
  if (judged.kind === "ok") pct = 100;
  return Object.assign({}, judged, { pct, parts: d.parts || [] });
}
function gradePron(s, scored) {
  if (!s || !ui.pr || ui.pr.graded) return;
  ui.pr.graded = true;
  if (scored.kind === "ok" || scored.pct >= 90) gradeSent(s.id, "good", 15);
  else if (scored.kind === "almost" || scored.pct >= 60) gradeSent(s.id, "hard", 5);
  else gradeSent(s.id, "again");
}
function applyPronResult(s, text) {
  const scored = scoreTranscript(text, s);
  if (!String(text || "").trim()) {
    ui.pr.status = "nospeech";
    ui.pr.transcript = "";
    return;
  }
  ui.pr.status = "result";
  ui.pr.transcript = text;
  ui.pr.kind = scored.kind;
  ui.pr.pct = scored.pct;
  ui.pr.parts = scored.parts;
  gradePron(s, scored);
}
function startRec(s) {
  const Ctor = speechCtor();
  if (!Ctor) return "unsupported";
  stopRec();
  const gen = recGen, modeGen = ui.sGen;
  try {
    const inst = new Ctor();
    recInst = inst;
    inst.lang = isCs() ? "cs-CZ" : "en-US";
    inst.interimResults = false;
    inst.maxAlternatives = 3;
    inst.continuous = false;
    inst.onresult = ev => {
      if (gen !== recGen || ui.sMode !== "pronunciar" || ui.sGen !== modeGen) return;
      let best = "", bestPct = -1;
      const alt = ev.results && ev.results[0];
      const n = alt ? alt.length : 0;
      for (let i = 0; i < n; i++) {
        const t = (alt[i] && alt[i].transcript) || "";
        const sc = scoreTranscript(t, s);
        if (sc.pct > bestPct) { bestPct = sc.pct; best = t; }
      }
      applyPronResult(s, best);
      recInst = null;
      render();
    };
    inst.onerror = ev => {
      if (gen !== recGen || ui.sMode !== "pronunciar" || ui.sGen !== modeGen) return;
      const err = (ev && ev.error) || "";
      if (err === "aborted") return;
      if (err === "not-allowed" || err === "service-not-allowed") ui.pr.status = "denied";
      else if (err === "no-speech") ui.pr.status = "nospeech";
      else ui.pr.status = "error";
      recInst = null;
      render();
    };
    inst.onend = () => {
      if (gen !== recGen || ui.sMode !== "pronunciar" || ui.sGen !== modeGen) return;
      if (ui.pr.status === "listening") {
        ui.pr.status = "nospeech";
        recInst = null;
        render();
      }
    };
    inst.start(); // debe ir en el mismo toque del usuario (requisito de iOS)
    return "ok";
  } catch (err) {
    recInst = null;
    const msg = String((err && err.message) || err || "");
    return /not allowed|permission|denied/i.test(msg) ? "denied" : "unsupported";
  }
}
function viewPronounce(sents) {
  const { s, num, total } = currentPractice(sents, ui.pr);
  if (!s) return viewSentStats(sentsAll()) + emptyDeckMsg();
  const p = ui.pr, supported = !!speechCtor();
  const fallback = !supported || p.status === "unsupported" || p.status === "denied";
  let body = `<div class="card center sent-prompt">
    <p class="small">Escucha y pronuncia esta oración en ${langName()}</p>
    <div class="s-es">${esc(s.es)}</div>
    ${p.showTarget ? `<div class="s-en">${esc(s.en)}</div>${pron(s)}` : ""}
    ${spk(s.en, s.id, "s")}
  </div>
  <label class="tog"><input type="checkbox" data-act="prshow" ${p.showTarget ? "checked" : ""}> Mostrar también la oración en ${langName()}</label>`;
  if (p.status === "listening") {
    body += `<button class="big red mic listening" data-act="prstop" aria-live="polite">🎤 Escuchando… habla ahora</button>
      <button class="big gray" data-act="prstop">Cancelar</button>`;
  } else if (p.status === "result") {
    const cls = p.kind === "ok" ? "good" : p.kind === "almost" ? "mid" : "bad";
    const title = p.kind === "ok" ? "¡Muy bien!" : p.kind === "almost" ? "Casi" : "A practicar";
    body += `<div class="feedback ${cls}">
      <div class="pct">${p.pct}%</div>
      <b>${title}</b>
      <p class="small">Dijiste: ${esc(p.transcript)}</p>
      ${p.parts && p.parts.length ? `<div class="diff-line">${renderDiff(p.parts)}</div><p class="small">En verde lo que se reconoció, subrayado lo que faltó y en rojo lo distinto.</p>` : ""}
      <div class="s-en">${esc(s.en)}</div>
      ${pron(s)}${spk(s.en, s.id, "s")}
      <div class="rate-btns">
        <button class="big blue" data-act="prretry">Reintentar</button>
        <button class="big green" data-act="prnext">Siguiente</button>
      </div>
    </div>`;
  } else if (p.status === "nospeech") {
    body += `<div class="feedback mid"><b>No se detectó ninguna voz</b><p class="small">Acércate al micrófono y prueba de nuevo.</p>
      <button class="big blue" data-act="prretry">Reintentar</button></div>`;
  } else if (fallback) {
    const msg = p.status === "denied"
      ? "No hay permiso para el micrófono. En Ajustes de Safari (o de esta app) puedes activarlo. Mientras tanto, escucha, repite en voz alta y califícate."
      : "Este iPad o navegador no puede reconocer la voz aquí. Escucha la oración, repítela en voz alta y califícate.";
    body += `<div class="feedback mid"><b>No se puede usar el micrófono</b><p class="small">${msg}</p></div>`;
    if (!p.rated) {
      body += `<div class="rate-btns">
        <button class="big red" data-act="prrate" data-v="again">No la sabía</button>
        <button class="big gold" data-act="prrate" data-v="hard">Más o menos</button>
        <button class="big green" data-act="prrate" data-v="good">La sabía</button>
      </div>`;
    } else {
      const msgR = p.rated === "good" ? "La sabías ✓" : p.rated === "hard" ? "Más o menos · la repasaremos" : "A repasar";
      const cls = p.rated === "good" ? "good" : p.rated === "hard" ? "mid" : "bad";
      body += `<div class="feedback ${cls}"><b>${msgR}</b><button class="big green" data-act="prnext">Siguiente</button></div>`;
    }
  } else if (p.status === "error") {
    body += `<div class="feedback mid"><b>No se pudo reconocer la voz</b><p class="small">Prueba de nuevo, o escucha, repite y califícate a mano.</p>
      <div class="rate-btns">
        <button class="big blue" data-act="prretry">Reintentar</button>
        <button class="big red" data-act="prrate" data-v="again">No la sabía</button>
        <button class="big gold" data-act="prrate" data-v="hard">Más o menos</button>
        <button class="big green" data-act="prrate" data-v="good">La sabía</button>
      </div></div>`;
  } else {
    body += `<button class="big green mic" data-act="prmic">🎤 Hablar</button>`;
  }
  return `${viewSentStats(sentsAll())}
  <p class="small">Frase ${num} de ${total} · ${thLabelOf(s.th)}</p>
  ${body}`;
}

function render() {
  const now = new Date(), todayXp = save.days[keyOf(now)] || 0, st = streaks(save.days, now);
  document.getElementById("hdr-streak").textContent = `🔥 ${st.cur}`;
  document.getElementById("hdr-xp").textContent = `⚡ ${todayXp}/${save.goal}`;
  document.getElementById("hdr-lvl").textContent = isCs() ? "A1" : save.lvl;
  document.getElementById("hdr-brand").textContent = brandName();
  document.title = brandName();
  document.querySelectorAll("#lang-switch button").forEach(b => b.classList.toggle("on", b.dataset.v === save.lang));
  document.querySelectorAll("nav button").forEach(b => b.classList.toggle("on", b.dataset.v === ui.tab));
  let h = "";
  if (ui.tab === "inicio") h = viewInicio();
  else if (ui.tab === "vocab") {
    h = `<h2 class="title">Vocabulario</h2>${pickers()}${seg("vMode", [["tarjetas", "Tarjetas"], ["quiz", "Quiz"]], ui.vMode)}`;
    h += ui.vMode === "tarjetas" ? viewFlash(curWords()) : viewQuiz();
  } else {
    h = `<h2 class="title">Oraciones útiles</h2>${pickers()}${seg("sMode", [["estudiar", "Estudiar"], ["escribir", "Escribir"], ["elegir", "Elegir"], ["ordenar", "Ordenar"], ["pronunciar", "Pronunciar"]], ui.sMode)}`;
    const ss = curSents();
    h += ui.sMode === "estudiar" ? viewStudy(ss) : ui.sMode === "escribir" ? viewWrite(ss) : ui.sMode === "elegir" ? viewChoose(ss, sentsAll()) : ui.sMode === "ordenar" ? viewOrder(ss) : viewPronounce(ss);
  }
  let main = document.getElementById("main");
  // Reemplaza el nodo para no dejar listeners residuales al cambiar de modo.
  const fresh = document.createElement("main");
  fresh.id = "main";
  fresh.innerHTML = h;
  main.replaceWith(fresh);
  main = fresh;
  const ver = document.getElementById("hdr-ver") || (function() {
    const el = document.createElement("span");
    el.id = "hdr-ver"; el.className = "ver";
    const brand = document.querySelector(".brand");
    if (brand) brand.appendChild(el);
    return el;
  })();
  if (ver) ver.textContent = APP_VERSION;
  const input = document.getElementById("sent-input");
  if (input) input.focus({ preventScroll: true });
}

/* ---------- eventos ---------- */
function exportProgress() {
  const data = JSON.stringify({ app: "ingles-trabajo", version: 2, exported: new Date().toISOString(), save }, null, 2);
  const blob = new Blob([data], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `ingles-trabajo-progreso-${keyOf(new Date())}.json`;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  toast("Progreso exportado ✅");
}
function importProgress(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const j = JSON.parse(r.result); const s = j.save || j;
      if (typeof s.xp !== "number" || typeof s.days !== "object") throw new Error("formato");
      save = Object.assign({}, BLANK, s);
      if (save.lang !== "en" && save.lang !== "cs") save.lang = "en";
      if (!LEVELS.includes(save.lvl)) save.lvl = "B1";
      persist(); render(); toast("Progreso importado ✅");
    } catch (e) { alert("Ese archivo no parece un respaldo válido de Inglés de Trabajo."); }
  };
  r.readAsText(file);
}

let clickLockUntil = 0;
document.addEventListener("click", e => {
  const b = e.target.closest("[data-act]"); if (!b || b.tagName === "SELECT" || b.tagName === "INPUT") return;
  // En iPad, al reemplazar el DOM un clic sintético tardío puede caer en el botón nuevo.
  if (e.isTrusted && performance.now() < clickLockUntil) return;
  if (!b.isConnected) return;
  const a = b.dataset.act, v = b.dataset.v;
  if (a === "speak") { e.stopPropagation(); stopRec(); if (ui.sMode === "pronunciar" && ui.pr.status === "listening") ui.pr.status = "idle"; speak(b.dataset.t, b.dataset.id, b.dataset.kind); return; }
  if (a.startsWith("sync-")) { syncAction(a); return; }
  switch (a) {
    case "tab": ui.tab = v; window.scrollTo(0, 0); break;
    case "lang": setLang(v); window.scrollTo(0, 0); break;
    case "seg": if (b.dataset.k === "lvl") { save.lvl = v; persist(); ui.sFailedOnly = false; resetSub(); } else { ui[b.dataset.k] = v; resetSub(); } break;
    case "setlvl": save.lvl = v; save.lang = "en"; persist(); ui.th = "todos"; ui.sFailedOnly = false; resetSub(); break;
    case "flip": ui.fc.flipped = !ui.fc.flipped; break;
    case "mark": { const words = curWords(); const deck = ui.fc.pending ? words.filter(w => !save.known[w.id]) : words; const w = deck[ui.fc.idx % deck.length]; if (!w) break;
      const k = v === "1"; markWord(w.id, k); ui.fc.flipped = false; ui.fc.idx = ui.fc.pending && k ? ui.fc.idx : ui.fc.idx + 1; break; }
    case "quizstart": startQuiz(curWords(), wordsAll()); break;
    case "qpick": { const z = ui.quiz; if (z.picked !== null) break; z.picked = +v; if (+v === z.qs[z.qi].ans) { z.score++; gain(10); } break; }
    case "qnext": { const z = ui.quiz; if (z.qi + 1 >= z.qs.length) { z.done = true; if (z.score >= Math.ceil(z.qs.length * 0.75)) gain(10); } else { z.qi++; z.picked = null; } break; }
    case "cpick": {
      if (ui.sMode !== "elegir" || ui.ch.picked !== null) break;
      const s = sentById(ui.ch.id, curSents()) || sentById(b.dataset.id, curSents());
      if (!s || (b.dataset.id && b.dataset.id !== s.id)) break;
      ui.ch.picked = +v;
      if (+v === +b.dataset.ans) sentOk(s.id, 10); else gradeSent(s.id, "again");
      ui._speak = { t: s.en, id: s.id, kind: "s" };
      break;
    }
    case "cnext": if (ui.sMode !== "elegir" || ui.ch.picked === null) break; advancePractice(ui.ch, { picked: null }); break;
    case "opick": if (ui.sMode !== "ordenar" || ui.ord.res) break; ui.ord.pick.push(+v); break;
    case "unpick": if (ui.sMode !== "ordenar" || ui.ord.res) break; ui.ord.pick.splice(+v, 1); break;
    case "oclear": if (ui.sMode !== "ordenar" || ui.ord.res) break; ui.ord.pick = []; break;
    case "ocheck": {
      if (ui.sMode !== "ordenar" || ui.ord.res) break;
      const s = sentById(ui.ord.id, curSents()); if (!s) break;
      const w = orderWords(s);
      const ok = ui.ord.pick.map(i => w[i]).join(" ") === s.en; ui.ord.res = ok ? "ok" : "bad";
      if (ok) sentOk(s.id, 15); else gradeSent(s.id, "again");
      ui._speak = { t: s.en, id: s.id, kind: "s" };
      break;
    }
    case "onext": if (ui.sMode !== "ordenar" || !ui.ord.res) break; advancePractice(ui.ord, { pick: [], res: null }); break;
    case "sreveal": if (ui.sMode !== "estudiar") break; ui.st.reveal = true; break;
    case "srate": {
      if (ui.sMode !== "estudiar") break;
      const s = sentById(ui.st.id, curSents()); if (!s || ui.st.rated) break;
      gradeSent(s.id, v, 10); ui.st.rated = v; break;
    }
    case "snext": if (ui.sMode !== "estudiar" || !ui.st.rated) break; advancePractice(ui.st, { reveal: false, rated: false }); break;
    case "wcheck": {
      if (ui.sMode !== "escribir" || ui.wr.res) break;
      const s = sentById(ui.wr.id, curSents()); if (!s) break;
      const typed = (document.getElementById("sent-input") || {}).value || "";
      const res = judgeTyped(typed, s);
      ui.wr.res = res;
      if (res.empty) break;
      if (res.kind === "ok") gradeSent(s.id, "good", 15);
      else if (res.kind === "almost") gradeSent(s.id, "hard", 5);
      else gradeSent(s.id, "again");
      ui._speak = { t: s.en, id: s.id, kind: "s" };
      break;
    }
    case "wretry": if (ui.sMode !== "escribir") break; ui.wr.res = null; break;
    case "wnext": if (ui.sMode !== "escribir" || !ui.wr.res || ui.wr.res.empty) break; advancePractice(ui.wr, { res: null }); break;
    case "prmic": {
      if (ui.sMode !== "pronunciar") break;
      const s = sentById(ui.pr.id, curSents()); if (!s) break;
      try { if ("speechSynthesis" in window) speechSynthesis.cancel(); } catch (err) {}
      const started = startRec(s);
      if (started === "ok") ui.pr.status = "listening";
      else { ui.pr.status = started; }
      break;
    }
    case "prstop": if (ui.sMode !== "pronunciar") break; stopRec(); ui.pr.status = "idle"; break;
    case "prretry": if (ui.sMode !== "pronunciar") break; stopRec(); ui.pr.status = "idle"; ui.pr.transcript = ""; ui.pr.parts = null; break;
    case "prrate": {
      if (ui.sMode !== "pronunciar" || ui.pr.rated) break;
      const s = sentById(ui.pr.id, curSents()); if (!s) break;
      gradeSent(s.id, v, 10); ui.pr.rated = v; ui.pr.graded = true; break;
    }
    case "prnext": {
      if (ui.sMode !== "pronunciar") break;
      if (ui.pr.status !== "result" && !ui.pr.rated) break;
      const show = ui.pr.showTarget;
      stopRec();
      advancePractice(ui.pr, blankPr(show));
      break;
    }
    case "export": exportProgress(); return;
    case "import": document.getElementById("imp").click(); return;
    case "reset": if (confirm("¿Seguro? Se borrará todo tu XP, rachas y palabras aprendidas.")) { save = Object.assign({}, BLANK, { goal: save.goal, lvl: save.lvl, lang: save.lang, resetAt: Date.now(), _st: Date.now() }); persist(); } break;
    default: return;
  }
  render();
  // Bloquea el clic fantasma de Safari (~300 ms) después de un render.
  clickLockUntil = performance.now() + 450;
  if (ui._speak) { const sp = ui._speak; ui._speak = null; speak(sp.t, sp.id, sp.kind); }
});
document.addEventListener("keydown", e => {
  if ((e.key === "Enter" || e.key === " ") && e.target.dataset && e.target.dataset.act === "flip") { e.preventDefault(); ui.fc.flipped = !ui.fc.flipped; render(); }
  if (e.key === "Enter" && !e.shiftKey && e.target && e.target.id === "sent-input") {
    e.preventDefault();
    const btn = document.querySelector('[data-act="wcheck"]');
    if (btn) btn.click();
  }
});
document.addEventListener("change", e => {
  const t = e.target, a = t.dataset.act;
  if (a === "theme") { ui.th = t.value; resetSub(); }
  else if (a === "goal") { save.goal = Number(t.value); persist(); }
  else if (a === "pending") { ui.fc = { idx: 0, flipped: false, pending: t.checked }; }
  else if (a === "failedOnly") { ui.sFailedOnly = t.checked; resetSub(); }
  else if (a === "prshow") { if (ui.pr) ui.pr.showTarget = t.checked; }
  else if (t.id === "imp") { if (t.files[0]) importProgress(t.files[0]); return; }
  else return;
  render();
});
// Al volver a la app (p. ej. al día siguiente), refresca racha y calendario
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (sess && sync.dirty && !sync.busy) syncNow();
    stopRec();
    if (ui.pr && ui.pr.status === "listening") ui.pr.status = "idle";
    return;
  }
  if (navigator.serviceWorker) {
    navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {});
  }
  const typed = (document.getElementById("sent-input") || {}).value;
  save = load();
  rerenderKeepInputs();
  const input = document.getElementById("sent-input");
  if (input && typed) input.value = typed;
  syncOnReturn();
});
window.addEventListener("focus", syncOnReturn);
window.addEventListener("online", syncOnReturn);
if ("speechSynthesis" in window) speechSynthesis.getVoices();

function ensureVersionLabel() {
  let el = document.getElementById("hdr-ver");
  if (!el) {
    el = document.createElement("span");
    el.id = "hdr-ver";
    el.className = "ver";
    const brand = document.querySelector(".brand");
    if (brand) brand.appendChild(el);
  }
  el.textContent = APP_VERSION;
}

render();
urlLogin().then(syncOnReturn);
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  // Recarga solo cuando ya había un SW y entra uno nuevo (actualización).
  // El primer claim no recarga: evitaria un parpadeo y un bucle al abrir la app.
  if (navigator.serviceWorker.controller) {
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      location.reload();
    });
  }
  const bootSW = () => {
    navigator.serviceWorker.register("./sw.js?v=" + APP_VERSION, { updateViaCache: "none" })
      .then(reg => { try { reg.update(); } catch (err) {} })
      .catch(() => {});
  };
  if (document.readyState === "complete") bootSW();
  else window.addEventListener("load", bootSW);
}
